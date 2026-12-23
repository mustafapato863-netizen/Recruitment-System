import { IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, NotEquals } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import type { ScreeningOutcome } from '@recruitflow/contracts';

function blankToNull(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function blankToUndefined(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export class CreateScreeningLogDto {
  @IsUUID()
  applicationId!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @NotEquals('__discarded__', { message: 'Invalid screening outcome.' })
  outcome!: ScreeningOutcome;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(3650)
  noticePeriodDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000000000)
  expectedSalary?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000000000)
  currentSalary?: number;

  @IsOptional()
  @Transform(({ value }) => {
    const cleaned = blankToUndefined(value);
    return typeof cleaned === 'string' ? cleaned.toUpperCase() : cleaned;
  })
  @IsIn(['AED', 'EGP', 'EGY', 'SAR', 'USD'], { message: 'Currency must be AED, EGP, SAR, or USD' })
  salaryCurrency?: string;

  @IsOptional()
  @Transform(({ value }) => (value === null ? null : blankToUndefined(value)))
  @IsIn(['Monthly', 'Annual'])
  salaryPeriod?: 'Monthly' | 'Annual' | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string | null;

  @IsOptional()
  @IsBoolean()
  advanceToInterview?: boolean;

  @IsOptional()
  @IsBoolean()
  enforceSalaryRange?: boolean;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(500)
  infoRequestNote?: string | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(20)
  followUpDate?: string | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(80)
  method?: string | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(500)
  evidenceSource?: string | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(200)
  nextStep?: string | null;

  @IsOptional()
  @IsDateString()
  screenedAt?: string | null;
}

export class UpsertScreeningDraftDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @NotEquals('__discarded__', { message: 'Invalid screening outcome.' })
  outcome!: ScreeningOutcome;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(5000)
  notes?: string | null;

  @IsOptional()
  @Transform(({ value }) => {
    if (value === null || value === undefined || value === '') return null;
    return typeof value === 'number' ? value : Number(value);
  })
  @IsInt()
  @Min(0)
  @Max(3650)
  noticePeriodDays?: number | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(80)
  method?: string | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(500)
  evidenceSource?: string | null;

  @IsOptional()
  @Transform(({ value }) => blankToNull(value))
  @IsString()
  @MaxLength(200)
  nextStep?: string | null;

  @IsOptional()
  @IsBoolean()
  moveToInterview?: boolean;
}
