import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { HiringService } from './hiring.service';
import {
  CreateHiringCaseDto,
  UpdateComplianceDto,
  FinalApprovalDto,
  JoiningUpdateDto,
  UpdatePlannedJoiningDateDto,
} from './hiring.dto';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TenantScopedGuard } from '../common/guards/tenant-scoped.guard';
import { AllowFileApprover, AllowLicenseCheck, TenantResource } from '../common/decorators/tenant-resource.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthUser } from '@recruitflow/contracts';
import { RequireAnyPermissions, RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { AuditAction } from '../common/decorators/audit-action.decorator';

@UseGuards(JwtAuthGuard)
@Controller('hiring')
export class HiringController {
  constructor(private readonly hiringService: HiringService) {}

  @Post()
  @RequirePermissions('CANDIDATE_EDIT')
  @AuditAction('HIRING_CASE_CREATE')
  createHiringCase(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateHiringCaseDto,
  ) {
    return this.hiringService.createHiringCase(user.organizationId, dto, user);
  }

  @Get('metrics')
  @RequirePermissions('APPLICATION_VIEW')
  getMetrics(@CurrentUser() user: AuthUser) {
    return this.hiringService.getMetrics(user.organizationId, user);
  }

  /** Ticket 05: Expected joiners forecast for this month and next month with drill-down items. */
  @Get('forecast')
  @RequirePermissions('APPLICATION_VIEW')
  getForecast(
    @CurrentUser() user: AuthUser,
    @Query('branchId') branchId?: string,
    @Query('asOf') asOf?: string,
  ) {
    return this.hiringService.getJoiningForecast(user.organizationId, user, {
      ...(branchId?.trim() ? { branchId: branchId.trim() } : {}),
      ...(asOf?.trim() ? { asOf: asOf.trim() } : {}),
    });
  }

  @Get('final-approvals')
  @RequireAnyPermissions('FINAL_HIRING_APPROVAL', 'VACANCY_APPROVE', 'OFFER_APPROVE')
  getFinalApprovalInbox(@CurrentUser() user: AuthUser) {
    return this.hiringService.getFinalApprovalInbox(user.organizationId, user);
  }

  @Get()
  @RequireAnyPermissions('APPLICATION_VIEW', 'LICENSE_CHECK')
  listHiringCases(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('applicationId') applicationId?: string,
  ) {
    // B5 follow-up: filter by file. A malformed id matches nothing (no DB uuid error).
    if (applicationId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(applicationId.trim())) return [];
    return this.hiringService.listHiringCases(user.organizationId, status, user, applicationId?.trim() || undefined);
  }

  @Get(':id')
  @RequireAnyPermissions('APPLICATION_VIEW', 'APPROVE_OFFERS', 'FINAL_HIRING_APPROVAL', 'LICENSE_CHECK')
  @AllowFileApprover()
  @AllowLicenseCheck()
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'hiringCase', param: 'id' })
  getHiringCase(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.hiringService.getHiringCase(user.organizationId, id, user);
  }

  @Patch(':id/compliance/:reqId')
  @RequireAnyPermissions('CANDIDATE_EDIT', 'LICENSE_CHECK')
  @AllowLicenseCheck()
  @AuditAction('HIRING_COMPLIANCE_UPDATE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'hiringCase', param: 'id' })
  updateCompliance(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('reqId', ParseUUIDPipe) reqId: string,
    @Body() dto: UpdateComplianceDto,
  ) {
    return this.hiringService.updateCompliance(
      user.organizationId,
      id,
      reqId,
      dto,
      user,
    );
  }

  @Post(':id/submit')
  @RequirePermissions('CANDIDATE_EDIT')
  @AuditAction('HIRING_FINAL_APPROVAL_SUBMIT')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'hiringCase', param: 'id' })
  submitForFinalApproval(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.hiringService.submitForFinalApproval(user.organizationId, id, user);
  }

  @Post(':id/final-approval')
  @RequireAnyPermissions('FINAL_HIRING_APPROVAL', 'VACANCY_APPROVE', 'OFFER_APPROVE')
  @AuditAction('HIRING_FINAL_APPROVAL_DECIDE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'hiringCase', param: 'id' })
  // B1 follow-up: the pending final-hire approver records their decision on the
  // case they are approving (the approval act itself, checked again in the
  // service). No other write on the file is opened to approvers.
  @AllowFileApprover()
  decideFinalApproval(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FinalApprovalDto,
  ) {
    return this.hiringService.decideFinalApproval(user.organizationId, id, dto, user);
  }

  @Post(':id/joining')
  @RequirePermissions('RECORD_ACTUAL_JOINING')
  @AuditAction('HIRING_JOINING_UPDATE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'hiringCase', param: 'id' })
  confirmJoining(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: JoiningUpdateDto,
  ) {
    return this.hiringService.confirmJoining(user.organizationId, id, dto, user, {
      requirePostponeReason: true,
    });
  }

  /** Meeting notes 2026-11-25 (item 4): edit only the expected joining date. */
  @Patch(':id/planned-joining-date')
  @RequirePermissions('CANDIDATE_EDIT')
  @AuditAction('HIRING_PLANNED_JOINING_UPDATE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'hiringCase', param: 'id' })
  updatePlannedJoiningDate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlannedJoiningDateDto,
  ) {
    return this.hiringService.updatePlannedJoiningDate(user.organizationId, id, dto, user);
  }
}
