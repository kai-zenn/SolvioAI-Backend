import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';

export interface SearchInventoryParams {
  caseId: string;
  componentId: string;
  quantity: number;
  preferredWarehouseId?: string | null;
  includeAlternatives: boolean;
}

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async searchStock(params: SearchInventoryParams) {
    const [caseRecord, component] = await Promise.all([
      this.prisma.case.findUnique({
        where: { id: params.caseId },
        include: {
          order: {
            select: { serviceAreaCode: true },
          },
        },
      }),
      this.prisma.component.findUnique({
        where: { id: params.componentId },
        select: { id: true, isActive: true },
      }),
    ]);

    if (!caseRecord) {
      throw AppException.notFound('Case not found');
    }

    if (!component || !component.isActive) {
      throw AppException.notFound('Component not found');
    }

    const warehouses = await this.prisma.warehouse.findMany({
      where: {
        isActive: true,
        ...(!params.includeAlternatives
          ? params.preferredWarehouseId
            ? { id: params.preferredWarehouseId }
            : { serviceAreaCode: caseRecord.order.serviceAreaCode }
          : {}),
      },
      include: {
        inventoryStocks: {
          where: { componentId: params.componentId },
          take: 1,
        },
      },
      orderBy: [{ priority: 'asc' }, { code: 'asc' }],
    });

    const candidates = warehouses
      .map((wh) => {
        const stock = wh.inventoryStocks[0];
        const quantityAvailable = stock
          ? Math.max(0, stock.quantityOnHand - stock.quantityReserved)
          : 0;

        return {
          warehouseId: wh.id,
          warehouseCode: wh.code,
          warehouseName: wh.name,
          serviceAreaCode: wh.serviceAreaCode,
          quantityAvailable,
          canFulfill: quantityAvailable >= params.quantity,
          priority: wh.priority,
        };
      })
      .sort((a, b) => {
        if (params.preferredWarehouseId) {
          if (a.warehouseId === params.preferredWarehouseId) return -1;
          if (b.warehouseId === params.preferredWarehouseId) return 1;
        }
        if (a.priority !== b.priority) {
          return a.priority - b.priority;
        }
        return b.quantityAvailable - a.quantityAvailable;
      });

    return {
      componentId: params.componentId,
      requestedQuantity: params.quantity,
      candidates,
    };
  }
}
