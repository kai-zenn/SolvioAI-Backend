import { Injectable } from '@nestjs/common';
import {
  ActionStatus,
  ActorType,
  CaseStatus,
  InventoryReservationStatus,
  Prisma,
  ProposalStatus,
  ReplacementRequestStatus,
  ServiceBookingStatus,
} from '@prisma/client';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';

@Injectable()
export class ActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  async listByCase(caseId: string) {
    const caseExists = await this.prisma.case.findUnique({
      where: { id: caseId },
      select: { id: true },
    });
    if (!caseExists) {
      throw AppException.notFound('Case not found');
    }

    return this.prisma.resolutionAction.findMany({
      where: { caseId },
      include: {
        replacementRequest: {
          include: {
            component: { select: { id: true, sku: true, name: true } },
            warehouse: { select: { id: true, code: true, name: true } },
          },
        },
        serviceBooking: {
          include: {
            serviceSlot: {
              select: {
                id: true,
                serviceAreaCode: true,
                startsAt: true,
                endsAt: true,
              },
            },
          },
        },
        reservations: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async markCompleted(actionId: string, supervisorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const action = await tx.resolutionAction.findUnique({
        where: { id: actionId },
        include: {
          reservations: true,
          replacementRequest: true,
          serviceBooking: true,
        },
      });

      if (!action) {
        throw AppException.notFound('Action not found');
      }

      if (action.status === ActionStatus.COMPLETED) {
        throw AppException.conflict(
          ErrorCode.ACTION_INVALID_STATE,
          'Action is already completed',
        );
      }

      for (const reservation of action.reservations) {
        if (reservation.status !== InventoryReservationStatus.RESERVED) {
          continue;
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
          WHERE id = ${reservation.inventoryStockId}::uuid
          FOR UPDATE
        `);

        const stock = lockedStocks[0];
        if (stock) {
          await tx.inventoryStock.update({
            where: { id: stock.id },
            data: {
              quantityOnHand: Math.max(
                0,
                stock.quantityOnHand - reservation.quantity,
              ),
              quantityReserved: Math.max(
                0,
                stock.quantityReserved - reservation.quantity,
              ),
            },
          });
        }

        await tx.inventoryReservation.update({
          where: { id: reservation.id },
          data: { status: InventoryReservationStatus.CONSUMED },
        });
      }

      if (action.replacementRequest) {
        await tx.replacementRequest.update({
          where: { id: action.replacementRequest.id },
          data: { status: ReplacementRequestStatus.DELIVERED },
        });
      }

      if (action.serviceBooking) {
        await tx.serviceBooking.update({
          where: { id: action.serviceBooking.id },
          data: { status: ServiceBookingStatus.COMPLETED },
        });
      }

      const updatedAction = await tx.resolutionAction.update({
        where: { id: action.id },
        data: {
          status: ActionStatus.COMPLETED,
          completedAt: new Date(),
        },
      });

      await tx.resolutionProposal.update({
        where: { id: action.proposalId },
        data: { status: ProposalStatus.EXECUTED },
      });

      const remainingPending = await tx.resolutionAction.count({
        where: {
          caseId: action.caseId,
          status: { not: ActionStatus.COMPLETED },
        },
      });

      if (remainingPending === 0) {
        await tx.case.update({
          where: { id: action.caseId },
          data: { status: CaseStatus.RESOLVED },
        });
      }

      await this.auditLogsService.record(
        {
          actorUserId: supervisorId,
          actorType: ActorType.USER,
          action: 'ACTION_COMPLETED',
          entityType: 'ResolutionAction',
          entityId: action.id,
          metadata: { caseId: action.caseId, remainingPending },
        },
        tx,
      );

      return updatedAction;
    });
  }
}
