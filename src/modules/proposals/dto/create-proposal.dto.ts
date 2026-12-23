import { ProposalType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  Allow,
  IsArray,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class SupportingFactDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  key!: string;

  @Allow()
  value!: unknown;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  source!: string;
}

export class CreateProposalDto {
  @IsEnum(ProposalType)
  proposalType!: ProposalType;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(10)
  @MaxLength(300)
  summary!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  rationale!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SupportingFactDto)
  supportingFacts!: SupportingFactDto[];

  @IsArray()
  @IsUUID('all', { each: true })
  evidenceIds!: string[];

  @IsObject()
  action!: Record<string, unknown>;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(2000)
  customerMessageDraft?: string | null;
}
