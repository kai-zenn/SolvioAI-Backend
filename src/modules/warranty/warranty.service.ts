import { Injectable } from '@nestjs/common';
import { CaseType, WarrantyResult } from '@prisma/client';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class WarrantyService {
  constructor(private readonly prisma: PrismaService) {}

  async evaluateForCase(caseId: string) {
    const caseRecord = await this.prisma.case.findUnique({
      where: { id: caseId },
      include: {
        order: {
          select: {
            id: true,
            orderNumber: true,
            purchasedAt: true,
            deliveredAt: true,
          },
        },
        orderItem: {
          include: {
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                category: true,
              },
            },
          },
        },
      },
    });

    if (!caseRecord) {
      throw AppException.notFound('Case not found');
    }

    const deliveredAt = caseRecord.order.deliveredAt;
    if (!deliveredAt) {
      return {
        result: WarrantyResult.REVIEW_REQUIRED,
        policyId: null,
        reasonCode: 'DELIVERY_DATE_MISSING',
        reason:
          'Order delivery date is not recorded; manual warranty review is required.',
        warrantyEndsAt: null,
      };
    }

    const productCategory = caseRecord.orderItem.product.category;
    const policy = await this.prisma.warrantyPolicy.findFirst({
      where: {
        productCategory,
        isActive: true,
        effectiveFrom: { lte: deliveredAt },
        OR: [
          { effectiveUntil: null },
          { effectiveUntil: { gte: deliveredAt } },
        ],
      },
      orderBy: { effectiveFrom: 'desc' },
    });

    if (!policy) {
      return {
        result: WarrantyResult.REVIEW_REQUIRED,
        policyId: null,
        reasonCode: 'POLICY_NOT_FOUND',
        reason: `No active warranty policy found for product category ${productCategory}.`,
        warrantyEndsAt: null,
      };
    }

    const warrantyEndsAt = new Date(
      deliveredAt.getTime() + policy.warrantyDays * MS_PER_DAY,
    );

    const isCoveredByPolicy =
      caseRecord.caseType === CaseType.MISSING_COMPONENT
        ? policy.coversMissingComponent
        : policy.coversDamagedComponent;

    if (!isCoveredByPolicy) {
      return {
        result: WarrantyResult.INELIGIBLE,
        policyId: policy.id,
        reasonCode: 'CASE_TYPE_NOT_COVERED',
        reason: `Warranty policy for ${productCategory} does not cover ${caseRecord.caseType}.`,
        warrantyEndsAt: warrantyEndsAt.toISOString(),
      };
    }

    if (caseRecord.createdAt > warrantyEndsAt) {
      return {
        result: WarrantyResult.INELIGIBLE,
        policyId: policy.id,
        reasonCode: 'WARRANTY_EXPIRED',
        reason: `Warranty period of ${policy.warrantyDays} days expired on ${warrantyEndsAt.toISOString()}.`,
        warrantyEndsAt: warrantyEndsAt.toISOString(),
      };
    }

    return {
      result: WarrantyResult.ELIGIBLE,
      policyId: policy.id,
      reasonCode: 'WITHIN_WARRANTY_PERIOD',
      reason: `Case is covered under active ${policy.warrantyDays}-day warranty policy for ${productCategory}.`,
      warrantyEndsAt: warrantyEndsAt.toISOString(),
    };
  }
}
