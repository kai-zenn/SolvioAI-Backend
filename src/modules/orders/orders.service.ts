import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class OrdersService {
  constructor(private readonly prisma: PrismaService) {}

  async searchOrders(query: string) {
    const orders = await this.prisma.order.findMany({
      where: {
        OR: [
          { orderNumber: { contains: query, mode: 'insensitive' } },
          { customer: { fullName: { contains: query, mode: 'insensitive' } } },
        ],
      },
      include: {
        customer: {
          select: { fullName: true },
        },
        items: {
          select: { id: true },
        },
      },
      orderBy: { purchasedAt: 'desc' },
      take: 50,
    });

    return orders.map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      purchasedAt: order.purchasedAt.toISOString(),
      deliveredAt: order.deliveredAt ? order.deliveredAt.toISOString() : null,
      customerName: order.customer.fullName,
      itemCount: order.items.length,
    }));
  }

  async getOrderById(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: {
          select: { fullName: true },
        },
        items: {
          orderBy: { createdAt: 'asc' },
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
      },
    });

    if (!order) {
      throw AppException.notFound('Order not found');
    }

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      purchasedAt: order.purchasedAt.toISOString(),
      deliveredAt: order.deliveredAt ? order.deliveredAt.toISOString() : null,
      customerName: order.customer.fullName,
      serviceAreaCode: order.serviceAreaCode,
      items: order.items.map((item) => ({
        id: item.id,
        quantity: item.quantity,
        product: {
          id: item.product.id,
          sku: item.product.sku,
          name: item.product.name,
          category: item.product.category,
        },
        components: item.product.productComponents.map((pc) => ({
          id: pc.component.id,
          sku: pc.component.sku,
          name: pc.component.name,
          quantityPerProduct: pc.quantityPerProduct,
          requiresTechnician: pc.component.requiresTechnician,
        })),
      })),
    };
  }
}
