import { AgentEventType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class IngestAgentEventDto {
  @IsUUID()
  eventId!: string;

  @IsEnum(AgentEventType)
  eventType!: AgentEventType;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  toolName?: string | null;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  summary!: string;

  @IsOptional()
  @IsObject()
  details?: Record<string, unknown> | null;
}
