import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { SearchOrdersDto } from './dto/search-orders.dto.js';
import { OrdersService } from './orders.service.js';

@Controller('api/v1/orders')
@Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  async searchOrders(@Query() queryDto: SearchOrdersDto) {
    return this.ordersService.searchOrders(queryDto.query);
  }

  @Get(':orderId')
  async getOrder(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.ordersService.getOrderById(orderId);
  }
}
