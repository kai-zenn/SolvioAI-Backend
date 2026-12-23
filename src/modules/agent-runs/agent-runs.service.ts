import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ActorType, AgentRunStatus, CaseStatus, Prisma } from '@prisma/client';
import * as http from 'node:http';
import * as https from 'node:https';
import { URL } from 'node:url';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { CreateAgentRunDto } from './dto/create-agent-run.dto.js';
import { IngestAgentEventDto } from './dto/ingest-agent-event.dto.js';
import {
  AGENT_ALLOWED_RUN_STATUSES,
  UpdateAgentRunStatusDto,
} from './dto/update-agent-run-status.dto.js';

const FINISHING_RUN_STATUSES = new Set<AgentRunStatus>([
  AgentRunStatus.COMPLETED,
  AgentRunStatus.NEEDS_INPUT,
  AgentRunStatus.NEEDS_MANUAL_REVIEW,
  AgentRunStatus.FAILED,
]);

const ALLOWED_STATUS_TRANSITIONS: Record<AgentRunStatus, AgentRunStatus[]> = {
  [AgentRunStatus.QUEUED]: [AgentRunStatus.RUNNING, AgentRunStatus.FAILED],
  [AgentRunStatus.RUNNING]: [
    AgentRunStatus.COMPLETED,
    AgentRunStatus.NEEDS_INPUT,
    AgentRunStatus.NEEDS_MANUAL_REVIEW,
    AgentRunStatus.FAILED,
  ],
  [AgentRunStatus.COMPLETED]: [],
  [AgentRunStatus.NEEDS_INPUT]: [],
  [AgentRunStatus.NEEDS_MANUAL_REVIEW]: [],
  [AgentRunStatus.FAILED]: [],
  [AgentRunStatus.CANCELLED]: [],
};

const DISPATCH_CONNECT_TIMEOUT_MS = 3_000;
const DISPATCH_RESPONSE_TIMEOUT_MS = 5_000;

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
    .join(',')}}`;
}

function formatAgentEvent(ev: {
  id: string;
  eventId: string;
  agentRunId: string;
  sequenceNo: number;
  eventType: string;
  toolName: string | null;
  summary: string;
  details: Prisma.JsonValue;
  createdAt: Date;
}) {
  return {
    id: ev.id,
    eventId: ev.eventId,
    agentRunId: ev.agentRunId,
    sequenceNo: ev.sequenceNo,
    eventType: ev.eventType,
    toolName: ev.toolName ?? null,
    summary: ev.summary,
    details: (ev.details as Record<string, unknown> | null) ?? null,
    createdAt: ev.createdAt.toISOString(),
  };
}

function formatRunSummary(run: {
  id: string;
  caseId: string;
  status: AgentRunStatus;
  startedAt: Date | null;
  finishedAt: Date | null;
  failureCode: string | null;
  failureMessage: string | null;
  createdAt: Date;
}) {
  return {
    id: run.id,
    caseId: run.caseId,
    status: run.status,
    startedAt: run.startedAt ? run.startedAt.toISOString() : null,
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    failureCode: run.failureCode ?? null,
    failureMessage: run.failureMessage ?? null,
    createdAt: run.createdAt.toISOString(),
  };
}

function isSameEventPayload(
  existing: {
    agentRunId: string;
    eventType: string;
    toolName: string | null;
    summary: string;
    details: Prisma.JsonValue;
  },
  runId: string,
  dto: IngestAgentEventDto,
): boolean {
  return (
    existing.agentRunId === runId &&
    existing.eventType === dto.eventType &&
    (existing.toolName ?? null) === (dto.toolName ?? null) &&
    existing.summary === dto.summary &&
    canonicalJson(existing.details ?? null) ===
      canonicalJson(dto.details ?? null)
  );
}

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

  async startRun(caseId: string, _dto: CreateAgentRunDto, actorUserId: string) {
    const createdRun = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "Case" WHERE id = ${caseId}::uuid FOR UPDATE
      `;

      const caseRecord = await tx.case.findUnique({
        where: { id: caseId },
        select: { id: true, status: true },
      });

      if (!caseRecord) {
        throw AppException.notFound('Case not found');
      }

      if (
        caseRecord.status !== CaseStatus.OPEN &&
        caseRecord.status !== CaseStatus.NEEDS_MANUAL_REVIEW
      ) {
        throw AppException.conflict(
          ErrorCode.CASE_INVALID_STATE,
          `Case is not in a state that allows investigation (${caseRecord.status})`,
        );
      }

      const activeRun = await tx.agentRun.findFirst({
        where: {
          caseId,
          status: { in: [AgentRunStatus.QUEUED, AgentRunStatus.RUNNING] },
        },
        select: { id: true, status: true },
      });

      if (activeRun) {
        throw AppException.conflict(
          ErrorCode.ACTIVE_RUN_EXISTS,
          `An active agent run (${activeRun.id}) already exists for this case`,
        );
      }

      const run = await tx.agentRun.create({
        data: {
          caseId,
          createdByUserId: actorUserId,
          status: AgentRunStatus.QUEUED,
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
          metadata: { caseId },
        },
        tx,
      );

      return run;
    });

    try {
      await this.dispatchToAgent(createdRun.id, caseId);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Agent dispatch failed';
      this.logger.warn(`Failed to dispatch run ${createdRun.id}: ${message}`);

      const now = new Date();
      await this.prisma.$transaction(async (tx) => {
        await tx.agentRun.update({
          where: { id: createdRun.id },
          data: {
            status: AgentRunStatus.FAILED,
            failureCode: 'DISPATCH_FAILED',
            failureMessage: message,
            finishedAt: now,
            lastActivityAt: now,
          },
        });

        await tx.case.updateMany({
          where: { id: caseId, status: CaseStatus.INVESTIGATING },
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
    }

    return {
      runId: createdRun.id,
      caseId: createdRun.caseId,
      status: createdRun.status,
      accepted: true,
      createdAt: createdRun.createdAt.toISOString(),
    };
  }

  async getRunById(runId: string) {
    const run = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        caseId: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        failureCode: true,
        failureMessage: true,
        createdAt: true,
      },
    });

    if (!run) {
      throw AppException.notFound('Agent run not found');
    }

    return formatRunSummary(run);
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
        include: {
          actorUser: { select: { fullName: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const entries: Array<{
      id: string;
      type:
        | 'CASE_EVENT'
        | 'AGENT_EVENT'
        | 'PROPOSAL_EVENT'
        | 'APPROVAL_EVENT'
        | 'ACTION_EVENT';
      subType: string | null;
      occurredAt: string;
      title: string;
      summary: string | null;
      actorType: ActorType;
      actorName: string | null;
      metadata: Record<string, unknown> | null;
    }> = [];

    for (const run of runs) {
      for (const ev of run.events) {
        entries.push({
          id: ev.id,
          type: 'AGENT_EVENT',
          subType: ev.eventType,
          occurredAt: ev.createdAt.toISOString(),
          title: ev.toolName
            ? `${ev.eventType} (${ev.toolName})`
            : ev.eventType,
          summary: ev.summary,
          actorType: ActorType.AI_AGENT,
          actorName: 'KITO',
          metadata: (ev.details as Record<string, unknown> | null) ?? null,
        });
      }
    }

    for (const log of auditLogs) {
      let type:
        'CASE_EVENT' | 'PROPOSAL_EVENT' | 'APPROVAL_EVENT' | 'ACTION_EVENT' =
        'CASE_EVENT';
      if (
        log.action === 'PROPOSAL_APPROVED' ||
        log.action === 'PROPOSAL_REJECTED'
      ) {
        type = 'APPROVAL_EVENT';
      } else if (log.entityType === 'ResolutionProposal') {
        type = 'PROPOSAL_EVENT';
      } else if (log.entityType === 'ResolutionAction') {
        type = 'ACTION_EVENT';
      }

      entries.push({
        id: log.id,
        type,
        subType: log.action,
        occurredAt: log.createdAt.toISOString(),
        title: `${log.action} on ${log.entityType}`,
        summary: null,
        actorType: log.actorType,
        actorName:
          log.actorUser?.fullName ??
          (log.actorType === ActorType.AI_AGENT ? 'KITO' : null),
        metadata: (log.metadata as Record<string, unknown> | null) ?? null,
      });
    }

    entries.sort((a, b) => {
      const timeDiff = a.occurredAt.localeCompare(b.occurredAt);
      return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id);
    });

    return entries;
  }

  async ingestEvent(runId: string, dto: IngestAgentEventDto) {
    const runExists = await this.prisma.agentRun.findUnique({
      where: { id: runId },
      select: { id: true },
    });
    if (!runExists) {
      throw AppException.notFound('Agent run not found');
    }

    const existing = await this.prisma.agentEvent.findUnique({
      where: { eventId: dto.eventId },
    });

    if (existing) {
      if (!isSameEventPayload(existing, runId, dto)) {
        throw AppException.conflict(
          ErrorCode.EVENT_ID_CONFLICT,
          'eventId already exists with a different payload',
        );
      }
      return formatAgentEvent(existing);
    }

    const now = new Date();
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM "AgentRun" WHERE id = ${runId}::uuid FOR UPDATE
        `;

        const agg = await tx.agentEvent.aggregate({
          where: { agentRunId: runId },
          _max: { sequenceNo: true },
        });
        const nextSequenceNo = (agg._max.sequenceNo ?? 0) + 1;

        const ev = await tx.agentEvent.create({
          data: {
            eventId: dto.eventId,
            agentRunId: runId,
            sequenceNo: nextSequenceNo,
            eventType: dto.eventType,
            toolName: dto.toolName ?? null,
            summary: dto.summary,
            ...(dto.details !== undefined && dto.details !== null
              ? { details: dto.details as unknown as Prisma.InputJsonValue }
              : {}),
          },
        });

        await tx.agentRun.update({
          where: { id: runId },
          data: { lastActivityAt: now },
        });

        return ev;
      });

      return formatAgentEvent(created);
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.prisma.agentEvent.findUnique({
          where: { eventId: dto.eventId },
        });
        if (raced) {
          if (!isSameEventPayload(raced, runId, dto)) {
            throw AppException.conflict(
              ErrorCode.EVENT_ID_CONFLICT,
              'eventId already exists with a different payload',
            );
          }
          return formatAgentEvent(raced);
        }
      }
      throw err;
    }
  }

  async updateStatus(
    runId: string,
    dto: UpdateAgentRunStatusDto,
    actorType: ActorType = ActorType.AI_AGENT,
  ) {
    if (
      !(AGENT_ALLOWED_RUN_STATUSES as readonly AgentRunStatus[]).includes(
        dto.status,
      )
    ) {
      throw AppException.conflict(
        ErrorCode.INVALID_STATE_TRANSITION,
        `Status ${dto.status} cannot be set via callback`,
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "AgentRun" WHERE id = ${runId}::uuid FOR UPDATE
      `;

      const run = await tx.agentRun.findUnique({
        where: { id: runId },
        select: {
          id: true,
          caseId: true,
          status: true,
          startedAt: true,
          finishedAt: true,
          failureCode: true,
          failureMessage: true,
          createdAt: true,
        },
      });

      if (!run) {
        throw AppException.notFound('Agent run not found');
      }

      const now = new Date();
      if (run.status === dto.status) {
        if (run.status === AgentRunStatus.RUNNING) {
          return tx.agentRun.update({
            where: { id: runId },
            data: { lastActivityAt: now },
          });
        }
        return run;
      }

      const allowedNext = ALLOWED_STATUS_TRANSITIONS[run.status] ?? [];
      if (!allowedNext.includes(dto.status)) {
        throw AppException.conflict(
          ErrorCode.INVALID_STATE_TRANSITION,
          `Cannot transition agent run from ${run.status} to ${dto.status}`,
        );
      }

      const isFinishing = FINISHING_RUN_STATUSES.has(dto.status);
      const nextRun = await tx.agentRun.update({
        where: { id: runId },
        data: {
          status: dto.status,
          failureCode: dto.failureCode ?? null,
          failureMessage: dto.failureMessage ?? null,
          startedAt: run.startedAt ?? now,
          lastActivityAt: now,
          finishedAt: isFinishing ? now : null,
        },
      });

      if (dto.status === AgentRunStatus.NEEDS_INPUT) {
        await tx.case.updateMany({
          where: { id: run.caseId, status: CaseStatus.INVESTIGATING },
          data: { status: CaseStatus.WAITING_FOR_EVIDENCE },
        });
      } else if (dto.status === AgentRunStatus.NEEDS_MANUAL_REVIEW) {
        await tx.case.updateMany({
          where: { id: run.caseId, status: CaseStatus.INVESTIGATING },
          data: { status: CaseStatus.NEEDS_MANUAL_REVIEW },
        });
      } else if (dto.status === AgentRunStatus.COMPLETED) {
        await tx.case.updateMany({
          where: { id: run.caseId, status: CaseStatus.INVESTIGATING },
          data: { status: CaseStatus.AWAITING_APPROVAL },
        });
      } else if (dto.status === AgentRunStatus.FAILED) {
        const proposal = await tx.resolutionProposal.findUnique({
          where: { agentRunId: runId },
          select: { id: true },
        });
        if (!proposal) {
          await tx.case.updateMany({
            where: { id: run.caseId, status: CaseStatus.INVESTIGATING },
            data: { status: CaseStatus.OPEN },
          });
        }
      }

      await this.auditLogsService.record(
        {
          actorType,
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

    return formatRunSummary(updated);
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
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM "AgentRun" WHERE id = ${stale.id}::uuid FOR UPDATE
        `;

        const current = await tx.agentRun.findUnique({
          where: { id: stale.id },
          select: {
            id: true,
            caseId: true,
            status: true,
            lastActivityAt: true,
          },
        });

        if (
          !current ||
          (current.status !== AgentRunStatus.QUEUED &&
            current.status !== AgentRunStatus.RUNNING) ||
          current.lastActivityAt >= cutoff
        ) {
          return;
        }

        const now = new Date();
        const failureMessage = `Agent run exceeded stale threshold of ${this.timeoutSeconds}s`;

        await tx.agentRun.update({
          where: { id: current.id },
          data: {
            status: AgentRunStatus.FAILED,
            failureCode: 'RUN_TIMEOUT',
            failureMessage,
            finishedAt: now,
            lastActivityAt: now,
          },
        });

        const proposal = await tx.resolutionProposal.findUnique({
          where: { agentRunId: current.id },
          select: { id: true },
        });
        if (!proposal) {
          await tx.case.updateMany({
            where: { id: current.caseId, status: CaseStatus.INVESTIGATING },
            data: { status: CaseStatus.OPEN },
          });
        }

        await this.auditLogsService.record(
          {
            actorType: ActorType.SYSTEM,
            action: 'AGENT_RUN_TIMEOUT',
            entityType: 'AgentRun',
            entityId: current.id,
            metadata: {
              caseId: current.caseId,
              previousStatus: current.status,
              newStatus: AgentRunStatus.FAILED,
              failureCode: 'RUN_TIMEOUT',
            },
          },
          tx,
        );
      });
    }
  }

  private dispatchToAgent(runId: string, caseId: string): Promise<void> {
    const url = new URL(`${this.agentServiceUrl}/internal/v1/agent-runs`);
    const payload = Buffer.from(JSON.stringify({ runId, caseId }), 'utf8');
    const isHttps = url.protocol === 'https:';

    if (!isHttps && url.protocol !== 'http:') {
      return Promise.reject(
        new Error(`Unsupported agent service protocol: ${url.protocol}`),
      );
    }

    const transport = isHttps ? https : http;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let connectTimer: NodeJS.Timeout | undefined;
      let responseTimer: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = undefined;
        }
        if (responseTimer) {
          clearTimeout(responseTimer);
          responseTimer = undefined;
        }
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const succeed = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const req = transport.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': payload.byteLength,
            'X-Core-Service-Key': this.coreServiceKey,
          },
        },
        (res) => {
          res.resume();
          const status = res.statusCode ?? 0;
          if (status === 202) {
            succeed();
          } else {
            fail(new Error(`Agent service responded with HTTP ${status}`));
          }
        },
      );

      responseTimer = setTimeout(() => {
        req.destroy(
          new Error(
            `Agent dispatch response timed out after ${DISPATCH_RESPONSE_TIMEOUT_MS}ms`,
          ),
        );
      }, DISPATCH_RESPONSE_TIMEOUT_MS);

      req.on('socket', (socket) => {
        if (socket.connecting) {
          connectTimer = setTimeout(() => {
            req.destroy(
              new Error(
                `Agent dispatch connect timed out after ${DISPATCH_CONNECT_TIMEOUT_MS}ms`,
              ),
            );
          }, DISPATCH_CONNECT_TIMEOUT_MS);
          socket.once('connect', () => {
            if (connectTimer) {
              clearTimeout(connectTimer);
              connectTimer = undefined;
            }
          });
        }
      });

      req.on('error', (err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });

      req.write(payload);
      req.end();
    });
  }
}
