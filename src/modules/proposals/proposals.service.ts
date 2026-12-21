import { Injectable } from '@nestjs/common';
import {
  ActionStatus,
  ActionType,
  ActorType,
  ApprovalDecision,
  CaseStatus,
  InventoryReservationStatus,
  Prisma,
  ProposalStatus,
  ProposalType,
  ReplacementRequestStatus,
  ServiceBookingStatus,
} from '@prisma/client';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { CreateProposalDto } from './dto/create-proposal.dto.js';

interface ShipReplacementPayload {
  componentId: string;
  warehouseId: string;
  quantity: number;
}

interface ScheduleTechnicianPayload {
  serviceSlotId: string;
}

@Injectable()
export class ProposalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  async createProposal(runId: string, dto: CreateProposalDto) {
    const existingForRun = await this.prisma.resolutionProposal.findUnique({
      where: { agentRunId: runId },
    });
    if (existingForRun) {
      return { ...existingForRun, duplicate: true };
    }

    const run = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      select: { id: true, caseId: true },
    });
    if (!run) {
      throw AppException.notFound('Agent run not found');
    }

    if (dto.proposalType === ProposalType.SHIP_REPLACEMENT_COMPONENT) {
      const payload = dto.actionPayload as Partial<ShipReplacementPayload>;
      if (
        !payload.componentId ||
        !payload.warehouseId ||
        !payload.quantity ||
        payload.quantity < 1
      ) {
        throw AppException.validation(
          'actionPayload must include componentId, warehouseId, and positive quantity for SHIP_REPLACEMENT_COMPONENT',
        );
      }
    } else if (dto.proposalType === ProposalType.SCHEDULE_TECHNICIAN) {
      const payload = dto.actionPayload as Partial<ScheduleTechnicianPayload>;
      if (!payload.serviceSlotId) {
        throw AppException.validation(
          'actionPayload must include serviceSlotId for SCHEDULE_TECHNICIAN',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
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
          supportingFacts: dto.supportingFacts as Prisma.InputJsonValue,
          evidenceIds: dto.evidenceIds ?? [],
          actionPayload: dto.actionPayload as Prisma.InputJsonValue,
          customerMessageDraft: dto.customerMessageDraft ?? null,
        },
      });

      await tx.case.update({
        where: { id: run.caseId },
        data: { status: CaseStatus.AWAITING_APPROVAL },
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

      return { ...proposal, duplicate: false };
    });
  }

  async listByCase(caseId: string) {
    const caseExists = await this.prisma.case.findUnique({
      where: { id: caseId },
      select: { id: true },
    });
    if (!caseExists) {
      throw AppException.notFound('Case not found');
    }

    return this.prisma.resolutionProposal.findMany({
      where: { caseId },
      include: {
        approval: {
          include: {
            decidedByUser: {
              select: { id: true, fullName: true, email: true, role: true },
            },
          },
        },
        action: {
          include: {
            replacementRequest: true,
            serviceBooking: {
              include: { serviceSlot: true },
            },
            reservations: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async approveProposal(proposalId: string, supervisorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const proposal = await tx.resolutionProposal.findUnique({
        where: { id: proposalId },
      });

      if (!proposal) {
        throw AppException.notFound('Proposal not found');
      }

      if (proposal.status === ProposalStatus.STALE) {
        throw AppException.conflict(
          ErrorCode.PROPOSAL_STALE,
          'Proposal is stale and cannot be approved',
        );
      }

      if (proposal.status !== ProposalStatus.PENDING_APPROVAL) {
        throw AppException.conflict(
          ErrorCode.PROPOSAL_ALREADY_DECIDED,
          `Proposal cannot be approved from status ${proposal.status}`,
        );
      }

      const actionType: ActionType =
        proposal.proposalType === ProposalType.SCHEDULE_TECHNICIAN
          ? ActionType.SCHEDULE_TECHNICIAN
          : ActionType.SHIP_REPLACEMENT_COMPONENT;

      const action = await tx.resolutionAction.create({
        data: {
          caseId: proposal.caseId,
          proposalId: proposal.id,
          actionType,
          status: ActionStatus.CREATED,
          executedByUserId: supervisorId,
        },
      });

      if (proposal.proposalType === ProposalType.SHIP_REPLACEMENT_COMPONENT) {
        const payload =
          proposal.actionPayload as unknown as Partial<ShipReplacementPayload>;
        if (!payload.componentId || !payload.warehouseId || !payload.quantity) {
          throw AppException.validation(
            'Proposal actionPayload is missing stock fields',
          );
        }

        const lockedStocks = await tx.$queryRaw<
          Array<{
            id: string;
            quantityOnHand: number;
            quantityReserved: number;
          }>
        >(Prisma.sql`
          SELECT id, "quantityOnHand", "quantityReserved"
          FROM "InventoryStock"
          WHERE "warehouseId" = ${payload.warehouseId}::uuid
            AND "componentId" = ${payload.componentId}::uuid
          FOR UPDATE
        `);

        const stock = lockedStocks[0];
        const available = stock
          ? stock.quantityOnHand - stock.quantityReserved
          : 0;

        if (!stock || available < payload.quantity) {
          throw AppException.conflict(
            ErrorCode.INSUFFICIENT_STOCK,
            'Insufficient available stock at selected warehouse',
          );
        }

        await tx.inventoryStock.update({
          where: { id: stock.id },
          data: {
            quantityReserved: { increment: payload.quantity },
          },
        });

        await tx.inventoryReservation.create({
          data: {
            inventoryStockId: stock.id,
            caseId: proposal.caseId,
            resolutionActionId: action.id,
            quantity: payload.quantity,
            status: InventoryReservationStatus.RESERVED,
          },
        });

        await tx.replacementRequest.create({
          data: {
            resolutionActionId: action.id,
            componentId: payload.componentId,
            warehouseId: payload.warehouseId,
            quantity: payload.quantity,
            status: ReplacementRequestStatus.REQUESTED,
          },
        });
      } else if (proposal.proposalType === ProposalType.SCHEDULE_TECHNICIAN) {
        const payload =
          proposal.actionPayload as unknown as Partial<ScheduleTechnicianPayload>;
        if (!payload.serviceSlotId) {
          throw AppException.validation(
            'Proposal actionPayload is missing serviceSlotId',
          );
        }

        const lockedSlots = await tx.$queryRaw<
          Array<{
            id: string;
            capacity: number;
            bookedCount: number;
            isActive: boolean;
          }>
        >(Prisma.sql`
          SELECT id, capacity, "bookedCount", "isActive"
          FROM "ServiceSlot"
          WHERE id = ${payload.serviceSlotId}::uuid
          FOR UPDATE
        `);

        const slot = lockedSlots[0];
        if (!slot || !slot.isActive || slot.bookedCount >= slot.capacity) {
          throw AppException.conflict(
            ErrorCode.SLOT_UNAVAILABLE,
            'Selected service slot is no longer available',
          );
        }

        await tx.serviceSlot.update({
          where: { id: slot.id },
          data: {
            bookedCount: { increment: 1 },
          },
        });

        await tx.serviceBooking.create({
          data: {
            serviceSlotId: slot.id,
            caseId: proposal.caseId,
            resolutionActionId: action.id,
            status: ServiceBookingStatus.BOOKED,
          },
        });
      }

      const approval = await tx.approval.create({
        data: {
          proposalId: proposal.id,
          decidedByUserId: supervisorId,
          decision: ApprovalDecision.APPROVED,
        },
      });

      const approvedProposal = await tx.resolutionProposal.update({
        where: { id: proposal.id },
        data: { status: ProposalStatus.APPROVED },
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
          },
        },
        tx,
      );

      return { proposal: approvedProposal, approval, action };
    });
  }

  async rejectProposal(
    proposalId: string,
    reason: string,
    supervisorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const proposal = await tx.resolutionProposal.findUnique({
        where: { id: proposalId },
      });

      if (!proposal) {
        throw AppException.notFound('Proposal not found');
      }

      if (proposal.status !== ProposalStatus.PENDING_APPROVAL) {
        throw AppException.conflict(
          ErrorCode.PROPOSAL_ALREADY_DECIDED,
          `Proposal cannot be rejected from status ${proposal.status}`,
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

      const rejected = await tx.resolutionProposal.update({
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

      return { proposal: rejected, approval };
    });
  }
}
