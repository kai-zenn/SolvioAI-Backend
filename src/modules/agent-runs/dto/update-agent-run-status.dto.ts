import { AgentRunStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateAgentRunStatusDto {
  @IsEnum(AgentRunStatus)
  status!: AgentRunStatus;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  failureCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  failureMessage?: string | null;
}
