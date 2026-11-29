import { IsArray, IsIn, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { EVIDENCE_SOURCE_TYPES, type EvidenceSourceType } from './skill-evidence';

export class AddSkillEvidenceDto {
  @IsUUID()
  skillId!: string;

  @IsOptional()
  @IsIn([...EVIDENCE_SOURCE_TYPES])
  sourceType?: EvidenceSourceType;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  sourceRef?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  snippet?: string;
}

export class DuplicateCheckDto {
  @IsOptional()
  @IsString()
  @MaxLength(320)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @IsOptional()
  @IsUUID()
  vacancyId?: string;
}

export class EvaluateRoleFitDto {
  @IsOptional()
  @IsUUID()
  candidateId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  certifications?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(60)
  experienceYears?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(50000)
  rawText?: string;
}
