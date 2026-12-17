import { IsUUID } from 'class-validator';

export class WarrantyEvaluateDto {
  @IsUUID()
  caseId!: string;
}
