import { IsBoolean, IsInt, IsOptional, IsUUID, Min } from 'class-validator';

export class InventorySearchDto {
  @IsUUID()
  caseId!: string;

  @IsUUID()
  componentId!: string;

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsOptional()
  @IsUUID()
  preferredWarehouseId?: string | null;

  @IsBoolean()
  includeAlternatives!: boolean;
}
