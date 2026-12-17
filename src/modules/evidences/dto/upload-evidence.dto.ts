import { EvidenceType } from '@prisma/client';
import { IsEnum } from 'class-validator';

export class UploadEvidenceDto {
  @IsEnum(EvidenceType)
  evidenceType!: EvidenceType;
}
