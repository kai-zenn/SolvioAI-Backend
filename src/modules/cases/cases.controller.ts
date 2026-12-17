import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CasesService } from './cases.service.js';
import { CreateCaseDto } from './dto/create-case.dto.js';
import { ListCasesDto } from './dto/list-cases.dto.js';

@Controller('api/v1/cases')
@Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
export class CasesController {
  constructor(private readonly casesService: CasesService) {}

  @Get()
  async listCases(@Query() queryDto: ListCasesDto) {
    return this.casesService.listCases(queryDto);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createCase(@Body() dto: CreateCaseDto, @CurrentUser() user: AuthUser) {
    return this.casesService.createCase(dto, user.id);
  }

  @Get(':caseId')
  async getCase(@Param('caseId', new ParseUUIDPipe()) caseId: string) {
    return this.casesService.getCaseById(caseId);
  }

  @Post(':caseId/close')
  @HttpCode(HttpStatus.OK)
  async closeCase(
    @Param('caseId', new ParseUUIDPipe()) caseId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.casesService.closeCase(caseId, user.id);
  }
}
