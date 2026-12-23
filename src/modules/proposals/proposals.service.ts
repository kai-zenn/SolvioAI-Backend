import { Injectable } from '@nestjs/common';
import {
  ActionStatus,
  ActionType,
  ActorType,
  ApprovalDecision,
  CaseStatus,
  CaseType,
  EvidenceType,
  InventoryReservationStatus,
  Prisma,
  ProposalStatus,
  ProposalType,
  ReplacementRequestStatus,
  ResolutionProposal,
  ServiceBookingStatus,
  WarrantyResult,
} from '@prisma/client';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { WarrantyService } from '../warranty/warranty.service.js';
import { CreateProposalDto } from './dto/create-proposal.dto.js';

interface ShipReplacementActionInput {
  type: 'SHIP_REPLACEMENT_COMPONENT';
  componentId: string;
  quantity: number;
  sourceWarehouseId: string;
}

interface ScheduleTechnicianActionInput {
  type: 'SCHEDULE_TECHNICIAN';
  serviceSlotId: string;
}

type ValidatedActionInput =
  ShipReplacementActionInput | ScheduleTechnicianActionInput;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
    .join(',')}}`;
}

function validateAndParseAction(
  proposalType: ProposalType,
  rawAction: Record<string, unknown>,
): ValidatedActionInput {
  if (rawAction.type !== proposalType) {
    throw AppException.validation(
      `action.type (${String(rawAction.type)}) must match proposalType (${proposalType})`,
    );
  }

  if (proposalType === ProposalType.SHIP_REPLACEMENT_COMPONENT) {
    const { componentId, quantity, sourceWarehouseId } = rawAction;
    if (!isUuid(componentId)) {
      throw AppException.validation('action.componentId must be a valid UUID');
    }
    if (!isUuid(sourceWarehouseId)) {
      throw AppException.validation(
        'action.sourceWarehouseId must be a valid UUID',
      );
    }
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1
    ) {
      throw AppException.validation(
        'action.quantity must be a positive integer',
      );
    }
    return {
      type: 'SHIP_REPLACEMENT_COMPONENT',
      componentId,
      quantity,
      sourceWarehouseId,
    };
  }

  const { serviceSlotId } = rawAction;
  if (!isUuid(serviceSlotId)) {
    throw AppException.validation('action.serviceSlotId must be a valid UUID');
  }
  return {
    type: 'SCHEDULE_TECHNICIAN',
    serviceSlotId,
  };
}

function isSameProposalPayload(
  existing: ResolutionProposal,
  dto: CreateProposalDto,
  normalizedAction: ValidatedActionInput,
): boolean {
  return (
    existing.proposalType === dto.proposalType &&
    existing.summary === dto.summary &&
    existing.rationale === dto.rationale &&
    canonicalJson(existing.supportingFacts) ===
      canonicalJson(dto.supportingFacts) &&
    canonicalJson(existing.evidenceIds) === canonicalJson(dto.evidenceIds) &&
    canonicalJson(existing.actionPayload) === canonicalJson(normalizedAction) &&
    (existing.customerMessageDraft ?? null) ===
      (dto.customerMessageDraft ?? null)
  );
}

@Injectable()
export class ProposalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly warrantyService: WarrantyService,
  ) {}

  async createProposal(runId: string, dto: CreateProposalDto) {
    const normalizedAction = validateAndParseAction(
      dto.proposalType,
      dto.action,
    );

    const existingForRun = await this.prisma.resolutionProposal.findUnique({
      where: { agentRunId: runId },
    });
    if (existingForRun) {
      if (!isSameProposalPayload(existingForRun, dto, normalizedAction)) {
        throw AppException.conflict(
          ErrorCode.PROPOSAL_ALREADY_EXISTS,
          'A different proposal already exists for this agent run',
        );
      }
      const [enriched] = await this.enrichProposals([existingForRun]);
      return { ...enriched, duplicate: true };
    }

    const run = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      include: {
        case: {
          include: {
            order: {
              select: {
                id: true,
                purchasedAt: true,
                serviceAreaCode: true,
              },
            },
            orderItem: {
              include: {
                product: {
                  include: {
                    productComponents: {
                      select: { componentId: true },
                    },
                  },
                },
              },
            },
            evidences: {
              select: { id: true, evidenceType: true },
            },
          },
        },
      },
    });

    if (!run) {
      throw AppException.notFound('Agent run not found');
    }

    if (run.status !== 'RUNNING') {
      throw AppException.conflict(
        ErrorCode.RUN_NOT_RUNNING,
        `Agent run is not RUNNING (${run.status})`,
      );
    }

    if (run.case.status !== CaseStatus.INVESTIGATING) {
      throw AppException.conflict(
        ErrorCode.CASE_NOT_INVESTIGATING,
        `Case is not INVESTIGATING (${run.case.status})`,
      );
    }

    // 1. Verify evidenceIds belong to this case
    if (dto.evidenceIds.length > 0) {
      const uniqueEvidenceIds = [...new Set(dto.evidenceIds)];
      const caseEvidenceIdSet = new Set(run.case.evidences.map((e) => e.id));
      const allBelongToCase = uniqueEvidenceIds.every((id) =>
        caseEvidenceIdSet.has(id),
      );
      if (!allBelongToCase) {
        throw AppException.businessRule(
          ErrorCode.INVALID_EVIDENCE_REF,
          'One or more evidenceIds do not belong to this case',
        );
      }
    }

    // 2. Evidence gate (DAMAGED_COMPONENT requires at least one DAMAGE_PHOTO)
    if (run.case.caseType === CaseType.DAMAGED_COMPONENT) {
      const hasDamagePhoto = run.case.evidences.some(
        (ev) => ev.evidenceType === EvidenceType.DAMAGE_PHOTO,
      );
      if (!hasDamagePhoto) {
        throw AppException.businessRule(
          ErrorCode.EVIDENCE_REQUIRED,
          'At least one DAMAGE_PHOTO is required before submitting a proposal',
        );
      }
    }

    // 3. Deterministic warranty eligibility check
    const warrantyEvaluation = await this.warrantyService.evaluateForCase(run.caseId);
    if (warrantyEvaluation.result !== WarrantyResult.ELIGIBLE) {
      throw AppException.businessRule(
        ErrorCode.WARRANTY_INELIGIBLE,
        'Case warranty evaluation is not ELIGIBLE',
      );
    }

    // 4. Validate action target against BOM / stock / service slot
    if (normalizedAction.type === 'SHIP_REPLACEMENT_COMPONENT') {
      const bomIds = new Set(
        run.case.orderItem.product.productComponents.map(
          (pc) => pc.componentId,
        ),
      );
      if (!bomIds.has(normalizedAction.componentId)) {
        throw AppException.businessRule(
          ErrorCode.INVALID_COMPONENT,
          'componentId is not part of the order item product BOM',
        );
      }
      if (
        run.case.componentId &&
        run.case.componentId !== normalizedAction.componentId
      ) {
        throw AppException.businessRule(
          ErrorCode.INVALID_COMPONENT,
          'componentId does not match the component recorded on the case',
        );
      }
      if (normalizedAction.quantity > run.case.affectedQuantity) {
        throw AppException.validation(
          `action.quantity (${normalizedAction.quantity}) cannot exceed case affectedQuantity (${run.case.affectedQuantity})`,
        );
      }

      const stock = await this.prisma.inventoryStock.findUnique({
        where: {
          warehouseId_componentId: {
            warehouseId: normalizedAction.sourceWarehouseId,
            componentId: normalizedAction.componentId,
          },
        },
        include: { warehouse: { select: { isActive: true } } },
      });

      const available =
        stock && stock.warehouse.isActive
          ? stock.quantityOnHand - stock.quantityReserved
          : 0;
      if (available < normalizedAction.quantity) {
        throw AppException.businessRule(
          ErrorCode.INSUFFICIENT_STOCK,
          'Insufficient available stock at the selected warehouse',
        );
      }
    } else {
      const slot = await this.prisma.serviceSlot.findUnique({
        where: { id: normalizedAction.serviceSlotId },
      });
      if (
        !slot ||
        !slot.isActive ||
        slot.serviceAreaCode !== run.case.order.serviceAreaCode ||
        slot.capacity - slot.bookedCount <= 0
      ) {
        throw AppException.businessRule(
          ErrorCode.SLOT_UNAVAILABLE,
          'Selected service slot is not valid or has no remaining capacity',
        );
      }
    }

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM "AgentRun" WHERE id = ${runId}::uuid FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT id FROM "Case" WHERE id = ${run.caseId}::uuid FOR UPDATE
        `;

        const currentRun = await tx.agentRun.findUnique({
          where: { id: runId },
          select: { status: true },
        });
        const currentCase = await tx.case.findUnique({
          where: { id: run.caseId },
          select: { status: true },
        });

        if (!currentRun || currentRun.status !== 'RUNNING') {
          throw AppException.conflict(
            ErrorCode.RUN_NOT_RUNNING,
            `Agent run is not RUNNING (${currentRun?.status ?? 'MISSING'})`,
          );
        }
        if (!currentCase || currentCase.status !== CaseStatus.INVESTIGATING) {
          throw AppException.conflict(
            ErrorCode.CASE_NOT_INVESTIGATING,
            `Case is not INVESTIGATING (${currentCase?.status ?? 'MISSING'})`,
          );
        }

        await tx.resolutionProposal.updateMany({
          where: {
            caseId: run.caseId,
            status: ProposalStatus.PENDING_APPROVAL,
          },
          data: { status: ProposalStatus.STALE },
        });

        const proposal = await tx.resolutionProposal.create({
          data: {
            caseId: run.caseId,
            agentRunId: run.id,
            proposalType: dto.proposalType,
            status: ProposalStatus.PENDING_APPROVAL,
            summary: dto.summary,
            rationale: dto.rationale,
            supportingFacts:
              dto.supportingFacts as unknown as Prisma.InputJsonValue,
            evidenceIds: dto.evidenceIds,
            actionPayload: normalizedAction as unknown as Prisma.InputJsonValue,
            customerMessageDraft: dto.customerMessageDraft ?? null,
          },
        });

        const now = new Date();
        await tx.case.update({
          where: { id: run.caseId },
          data: { status: CaseStatus.AWAITING_APPROVAL },
        });

        await tx.agentRun.update({
          where: { id: run.id },
          data: {
            status: 'COMPLETED',
            finishedAt: now,
            lastActivityAt: now,
          },
        });

        await this.auditLogsService.record(
          {
            actorType: ActorType.AI_AGENT,
            action: 'PROPOSAL_CREATED',
            entityType: 'ResolutionProposal',
            entityId: proposal.id,
            metadata: {
              caseId: run.caseId,
              agentRunId: run.id,
              proposalType: proposal.proposalType,
            },
          },
          tx,
        );

        return proposal;
      });

      const [enriched] = await this.enrichProposals([created]);
      return { ...enriched, duplicate: false };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.prisma.resolutionProposal.findUnique({
          where: { agentRunId: runId },
        });
        if (raced) {
          if (!isSameProposalPayload(raced, dto, normalizedAction)) {
            throw AppException.conflict(
              ErrorCode.PROPOSAL_ALREADY_EXISTS,
              'A different proposal already exists for this agent run',
            );
          }
          const [enriched] = await this.enrichProposals([raced]);
          return { ...enriched, duplicate: true };
        }
      }
      throw err;
    }
  }

  async listByCase(caseId: string) {
    const caseExists = await this.prisma.case.findUnique({
      where: { id: caseId },
      select: { id: true },
    });
    if (!caseExists) {
      throw AppException.notFound('Case not found');
    }

    const proposals = await this.prisma.resolutionProposal.findMany({
      where: { caseId },
      orderBy: { createdAt: 'desc' },
    });

    return this.enrichProposals(proposals);
  }

  async approveProposal(
    proposalId: string,
    supervisorId: string,
    reason?: string,
  ) {
    try {
      const txResult = await this.prisma.$transaction(async (tx) => {
        const proposalReference = await tx.resolutionProposal.findUnique({
          where: { id: proposalId },
          select: { caseId: true },
        });
        if (!proposalReference) {
          throw AppException.notFound('Proposal not found');
        }
        await tx.$queryRaw`
          SELECT id FROM "Case" WHERE id = ${proposalReference.caseId}::uuid FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT id FROM "ResolutionProposal" WHERE id = ${proposalId}::uuid FOR UPDATE
        `;

        const proposal = await tx.resolutionProposal.findUnique({
          where: { id: proposalId },
          include: {
            case: {
              include: {
                order: { select: { serviceAreaCode: true } },
              },
            },
          },
        });

        if (!proposal) {
          throw AppException.notFound('Proposal not found');
        }

        if (proposal.status === ProposalStatus.STALE) {
          throw AppException.conflict(
            ErrorCode.PROPOSAL_STALE,
            'Source data changed; proposal must be re-investigated',
          );
        }

        if (proposal.status !== ProposalStatus.PENDING_APPROVAL) {
          throw AppException.conflict(
            ErrorCode.PROPOSAL_ALREADY_DECIDED,
            `Proposal already has a decision (${proposal.status})`,
          );
        }

        if (proposal.case.status !== CaseStatus.AWAITING_APPROVAL) {
          throw AppException.conflict(
            ErrorCode.CASE_INVALID_STATE,
            `Case is not awaiting approval (${proposal.case.status})`,
          );
        }

        const markStale = async (staleMessage: string) => {
          await tx.resolutionProposal.update({
            where: { id: proposal.id },
            data: { status: ProposalStatus.STALE },
          });

          await tx.case.updateMany({
            where: {
              id: proposal.caseId,
              status: CaseStatus.AWAITING_APPROVAL,
            },
            data: { status: CaseStatus.OPEN },
          });

          await this.auditLogsService.record(
            {
              actorUserId: supervisorId,
              actorType: ActorType.SYSTEM,
              action: 'PROPOSAL_STALE',
              entityType: 'ResolutionProposal',
              entityId: proposal.id,
              metadata: {
                caseId: proposal.caseId,
                reason: staleMessage,
              },
            },
            tx,
          );

          return { kind: 'STALE' as const, message: staleMessage };
        };

        const rawPayload = proposal.actionPayload as Record<string, unknown>;
        const actionInput = validateAndParseAction(
          proposal.proposalType,
          rawPayload,
        );

        let lockedStockId: string | null = null;
        let lockedSlotId: string | null = null;

        if (actionInput.type === 'SHIP_REPLACEMENT_COMPONENT') {
          const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM "InventoryStock"
            WHERE "warehouseId" = ${actionInput.sourceWarehouseId}::uuid
              AND "componentId" = ${actionInput.componentId}::uuid
            FOR UPDATE
          `;

          if (!lockedRows[0]) {
            return markStale(
              'Inventory stock record is no longer available; please start a new investigation',
            );
          }

          const stock = await tx.inventoryStock.findUnique({
            where: { id: lockedRows[0].id },
            include: { warehouse: { select: { isActive: true } } },
          });

          const available =
            stock && stock.warehouse.isActive
              ? stock.quantityOnHand - stock.quantityReserved
              : 0;

          if (!stock || available < actionInput.quantity) {
            return markStale(
              'Source data changed; insufficient available stock for this proposal',
            );
          }

          lockedStockId = stock.id;
        } else {
          const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM "ServiceSlot" WHERE id = ${actionInput.serviceSlotId}::uuid FOR UPDATE
          `;

          if (!lockedRows[0]) {
            return markStale(
              'Service slot is no longer available; please start a new investigation',
            );
          }

          const slot = await tx.serviceSlot.findUnique({
            where: { id: lockedRows[0].id },
          });

          if (
            !slot ||
            !slot.isActive ||
            slot.serviceAreaCode !== proposal.case.order.serviceAreaCode ||
            slot.capacity - slot.bookedCount <= 0
          ) {
            return markStale(
              'Source data changed; selected service slot no longer has capacity',
            );
          }

          lockedSlotId = slot.id;
        }

        const approval = await tx.approval.create({
          data: {
            proposalId: proposal.id,
            decidedByUserId: supervisorId,
            decision: ApprovalDecision.APPROVED,
            reason: reason ?? null,
          },
        });

        const actionType: ActionType =
          proposal.proposalType === ProposalType.SCHEDULE_TECHNICIAN
            ? ActionType.SCHEDULE_TECHNICIAN
            : ActionType.SHIP_REPLACEMENT_COMPONENT;

        const action = await tx.resolutionAction.create({
          data: {
            caseId: proposal.caseId,
            proposalId: proposal.id,
            actionType,
            status: ActionStatus.IN_PROGRESS,
            executedByUserId: supervisorId,
          },
        });

        if (
          actionInput.type === 'SHIP_REPLACEMENT_COMPONENT' &&
          lockedStockId
        ) {
          await tx.inventoryStock.update({
            where: { id: lockedStockId },
            data: { quantityReserved: { increment: actionInput.quantity } },
          });

          await tx.inventoryReservation.create({
            data: {
              inventoryStockId: lockedStockId,
              caseId: proposal.caseId,
              resolutionActionId: action.id,
              quantity: actionInput.quantity,
              status: InventoryReservationStatus.RESERVED,
            },
          });

          await tx.replacementRequest.create({
            data: {
              resolutionActionId: action.id,
              componentId: actionInput.componentId,
              warehouseId: actionInput.sourceWarehouseId,
              quantity: actionInput.quantity,
              status: ReplacementRequestStatus.REQUESTED,
            },
          });
        } else if (actionInput.type === 'SCHEDULE_TECHNICIAN' && lockedSlotId) {
          await tx.serviceSlot.update({
            where: { id: lockedSlotId },
            data: { bookedCount: { increment: 1 } },
          });

          await tx.serviceBooking.create({
            data: {
              serviceSlotId: lockedSlotId,
              caseId: proposal.caseId,
              resolutionActionId: action.id,
              status: ServiceBookingStatus.BOOKED,
            },
          });
        }

        await tx.resolutionProposal.update({
          where: { id: proposal.id },
          data: { status: ProposalStatus.EXECUTED },
        });

        await tx.case.update({
          where: { id: proposal.caseId },
          data: { status: CaseStatus.ACTION_IN_PROGRESS },
        });

        await this.auditLogsService.record(
          {
            actorUserId: supervisorId,
            actorType: ActorType.USER,
            action: 'PROPOSAL_APPROVED',
            entityType: 'ResolutionProposal',
            entityId: proposal.id,
            metadata: {
              caseId: proposal.caseId,
              actionId: action.id,
              approvalId: approval.id,
              reason: reason ?? null,
            },
          },
          tx,
        );

        return {
          kind: 'OK' as const,
          proposalStatus: ProposalStatus.EXECUTED,
          caseStatus: CaseStatus.ACTION_IN_PROGRESS,
          actionId: action.id,
        };
      });

      if (txResult.kind === 'STALE') {
        throw AppException.conflict(ErrorCode.PROPOSAL_STALE, txResult.message);
      }

      return {
        proposalStatus: txResult.proposalStatus,
        caseStatus: txResult.caseStatus,
        actionId: txResult.actionId,
      };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw AppException.conflict(
          ErrorCode.DUPLICATE_APPROVAL,
          'Duplicate approval detected for this proposal',
        );
      }
      throw err;
    }
  }

  async rejectProposal(
    proposalId: string,
    reason: string,
    supervisorId: string,
  ) {
    const rejected = await this.prisma.$transaction(async (tx) => {
      const proposalReference = await tx.resolutionProposal.findUnique({
        where: { id: proposalId },
        select: { caseId: true },
      });
      if (!proposalReference) {
        throw AppException.notFound('Proposal not found');
      }
      await tx.$queryRaw`
        SELECT id FROM "Case" WHERE id = ${proposalReference.caseId}::uuid FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT id FROM "ResolutionProposal" WHERE id = ${proposalId}::uuid FOR UPDATE
      `;

      const proposal = await tx.resolutionProposal.findUnique({
        where: { id: proposalId },
        include: { case: { select: { status: true } } },
      });

      if (!proposal) {
        throw AppException.notFound('Proposal not found');
      }

      if (proposal.case.status !== CaseStatus.AWAITING_APPROVAL) {
        throw AppException.conflict(
          ErrorCode.CASE_INVALID_STATE,
          `Case is not awaiting approval (${proposal.case.status})`,
        );
      }

      const approval = await tx.approval.create({
        data: {
          proposalId: proposal.id,
          decidedByUserId: supervisorId,
          decision: ApprovalDecision.REJECTED,
          reason,
        },
      });

      const updatedProposal = await tx.resolutionProposal.update({
        where: { id: proposal.id },
        data: { status: ProposalStatus.REJECTED },
      });

      await tx.case.updateMany({
        where: { id: proposal.caseId, status: CaseStatus.AWAITING_APPROVAL },
        data: { status: CaseStatus.OPEN },
      });

      await this.auditLogsService.record(
        {
          actorUserId: supervisorId,
          actorType: ActorType.USER,
          action: 'PROPOSAL_REJECTED',
          entityType: 'ResolutionProposal',
          entityId: proposal.id,
          metadata: {
            caseId: proposal.caseId,
            approvalId: approval.id,
            reason,
          },
        },
        tx,
      );

      return updatedProposal;
    });

    const [enriched] = await this.enrichProposals([rejected]);
    return enriched;
  }

  private async enrichProposals(proposals: ResolutionProposal[]) {
    const componentIds = new Set<string>();
    const warehouseIds = new Set<string>();
    const slotIds = new Set<string>();

    for (const p of proposals) {
      const payload = (p.actionPayload ?? {}) as Record<string, unknown>;
      if (p.proposalType === ProposalType.SHIP_REPLACEMENT_COMPONENT) {
        if (isUuid(payload.componentId)) componentIds.add(payload.componentId);
        if (isUuid(payload.sourceWarehouseId)) {
          warehouseIds.add(payload.sourceWarehouseId);
        }
      } else if (
        p.proposalType === ProposalType.SCHEDULE_TECHNICIAN &&
        isUuid(payload.serviceSlotId)
      ) {
        slotIds.add(payload.serviceSlotId);
      }
    }

    const [components, warehouses, stocks, slots] = await Promise.all([
      componentIds.size
        ? this.prisma.component.findMany({
            where: { id: { in: [...componentIds] } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      warehouseIds.size
        ? this.prisma.warehouse.findMany({
            where: { id: { in: [...warehouseIds] } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      componentIds.size && warehouseIds.size
        ? this.prisma.inventoryStock.findMany({
            where: {
              componentId: { in: [...componentIds] },
              warehouseId: { in: [...warehouseIds] },
            },
            select: {
              componentId: true,
              warehouseId: true,
              quantityOnHand: true,
              quantityReserved: true,
            },
          })
        : Promise.resolve([]),
      slotIds.size
        ? this.prisma.serviceSlot.findMany({
            where: { id: { in: [...slotIds] } },
            select: {
              id: true,
              startsAt: true,
              endsAt: true,
              serviceAreaCode: true,
            },
          })
        : Promise.resolve([]),
    ]);

    const componentMap = new Map(components.map((c) => [c.id, c.name]));
    const warehouseMap = new Map(warehouses.map((w) => [w.id, w.name]));
    const stockMap = new Map(
      stocks.map((s) => [
        `${s.warehouseId}:${s.componentId}`,
        s.quantityOnHand - s.quantityReserved,
      ]),
    );
    const slotMap = new Map(slots.map((s) => [s.id, s]));

    return proposals.map((p) => {
      const payload = (p.actionPayload ?? {}) as Record<string, unknown>;
      const action =
        p.proposalType === ProposalType.SHIP_REPLACEMENT_COMPONENT
          ? {
              type: 'SHIP_REPLACEMENT_COMPONENT' as const,
              componentId: String(payload.componentId ?? ''),
              componentName:
                componentMap.get(String(payload.componentId ?? '')) ?? '',
              quantity: Number(payload.quantity ?? 0),
              sourceWarehouseId: String(payload.sourceWarehouseId ?? ''),
              warehouseName:
                warehouseMap.get(String(payload.sourceWarehouseId ?? '')) ?? '',
              quantityAvailable:
                stockMap.get(
                  `${String(payload.sourceWarehouseId ?? '')}:${String(payload.componentId ?? '')}`,
                ) ?? 0,
            }
          : (() => {
              const slot = slotMap.get(String(payload.serviceSlotId ?? ''));
              return {
                type: 'SCHEDULE_TECHNICIAN' as const,
                serviceSlotId: String(payload.serviceSlotId ?? ''),
                startsAt: slot ? slot.startsAt.toISOString() : '',
                endsAt: slot ? slot.endsAt.toISOString() : '',
                serviceAreaCode: slot?.serviceAreaCode ?? '',
              };
            })();

      return {
        id: p.id,
        caseId: p.caseId,
        agentRunId: p.agentRunId,
        proposalType: p.proposalType,
        status: p.status,
        summary: p.summary,
        rationale: p.rationale,
        supportingFacts: Array.isArray(p.supportingFacts)
          ? (p.supportingFacts as Record<string, unknown>[])
          : [],
        action,
        customerMessageDraft: p.customerMessageDraft ?? null,
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      };
    });
  }
}
