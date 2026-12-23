import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import type { AuthUser } from '@recruitflow/contracts';
// Runtime service imports must remain value imports for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { GradeBandsService } from './grade-bands.service';
import { OfferDecisionService } from './offer-decision.service';
import { ReassignService } from './reassign.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { AuditAction } from '../common/decorators/audit-action.decorator';

export class GradeBandDto {
  @IsOptional() @IsUUID() gradeId?: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional() @IsNumber() minMonthlyBase?: number;
  @IsOptional() @IsNumber() maxMonthlyBase?: number;
  @IsOptional() @IsIn(['Active', 'Inactive']) status?: 'Active' | 'Inactive';
}
export class DecisionAllowanceDto {
  @IsOptional() @IsString() @MaxLength(64) id?: string;
  @IsString() @MaxLength(150) name!: string;
  @IsNumber() @Min(0) amount!: number;
  @IsOptional() @IsIn(['Monthly', 'Annual', 'Once']) frequency?: 'Monthly' | 'Annual' | 'Once';
}
export class DecisionComponentDto {
  @IsOptional() @IsString() @MaxLength(64) id?: string;
  @IsIn(['Salary', 'Allowance', 'Benefit']) type!: 'Salary' | 'Allowance' | 'Benefit';
  @IsString() @MaxLength(150) name!: string;
  @IsNumber() @Min(0) amount!: number;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional() @IsIn(['Monthly', 'Annual', 'Once']) frequency?: 'Monthly' | 'Annual' | 'Once';
  @IsOptional() @IsBoolean() isTaxable?: boolean;
}
/**
 * B2-15: FLAT body only: {decision, reason?, basePay?, allowances?[{name, amount, frequency?}], currency?, components?, expectedUpdatedAt?, expectedVersionNumber?, confirmCompensationChange?}.
 * A nested {pay:{...}} is rejected: 400 VALIDATION_ERROR, field "pay".
 */
export class ManagerDecisionDto {
  @IsIn(['Approve', 'Reject', 'RequestChanges']) decision!: 'Approve' | 'Reject' | 'RequestChanges';
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
  /** M3: Approve may carry the pay (monthly base + allowances or structured components); needs OFFER_PAY_VIEW (403 otherwise). */
  @IsOptional() @IsNumber() @Min(0) basePay?: number;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => DecisionAllowanceDto) allowances?: DecisionAllowanceDto[];
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => DecisionComponentDto) components?: DecisionComponentDto[];
  @IsOptional() @IsDateString() expectedUpdatedAt?: string;
  @IsOptional() @IsInt() @Min(1) expectedVersionNumber?: number;
  @IsOptional() @IsInt() @Min(1) expectedLockVersion?: number;
  @IsOptional() @IsBoolean() confirmCompensationChange?: boolean;
}
export class ReassignFilesDto {
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) applicationIds?: string[];
  @IsOptional() @IsUUID() fromUserId?: string;
  @IsUUID() toUserId!: string;
  /** M2-M4: a value from master data 'reassign-reasons' (or "Other" + note). */
  @IsString() @MaxLength(1000) reason!: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

@UseGuards(JwtAuthGuard)
@Controller()
export class ManagerDecisionController {
  constructor(
    private readonly bands: GradeBandsService,
    private readonly decisions: OfferDecisionService,
    private readonly reassignments: ReassignService,
  ) {}

  @Get('master-data/grade-bands')
  @RequirePermissions('MASTER_DATA_VIEW')
  listBands(@CurrentUser() user: AuthUser, @Query('includeInactive') includeInactive?: string) {
    return this.bands.list(user, includeInactive === 'true');
  }

  @Post('master-data/grade-bands')
  @RequirePermissions('MASTER_DATA_MANAGE')
  @AuditAction('GRADE_BAND_CREATE')
  createBand(@CurrentUser() user: AuthUser, @Body() dto: GradeBandDto) {
    return this.bands.create(user, dto);
  }

  @Patch('master-data/grade-bands/:id')
  @RequirePermissions('MASTER_DATA_MANAGE')
  @AuditAction('GRADE_BAND_UPDATE')
  updateBand(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: GradeBandDto) {
    return this.bands.update(user, id, dto);
  }

  /** No delete: deactivates. */
  @Delete('master-data/grade-bands/:id')
  @RequirePermissions('MASTER_DATA_MANAGE')
  @AuditAction('GRADE_BAND_DEACTIVATE')
  deactivateBand(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bands.deactivate(user, id);
  }

  @Post('offers/:id/versions/:versionId/decision')
  @RequirePermissions('APPLICATION_VIEW')
  decide(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string, @Body() dto: ManagerDecisionDto) {
    return this.decisions.decide(user, id, versionId, dto, { requireExplicitConfirmation: true, requireReason: true });
  }

  /** B9 admin override file.reassign (lives here because it routes through B7's reassign logic). Admin-only, audited. */
  @Post('admin/overrides/file-reassign')
  overrideReassign(@CurrentUser() user: AuthUser, @Body() dto: ReassignFilesDto) {
    return this.reassignments.adminOverride(user, dto);
  }

  @Post('files/reassign')
  @RequirePermissions('APPLICATION_VIEW')
  reassign(@CurrentUser() user: AuthUser, @Body() dto: ReassignFilesDto) {
    return this.reassignments.reassign(user, dto);
  }
}
