import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { createReadStream } from 'node:fs';
// DTO classes must remain runtime imports for Nest metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { InterviewsService } from './interviews.service';
import { SelfScheduleService } from './self-schedule.service';
import {
  CreateInterviewDto,
  UpdateInterviewDto,
  ResolveNoShowDto,
  SubmitScorecardDto,
  ReviseScorecardDto,
  InterviewQueryDto,
  CheckAvailabilityDto,
  GenerateSelfScheduleDto,
  UpdateInterviewResponseDto,
} from './interviews.dto';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TenantScopedGuard } from '../common/guards/tenant-scoped.guard';
import { AllowInterviewAttendee, TenantResource } from '../common/decorators/tenant-resource.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { AuditAction } from '../common/decorators/audit-action.decorator';
import { safeDownloadFilename } from '../common/http/content-disposition';
import type { AuthUser } from '@recruitflow/contracts';

@UseGuards(JwtAuthGuard)
@Controller('interviews')
export class InterviewsController {
  constructor(
    private readonly interviewsService: InterviewsService,
    private readonly selfScheduleService: SelfScheduleService,
  ) {}

  @Get()
  @RequirePermissions('VACANCY_VIEW')
  listInterviews(
    @CurrentUser() user: AuthUser,
    @Query() query: InterviewQueryDto,
  ) {
    return this.interviewsService.listInterviews(user.organizationId, query, user);
  }

  @Post('availability')
  @RequirePermissions('VACANCY_VIEW')
  checkAvailability(
    @CurrentUser() user: AuthUser,
    @Body() body: CheckAvailabilityDto,
  ) {
    return this.interviewsService.getAvailability(
      user.organizationId,
      body.attendeeUserIds,
      body.scheduledStart,
      body.scheduledEnd,
      body.excludeInterviewId,
      user,
    );
  }

  @Post('self-schedule-link')
  @RequirePermissions('APPLICATION_MOVE_STAGE')
  @AuditAction('INTERVIEW_GENERATE_SELF_SCHEDULE')
  generateSelfScheduleLink(
    @CurrentUser() user: AuthUser,
    @Body() body: GenerateSelfScheduleDto,
  ) {
    return this.selfScheduleService.createInvitationLink(user.organizationId, body, user);
  }

  @Get('application/:applicationId/readiness')
  @RequirePermissions('VACANCY_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'application', param: 'applicationId' })
  getApplicationInterviewReadiness(
    @CurrentUser() user: AuthUser,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
  ) {
    return this.interviewsService.getApplicationInterviewReadiness(user.organizationId, applicationId, user);
  }

  @Get(':id')
  @RequirePermissions('VACANCY_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  @AllowInterviewAttendee()
  getInterview(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.interviewsService.getInterview(user.organizationId, id, user);
  }

  @Get(':id/ics')
  @RequirePermissions('VACANCY_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  @AllowInterviewAttendee()
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="interview.ics"')
  getInterviewIcs(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.interviewsService.getInterviewIcs(user.organizationId, id, user);
  }

  @Post()
  @RequirePermissions('APPLICATION_MOVE_STAGE')
  @AuditAction('INTERVIEW_SCHEDULE')
  createInterview(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateInterviewDto,
  ) {
    return this.interviewsService.createInterview(user.organizationId, body, user);
  }

  @Patch(':id')
  @RequirePermissions('APPLICATION_MOVE_STAGE')
  @AuditAction('INTERVIEW_UPDATE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  updateInterview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateInterviewDto,
  ) {
    return this.interviewsService.updateInterview(user.organizationId, id, body, user);
  }

  @Post(':id/no-show-resolution')
  @RequirePermissions('APPLICATION_MOVE_STAGE')
  @AuditAction('INTERVIEW_NOSHOW_DECISION')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  resolveNoShow(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveNoShowDto,
  ) {
    return this.interviewsService.resolveNoShow(user.organizationId, id, body, user);
  }

  @Post(':id/response')
  @RequirePermissions('VACANCY_VIEW')
  @AuditAction('INTERVIEW_RESPONSE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  @AllowInterviewAttendee()
  respondToInterview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateInterviewResponseDto,
  ) {
    return this.interviewsService.respondToInterview(user.organizationId, id, user.userId, body, user);
  }

  @Get(':id/scorecard')
  @RequirePermissions('VACANCY_VIEW')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  @AllowInterviewAttendee()
  getScorecards(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.interviewsService.getScorecards(user.organizationId, id, user);
  }

  @Get(':id/cv')
  @RequirePermissions('VACANCY_VIEW')
  @AuditAction('INTERVIEW_CV_DOWNLOAD')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  @AllowInterviewAttendee()
  async getCandidateCv(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const file = await this.interviewsService.getCandidateCvFile(user.organizationId, id);
    return new StreamableFile(createReadStream(file.path), {
      type: file.mimeType,
      disposition: `attachment; filename="${safeDownloadFilename(file.fileName)}"`,
    });
  }

  /** E3: owner-only nudge to interviewers with a missing scorecard; at most one per interview per day (409). */
  @Post(':id/scorecard-reminder')
  @RequirePermissions('VACANCY_VIEW')
  @AuditAction('SCORECARD_REMINDER_SEND')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  sendScorecardReminder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.interviewsService.sendScorecardReminder(user.organizationId, id, user);
  }

  /** B5: revise a submitted scorecard (new revision with a reason). */
  @Post(':id/scorecard/revisions')
  @RequirePermissions('VACANCY_VIEW')
  @AuditAction('SCORECARD_REVISE')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  @AllowInterviewAttendee()
  reviseScorecard(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReviseScorecardDto,
  ) {
    return this.interviewsService.reviseScorecard(user.organizationId, id, user.userId, body, user);
  }

  @Post(':id/scorecard')
  @RequirePermissions('VACANCY_VIEW')
  @AuditAction('SCORECARD_SUBMIT')
  @UseGuards(TenantScopedGuard)
  @TenantResource({ resource: 'interview', param: 'id' })
  @AllowInterviewAttendee()
  submitScorecard(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SubmitScorecardDto,
  ) {
    return this.interviewsService.submitScorecard(
      user.organizationId,
      id,
      user.userId,
      body,
      user,
    );
  }
}
