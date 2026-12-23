import { Injectable } from '@nestjs/common';
import { ActorType, AgentRunStatus, CaseStatus } from '@prisma/client';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { EvidenceRequestCreateDto } from './dto/evidence-request-create.dto.js';

@Injectable()
export class InternalAgentToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  async getCaseContext(caseId: string) {
    const caseRecord = await this.prisma.case.findUnique({
      where: { id: caseId },
      include: {
        order: {
          select: {
            id: true,
            orderNumber: true,
            purchasedAt: true,
            deliveredAt: true,
            serviceAreaCode: true,
          },
        },
        orderItem: {
          include: {
            product: {
              include: {
                productComponents: {
                  where: {
                    component: { isActive: true },
                  },
                  orderBy: {
                    component: { sku: 'asc' },
                  },
                  include: {
                    component: true,
                  },
                },
              },
            },
          },
        },
        evidences: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            evidenceType: true,
            mimeType: true,
            fileSizeBytes: true,
            createdAt: true,
          },
        },
      },
    });

    if (!caseRecord) {
      throw AppException.notFound('Case not found');
    }

    return {
      case: {
        id: caseRecord.id,
        caseNumber: caseRecord.caseNumber,
        caseType: caseRecord.caseType,
        description: caseRecord.description,
        status: caseRecord.status,
        componentId: caseRecord.componentId ?? null,
        affectedQuantity: caseRecord.affectedQuantity,
        requestedEvidenceType: caseRecord.requestedEvidenceType ?? null,
        evidenceRequestNote: caseRecord.evidenceRequestNote ?? null,
      },
      order: {
        id: caseRecord.order.id,
        orderNumber: caseRecord.order.orderNumber,
        purchasedAt: caseRecord.order.purchasedAt.toISOString(),
        deliveredAt: caseRecord.order.deliveredAt
          ? caseRecord.order.deliveredAt.toISOString()
          : null,
        serviceAreaCode: caseRecord.order.serviceAreaCode,
      },
      orderItem: {
        id: caseRecord.orderItem.id,
        quantity: caseRecord.orderItem.quantity,
        product: {
          id: caseRecord.orderItem.product.id,
          sku: caseRecord.orderItem.product.sku,
          name: caseRecord.orderItem.product.name,
          category: caseRecord.orderItem.product.category,
        },
        components: caseRecord.orderItem.product.productComponents.map(
          (pc) => ({
            id: pc.component.id,
            sku: pc.component.sku,
            name: pc.component.name,
            quantityPerProduct: pc.quantityPerProduct,
            requiresTechnician: pc.component.requiresTechnician,
          }),
        ),
      },
      evidence: caseRecord.evidences.map((ev) => ({
        id: ev.id,
        evidenceType: ev.evidenceType,
        mimeType: ev.mimeType,
        fileSizeBytes: ev.fileSizeBytes,
        uploadedAt: ev.createdAt.toISOString(),
      })),
    };
  }

  async requestAdditionalEvidence(
    caseId: string,
    dto: EvidenceRequestCreateDto,
  ) {

    const now = new Date();

    const updatedCase = await this.prisma.$transaction(async (tx) => {
            // Match updateStatus() lock order: AgentRun first, then Case.
      await tx.$queryRaw`
        SELECT id
        FROM "AgentRun"
        WHERE "caseId" = ${caseId}::uuid
        ORDER BY id
        FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT id FROM "Case" WHERE id = ${caseId}::uuid FOR UPDATE
      `;

      const existingCase = await tx.case.findUnique({
        where: { id: caseId },
        select: { id: true, status: true },
      });

      if (!existingCase) {
        throw AppException.notFound('Case not found');
      }

      if (existingCase.status !== CaseStatus.INVESTIGATING) {
        throw AppException.conflict(
          ErrorCode.CASE_INVALID_STATE,
          `Additional evidence cannot be requested from case status ${existingCase.status}`,
        );
      }

      const updated = await tx.case.update({
        where: { id: caseId },
        data: {
          status: CaseStatus.WAITING_FOR_EVIDENCE,
          requestedEvidenceType: dto.requestType,
          evidenceRequestNote: dto.messageForCustomerService,
        },
      });

      await tx.agentRun.updateMany({
        where: {
          caseId,
          status: { in: [AgentRunStatus.QUEUED, AgentRunStatus.RUNNING] },
        },
        data: {
          status: AgentRunStatus.NEEDS_INPUT,
          finishedAt: now,
          lastActivityAt: now,
        },
      });

      await this.auditLogsService.record(
        {
          actorType: ActorType.AI_AGENT,
          action: 'EVIDENCE_REQUESTED',
          entityType: 'Case',
          entityId: caseId,
          metadata: {
            previousStatus: existingCase.status,
            newStatus: CaseStatus.WAITING_FOR_EVIDENCE,
            requestedEvidenceType: dto.requestType,
            messageForCustomerService: dto.messageForCustomerService,
          },
        },
        tx,
      );

      return updated;
    });

    return {
      recorded: true,
      caseStatus: updatedCase.status,
      requestedEvidenceType: dto.requestType,
    };
  }
}
