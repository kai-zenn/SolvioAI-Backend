import { ProposalType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateProposalDto {
  @IsEnum(ProposalType)
  proposalType!: ProposalType;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  summary!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  rationale!: string;

  @IsObject()
  supportingFacts!: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  evidenceIds?: string[];

  @IsObject()
  actionPayload!: Record<string, unknown>;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(2000)
  customerMessageDraft?: string | null;
}
