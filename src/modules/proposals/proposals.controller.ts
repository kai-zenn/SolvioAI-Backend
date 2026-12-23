import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AgentServiceKeyGuard } from '../../common/guards/agent-service-key.guard.js';
import { CreateProposalDto } from './dto/create-proposal.dto.js';
import { ApproveProposalDto } from './dto/approve-proposal.dto.js';
import { RejectProposalDto } from './dto/reject-proposal.dto.js';
import { ProposalsService } from './proposals.service.js';

@Controller()
export class ProposalsController {
  constructor(private readonly proposalsService: ProposalsService) {}

  @Public()
  @UseGuards(AgentServiceKeyGuard)
  @Post('internal/v1/agent-runs/:runId/proposals')
  @HttpCode(HttpStatus.CREATED)
  async createProposal(
    @Param('runId', new ParseUUIDPipe()) runId: string,
    @Body() dto: CreateProposalDto,
  ) {
    return this.proposalsService.createProposal(runId, dto);
  }

  @Get('api/v1/cases/:caseId/proposals')
  @Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
  async listByCase(@Param('caseId', new ParseUUIDPipe()) caseId: string) {
    return this.proposalsService.listByCase(caseId);
  }

  @Post('api/v1/proposals/:proposalId/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPERVISOR)
  async approve(
    @Param('proposalId', new ParseUUIDPipe()) proposalId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: ApproveProposalDto = new ApproveProposalDto(),
  ) {
    return this.proposalsService.approveProposal(
      proposalId,
      user.id,
      dto.reason,
    );
  }

  @Post('api/v1/proposals/:proposalId/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPERVISOR)
  async reject(
    @Param('proposalId', new ParseUUIDPipe()) proposalId: string,
    @Body() dto: RejectProposalDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.proposalsService.rejectProposal(
      proposalId,
      dto.reason,
      user.id,
    );
  }
}
