import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  ActorType,
  AgentEventType,
  AgentRunStatus,
  CaseStatus,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { CreateAgentRunDto } from './dto/create-agent-run.dto.js';
import { IngestAgentEventDto } from './dto/ingest-agent-event.dto.js';
import { UpdateAgentRunStatusDto } from './dto/update-agent-run-status.dto.js';

const TERMINAL_RUN_STATUSES = new Set<AgentRunStatus>([
  AgentRunStatus.COMPLETED,
  AgentRunStatus.FAILED,
  AgentRunStatus.CANCELLED,
]);

@Injectable()
export class AgentRunsService {
  private readonly logger = new Logger(AgentRunsService.name);
  private readonly agentServiceUrl: string;
  private readonly coreServiceKey: string;
  private readonly timeoutSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly config: ConfigService,
  ) {
    this.agentServiceUrl = (
      this.config.get<string>('agent.url') || 'http://localhost:8000'
    ).replace(/\/+$/, '');
    this.coreServiceKey = this.config.get<string>('agent.coreServiceKey') || '';
    this.timeoutSeconds =
      this.config.get<number>('agent.timeoutSeconds') || 240;
  }

  async startRun(caseId: string, dto: CreateAgentRunDto, actorUserId: string) {
    const caseRecord = await this.prisma.case.findUnique({
      where: { id: caseId },
      select: { id: true, status: true, caseNumber: true },
    });

    if (!caseRecord) {
      throw AppException.notFound('Case not found');
    }

    if (caseRecord.status === CaseStatus.CLOSED) {
      throw AppException.conflict(
        ErrorCode.CASE_INVALID_STATE,
        'Cannot start agent run on a closed case',
      );
    }

    const activeRun = await this.prisma.agentRun.findFirst({
      where: {
        caseId,
        status: { in: [AgentRunStatus.QUEUED, AgentRunStatus.RUNNING] },
      },
      select: { id: true, status: true },
    });

    if (activeRun) {
      throw AppException.conflict(
        ErrorCode.ACTIVE_RUN_EXISTS,
        `An agent run (${activeRun.id}) is already ${activeRun.status} for this case`,
      );
    }

    const createdRun = await this.prisma.$transaction(async (tx) => {
      const run = await tx.agentRun.create({
        data: {
          caseId,
          createdByUserId: actorUserId,
          status: AgentRunStatus.QUEUED,
        },
      });

      await tx.agentEvent.create({
        data: {
          eventId: randomUUID(),
          agentRunId: run.id,
          sequenceNo: 1,
          eventType: AgentEventType.RUN_STARTED,
          summary: 'Agent run queued by operator',
          details: { mode: dto.mode ?? 'AUTO' } as Prisma.InputJsonValue,
        },
      });

      await tx.case.update({
        where: { id: caseId },
        data: { status: CaseStatus.INVESTIGATING },
      });

      await this.auditLogsService.record(
        {
          actorUserId,
          actorType: ActorType.USER,
          action: 'AGENT_RUN_STARTED',
          entityType: 'AgentRun',
          entityId: run.id,
          metadata: { caseId, mode: dto.mode ?? 'AUTO' },
        },
        tx,
      );

      return run;
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);

    try {
      const response = await fetch(
        `${this.agentServiceUrl}/internal/v1/agent-runs`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Core-Service-Key': this.coreServiceKey,
          },
          body: JSON.stringify({
            runId: createdRun.id,
            caseId,
            mode: dto.mode ?? 'AUTO',
          }),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        throw new Error(`Agent service responded with HTTP ${response.status}`);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Agent dispatch failed';
      this.logger.warn(`Failed to dispatch run ${createdRun.id}: ${message}`);

      await this.prisma.$transaction(async (tx) => {
        await tx.agentRun.update({
          where: { id: createdRun.id },
          data: {
            status: AgentRunStatus.FAILED,
            failureCode: 'DISPATCH_FAILED',
            failureMessage: message,
            finishedAt: new Date(),
            lastActivityAt: new Date(),
          },
        });

        await tx.case.update({
          where: { id: caseId },
          data: { status: CaseStatus.OPEN },
        });

        await this.auditLogsService.record(
          {
            actorUserId,
            actorType: ActorType.SYSTEM,
            action: 'AGENT_RUN_DISPATCH_FAILED',
            entityType: 'AgentRun',
            entityId: createdRun.id,
            metadata: { caseId, error: message },
          },
          tx,
        );
      });

      throw AppException.businessRule(
        ErrorCode.AGENT_DISPATCH_FAILED,
        'Failed to dispatch agent run to AI Agent Service',
      );
    } finally {
      clearTimeout(timer);
    }

    return this.getRunById(createdRun.id);
  }

  async getRunById(runId: string) {
    const run = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      include: {
        events: {
          orderBy: { sequenceNo: 'asc' },
        },
      },
    });

    if (!run) {
      throw AppException.notFound('Agent run not found');
    }

    return {
      id: run.id,
      caseId: run.caseId,
      status: run.status,
      failureCode: run.failureCode ?? null,
      failureMessage: run.failureMessage ?? null,
      startedAt: run.startedAt ? run.startedAt.toISOString() : null,
      finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
      lastActivityAt: run.lastActivityAt.toISOString(),
      createdAt: run.createdAt.toISOString(),
      events: run.events.map((ev) => ({
        id: ev.id,
        eventId: ev.eventId,
        sequenceNo: ev.sequenceNo,
        eventType: ev.eventType,
        toolName: ev.toolName ?? null,
        summary: ev.summary,
        details: ev.details,
        createdAt: ev.createdAt.toISOString(),
      })),
    };
  }

  async getCaseTimeline(caseId: string) {
    const caseExists = await this.prisma.case.findUnique({
      where: { id: caseId },
      select: { id: true },
    });
    if (!caseExists) {
      throw AppException.notFound('Case not found');
    }

    const [runs, auditLogs] = await Promise.all([
      this.prisma.agentRun.findMany({
        where: { caseId },
        include: { events: { orderBy: { sequenceNo: 'asc' } } },
      }),
      this.prisma.auditLog.findMany({
        where: {
          OR: [
            { entityType: 'Case', entityId: caseId },
            {
              metadata: {
                path: ['caseId'],
                equals: caseId,
              },
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const entries: Array<{
      source: 'AGENT_EVENT' | 'AUDIT_LOG';
      id: string;
      type: string;
      actorType: string;
      summary: string;
      occurredAt: string;
      metadata?: unknown;
    }> = [];

    for (const run of runs) {
      for (const ev of run.events) {
        entries.push({
          source: 'AGENT_EVENT',
          id: ev.id,
          type: ev.eventType,
          actorType: ActorType.AI_AGENT,
          summary: ev.summary,
          occurredAt: ev.createdAt.toISOString(),
          metadata: ev.details ?? undefined,
        });
      }
    }

    for (const log of auditLogs) {
      entries.push({
        source: 'AUDIT_LOG',
        id: log.id,
        type: log.action,
        actorType: log.actorType,
        summary: `${log.action} on ${log.entityType}`,
        occurredAt: log.createdAt.toISOString(),
        metadata: log.metadata ?? undefined,
      });
    }

    entries.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    return { caseId, entries };
  }

  async ingestEvent(runId: string, dto: IngestAgentEventDto) {
    const run = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      select: { id: true, caseId: true, status: true },
    });
    if (!run) {
      throw AppException.notFound('Agent run not found');
    }

    const existing = await this.prisma.agentEvent.findUnique({
      where: { eventId: dto.eventId },
    });

    if (existing) {
      if (existing.agentRunId !== runId) {
        throw AppException.conflict(
          ErrorCode.EVENT_ID_CONFLICT,
          'eventId is already used by another agent run',
        );
      }

      return {
        accepted: true,
        duplicate: true,
        eventId: existing.eventId,
        createdAt: existing.createdAt.toISOString(),
      };
    }

    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      const ev = await tx.agentEvent.create({
        data: {
          eventId: dto.eventId,
          agentRunId: runId,
          sequenceNo: dto.sequenceNo,
          eventType: dto.eventType,
          toolName: dto.toolName ?? null,
          summary: dto.summary,
          details: (dto.details ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        },
      });

      await tx.agentRun.update({
        where: { id: runId },
        data: {
          lastActivityAt: now,
          startedAt: run.status === AgentRunStatus.QUEUED ? now : undefined,
          status:
            run.status === AgentRunStatus.QUEUED
              ? AgentRunStatus.RUNNING
              : run.status,
        },
      });

      return ev;
    });

    return {
      accepted: true,
      duplicate: false,
      eventId: created.eventId,
      createdAt: created.createdAt.toISOString(),
    };
  }

  async updateStatus(runId: string, dto: UpdateAgentRunStatusDto) {
    const run = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      select: { id: true, caseId: true, status: true, startedAt: true },
    });
    if (!run) {
      throw AppException.notFound('Agent run not found');
    }

    const now = new Date();
    const isTerminal = TERMINAL_RUN_STATUSES.has(dto.status);
    const shouldFinish =
      isTerminal ||
      dto.status === AgentRunStatus.NEEDS_INPUT ||
      dto.status === AgentRunStatus.NEEDS_MANUAL_REVIEW;

    const updated = await this.prisma.$transaction(async (tx) => {
      const nextRun = await tx.agentRun.update({
        where: { id: runId },
        data: {
          status: dto.status,
          failureCode: dto.failureCode ?? null,
          failureMessage: dto.failureMessage ?? null,
          startedAt: run.startedAt ?? now,
          lastActivityAt: now,
          finishedAt: shouldFinish ? now : null,
        },
      });

      if (dto.status === AgentRunStatus.NEEDS_INPUT) {
        await tx.case.update({
          where: { id: run.caseId },
          data: { status: CaseStatus.WAITING_FOR_EVIDENCE },
        });
      } else if (dto.status === AgentRunStatus.NEEDS_MANUAL_REVIEW) {
        await tx.case.update({
          where: { id: run.caseId },
          data: { status: CaseStatus.NEEDS_MANUAL_REVIEW },
        });
      } else if (dto.status === AgentRunStatus.COMPLETED) {
        await tx.case.update({
          where: { id: run.caseId },
          data: { status: CaseStatus.AWAITING_APPROVAL },
        });
      } else if (
        dto.status === AgentRunStatus.FAILED ||
        dto.status === AgentRunStatus.CANCELLED
      ) {
        await tx.case.updateMany({
          where: { id: run.caseId, status: CaseStatus.INVESTIGATING },
          data: { status: CaseStatus.OPEN },
        });
      }

      await this.auditLogsService.record(
        {
          actorType: ActorType.AI_AGENT,
          action: `AGENT_RUN_${dto.status}`,
          entityType: 'AgentRun',
          entityId: runId,
          metadata: {
            caseId: run.caseId,
            previousStatus: run.status,
            newStatus: dto.status,
            failureCode: dto.failureCode ?? null,
            failureMessage: dto.failureMessage ?? null,
          },
        },
        tx,
      );

      return nextRun;
    });

    return {
      id: updated.id,
      caseId: updated.caseId,
      status: updated.status,
      failureCode: updated.failureCode ?? null,
      failureMessage: updated.failureMessage ?? null,
      finishedAt: updated.finishedAt ? updated.finishedAt.toISOString() : null,
    };
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async reapStaleRuns() {
    const cutoff = new Date(Date.now() - this.timeoutSeconds * 1000);
    const staleRuns = await this.prisma.agentRun.findMany({
      where: {
        status: { in: [AgentRunStatus.QUEUED, AgentRunStatus.RUNNING] },
        lastActivityAt: { lt: cutoff },
      },
      select: { id: true },
    });

    for (const stale of staleRuns) {
      await this.updateStatus(stale.id, {
        status: AgentRunStatus.FAILED,
        failureCode: 'RUN_TIMEOUT',
        failureMessage: `Agent run exceeded timeout of ${this.timeoutSeconds}s`,
      });
    }
  }
}
