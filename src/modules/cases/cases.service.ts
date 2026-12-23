import { Injectable } from '@nestjs/common';
import { ActorType, CaseStatus, Prisma, ProposalStatus } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { CreateCaseDto } from './dto/create-case.dto.js';
import { ListCasesDto } from './dto/list-cases.dto.js';

const CASE_DETAIL_INCLUDE = {
  component: true,
  order: {
    include: {
      customer: {
        select: { fullName: true },
      },
      items: {
        select: { id: true },
      },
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
              component: { sku: 'asc' as const },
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
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.CaseInclude;

type CaseWithDetailRelations = Prisma.CaseGetPayload<{
  include: typeof CASE_DETAIL_INCLUDE;
}>;

@Injectable()
export class CasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  private generateCaseNumber(): string {
    const now = new Date();
    const yyyy = now.getUTCFullYear();
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(now.getUTCDate()).padStart(2, '0');
    const suffix = randomBytes(3).toString('hex').toUpperCase();
    return `CASE-${yyyy}${mm}${dd}-${suffix}`;
  }

  formatCaseDetail(caseRecord: CaseWithDetailRelations) {
    return {
      id: caseRecord.id,
      caseNumber: caseRecord.caseNumber,
      caseType: caseRecord.caseType,
      status: caseRecord.status,
      description: caseRecord.description,
      componentId: caseRecord.componentId ?? null,
      componentName: caseRecord.component ? caseRecord.component.name : null,
      affectedQuantity: caseRecord.affectedQuantity,
      evidenceRequestNote: caseRecord.evidenceRequestNote ?? null,
      requestedEvidenceType: caseRecord.requestedEvidenceType ?? null,
      order: {
        id: caseRecord.order.id,
        orderNumber: caseRecord.order.orderNumber,
        purchasedAt: caseRecord.order.purchasedAt.toISOString(),
        deliveredAt: caseRecord.order.deliveredAt
          ? caseRecord.order.deliveredAt.toISOString()
          : null,
        customerName: caseRecord.order.customer.fullName,
        itemCount: caseRecord.order.items.length,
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
      evidences: caseRecord.evidences.map((ev) => ({
        id: ev.id,
        caseId: ev.caseId,
        evidenceType: ev.evidenceType,
        originalFileName: ev.originalFileName,
        mimeType: ev.mimeType,
        fileSizeBytes: ev.fileSizeBytes,
        uploadedAt: ev.createdAt.toISOString(),
      })),
      createdAt: caseRecord.createdAt.toISOString(),
      updatedAt: caseRecord.updatedAt.toISOString(),
    };
  }

  async createCase(dto: CreateCaseDto, actorUserId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: dto.orderId },
      select: { id: true, orderNumber: true },
    });
    if (!order) {
      throw AppException.notFound('Order not found');
    }

    const orderItem = await this.prisma.orderItem.findUnique({
      where: { id: dto.orderItemId },
      include: {
        product: {
          include: {
            productComponents: {
              include: { component: true },
            },
          },
        },
      },
    });
    if (!orderItem || orderItem.orderId !== order.id) {
      throw AppException.notFound(
        'Order item not found for the specified order',
      );
    }

    if (dto.componentId) {
      const bomEntry = orderItem.product.productComponents.find(
        (pc) => pc.componentId === dto.componentId,
      );
      if (!bomEntry || !bomEntry.component.isActive) {
        throw AppException.businessRule(
          ErrorCode.INVALID_COMPONENT,
          'Component is not part of the ordered product bill of materials',
        );
      }

      const maxAllowedQty = orderItem.quantity * bomEntry.quantityPerProduct;
      if (dto.affectedQuantity > maxAllowedQty) {
        throw AppException.businessRule(
          ErrorCode.INVALID_COMPONENT,
          `Affected quantity (${dto.affectedQuantity}) exceeds ordered BOM quantity (${maxAllowedQty})`,
        );
      }
    } else if (dto.affectedQuantity > orderItem.quantity) {
      throw AppException.businessRule(
        ErrorCode.INVALID_COMPONENT,
        `Affected quantity (${dto.affectedQuantity}) exceeds ordered product quantity (${orderItem.quantity})`,
      );
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const newCase = await tx.case.create({
        data: {
          caseNumber: this.generateCaseNumber(),
          orderId: dto.orderId,
          orderItemId: dto.orderItemId,
          componentId: dto.componentId ?? null,
          createdByUserId: actorUserId,
          caseType: dto.caseType,
          affectedQuantity: dto.affectedQuantity,
          description: dto.description,
          status: CaseStatus.OPEN,
        },
        include: CASE_DETAIL_INCLUDE,
      });

      await this.auditLogsService.record(
        {
          actorUserId,
          actorType: ActorType.USER,
          action: 'CASE_CREATED',
          entityType: 'Case',
          entityId: newCase.id,
          metadata: {
            caseNumber: newCase.caseNumber,
            caseType: newCase.caseType,
            orderId: newCase.orderId,
            orderItemId: newCase.orderItemId,
            componentId: newCase.componentId,
            affectedQuantity: newCase.affectedQuantity,
          },
        },
        tx,
      );

      return newCase;
    });

    return this.formatCaseDetail(created);
  }

  async listCases(queryDto: ListCasesDto) {
    const { status, caseType, q, page, limit } = queryDto;
    const skip = (page - 1) * limit;

    const where: Prisma.CaseWhereInput = {
      ...(status ? { status } : {}),
      ...(caseType ? { caseType } : {}),
      ...(q
        ? {
            OR: [
              { caseNumber: { contains: q, mode: 'insensitive' } },
              { order: { orderNumber: { contains: q, mode: 'insensitive' } } },
              {
                orderItem: {
                  product: { name: { contains: q, mode: 'insensitive' } },
                },
              },
              { component: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [total, cases] = await this.prisma.$transaction([
      this.prisma.case.count({ where }),
      this.prisma.case.findMany({
        where,
        include: {
          order: { select: { orderNumber: true } },
          orderItem: {
            include: {
              product: { select: { name: true } },
            },
          },
          component: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    return {
      items: cases.map((c) => ({
        id: c.id,
        caseNumber: c.caseNumber,
        caseType: c.caseType,
        status: c.status,
        orderNumber: c.order.orderNumber,
        productName: c.orderItem.product.name,
        componentName: c.component ? c.component.name : null,
        createdAt: c.createdAt.toISOString(),
      })),
      page,
      limit,
      total,
      hasNext: page * limit < total,
    };
  }

  async getCaseById(caseId: string) {
    const caseRecord = await this.prisma.case.findUnique({
      where: { id: caseId },
      include: CASE_DETAIL_INCLUDE,
    });

    if (!caseRecord) {
      throw AppException.notFound('Case not found');
    }

    return this.formatCaseDetail(caseRecord);
  }

  async closeCase(caseId: string, actorUserId: string) {

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "Case" WHERE id = ${caseId}::uuid FOR UPDATE
      `;

      const existing = await tx.case.findUnique({
        where: { id: caseId },
        select: { id: true, status: true },
      });

      if (!existing) {
        throw AppException.notFound('Case not found');
      }

      if (
        existing.status === CaseStatus.CLOSED ||
        existing.status === CaseStatus.INVESTIGATING ||
        existing.status === CaseStatus.ACTION_IN_PROGRESS
      ) {
        throw AppException.conflict(
          ErrorCode.CASE_INVALID_STATE,
          `Case cannot be closed from status ${existing.status}`,
        );
      }

      await tx.resolutionProposal.updateMany({
        where: {
          caseId,
          status: ProposalStatus.PENDING_APPROVAL,
        },
        data: {
          status: ProposalStatus.STALE,
        },
      });

      const closedCase = await tx.case.update({
        where: { id: caseId },
        data: {
          status: CaseStatus.CLOSED,
          closedAt: new Date(),
        },
        include: CASE_DETAIL_INCLUDE,
      });

      await this.auditLogsService.record(
        {
          actorUserId,
          actorType: ActorType.USER,
          action: 'CASE_CLOSED',
          entityType: 'Case',
          entityId: closedCase.id,
          metadata: {
            previousStatus: existing.status,
            newStatus: CaseStatus.CLOSED,
          },
        },
        tx,
      );

      return closedCase;
    });

    return this.formatCaseDetail(updated);
  }
}
