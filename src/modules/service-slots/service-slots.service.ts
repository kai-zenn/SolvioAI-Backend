import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';

export interface SearchServiceSlotsParams {
  caseId: string;
  serviceAreaCode: string;
  fromDate: string;
  toDate: string;
  skillCode?: string | null;
}

@Injectable()
export class ServiceSlotsService {
  constructor(private readonly prisma: PrismaService) {}

  async searchSlots(params: SearchServiceSlotsParams) {
    const from = new Date(params.fromDate);
    const to = new Date(params.toDate);

    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from > to
    ) {
      throw AppException.validation(
        'fromDate must be earlier than or equal to toDate',
      );
    }

    const caseExists = await this.prisma.case.findUnique({
      where: { id: params.caseId },
      select: { id: true },
    });

    if (!caseExists) {
      throw AppException.notFound('Case not found');
    }

    const rawSlots = await this.prisma.serviceSlot.findMany({
      where: {
        isActive: true,
        serviceAreaCode: params.serviceAreaCode,
        startsAt: {
          gte: from,
          lte: to,
        },
        ...(params.skillCode ? { skillCode: params.skillCode } : {}),
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });

    const slots = rawSlots
      .map((slot) => ({
        serviceSlotId: slot.id,
        serviceAreaCode: slot.serviceAreaCode,
        startsAt: slot.startsAt.toISOString(),
        endsAt: slot.endsAt.toISOString(),
        availableCapacity: Math.max(0, slot.capacity - slot.bookedCount),
      }))
      .filter((slot) => slot.availableCapacity > 0);

    return { slots };
  }
}
