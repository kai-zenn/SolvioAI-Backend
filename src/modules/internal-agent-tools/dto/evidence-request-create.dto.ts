import { EvidenceType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsString, MaxLength, MinLength } from 'class-validator';

export class EvidenceRequestCreateDto {
  @IsEnum(EvidenceType)
  requestType!: EvidenceType;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  messageForCustomerService!: string;
}
