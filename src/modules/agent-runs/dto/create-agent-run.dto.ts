import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateAgentRunDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  idempotencyKey?: string;

  @IsOptional()
  @IsIn(['AUTO', 'DRY_RUN'])
  mode?: 'AUTO' | 'DRY_RUN';
}
