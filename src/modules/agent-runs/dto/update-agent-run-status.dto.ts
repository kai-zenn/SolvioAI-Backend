import { AgentRunStatus } from '@prisma/client';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const AGENT_ALLOWED_RUN_STATUSES = [
  AgentRunStatus.RUNNING,
  AgentRunStatus.COMPLETED,
  AgentRunStatus.NEEDS_INPUT,
  AgentRunStatus.NEEDS_MANUAL_REVIEW,
  AgentRunStatus.FAILED,
] as const;

export type AgentAllowedRunStatus = (typeof AGENT_ALLOWED_RUN_STATUSES)[number];

export class UpdateAgentRunStatusDto {
  @IsIn(AGENT_ALLOWED_RUN_STATUSES)
  status!: AgentAllowedRunStatus;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  failureCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  failureMessage?: string | null;
}
