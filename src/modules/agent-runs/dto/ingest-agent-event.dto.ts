import { AgentEventType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class IngestAgentEventDto {
  @IsUUID()
  eventId!: string;

  @IsInt()
  @Min(1)
  sequenceNo!: number;

  @IsEnum(AgentEventType)
  eventType!: AgentEventType;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  toolName?: string | null;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  summary!: string;

  @IsOptional()
  @IsObject()
  details?: Record<string, unknown>;
}
