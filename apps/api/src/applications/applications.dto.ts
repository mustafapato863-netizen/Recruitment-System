import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import type { ApplicationStage } from '@recruitflow/contracts';

export class CreateApplicationDto {
  @IsUUID()
  vacancyId!: string;

  @IsUUID()
  candidateId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  source?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  referrerName?: string | null;

  @IsOptional()
  @IsUUID()
  primaryRecruiterId?: string | null;

  @IsOptional()
  @IsUUID()
  taskOwnerId?: string | null;
}

export class UpdateApplicationStageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  stage!: ApplicationStage;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  expectedStage!: ApplicationStage;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  /** Rejection reason "Other" needs this free-text note (400 REASON_REQUIRED, field "note", without it). */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  /** Required when stage is Joined. Offer approval does not record this date. */
  @IsOptional()
  @IsDateString()
  actualJoiningDate?: string;

  @IsOptional()
  @IsDateString()
  plannedJoiningDate?: string | null;

  /** Explicit confirmation that fresh/revalidated evidence supports reopening past Screening. */
  @IsOptional()
  @IsBoolean()
  reopenEvidenceVerified?: boolean;
}

export class ApplicationQueryDto {
  @IsOptional()
  @IsUUID()
  vacancyId?: string;

  @IsOptional()
  @IsUUID()
  candidateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  stage?: string;

  @IsOptional()
  @IsString()
  source?: string;

  @IsOptional()
  @IsString()
  includeEmail?: string;

  @IsOptional()
  @IsUUID()
  primaryRecruiterId?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(['createdAt', 'updatedAt', 'appliedAt'])
  sortBy?: 'createdAt' | 'updatedAt' | 'appliedAt';

  @IsOptional()
  @IsEnum(['asc', 'desc'])
  sortDirection?: 'asc' | 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class CreateApplicationNoteDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  content!: string;
}

export class RequestInformationDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  followUpDate?: string | null;
}

export class UpdateApplicationDto {
  @IsOptional()
  @IsUUID()
  primaryRecruiterId?: string | null;

  @IsOptional()
  @IsUUID()
  taskOwnerId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  rejectionReason?: string | null;
}
