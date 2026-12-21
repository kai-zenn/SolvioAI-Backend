import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AgentServiceKeyGuard } from '../../common/guards/agent-service-key.guard.js';
import { AgentRunsService } from './agent-runs.service.js';
import { CreateAgentRunDto } from './dto/create-agent-run.dto.js';
import { IngestAgentEventDto } from './dto/ingest-agent-event.dto.js';
import { UpdateAgentRunStatusDto } from './dto/update-agent-run-status.dto.js';

@Controller()
export class AgentRunsController {
  constructor(private readonly agentRunsService: AgentRunsService) {}

  @Post('api/v1/cases/:caseId/agent-runs')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
  async startRun(
    @Param('caseId', new ParseUUIDPipe()) caseId: string,
    @Body() dto: CreateAgentRunDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.agentRunsService.startRun(caseId, dto, user.id);
  }

  @Get('api/v1/agent-runs/:runId')
  @Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
  async getRun(@Param('runId', new ParseUUIDPipe()) runId: string) {
    return this.agentRunsService.getRunById(runId);
  }

  @Get('api/v1/cases/:caseId/timeline')
  @Roles(UserRole.CUSTOMER_SERVICE, UserRole.SUPERVISOR)
  async getTimeline(@Param('caseId', new ParseUUIDPipe()) caseId: string) {
    return this.agentRunsService.getCaseTimeline(caseId);
  }

  @Public()
  @UseGuards(AgentServiceKeyGuard)
  @Post('internal/v1/agent-runs/:runId/events')
  @HttpCode(HttpStatus.OK)
  async ingestEvent(
    @Param('runId', new ParseUUIDPipe()) runId: string,
    @Body() dto: IngestAgentEventDto,
  ) {
    return this.agentRunsService.ingestEvent(runId, dto);
  }

  @Public()
  @UseGuards(AgentServiceKeyGuard)
  @Patch('internal/v1/agent-runs/:runId/status')
  @HttpCode(HttpStatus.OK)
  async updateStatus(
    @Param('runId', new ParseUUIDPipe()) runId: string,
    @Body() dto: UpdateAgentRunStatusDto,
  ) {
    return this.agentRunsService.updateStatus(runId, dto);
  }
}
