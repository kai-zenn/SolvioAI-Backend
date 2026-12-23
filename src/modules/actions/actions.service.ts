import { Injectable } from '@nestjs/common';
import {
  ActionStatus,
  ActorType,
  CaseStatus,
  InventoryReservationStatus,
  ProposalStatus,
  ReplacementRequestStatus,
  ServiceBookingStatus,
} from '@prisma/client';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';

function formatActionDetail(a: {
  id: string;
  caseId: string;
  proposalId: string;
  actionType: string;
  status: ActionStatus;
  executedAt: Date;
  completedAt: Date | null;
  replacementRequest: {
    id: string;
    status: ReplacementRequestStatus;
    componentId: string;
    warehouseId: string;
    quantity: number;
  } | null;
  serviceBooking: {
    id: string;
    status: ServiceBookingStatus;
    serviceSlotId: string;
    serviceSlot: { startsAt: Date; endsAt: Date };
  } | null;
}) {
  return {
    id: a.id,
    caseId: a.caseId,
    proposalId: a.proposalId,
    actionType: a.actionType,
    status: a.status,
    executedAt: a.executedAt.toISOString(),
    completedAt: a.completedAt ? a.completedAt.toISOString() : null,
    replacementRequest: a.replacementRequest
      ? {
          id: a.replacementRequest.id,
          status: a.replacementRequest.status,
          componentId: a.replacementRequest.componentId,
          warehouseId: a.replacementRequest.warehouseId,
          quantity: a.replacementRequest.quantity,
        }
      : null,
    serviceBooking: a.serviceBooking
      ? {
          id: a.serviceBooking.id,
          status: a.serviceBooking.status,
          serviceSlotId: a.serviceBooking.serviceSlotId,
          startsAt: a.serviceBooking.serviceSlot.startsAt.toISOString(),
          endsAt: a.serviceBooking.serviceSlot.endsAt.toISOString(),
        }
      : null,
  };
}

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

    const actions = await this.prisma.resolutionAction.findMany({
      where: { caseId },
      include: {
        replacementRequest: true,
        serviceBooking: {
          include: {
            serviceSlot: {
              select: { startsAt: true, endsAt: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return actions.map((a) => formatActionDetail(a));
  }

  async markCompleted(actionId: string, supervisorId: string) {
    const completedAction = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "ResolutionAction" WHERE id = ${actionId}::uuid FOR UPDATE
      `;

      const action = await tx.resolutionAction.findUnique({
        where: { id: actionId },
        include: {
          reservations: true,
          replacementRequest: true,
          serviceBooking: {
            include: {
              serviceSlot: { select: { startsAt: true, endsAt: true } },
            },
          },
        },
      });

      if (!action) {
        throw AppException.notFound('Action not found');
      }

      if (action.status !== ActionStatus.IN_PROGRESS) {
        throw AppException.conflict(
          ErrorCode.ACTION_INVALID_STATE,
          `Action must be IN_PROGRESS to be marked completed (${action.status})`,
        );
      }

      for (const reservation of action.reservations) {
        if (reservation.status !== InventoryReservationStatus.RESERVED) {
          continue;
        }

        await tx.$queryRaw`
          SELECT id FROM "InventoryStock" WHERE id = ${reservation.inventoryStockId}::uuid FOR UPDATE
        `;

        const stock = await tx.inventoryStock.findUnique({
          where: { id: reservation.inventoryStockId },
        });

        if (
          !stock ||
          stock.quantityOnHand < reservation.quantity ||
          stock.quantityReserved < reservation.quantity
        ) {
          throw AppException.conflict(
            ErrorCode.CONFLICT,
            'Inventory stock balance cannot satisfy reservation consumption',
          );
        }

        await tx.inventoryStock.update({
          where: { id: stock.id },
          data: {
            quantityOnHand: { decrement: reservation.quantity },
            quantityReserved: { decrement: reservation.quantity },
          },
        });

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
        include: {
          replacementRequest: true,
          serviceBooking: {
            include: {
              serviceSlot: { select: { startsAt: true, endsAt: true } },
            },
          },
        },
      });

      await tx.resolutionProposal.update({
        where: { id: action.proposalId },
        data: { status: ProposalStatus.EXECUTED },
      });

      const remainingActive = await tx.resolutionAction.count({
        where: {
          caseId: action.caseId,
          status: { in: [ActionStatus.CREATED, ActionStatus.IN_PROGRESS] },
        },
      });

      if (remainingActive === 0) {
        await tx.case.updateMany({
          where: { id: action.caseId, status: CaseStatus.ACTION_IN_PROGRESS },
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
          metadata: { caseId: action.caseId, remainingActive },
        },
        tx,
      );

      return updatedAction;
    });

    return formatActionDetail(completedAction);
  }
}
