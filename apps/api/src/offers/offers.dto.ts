import {
  IsString,
  IsNumber,
  IsBoolean,
  IsOptional,
  IsEnum,
  IsInt,
  ValidateNested,
  IsArray,
  IsDateString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { OfferComponentType } from '@recruitflow/contracts';

export class OfferComponentDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsEnum(['Salary', 'Allowance', 'Benefit'])
  type!: OfferComponentType;

  @IsString()
  name!: string;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  amount?: number | null;

  @IsOptional()
  @IsEnum(['AED', 'EGP'], { message: 'Offer currency must be AED or EGP' })
  currency?: string | null;

  @IsOptional()
  @IsEnum(['Monthly', 'Annual', 'Once'], { message: 'Offer component frequency must be Monthly, Annual, or Once' })
  frequency?: string | null;

  @IsBoolean()
  isTaxable!: boolean;
}

export class CreateOfferDto {
  @IsString()
  applicationId!: string;

  @IsOptional()
  @IsString()
  contractType?: string;

  @IsOptional()
  @IsString()
  probationPeriod?: string;

  @IsOptional()
  @IsDateString()
  offerExpiry?: string;

  @IsOptional()
  @IsDateString()
  proposedJoiningDate?: string;

  @IsOptional()
  @IsString()
  workLocation?: string;

  @IsOptional()
  @IsString()
  workingSchedule?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OfferComponentDto)
  components!: OfferComponentDto[];
}

export class CreateOfferRevisionDto {
  @IsOptional()
  @IsString()
  contractType?: string;

  @IsOptional()
  @IsString()
  probationPeriod?: string;

  @IsOptional()
  @IsDateString()
  offerExpiry?: string;

  @IsOptional()
  @IsDateString()
  proposedJoiningDate?: string;

  @IsOptional()
  @IsString()
  workLocation?: string;

  @IsOptional()
  @IsString()
  workingSchedule?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  expectedLockVersion?: number;

  @IsOptional()
  @IsDateString()
  expectedUpdatedAt?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OfferComponentDto)
  components!: OfferComponentDto[];
}

export class SubmitOfferDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedLockVersion?: number;

  @IsOptional()
  @IsDateString()
  expectedUpdatedAt?: string;
}

export class OfferDecisionDto {
  @IsEnum(['Approve', 'RequestChanges', 'Reject'])
  decision!: 'Approve' | 'RequestChanges' | 'Reject';

  /** The approver's note (who and when are recorded on the approval). */
  @IsOptional()
  @IsString()
  comment?: string;

  /** Alias of comment. */
  @IsOptional()
  @IsString()
  note?: string;

  /** Canonical decision reason (alias of comment/note; required for RequestChanges and HTTP Reject). */
  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  expectedLockVersion?: number;

  @IsOptional()
  @IsDateString()
  expectedUpdatedAt?: string;
}

export class UpdateOfferStatusDto {
  @IsEnum(['Sent', 'Accepted', 'Declined', 'Withdrawn', 'Expired', 'Revised'])
  status!: 'Sent' | 'Accepted' | 'Declined' | 'Withdrawn' | 'Expired' | 'Revised';

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  expectedLockVersion?: number;

  @IsOptional()
  @IsDateString()
  expectedUpdatedAt?: string;
}

export class SendOfferDto {
  @IsString()
  channel!: string;

  @IsString()
  templateId!: string;

  @IsOptional()
  @IsBoolean()
  prepareOnly?: boolean;

  @IsOptional()
  @IsDateString()
  proposedJoiningDate?: string;

  @IsOptional()
  @IsBoolean()
  resend?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  expectedLockVersion?: number;

  @IsOptional()
  @IsDateString()
  expectedUpdatedAt?: string;
}
