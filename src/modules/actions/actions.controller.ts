import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ActionsService } from './actions.service.js';

@Controller()
export class ActionsController {
  constructor(private readonly actionsService: ActionsService) {}

  @Get('api/v1/cases/:caseId/actions')
  @Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
  async listByCase(@Param('caseId', new ParseUUIDPipe()) caseId: string) {
    return this.actionsService.listByCase(caseId);
  }

  @Post('api/v1/actions/:actionId/mark-completed')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPERVISOR)
  async markCompleted(
    @Param('actionId', new ParseUUIDPipe()) actionId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.actionsService.markCompleted(actionId, user.id);
  }
}
