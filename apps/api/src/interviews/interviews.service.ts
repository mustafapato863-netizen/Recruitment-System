import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
import type {
  Interview,
  InterviewDisplayStatus,
  InterviewStatus,
  InterviewType,
  InterviewScorecardCriterionRating,
  InterviewScorecardItem,
  InterviewerConflict,
  AvailabilityResult,
  LightweightReadinessSummary,
  MissingScorecardItem,
} from '@recruitflow/contracts';
import { MatchingService } from '../matching/matching.service';
import { PrismaService } from '../database/prisma.service';
// Runtime service import must remain a value import for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { NotificationsService } from '../notifications/notifications.service';
import { WorkflowReadinessService } from '../applications/workflow-readiness.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type {
  CreateInterviewDto,
  InterviewQueryDto,
  ResolveNoShowDto,
  SubmitScorecardDto,
  ReviseScorecardDto,
  UpdateInterviewDto,
  UpdateInterviewResponseDto,
} from './interviews.dto';
import { generateIcsCalendar } from './ics-generator';
import { lockInterviewSlots } from './interview-locks';
import { ACCEPTING_JOB_STATUSES, CLOSED_APPLICATION_STAGES } from '../vacancy-core/vacancy-lifecycle';
import { lockVacancyLifecycleByApplication } from '../vacancy-core/vacancy-lifecycle-lock.helper';
import {
  evaluateInterviewReadiness,
  formatNoShowDecisionNote,
  parseNoShowDecisionNote,
  resolveActiveInterviewType,
  scorecardState,
  validateInterviewRoom,
  type InterviewReadinessEvaluation,
  type NoShowResolutionRecord,
  type PipelineStageRoundInput,
} from './interview-rules';
// Runtime service import must remain a value import for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { AccessControlService } from '../access-control/access-control.service';
import { DocumentsService } from '../documents/documents.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { AuthUser, MyInterviewScope, MyInterviewScorecardStatus, MyInterviewsResponse } from '@recruitflow/contracts';
import { loadAccessProfile } from '../common/access/file-access';

/** RSVP result for an attendee who does not own the file (no interview detail). */
export interface InterviewRsvpReceipt {
  id: string;
  response: string;
  redacted: true;
}

export interface InterviewWithReadiness extends Interview {
  roundName?: string;
  scorecardRoute?: string;
  missingScorecards?: MissingScorecardItem[];
  missingScorecardCount?: number;
  readinessSummary?: LightweightReadinessSummary | null;
}

export interface ApplicationInterviewReadiness extends InterviewReadinessEvaluation {
  applicationId: string;
}

function metadataRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function metadataString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : undefined;
}

function summarizeCandidateHistory(value: unknown, fields: string[]): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.flatMap((item) => {
    const row = metadataRecord(item);
    if (!row) return [];
    const parts = fields.map((field) => metadataString(row[field])).filter((part): part is string => Boolean(part));
    return parts.length ? [parts.join(' · ')] : [];
  });
  return entries.length ? entries.slice(0, 5).join('; ') : undefined;
}

const SGH_CORE_CRITERIA = [
  'sgh_hr_empathy', 'sgh_hr_diversity', 'sgh_hr_integrity', 'sgh_hr_excellence',
  'sgh_hr_ownership', 'sgh_hr_teamwork', 'sgh_hr_improvement', 'sgh_tech_knowledge',
  'sgh_tech_duties', 'sgh_tech_systems', 'sgh_tech_judgment', 'sgh_tech_planning',
] as const;

function validateSghScorecard(dto: {
  hrEvidence?: string;
  hrRecommendation?: string | null;
  technicalRecommendation?: string | null;
  technicalNotes?: string;
  finalDecision?: string | null;
  decisionSummary?: string | null;
  furtherValidation?: string[];
  furtherValidationOther?: string;
  nextStep?: string | null;
  nextStepOwnerId?: string | null;
  followUpAt?: string | null;
  criteriaRatings?: Array<{ criterionKey: string; rating?: number | null; notObserved?: boolean }>;
}) {
  if (!dto.hrEvidence?.trim() || !dto.technicalNotes?.trim() || !dto.decisionSummary?.trim()
    || !dto.hrRecommendation || !dto.technicalRecommendation || !dto.finalDecision) {
    throw new BadRequestException('Complete the HR and technical assessments, recommendations, and decision rationale before submitting.');
  }
  const ratings = new Map((dto.criteriaRatings ?? []).map((item) => [item.criterionKey, item]));
  if (SGH_CORE_CRITERIA.some((key) => !ratings.get(key)?.notObserved && !ratings.get(key)?.rating)) {
    throw new BadRequestException('Rate every SGH criterion or mark it Not observed before submitting.');
  }
  const checks = dto.furtherValidation ?? [];
  if (!checks.length || (checks.includes('None') && checks.length > 1)) {
    throw new BadRequestException('Choose None or one or more further validation steps.');
  }
  if (checks.includes('Other') && !dto.furtherValidationOther?.trim()) {
    throw new BadRequestException('Describe the additional validation required.');
  }
  if (dto.finalDecision === 'Select with conditions' || dto.nextStep?.trim() || dto.nextStepOwnerId || dto.followUpAt) {
    if (!dto.nextStep?.trim() || !dto.nextStepOwnerId || !dto.followUpAt) {
      throw new BadRequestException('A next action, owner, and target date are required for a conditional selection or scheduled follow-up.');
    }
  }
}

@Injectable()
export class InterviewsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly accessControl: AccessControlService,
    @Optional() @Inject(DocumentsService) private readonly documents?: DocumentsService,
    @Optional() @Inject(MatchingService) private readonly matching?: MatchingService,
    @Optional() @Inject(WorkflowReadinessService) private readonly readiness?: WorkflowReadinessService,
  ) {}

  private async isNarrowInterview(user: AuthUser): Promise<boolean> {
    const profile = await loadAccessProfile(this.prisma, user);
    return !profile.isOversight && !profile.permissions.includes('APPLICATION_VIEW');
  }

  async listInterviews(
    organizationId: string,
    query: InterviewQueryDto,
    user?: AuthUser,
  ): Promise<InterviewWithReadiness[]> {
    const where: Prisma.InterviewWhereInput = { organizationId };
    const narrow = user ? await this.isNarrowInterview(user) : false;
    const applicationWhere: Prisma.ApplicationWhereInput = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    if (query.candidateId) applicationWhere.candidateId = query.candidateId;
    if (query.vacancyId) applicationWhere.vacancyId = query.vacancyId;
    if (narrow && user) {
      where.attendees = { some: { userId: user.userId } };
      where.application = {
        organizationId,
        ...(query.candidateId ? { candidateId: query.candidateId } : {}),
        ...(query.vacancyId ? { vacancyId: query.vacancyId } : {}),
      };
    } else {
      where.application = applicationWhere;
    }

    if (query.applicationId) where.applicationId = query.applicationId;
    if (query.status) where.status = query.status;
    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } },
        { interviewCode: { contains: term, mode: 'insensitive' } },
        { application: { candidate: { firstName: { contains: term, mode: 'insensitive' } } } },
        { application: { candidate: { lastName: { contains: term, mode: 'insensitive' } } } },
      ];
    }

    const items = await this.prisma.interview.findMany({
      where,
      include: {
        application: {
          include: {
            candidate: true,
            screeningLogs: { orderBy: { screenedAt: 'desc' }, take: 1, select: { noticePeriodDays: true } },
            vacancy: { include: { position: true, branch: true } },
          },
        },
        attendees: { include: { user: true } },
        scorecards: { where: { nextRevision: { is: null } }, include: { interviewer: true, ratings: true } },
      },
      orderBy: { scheduledStart: 'asc' },
    });

    const readinessMap = !narrow && this.readiness && items.length > 0
      ? await this.readiness.computeBatchForApplications(organizationId, items.map((i) => i.applicationId))
      : null;

    return items.map((item) => {
      const view = this.toInterview(item);
      if (narrow && user) return assignedInterviewView(view, user.userId);
      if (readinessMap && this.readiness) {
        const summary = readinessMap.get(item.applicationId);
        return {
          ...view,
          readinessSummary: summary ? this.readiness.toLightweight(summary) : null,
        };
      }
      return view;
    });
  }

  /**
   * GET /me/interviews (B1 follow-up, QA BUG-4; shape per the #7 contract):
   * interviews the caller attends. Candidate name and position title only;
   * no CV, notes, contact details, salary, documents or stage history.
   * upcoming = scheduledEnd >= now (ascending); past = scheduledEnd < now (descending).
   */
  async listMyInterviews(organizationId: string, userId: string, scope: MyInterviewScope, now = new Date()): Promise<MyInterviewsResponse> {
    const rows = await this.prisma.interview.findMany({
      where: {
        organizationId,
        attendees: { some: { userId } },
        scheduledEnd: scope === 'upcoming' ? { gte: now } : { lt: now },
      },
      select: {
        id: true, title: true, interviewType: true, status: true, scheduledStart: true, scheduledEnd: true, timezone: true, locationUrl: true, roomName: true,
        application: { select: { candidate: { select: { firstName: true, lastName: true } }, vacancy: { select: { position: { select: { title: true } } } } } },
        attendees: { where: { userId }, select: { response: true } },
        scorecards: { where: { interviewerId: userId }, select: { status: true }, orderBy: { revision: 'desc' }, take: 1 },
      },
      orderBy: { scheduledEnd: scope === 'upcoming' ? 'asc' : 'desc' },
    });
    return {
      data: rows.map((row) => {
        const card = row.scorecards[0];
        // B5: latest revision's status (Draft | Submitted).
        const scorecardStatus: MyInterviewScorecardStatus = !card ? 'missing' : card.status === 'Submitted' ? 'submitted' : 'draft';
        const candidate = row.application?.candidate;
        return {
          id: row.id,
          title: row.title,
          interviewType: row.interviewType,
          scheduledStart: row.scheduledStart.toISOString(),
          scheduledEnd: row.scheduledEnd.toISOString(),
          timezone: row.timezone,
          candidateName: candidate ? `${candidate.firstName} ${candidate.lastName}`.trim() : null,
          positionTitle: row.application?.vacancy?.position?.title ?? null,
          locationUrl: row.locationUrl ?? null,
          roomName: row.roomName ?? null,
          myResponse: row.attendees[0]?.response ?? 'Accepted',
          scorecardStatus,
          status: row.status,
        };
      }),
    };
  }

  async getInterview(organizationId: string, id: string, user?: AuthUser): Promise<InterviewWithReadiness> {
    const narrow = user ? await this.isNarrowInterview(user) : false;
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const interview = await this.prisma.interview.findFirst({
      where: {
        id,
        organizationId,
        ...(narrow && user ? { attendees: { some: { userId: user.userId } } } : { application: visibility }),
      },
      include: {
        application: {
          include: {
            candidate: true,
            screeningLogs: { orderBy: { screenedAt: 'desc' }, take: 1, select: { noticePeriodDays: true } },
            vacancy: { include: { position: true, branch: true } },
          },
        },
        attendees: { include: { user: true } },
        scorecards: { where: { nextRevision: { is: null } }, include: { interviewer: true, ratings: true } },
      },
    });

    if (!interview || interview.organizationId !== organizationId) {
      throw new NotFoundException(`Interview ${id} was not found.`);
    }

    const view = this.toInterview(interview);
    if (narrow && user) return assignedInterviewView(view, user.userId);
    if (this.readiness) {
      const summary = await this.readiness.evaluateForApplication(organizationId, interview.applicationId);
      return {
        ...view,
        readinessSummary: summary ? this.readiness.toLightweight(summary) : null,
      };
    }
    return view;
  }

  async getApplicationInterviewReadiness(
    organizationId: string,
    applicationId: string,
    user?: AuthUser,
  ): Promise<ApplicationInterviewReadiness> {
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const app = await this.prisma.application.findFirst({
      where: { AND: [visibility, { id: applicationId, organizationId }] },
      select: { id: true, organizationId: true },
    });
    if (!app || app.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${applicationId} was not found.`);
    }

    const templatePromise = this.prisma.pipelineTemplate?.findFirst
      ? this.prisma.pipelineTemplate.findFirst({
          where: { organizationId, isDefault: true, status: { not: 'Archived' } },
          include: {
            stages: {
              where: { status: { not: 'Archived' } },
              orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
            },
          },
        })
      : Promise.resolve(null);

    const interviewsPromise = this.prisma.interview.findMany({
      where: { organizationId, applicationId },
      orderBy: { scheduledStart: 'asc' },
      select: {
        id: true,
        title: true,
        interviewType: true,
        stageContext: true,
        status: true,
        scheduledStart: true,
        scheduledEnd: true,
        attendees: { select: { userId: true, response: true, user: { select: { displayName: true } } } },
        scorecards: { where: { nextRevision: { is: null } }, select: { interviewerId: true, status: true } },
      },
    });

    const notesPromise = this.prisma.applicationNote?.findMany
      ? this.prisma.applicationNote.findMany({
          where: {
            organizationId,
            applicationId,
            content: { startsWith: '[No-show Decision:' },
          },
          orderBy: { createdAt: 'asc' },
          select: { content: true },
        })
      : Promise.resolve([] as Array<{ content: string }>);

    const [template, interviews, notes] = await Promise.all([
      templatePromise,
      interviewsPromise,
      notesPromise,
    ]);

    const stages: PipelineStageRoundInput[] = template?.stages ?? [];
    const noShowResolutions: NoShowResolutionRecord[] = [];
    for (const note of notes) {
      const parsed = parseNoShowDecisionNote(note.content);
      if (parsed) noShowResolutions.push(parsed);
    }

    const evaluation = evaluateInterviewReadiness({
      stages,
      interviews,
      noShowResolutions,
    });

    return {
      applicationId,
      ...evaluation,
    };
  }

  async checkConflicts(
    organizationId: string,
    attendeeUserIds: string[],
    start: Date,
    end: Date,
    excludeInterviewId?: string,
    db: Pick<PrismaService, 'interview'> = this.prisma,
  ): Promise<InterviewerConflict[]> {
    if (!attendeeUserIds || attendeeUserIds.length === 0) return [];

    const where: Prisma.InterviewWhereInput = {
      organizationId,
      status: { not: 'Cancelled' },
      scheduledStart: { lt: end },
      scheduledEnd: { gt: start },
      attendees: {
        some: {
          userId: { in: attendeeUserIds },
        },
      },
    };

    if (excludeInterviewId) {
      where.id = { not: excludeInterviewId };
    }

    const conflictingInterviews = await db.interview.findMany({
      where,
      include: {
        attendees: {
          include: { user: true },
        },
      },
    });

    const conflicts: InterviewerConflict[] = [];
    for (const item of conflictingInterviews) {
      for (const att of item.attendees) {
        if (attendeeUserIds.includes(att.userId)) {
          conflicts.push({
            interviewerId: att.userId,
            interviewerName: att.user?.displayName || 'Interviewer',
            interviewId: item.id,
            title: item.title,
            scheduledStart: item.scheduledStart.toISOString(),
            scheduledEnd: item.scheduledEnd.toISOString(),
          });
        }
      }
    }

    return conflicts;
  }

  async getAvailability(
    organizationId: string,
    attendeeUserIds: string[],
    startStr: string,
    endStr: string,
    excludeInterviewId?: string,
    user?: AuthUser,
  ): Promise<AvailabilityResult> {
    const start = new Date(startStr);
    const end = new Date(endStr);
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || start >= end) {
      throw new BadRequestException('Invalid date range for availability check.');
    }

    const rawConflicts = await this.checkConflicts(
      organizationId,
      attendeeUserIds,
      start,
      end,
      excludeInterviewId,
    );

    let conflicts = rawConflicts;
    if (user && rawConflicts.length > 0) {
      const conflictIds = [...new Set(rawConflicts.map((c) => c.interviewId))];
      const visibility = await this.accessControl.getApplicationVisibilityWhere(user);
      const visible = await this.prisma.interview.findMany({
        where: {
          organizationId,
          id: { in: conflictIds },
          OR: [
            { application: visibility },
            { attendees: { some: { userId: user.userId } } },
          ],
        },
        select: { id: true },
      });
      const visibleIds = new Set(visible.map((row) => row.id));
      conflicts = rawConflicts.map((conflict) => (
        visibleIds.has(conflict.interviewId)
          ? conflict
          : { ...conflict, interviewId: '', title: 'Busy (scheduled interview)' }
      ));
    }

    return {
      conflicts,
      hasConflict: conflicts.length > 0,
    };
  }

  async createInterview(
    organizationId: string,
    dto: CreateInterviewDto,
    user?: AuthUser,
  ): Promise<Interview> {
    if (user) await this.accessControl.assertApplicationAccess(user, dto.applicationId);
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const app = await this.prisma.application.findFirst({
      where: { AND: [visibility, { id: dto.applicationId }] },
      include: { candidate: true, vacancy: { include: { position: true } } },
    });

    if (!app || app.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${dto.applicationId} was not found.`);
    }

    const vacancyStatus = app.vacancy?.status;
    if (vacancyStatus && vacancyStatus !== 'Open' && vacancyStatus !== 'Partially Filled') {
      throw new ConflictException(
        vacancyStatus === 'On Hold'
          ? 'This job is on hold and is not open for new interview scheduling.'
          : 'This job is closed and is not open for new interview scheduling.',
      );
    }

    const start = new Date(dto.scheduledStart);
    const end = new Date(dto.scheduledEnd);
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || start >= end) {
      throw new BadRequestException('Scheduled end time must be strictly after start time.');
    }

    const attendeeUserIds = this.panelUserIds(dto);
    const interviewerJobTitle = dto.interviewerJobTitle?.trim() || null;
    // B5 (v2 §7): the interviewer is a user. Free-text names are not accepted.
    if ((dto as { interviewerName?: unknown }).interviewerName) {
      throw new BadRequestException({ code: 'INTERVIEWER_NOT_A_USER', message: 'Interviewers must be users. Pick attendees instead of typing a name.' });
    }
    if (attendeeUserIds.length === 0) {
      throw new BadRequestException({ code: 'INTERVIEWER_REQUIRED', message: 'Add at least one interviewer (an internal user).' });
    }
    const attendees = await this.prisma.user.findMany({
      where: { id: { in: attendeeUserIds }, organizationId, status: 'Active' },
      select: { id: true, jobTitle: true },
    });
    if (attendees.length !== attendeeUserIds.length) {
      throw new BadRequestException({ code: 'INTERVIEWER_NOT_A_USER', message: 'Every interviewer must be an active user in this organization.' });
    }
    const room = validateInterviewRoom({ locationUrl: dto.locationUrl, roomName: dto.roomName });

    const resolvedInterviewType = await resolveActiveInterviewType(this.prisma, organizationId, dto.interviewType);
    const generatedTitle = dto.title?.trim() || `${app.candidate ? `${app.candidate.firstName} ${app.candidate.lastName}` : 'Candidate'} · ${app.vacancy?.position?.title || 'Position'} · ${resolvedInterviewType} Interview`;
    const attendeeProfiles = attendeeUserIds.length > 0
      ? await this.prisma.user.findMany({ where: { id: { in: attendeeUserIds }, organizationId }, select: { id: true, jobTitle: true } })
      : [];
    const attendeeTitles = new Map(attendeeProfiles.map((profile) => [profile.id, profile.jobTitle]));

    const created = await this.prisma.$transaction(async (tx) => {
      // Global lock order: vacancy_requests -> vacancies -> applications -> interviews -> interview slot advisory locks -> code_sequences.
      await lockVacancyLifecycleByApplication(tx, organizationId, dto.applicationId);
      const lockedApp = await tx.application.findFirst({
        where: { id: dto.applicationId, organizationId },
        select: {
          id: true,
          stage: true,
          vacancy: {
            select: {
              status: true,
              vacancyRequest: { select: { status: true } },
            },
          },
        },
      });
      if (!lockedApp) {
        throw new NotFoundException(`Application ${dto.applicationId} was not found.`);
      }
      if (lockedApp.vacancy?.vacancyRequest?.status === 'Cancelled') {
        throw new ConflictException({
          code: 'REQUISITION_CANCELLED',
          message: 'This requisition is cancelled and is not open for new interview scheduling.',
        });
      }
      if (lockedApp.vacancy?.status && !ACCEPTING_JOB_STATUSES.includes(lockedApp.vacancy.status)) {
        throw new ConflictException(
          lockedApp.vacancy.status === 'On Hold'
            ? 'This job is on hold and is not open for new interview scheduling.'
            : 'This job is closed and is not open for new interview scheduling.',
        );
      }
      if (CLOSED_APPLICATION_STAGES.includes(lockedApp.stage)) {
        throw new ConflictException({
          code: 'FILE_CLOSED',
          message: `This file is ${lockedApp.stage} (closed); new interviews cannot be scheduled.`,
        });
      }

      if (attendeeUserIds.length > 0) {
        await lockInterviewSlots(tx, {
          organizationId,
          applicationId: dto.applicationId,
          title: generatedTitle,
          attendeeUserIds,
        });
      }

      if (!dto.allowConflict && attendeeUserIds.length > 0) {
        const conflicts = await this.checkConflicts(organizationId, attendeeUserIds, start, end, undefined, tx);
        if (conflicts.length > 0) {
          const first = conflicts[0];
          const clashName = first?.interviewerName || 'An interviewer';
          const clashTitle = first?.title || 'an interview';
          throw new ConflictException(
            `Schedule clash: ${clashName} already has "${clashTitle}" scheduled during this time. Please choose another slot or enable conflict override.`,
          );
        }
      }

      const interviewCode = await this.nextInterviewCode(tx);

      const item = await tx.interview.create({
        data: {
          organizationId,
          interviewCode,
          applicationId: dto.applicationId,
          title: generatedTitle,
          interviewType: resolvedInterviewType,
          stageContext: dto.stageContext ?? (app.stage === 'Pre-Hire' ? 'Pre-Hire' : 'Interview'),
          scheduledStart: start,
          scheduledEnd: end,
          timezone: dto.timezone?.trim() ?? 'UTC',
          locationUrl: room.locationUrl,
          roomName: room.roomName,
          interviewerJobTitle,
          status: 'Scheduled',
        },
      });

      if (attendeeUserIds.length > 0) {
        await tx.interviewAttendee.createMany({
          data: attendeeUserIds.map((userId) => ({
            interviewId: item.id,
            userId,
            role: 'Interviewer',
            jobTitle: dto.attendeeJobTitles?.[userId]?.trim() || (attendeeUserIds.length === 1 ? dto.interviewerJobTitle?.trim() : undefined) || attendeeTitles.get(userId) || null,
            // A scheduled invite must be explicitly confirmed by each interviewer.
            response: 'Pending',
          })),
        });
        if (tx.task?.createMany && user?.userId) {
          await tx.task.createMany({
            data: attendeeUserIds.map((userId) => ({
              organizationId,
              assigneeUserId: userId,
              createdById: user.userId,
              type: 'ScorecardReview',
              title: `Submit scorecard: ${generatedTitle}`,
              description: `Direct evaluation link: /interviews/${item.id}/scorecard`,
              priority: 'Normal',
              status: 'Open',
              dueAt: end,
              entityType: 'Interview',
              entityId: item.id,
            })),
          });
        }
      }

      // Log to application activity chatter (authorId = null indicates system actor)
      await tx.applicationNote.create({
        data: {
          organizationId,
          applicationId: dto.applicationId,
          authorId: null,
          content: `Scheduled ${resolvedInterviewType} Interview: "${generatedTitle}" for ${start.toLocaleString(
            'en-US',
            { timeZone: dto.timezone || 'Asia/Riyadh' },
          )}.`,
        },
      });

      return tx.interview.findUniqueOrThrow({
        where: { id: item.id },
        include: {
          application: {
            include: {
              candidate: true,
              screeningLogs: { orderBy: { screenedAt: 'desc' }, take: 1, select: { noticePeriodDays: true } },
              vacancy: { include: { position: true, branch: true } },
            },
          },
          attendees: { include: { user: true } },
          scorecards: { where: { nextRevision: { is: null } }, include: { interviewer: true, ratings: true } },
        },
      });
    });

    return this.toInterview(created);
  }

  async updateInterview(
    organizationId: string,
    id: string,
    dto: UpdateInterviewDto,
    user?: AuthUser,
  ): Promise<Interview> {
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const existing = await this.prisma.interview.findFirst({
      where: { id, organizationId, application: visibility },
      include: {
        attendees: true,
        application: { include: { candidate: true } },
      },
    });

    if (!existing || existing.organizationId !== organizationId) {
      throw new NotFoundException(`Interview ${id} was not found.`);
    }

    const hasDateChange = dto.scheduledStart !== undefined || dto.scheduledEnd !== undefined;
    const hasScheduleChange = hasDateChange || dto.status === 'Rescheduled';
    const panelProvided = (dto as { attendeeUserIds?: unknown }).attendeeUserIds !== undefined
      || (dto as { interviewerIds?: unknown }).interviewerIds !== undefined;
    const requestedPanelIds = this.panelUserIds(dto);
    const closedInterview = existing.status === 'Completed' || existing.status === 'Cancelled' || existing.status === 'No-show';
    if (closedInterview && hasScheduleChange) {
      throw new BadRequestException('Completed, no-show, or cancelled interviews cannot be rescheduled. Create a new interview instead.');
    }
    if (closedInterview && dto.status && dto.status !== existing.status) {
      throw new BadRequestException(`A ${existing.status.toLowerCase()} interview cannot change status.`);
    }
    const decisionNoteTrimmed = dto.decisionNotes?.trim();
    if (dto.noShowResolution && (!decisionNoteTrimmed || decisionNoteTrimmed.length < 3)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'decisionNotes',
        fields: { decisionNotes: ['Document a decision note (at least 3 characters) when resolving a no-show interview.'] },
        message: 'Document a decision note before recording a no-show resolution.',
      });
    }
    if (dto.decisionNotes !== undefined && decisionNoteTrimmed !== undefined && decisionNoteTrimmed.length > 0 && decisionNoteTrimmed.length < 3) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'decisionNotes',
        fields: { decisionNotes: ['Decision notes must be at least 3 characters.'] },
        message: 'Decision notes must be at least 3 characters.',
      });
    }
    if ((dto.decisionNotes || dto.noShowResolution) && dto.status !== 'No-show' && existing.status !== 'No-show') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'noShowResolution',
        message: 'No-show resolution notes apply only to No-show interviews.',
      });
    }
    if (!closedInterview && panelProvided && requestedPanelIds.length === 0) {
      throw new BadRequestException({ code: 'INTERVIEWER_REQUIRED', message: 'Add at least one interviewer (an internal user).' });
    }

    const dataToUpdate: Prisma.InterviewUpdateInput = {};
    if (dto.title) dataToUpdate.title = dto.title.trim();
    if (dto.interviewType !== undefined) {
      dataToUpdate.interviewType = await resolveActiveInterviewType(this.prisma, organizationId, dto.interviewType, {
        allowUnchanged: existing.interviewType,
      });
    }
    if (dto.stageContext !== undefined) dataToUpdate.stageContext = dto.stageContext;

    const newStart = dto.scheduledStart ? new Date(dto.scheduledStart) : existing.scheduledStart;
    const newEnd = dto.scheduledEnd ? new Date(dto.scheduledEnd) : existing.scheduledEnd;
    const activeAttendees = existing.attendees.filter((attendee) => attendee.response !== 'Removed');
    const addedAttendeeIds = closedInterview
      ? []
      : requestedPanelIds.filter((attendeeId) => !activeAttendees.some((attendee) => attendee.userId === attendeeId));
    const removedAttendeeIds = !closedInterview && panelProvided
      ? activeAttendees.map((attendee) => attendee.userId).filter((uid) => !requestedPanelIds.includes(uid))
      : [];
    if (removedAttendeeIds.length > 0 && this.prisma.interviewScorecard?.count) {
      const submittedRemoved = await this.prisma.interviewScorecard.count({
        where: { interviewId: id, interviewerId: { in: removedAttendeeIds }, status: 'Submitted' },
      });
      if (submittedRemoved > 0) {
        throw new ConflictException({
          code: 'SCORECARD_ALREADY_SUBMITTED',
          message: 'An interviewer who has already submitted a scorecard cannot be removed from this interview panel.',
        });
      }
    }
    const addedProfiles = addedAttendeeIds.length === 0
      ? []
      : await this.prisma.user.findMany({
        where: { id: { in: addedAttendeeIds }, organizationId, status: 'Active' },
        select: { id: true, jobTitle: true },
      });
    if (addedProfiles.length !== addedAttendeeIds.length) {
      throw new BadRequestException({ code: 'INTERVIEWER_NOT_A_USER', message: 'Every interviewer must be an active user in this organization.' });
    }

    if (dto.scheduledStart || dto.scheduledEnd) {
      if (newStart >= newEnd) {
        throw new BadRequestException('Scheduled end time must be strictly after start time.');
      }

      dataToUpdate.scheduledStart = newStart;
      dataToUpdate.scheduledEnd = newEnd;
      if (!dto.status) dataToUpdate.status = 'Rescheduled';
    }

    const conflictAttendeeIds = [...new Set([...existing.attendees.map((attendee) => attendee.userId), ...addedAttendeeIds])];

    if (dto.locationUrl !== undefined || dto.roomName !== undefined) {
      const current = await this.prisma.interview.findFirst({ where: { id, organizationId }, select: { locationUrl: true, roomName: true } });
      const room = validateInterviewRoom({
        locationUrl: dto.locationUrl !== undefined ? dto.locationUrl : current?.locationUrl,
        roomName: dto.roomName !== undefined ? dto.roomName : current?.roomName,
      });
      dataToUpdate.locationUrl = room.locationUrl;
      dataToUpdate.roomName = room.roomName;
    }

    if (dto.status === 'Completed') {
      if ((newStart && new Date(newStart).getTime() > Date.now()) || (newEnd && new Date(newEnd).getTime() > Date.now())) {
        throw new BadRequestException('A future interview cannot be marked Completed before it takes place.');
      }
      const [attendeeCount, submittedCount] = await Promise.all([
        this.prisma.interviewAttendee.count({ where: { interviewId: id, response: { not: 'Removed' } } }),
        this.submittedInterviewerCount(id),
      ]);
      if (attendeeCount === 0 || submittedCount < attendeeCount) {
        throw new BadRequestException('All assigned interviewers must submit ratings and written notes before completing this interview.');
      }
      dataToUpdate.completedAt = existing.completedAt ?? new Date();
    }

    if (dto.status) dataToUpdate.status = dto.status;

    const updated = await this.prisma.$transaction(async (tx) => {
      // Global lock order (step 4 before step 5 lockInterviewSlots; never acquires steps 1-3 here):
      // Lock the interview row first so concurrent cancel/complete/no-show transitions
      // cannot be silently overwritten by a stale reschedule or status update.
      if (typeof tx.$queryRaw === 'function') {
        const lockedRows = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT "status"
          FROM "interviews"
          WHERE "id" = CAST(${id} AS uuid)
            AND "organizationId" = CAST(${organizationId} AS uuid)
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Interview ${id} was not found.`);
        }
        const lockedClosed = locked.status === 'Completed' || locked.status === 'Cancelled' || locked.status === 'No-show';
        if (lockedClosed && hasScheduleChange) {
          throw new ConflictException({
            code: 'INTERVIEW_STATUS_CONFLICT',
            message: 'This interview was concurrently closed or cancelled and cannot be rescheduled.',
          });
        }
        if (lockedClosed && dto.status && dto.status !== locked.status) {
          throw new ConflictException({
            code: 'INTERVIEW_STATUS_CONFLICT',
            message: `This interview is already ${locked.status.toLowerCase()} and cannot change status.`,
          });
        }
      }

      if ((dto.scheduledStart || dto.scheduledEnd) && !dto.allowConflict && conflictAttendeeIds.length > 0) {
        await lockInterviewSlots(tx, {
          organizationId,
          attendeeUserIds: conflictAttendeeIds,
        });
        const conflicts = await this.checkConflicts(
          organizationId,
          conflictAttendeeIds,
          newStart,
          newEnd,
          existing.id,
          tx,
        );
        if (conflicts.length > 0) {
          const first = conflicts[0];
          const clashName = first?.interviewerName || 'An interviewer';
          const clashTitle = first?.title || 'an interview';
          throw new ConflictException(
            `Reschedule conflict: ${clashName} has an overlapping interview "${clashTitle}".`,
          );
        }
      }

      return tx.interview.update({
        where: { id },
        data: dataToUpdate,
        include: {
          application: {
            include: {
              candidate: true,
              screeningLogs: { orderBy: { screenedAt: 'desc' }, take: 1, select: { noticePeriodDays: true } },
              vacancy: { include: { position: true, branch: true } },
            },
          },
          attendees: { include: { user: true } },
          scorecards: { where: { nextRevision: { is: null } }, include: { interviewer: true, ratings: true } },
        },
      });
    });

    // A new time invalidates previous confirmations. Every panelist must
    // confirm the replacement slot before the interview goes ahead.
    if (hasDateChange) {
      await this.prisma.interviewAttendee.updateMany({
        where: { interviewId: id },
        data: { response: 'Pending' },
      });
      updated.attendees.forEach((attendee) => {
        attendee.response = 'Pending';
      });
    }

    if (removedAttendeeIds.length > 0 && this.prisma.interviewAttendee?.updateMany) {
      await this.prisma.interviewAttendee.updateMany({
        where: { interviewId: id, userId: { in: removedAttendeeIds } },
        data: { response: 'Removed' },
      });
      if (this.prisma.task?.updateMany) {
        await this.prisma.task.updateMany({
          where: { organizationId, entityType: 'Interview', entityId: id, assigneeUserId: { in: removedAttendeeIds }, status: 'Open' },
          data: { status: 'Dismissed' },
        });
      }
      updated.attendees = updated.attendees.filter((a) => !removedAttendeeIds.includes(a.userId));
    }

    if (addedAttendeeIds.length > 0) {
      const titles = new Map(addedProfiles.map((profile) => [profile.id, profile.jobTitle]));
      const removedExistingIds = new Set(
        existing.attendees.filter((a) => a.response === 'Removed').map((a) => a.userId),
      );
      const toReactivate = addedAttendeeIds.filter((uid) => removedExistingIds.has(uid));
      const toCreate = addedAttendeeIds.filter((uid) => !removedExistingIds.has(uid));
      if (toReactivate.length > 0 && this.prisma.interviewAttendee?.updateMany) {
        await this.prisma.interviewAttendee.updateMany({
          where: { interviewId: id, userId: { in: toReactivate } },
          data: { response: 'Pending' },
        });
      }
      if (toCreate.length > 0) {
        await this.prisma.interviewAttendee.createMany({
          data: toCreate.map((userId) => ({
            interviewId: id,
            userId,
            role: 'Interviewer',
            jobTitle: titles.get(userId) || null,
            response: 'Pending',
          })),
        });
      }
      if (this.prisma.task?.createMany && user?.userId) {
        await this.prisma.task.createMany({
          data: addedAttendeeIds.map((userId) => ({
            organizationId,
            assigneeUserId: userId,
            createdById: user.userId,
            type: 'ScorecardReview',
            title: `Submit scorecard: ${updated.title}`,
            description: `Direct evaluation link: /interviews/${id}/scorecard`,
            priority: 'Normal',
            status: 'Open',
            dueAt: updated.scheduledEnd,
            entityType: 'Interview',
            entityId: id,
          })),
        });
      }
      updated.attendees = await this.prisma.interviewAttendee.findMany({
        where: { interviewId: id },
        include: { user: true },
      });
    }

    // Handle cancellation or rescheduling chatter notes and notifications
    if (dto.status === 'Cancelled') {
      const reasonText = dto.cancellationReason ? ` Reason: ${dto.cancellationReason}` : '';
      await this.prisma.applicationNote.create({
        data: {
          organizationId,
          applicationId: updated.applicationId,
          authorId: null,
          content: `Cancelled Interview "${updated.title}".${reasonText}`,
        },
      });

      for (const attendee of updated.attendees) {
        await this.notifications.create({
          organizationId,
          recipientUserId: attendee.userId,
          type: 'InterviewCancelled',
          title: 'Interview Cancelled',
          message: `Interview "${updated.title}" scheduled for ${updated.scheduledStart.toISOString()} has been cancelled.${reasonText}`,
          entityType: 'Interview',
          entityId: updated.id,
        });
      }
    } else if (dto.status === 'Rescheduled' || dto.scheduledStart || dto.scheduledEnd) {
      const reasonText = dto.rescheduleReason ? ` Reason: ${dto.rescheduleReason}` : '';
      await this.prisma.applicationNote.create({
        data: {
          organizationId,
          applicationId: updated.applicationId,
          authorId: null,
          content: `Rescheduled Interview "${updated.title}" to ${updated.scheduledStart.toUTCString()}.${reasonText}`,
        },
      });

      for (const attendee of updated.attendees) {
        await this.notifications.create({
          organizationId,
          recipientUserId: attendee.userId,
          type: 'InterviewRescheduled',
          title: 'Interview Rescheduled',
          message: `Interview "${updated.title}" has been moved to ${updated.scheduledStart.toISOString()}.${reasonText}`,
          entityType: 'Interview',
          entityId: updated.id,
        });
      }
    } else if (dto.status === 'No-show' || (existing.status === 'No-show' && decisionNoteTrimmed)) {
      if (dto.status === 'No-show' && existing.status !== 'No-show') {
        await this.prisma.applicationNote.create({
          data: {
            organizationId,
            applicationId: updated.applicationId,
            authorId: null,
            content: `No-show for interview "${updated.title}".`,
          },
        });
      }
      if (decisionNoteTrimmed) {
        const resolution = dto.noShowResolution ?? 'Proceed';
        await this.prisma.applicationNote.create({
          data: {
            organizationId,
            applicationId: updated.applicationId,
            authorId: user?.userId ?? null,
            content: formatNoShowDecisionNote(updated.id, resolution, decisionNoteTrimmed),
          },
        });
        if (this.prisma.auditLog?.create) {
          await this.prisma.auditLog.create({
            data: {
              organizationId,
              actorUserId: user?.userId ?? null,
              action: 'INTERVIEW_NOSHOW_DECISION',
              entityType: 'Interview',
              entityId: updated.id,
              result: 'Success',
              reason: decisionNoteTrimmed,
              afterData: { resolution, applicationId: updated.applicationId },
            },
          });
        }
      }
    }

    await this.notifyCalendarIntegration(organizationId);

    return this.toInterview(updated);
  }

  async resolveNoShow(
    organizationId: string,
    id: string,
    dto: ResolveNoShowDto,
    user?: AuthUser,
  ): Promise<{ id: string; status: string; resolution: 'Reschedule' | 'Proceed' | 'Reject'; decisionNotes: string; recordedAt: string }> {
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const existing = await this.prisma.interview.findFirst({
      where: { id, organizationId, application: visibility },
      select: { id: true, organizationId: true, applicationId: true, status: true, title: true },
    });
    if (!existing || existing.organizationId !== organizationId) {
      throw new NotFoundException(`Interview ${id} was not found.`);
    }
    if (existing.status !== 'No-show') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'status',
        message: 'Only No-show interviews can record a no-show decision.',
      });
    }
    const decisionNotes = dto.decisionNotes?.trim() ?? '';
    if (decisionNotes.length < 3) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        field: 'decisionNotes',
        fields: { decisionNotes: ['Decision notes must be at least 3 characters.'] },
        message: 'Decision notes must be at least 3 characters.',
      });
    }
    const resolution = dto.resolution ?? 'Proceed';
    const recordedAt = new Date();
    await this.prisma.applicationNote.create({
      data: {
        organizationId,
        applicationId: existing.applicationId,
        authorId: user?.userId ?? null,
        content: formatNoShowDecisionNote(existing.id, resolution, decisionNotes),
      },
    });
    if (this.prisma.auditLog?.create) {
      await this.prisma.auditLog.create({
        data: {
          organizationId,
          actorUserId: user?.userId ?? null,
          action: 'INTERVIEW_NOSHOW_DECISION',
          entityType: 'Interview',
          entityId: existing.id,
          result: 'Success',
          reason: decisionNotes,
          afterData: { resolution, applicationId: existing.applicationId },
        },
      });
    }
    return {
      id: existing.id,
      status: existing.status,
      resolution,
      decisionNotes,
      recordedAt: recordedAt.toISOString(),
    };
  }

  async getInterviewIcs(organizationId: string, id: string, user?: AuthUser): Promise<string> {
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const interview = await this.prisma.interview.findFirst({
      // B1 follow-up: attendees of this interview keep RSVP and the .ics file
      // even when they do not own the file (the guard already enforced this).
      where: {
        id,
        organizationId,
        ...(user ? { OR: [{ application: visibility }, { attendees: { some: { userId: user.userId } } }] } : { application: visibility }),
      },
      include: {
        application: {
          include: {
            candidate: true,
            vacancy: { include: { position: true } },
          },
        },
        attendees: { include: { user: true } },
      },
    });

    if (!interview || interview.organizationId !== organizationId) {
      throw new NotFoundException(`Interview ${id} was not found.`);
    }

    const narrow = user ? await this.isNarrowInterview(user) : false;
    const candidateName = interview.application?.candidate
      ? `${interview.application.candidate.firstName} ${interview.application.candidate.lastName}`
      : 'Candidate';

    const attendees: Array<{ name?: string; email?: string }> = interview.attendees
      .filter((a) => !narrow || a.userId === user?.userId)
      .flatMap((a) => {
        const row: { name?: string; email?: string } = {};
        if (a.user?.displayName) row.name = a.user.displayName;
        if (!narrow && a.user?.email) row.email = a.user.email;
        return [row];
      });

    if (!narrow && interview.application?.candidate?.email) {
      attendees.push({
        name: candidateName,
        email: interview.application.candidate.email,
      });
    }

    return generateIcsCalendar({
      uid: `${interview.interviewCode}@recruitflow.sghgroup.sa`,
      title: `${interview.title} - ${candidateName}`,
      description: `Saudi German Health Recruitment\nInterview: ${interview.title}\nCandidate: ${candidateName}\nPosition: ${
        interview.application?.vacancy?.position?.title || 'Healthcare Role'
      }\nStatus: ${interview.status}`,
      // Ticket 12: omit empty room link cleanly in calendar invites.
      location: interview.locationUrl || interview.roomName || 'To be confirmed',
      start: interview.scheduledStart,
      end: interview.scheduledEnd,
      organizerName: 'Saudi German Health Recruitment',
      organizerEmail: 'careers@sghgroup.sa',
      attendees,
      ...(interview.locationUrl ? { url: interview.locationUrl } : {}),
    });
  }

  async respondToInterview(
    organizationId: string,
    interviewId: string,
    userId: string,
    dto: UpdateInterviewResponseDto,
    user?: AuthUser,
  ): Promise<Interview | InterviewRsvpReceipt> {
    const visibility = user
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const interview = await this.prisma.interview.findFirst({
      // B1 follow-up: attendees of this interview keep RSVP and the .ics file
      // even when they do not own the file (the guard already enforced this).
      where: {
        id: interviewId,
        organizationId,
        ...(user ? { OR: [{ application: visibility }, { attendees: { some: { userId: user.userId } } }] } : { application: visibility }),
      },
      include: {
        attendees: { include: { user: true } },
        application: {
          include: {
            candidate: true,
            primaryRecruiter: { select: { id: true } },
          },
        },
      },
    });

    if (!interview || interview.organizationId !== organizationId) {
      throw new NotFoundException(`Interview ${interviewId} was not found.`);
    }

    const attendee = interview.attendees.find((item) => item.userId === userId);
    if (!attendee) {
      throw new ForbiddenException('Only an assigned interviewer can respond to this interview.');
    }
    if (interview.status === 'Cancelled' || interview.status === 'Completed') {
      throw new BadRequestException('This interview is no longer accepting attendance responses.');
    }
    const note = dto.note?.trim();
    if (dto.response === 'Reschedule Requested' && !note) {
      throw new BadRequestException('Please include a reason when requesting a reschedule.');
    }

    await this.prisma.interviewAttendee.update({
      where: { interviewId_userId: { interviewId, userId } },
      data: { response: dto.response },
    });

    const responseLabel = dto.response === 'Confirmed' ? 'confirmed attendance' : dto.response.toLowerCase();
    await this.prisma.applicationNote.create({
      data: {
        organizationId,
        applicationId: interview.applicationId,
        authorId: userId,
        content: `Interviewer ${responseLabel} for "${interview.title}".${note ? ` Note: ${note}` : ''}`,
      },
    });

    const notificationRecipients = new Set(
      interview.attendees.filter((item) => item.userId !== userId).map((item) => item.userId),
    );
    const primaryRecruiterId = interview.application?.primaryRecruiter?.id;
    if (primaryRecruiterId && primaryRecruiterId !== userId) notificationRecipients.add(primaryRecruiterId);
    for (const recipientUserId of notificationRecipients) {
      await this.notifications.create({
        organizationId,
        recipientUserId,
        type: 'InterviewResponseUpdated',
        title: 'Interview response updated',
        message: `${attendee.user?.displayName || 'An interviewer'} ${responseLabel} for "${interview.title}".${note ? ` Note: ${note}` : ''}`,
        entityType: 'Interview',
        entityId: interview.id,
      });
    }

    // B1 follow-up: an attendee who does not own the file gets only an RSVP
    // receipt; the interview detail stays 403/hidden for them.
    if (user) {
      const ownsFile = await this.prisma.interview.findFirst({
        where: { id: interviewId, organizationId, application: visibility },
        select: { id: true },
      });
      if (!ownsFile) return { id: interviewId, response: dto.response, redacted: true };
    }
    return this.getInterview(organizationId, interviewId, user);
  }

  async submitScorecard(
    organizationId: string,
    interviewId: string,
    interviewerId: string,
    dto: SubmitScorecardDto,
    user?: AuthUser,
  ): Promise<InterviewScorecardItem> {
    // B1: an attendee may submit their own scorecard even when they do not own
    // the file (TenantScopedGuard + @AllowInterviewAttendee already allowed
    // the request); the attendee check below is what authorizes the write.
    void user;
    const submit = (dto.status ?? 'Submitted') === 'Submitted';
    if (submit && (!dto.overallRating || dto.overallRating < 1 || dto.overallRating > 5)) {
      throw new BadRequestException('Choose an overall rating from 1 to 5 before submitting the scorecard.');
    }
    const interview = await this.prisma.interview.findFirst({
      where: { id: interviewId, organizationId },
      select: { id: true, status: true, scheduledStart: true, scheduledEnd: true },
    });
    if (!interview) throw new NotFoundException(`Interview ${interviewId} was not found.`);

    if (interview.status === 'Cancelled' || interview.status === 'No-show') {
      throw new BadRequestException('Cancelled or no-show interviews cannot receive scorecards.');
    }

    if (submit && !dto.notes?.trim()) {
      throw new BadRequestException('Interview result notes are required before submitting the scorecard.');
    }

    const attendee = await this.prisma.interviewAttendee.findUnique({
      where: {
        interviewId_userId: { interviewId, userId: interviewerId },
      },
    });
    if (!attendee) {
      throw new ForbiddenException({
        code: 'NOT_ASSIGNED_INTERVIEWER',
        message: 'Only an assigned interviewer on this interview panel can submit a scorecard.',
      });
    }

    // B5: Draft -> Submitted. A Submitted scorecard is never edited; use a revision.
    const latest = await this.prisma.interviewScorecard.findFirst({
      where: { interviewId, interviewerId },
      orderBy: { revision: 'desc' },
    });
    if (latest && latest.status === 'Submitted') {
      throw new ConflictException({
        code: 'SCORECARD_ALREADY_SUBMITTED',
        message: 'This scorecard was submitted and cannot be edited. Create a revision with a reason.',
      });
    }
    if (submit && interview.scheduledStart && new Date(interview.scheduledStart).getTime() > Date.now()) {
      throw new BadRequestException('A scorecard cannot be submitted for a future interview before it starts.');
    }
    if (submit && dto.evaluationTemplate === 'SGH_V2') {
      validateSghScorecard(dto);
      await this.validateScorecardActionOwner(interviewId, dto.nextStepOwnerId);
    }
    const fields = {
      overallRating: dto.overallRating ?? 0,
      recommendation: dto.recommendation,
      strengths: dto.strengths?.trim() ?? null,
      concerns: dto.concerns?.trim() ?? null,
      notes: dto.notes?.trim() || null,
      ...(dto.hrEvidence !== undefined ? { hrEvidence: dto.hrEvidence?.trim() ?? null } : {}),
      ...(dto.hrComments !== undefined ? { hrComments: dto.hrComments?.trim() ?? null } : {}),
      ...(dto.hrRecommendation !== undefined ? { hrRecommendation: dto.hrRecommendation ?? null } : {}),
      ...(dto.technicalRecommendation !== undefined ? { technicalRecommendation: dto.technicalRecommendation ?? null } : {}),
      ...(dto.technicalNotes !== undefined ? { technicalNotes: dto.technicalNotes?.trim() ?? null } : {}),
      ...(dto.developmentAreas !== undefined ? { developmentAreas: dto.developmentAreas?.trim() ?? null } : {}),
      ...(dto.finalDecision !== undefined ? { finalDecision: dto.finalDecision ?? null } : {}),
      ...(dto.furtherValidation !== undefined ? { furtherValidation: dto.furtherValidation } : {}),
      ...(dto.furtherValidationOther !== undefined ? { furtherValidationOther: dto.furtherValidationOther?.trim() ?? null } : {}),
      ...(dto.evaluationTemplate !== undefined ? { evaluationTemplate: dto.evaluationTemplate ?? null } : {}),
      ...(dto.decisionSummary !== undefined ? { decisionSummary: dto.decisionSummary?.trim() ?? null } : {}),
      ...(dto.nextStep !== undefined ? { nextStep: dto.nextStep?.trim() ?? null } : {}),
      ...(dto.nextStepOwnerId !== undefined ? { nextStepOwnerId: dto.nextStepOwnerId ?? null } : {}),
      ...(dto.followUpAt !== undefined ? { followUpAt: dto.followUpAt ? new Date(dto.followUpAt) : null } : {}),
      status: submit ? 'Submitted' : 'Draft',
      submittedAt: submit ? new Date() : null,
    };
    const scorecard = latest
      ? await this.prisma.interviewScorecard.update({ where: { id: latest.id }, data: fields, include: { interviewer: true } })
      : await this.prisma.interviewScorecard.create({ data: { interviewId, interviewerId, revision: 1, ...fields }, include: { interviewer: true } });

    if (dto.criteriaRatings && dto.criteriaRatings.length > 0 && this.prisma.interviewScorecardRating) {
      await this.upsertScorecardRatings(scorecard.id, dto.criteriaRatings);
    }

    // B6: scorecard is committed; derive skill evidence in the background (never blocks/throws).
    void this.matching?.deriveEvidenceInBackground(organizationId, { interviewId }, interviewerId, 'scorecard submit');

    if (submit && this.prisma.task?.updateMany) {
      await this.prisma.task.updateMany({
        where: { organizationId, entityType: 'Interview', entityId: interviewId, assigneeUserId: interviewerId, status: { in: ['Open', 'In Progress'] } },
        data: { status: 'Completed', completedAt: new Date(), completedById: user?.userId ?? interviewerId },
      });
    }

    const [attendeeCount, submittedCount] = await Promise.all([
      this.prisma.interviewAttendee.count({ where: { interviewId, response: { not: 'Removed' } } }),
      this.submittedInterviewerCount(interviewId),
    ]);
    if (submit && attendeeCount > 0 && submittedCount >= attendeeCount) {
      await this.prisma.interview.updateMany({
        where: { id: interviewId, organizationId, status: { notIn: ['Cancelled', 'No-show'] } },
        data: { status: 'Completed', completedAt: new Date() },
      });
    }

    const savedRatings = await this.loadScorecardRatings(scorecard.id, dto.criteriaRatings);
    return this.scorecardToView(scorecard, savedRatings);
  }

  /**
   * B5: revise a Submitted scorecard. Creates revision n+1 (Submitted), linked
   * to the previous one, with who, when and why. The latest Submitted counts.
   */
  async reviseScorecard(
    organizationId: string,
    interviewId: string,
    interviewerId: string,
    dto: ReviseScorecardDto,
    user?: AuthUser,
  ): Promise<InterviewScorecardItem> {
    // An interviewer revises their OWN submitted scorecard (never another's, never in place).
    // Checked like submit: the caller must be an attendee of this interview. File visibility is not
    // required, so an interviewer without access to the file can still revise their own card.
    void user;
    const interview = await this.prisma.interview.findFirst({ where: { id: interviewId, organizationId }, select: { id: true } });
    if (!interview) throw new NotFoundException(`Interview ${interviewId} was not found.`);
    const attendee = await this.prisma.interviewAttendee.findUnique({ where: { interviewId_userId: { interviewId, userId: interviewerId } } });
    if (!attendee) throw new ForbiddenException('Only an assigned interviewer can revise their own scorecard.');
    const latest = await this.prisma.interviewScorecard.findFirst({ where: { interviewId, interviewerId }, orderBy: { revision: 'desc' } });
    if (!latest || latest.status !== 'Submitted') {
      throw new ConflictException({ code: 'SCORECARD_NOT_SUBMITTED', message: 'Only a submitted scorecard can be revised; edit the draft instead.' });
    }
    if (dto.evaluationTemplate === 'SGH_V2') {
      validateSghScorecard(dto);
      await this.validateScorecardActionOwner(interviewId, dto.nextStepOwnerId);
    }
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException({ code: 'REVISION_REASON_REQUIRED', message: 'A reason is required to revise a scorecard.' });
    const scorecard = await this.prisma.interviewScorecard.create({
      data: {
        interviewId,
        interviewerId,
        revision: latest.revision + 1,
        previousRevisionId: latest.id,
        revisedById: user?.userId ?? interviewerId,
        revisionReason: reason,
        overallRating: dto.overallRating,
        recommendation: dto.recommendation,
        strengths: dto.strengths?.trim() ?? null,
        concerns: dto.concerns?.trim() ?? null,
        notes: dto.notes.trim(),
        ...(dto.hrEvidence !== undefined ? { hrEvidence: dto.hrEvidence?.trim() ?? null } : {}),
        ...(dto.hrComments !== undefined ? { hrComments: dto.hrComments?.trim() ?? null } : {}),
        ...(dto.hrRecommendation !== undefined ? { hrRecommendation: dto.hrRecommendation ?? null } : {}),
        ...(dto.technicalRecommendation !== undefined ? { technicalRecommendation: dto.technicalRecommendation ?? null } : {}),
        ...(dto.technicalNotes !== undefined ? { technicalNotes: dto.technicalNotes?.trim() ?? null } : {}),
        ...(dto.developmentAreas !== undefined ? { developmentAreas: dto.developmentAreas?.trim() ?? null } : {}),
        ...(dto.finalDecision !== undefined ? { finalDecision: dto.finalDecision ?? null } : {}),
        ...(dto.furtherValidation !== undefined ? { furtherValidation: dto.furtherValidation } : {}),
        ...(dto.furtherValidationOther !== undefined ? { furtherValidationOther: dto.furtherValidationOther?.trim() ?? null } : {}),
        ...(dto.evaluationTemplate !== undefined ? { evaluationTemplate: dto.evaluationTemplate ?? null } : {}),
        ...(dto.decisionSummary !== undefined ? { decisionSummary: dto.decisionSummary?.trim() ?? null } : {}),
        ...(dto.nextStep !== undefined ? { nextStep: dto.nextStep?.trim() ?? null } : {}),
        ...(dto.nextStepOwnerId !== undefined ? { nextStepOwnerId: dto.nextStepOwnerId ?? null } : {}),
        ...(dto.followUpAt !== undefined ? { followUpAt: dto.followUpAt ? new Date(dto.followUpAt) : null } : {}),
        status: 'Submitted',
        submittedAt: new Date(),
      },
      include: { interviewer: true },
    });
    if (dto.criteriaRatings && dto.criteriaRatings.length > 0 && this.prisma.interviewScorecardRating) {
      await this.upsertScorecardRatings(scorecard.id, dto.criteriaRatings);
    }
    const savedRatings = await this.loadScorecardRatings(scorecard.id, dto.criteriaRatings);
    return this.scorecardToView(scorecard, savedRatings);
  }

  /**
   * B1 interviewer exception: the attendee reads their own scorecard for this
   * interview; file owners (and oversight) read every scorecard on it.
   */
  async getScorecards(organizationId: string, interviewId: string, user: AuthUser): Promise<InterviewScorecardItem[]> {
    const interview = await this.prisma.interview.findFirst({ where: { id: interviewId, organizationId }, select: { id: true, applicationId: true } });
    if (!interview) throw new NotFoundException(`Interview ${interviewId} was not found.`);
    const ownsFile = await this.prisma.application.findFirst({
      where: { AND: [{ id: interview.applicationId }, await this.accessControl.getApplicationVisibilityWhere(user)] },
      select: { id: true },
    });
    const scorecards = await this.prisma.interviewScorecard.findMany({
      where: { interviewId, ...(ownsFile ? {} : { interviewerId: user.userId }) },
      include: { interviewer: true, ratings: true },
      orderBy: [{ interviewerId: 'asc' }, { revision: 'asc' }],
    });
    return scorecards.map((scorecard) => this.scorecardToView(scorecard));
  }

  /** B1 interviewer exception: the candidate's current CV for this interview. */
  async getCandidateCvFile(organizationId: string, interviewId: string) {
    const interview = await this.prisma.interview.findFirst({
      where: { id: interviewId, organizationId },
      select: { application: { select: { candidateId: true } } },
    });
    if (!interview) throw new NotFoundException(`Interview ${interviewId} was not found.`);
    const cv = await this.prisma.candidateDocument.findFirst({
      where: {
        organizationId,
        candidateId: interview.application.candidateId,
        documentType: { in: ['CV', 'Resume'] },
        deletedAt: null,
        // Prefer the newest CV that can actually be served: a replacement that failed
        // its scan is stored without bytes and must never hide the previous good CV.
        scanStatus: 'Clean',
        storageProvider: { not: 'metadata-only' },
        NOT: { storageKey: { startsWith: 'metadata-only/' } },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!cv || !this.documents) throw new NotFoundException('This candidate has no CV on file.');
    // The guard already authorized this attendee/owner for this interview;
    // DocumentsService still enforces scan, consent and retention gates.
    return this.documents.getFile(organizationId, cv.id);
  }

  /**
   * E3: owner nudges interviewers whose scorecard is not submitted. At most one per interview per Cairo day
   * (409 SCORECARD_REMINDER_ALREADY_SENT), claimed in the B4 sent-log (due_date_reminders, kind "scorecard-nudge").
   * Owner = the file's primary recruiter or the job's active PRIMARY assignee. TODO(B1): Vacancy.primaryRecruiterId.
   */
  async sendScorecardReminder(organizationId: string, interviewId: string, user: AuthUser, now = new Date()): Promise<{ sent: number; recipients: string[]; reminderDate: string }> {
    const interview = await this.prisma.interview.findFirst({
      where: { id: interviewId, organizationId },
      select: { id: true, title: true, status: true, application: { select: { id: true, primaryRecruiterId: true, vacancy: { select: { assignments: { where: { isActive: true, assignmentKind: 'PRIMARY' }, select: { userId: true } } } } } }, attendees: { select: { userId: true } } },
    });
    if (!interview) throw new NotFoundException(`Interview ${interviewId} was not found.`);
    const owners = new Set([interview.application.primaryRecruiterId, ...interview.application.vacancy.assignments.map((a) => a.userId)].filter(Boolean));
    if (!owners.has(user.userId)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the owner of this file can send a scorecard reminder.' });
    if (interview.status === 'Cancelled') throw new ConflictException({ code: 'CONFLICT', message: 'This interview was cancelled.' });
    if (interview.status === 'No-show') throw new ConflictException({ code: 'CONFLICT', message: 'This interview was marked no-show.' });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const reminderDate = new Date(`${day}T00:00:00Z`);
    const submitted = await this.prisma.interviewScorecard.findMany({ where: { interviewId, status: 'Submitted' }, select: { interviewerId: true } });
    const done = new Set(submitted.filter((s) => (s as { status?: string }).status !== 'Draft').map((s) => s.interviewerId));
    const recipients = interview.attendees.map((a) => a.userId).filter((id) => !done.has(id));
    if (!recipients.length) return { sent: 0, recipients: [], reminderDate: day };
    const claim = await this.prisma.dueDateReminder.createMany({
      data: [{ organizationId, entityType: 'Interview', entityId: interviewId, kind: 'scorecard-nudge', reminderDate, recipientUserId: interviewId }],
      skipDuplicates: true,
    });
    if (claim.count === 0) {
      throw new ConflictException({ code: 'SCORECARD_REMINDER_ALREADY_SENT', message: 'A scorecard reminder was already sent for this interview today.' });
    }
    for (const recipientUserId of recipients) {
      await this.notifications.create({
        organizationId, recipientUserId, type: 'ScorecardReminder', title: 'Scorecard reminder',
        message: `Please submit your scorecard for "${interview.title}".`, entityType: 'Interview', entityId: interviewId,
      });
    }
    return { sent: recipients.length, recipients, reminderDate: day };
  }

  /** Interviewers whose latest scorecard revision is Submitted. */
  private async submittedInterviewerCount(interviewId: string): Promise<number> {
    const rows = await this.prisma.interviewScorecard.findMany({
      where: { interviewId, status: 'Submitted', nextRevision: { is: null } },
      select: { interviewerId: true },
    });
    return new Set(rows.filter((r) => (r as { status?: string }).status !== 'Draft').map((r) => r.interviewerId)).size;
  }

  private async notifyCalendarIntegration(organizationId: string): Promise<void> {
    try {
      await this.prisma.integration.updateMany({
        where: {
          organizationId,
          category: 'Calendar & Scheduling',
          status: 'Connected',
        },
        data: {
          lastSyncAt: new Date(),
        },
      });
    } catch {
      // Integration sync error should not abort interview booking transaction
    }
  }

  /**
   * Interviewers come from explicit attendeeUserIds and interviewerIds only (no opt-in bypass). Ids are deduped.
   */
  private panelUserIds(dto: object): string[] {
    const raw = dto as {
      attendeeUserIds?: string[] | null;
      interviewerIds?: string[] | null;
    };
    const ids = [...(raw.attendeeUserIds ?? []), ...(raw.interviewerIds ?? [])];
    return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  }

  private async upsertScorecardRatings(
    scorecardId: string,
    criteriaRatings: NonNullable<SubmitScorecardDto['criteriaRatings']>,
  ): Promise<void> {
    for (const r of criteriaRatings) {
      const notObserved = Boolean(r.notObserved);
      const numericRating = notObserved ? null : (typeof r.rating === 'number' ? r.rating : null);
      const notObservedPatch = r.notObserved !== undefined ? { notObserved } : {};
      await this.prisma.interviewScorecardRating.upsert({
        where: { scorecardId_criterionKey: { scorecardId, criterionKey: r.criterionKey } },
        update: {
          criterionName: r.criterionName,
          category: r.category || 'SKILL',
          rating: numericRating,
          ...notObservedPatch,
          comment: r.comment || null,
        },
        create: {
          scorecardId,
          criterionKey: r.criterionKey,
          criterionName: r.criterionName,
          category: r.category || 'SKILL',
          rating: numericRating,
          ...notObservedPatch,
          comment: r.comment || null,
        },
      });
    }
  }

  private async validateScorecardActionOwner(interviewId: string, ownerId?: string | null): Promise<void> {
    if (!ownerId) return;
    const attendee = await this.prisma.interviewAttendee.findUnique({
      where: { interviewId_userId: { interviewId, userId: ownerId } },
      select: { userId: true, response: true },
    });
    if (!attendee || attendee.response === 'Removed') {
      throw new BadRequestException('The next action owner must be an active interviewer assigned to this panel.');
    }
  }

  private async loadScorecardRatings(
    scorecardId: string,
    fallback?: SubmitScorecardDto['criteriaRatings'],
  ): Promise<InterviewScorecardCriterionRating[]> {
    if (this.prisma.interviewScorecardRating?.findMany) {
      const rows = await this.prisma.interviewScorecardRating.findMany({
        where: { scorecardId },
        select: { criterionKey: true, criterionName: true, category: true, rating: true, notObserved: true, comment: true },
      });
      if (Array.isArray(rows)) {
        return rows.map((r) => ({
          criterionKey: r.criterionKey,
          criterionName: r.criterionName,
          category: (r.category || 'SKILL') as NonNullable<InterviewScorecardCriterionRating['category']>,
          rating: r.rating ?? null,
          ...(r.notObserved ? { notObserved: true } : {}),
          comment: r.comment ?? null,
        }));
      }
    }
    return fallback?.map((r) => ({
      criterionKey: r.criterionKey,
      criterionName: r.criterionName,
      category: (r.category || 'SKILL') as NonNullable<InterviewScorecardCriterionRating['category']>,
      rating: r.notObserved ? null : (r.rating ?? null),
      ...(r.notObserved ? { notObserved: true } : {}),
      comment: r.comment || null,
    })) ?? [];
  }

  private scorecardToView(
    sc: {
      id: string;
      interviewId: string;
      interviewerId: string;
      interviewer?: { displayName?: string | null } | null;
      overallRating: number;
      recommendation: string;
      strengths: string | null;
      concerns: string | null;
      notes: string | null;
      hrEvidence?: string | null;
      hrComments?: string | null;
      hrRecommendation?: string | null;
      technicalRecommendation?: string | null;
      technicalNotes?: string | null;
      developmentAreas?: string | null;
      finalDecision?: string | null;
      furtherValidation?: string[];
      furtherValidationOther?: string | null;
      evaluationTemplate?: string | null;
      decisionSummary?: string | null;
      nextStep?: string | null;
      nextStepOwnerId?: string | null;
      followUpAt?: Date | string | null;
      ratings?: Array<{
        criterionKey: string;
        criterionName: string;
        category: string;
        rating: number | null;
        notObserved?: boolean | null;
        comment: string | null;
      }>;
      status: string;
      revision: number;
      previousRevisionId: string | null;
      revisedById: string | null;
      revisionReason: string | null;
      submittedAt: Date | null;
      createdAt: Date;
    },
    overrideRatings?: NonNullable<InterviewScorecardItem['ratings']>,
  ): InterviewScorecardItem {
    const rawRatings = overrideRatings ?? sc.ratings;
    const followUpAt = sc.followUpAt instanceof Date ? sc.followUpAt.toISOString() : (sc.followUpAt ?? null);
    return {
      id: sc.id,
      interviewId: sc.interviewId,
      interviewerId: sc.interviewerId,
      interviewerName: sc.interviewer?.displayName ?? undefined,
      overallRating: sc.overallRating,
      recommendation: sc.recommendation as InterviewScorecardItem['recommendation'],
      strengths: sc.strengths,
      concerns: sc.concerns,
      notes: sc.notes,
      ...(sc.hrEvidence !== undefined ? { hrEvidence: sc.hrEvidence } : {}),
      ...(sc.hrComments !== undefined ? { hrComments: sc.hrComments } : {}),
      ...(sc.hrRecommendation !== undefined ? { hrRecommendation: sc.hrRecommendation } : {}),
      ...(sc.technicalRecommendation !== undefined ? { technicalRecommendation: sc.technicalRecommendation } : {}),
      ...(sc.technicalNotes !== undefined ? { technicalNotes: sc.technicalNotes } : {}),
      ...(sc.developmentAreas !== undefined ? { developmentAreas: sc.developmentAreas } : {}),
      ...(sc.finalDecision !== undefined ? { finalDecision: sc.finalDecision } : {}),
      ...(sc.furtherValidation !== undefined ? { furtherValidation: sc.furtherValidation } : {}),
      ...(sc.furtherValidationOther !== undefined ? { furtherValidationOther: sc.furtherValidationOther } : {}),
      ...(sc.evaluationTemplate !== undefined ? { evaluationTemplate: sc.evaluationTemplate } : {}),
      ...(sc.decisionSummary !== undefined ? { decisionSummary: sc.decisionSummary } : {}),
      ...(sc.nextStep !== undefined ? { nextStep: sc.nextStep } : {}),
      ...(sc.nextStepOwnerId !== undefined ? { nextStepOwnerId: sc.nextStepOwnerId } : {}),
      ...(sc.followUpAt !== undefined ? { followUpAt } : {}),
      ...(rawRatings
        ? {
            ratings: rawRatings.map((r) => ({
              criterionKey: r.criterionKey,
              criterionName: r.criterionName,
              category: (r.category || 'SKILL') as NonNullable<InterviewScorecardCriterionRating['category']>,
              rating: r.rating ?? null,
              ...(r.notObserved !== undefined && r.notObserved !== null ? { notObserved: Boolean(r.notObserved) } : {}),
              comment: r.comment ?? null,
            })),
          }
        : {}),
      ...scorecardState(sc),
    };
  }

  private async nextInterviewCode(
    db: Pick<PrismaService, 'codeSequence'> = this.prisma,
  ): Promise<string> {
    const year = new Date().getUTCFullYear();
    const seq = await db.codeSequence.upsert({
      where: { key: `INT:${year}` },
      create: { key: `INT:${year}`, lastIssued: 1 },
      update: { lastIssued: { increment: 1 } },
    });
    return `INT-${year}-${String(seq.lastIssued).padStart(3, '0')}`;
  }

  private toInterview(
    record: Prisma.InterviewGetPayload<{
      include: {
        application: {
          include: {
            candidate: true;
            screeningLogs: { orderBy: { screenedAt: 'desc' }; take: 1; select: { noticePeriodDays: true } };
            vacancy: { include: { position: true; branch?: true } };
          };
        };
        attendees: { include: { user: true } };
        scorecards: { include: { interviewer: true; ratings?: true } };
      };
    }>,
  ): InterviewWithReadiness {
    const posMeta = (record.application?.vacancy?.position?.metadata as { department?: string } | null) ?? null;
    const activeAttendees = record.attendees.filter((att) => att.response !== 'Removed');
    const submittedIds = new Set(record.scorecards.filter((sc) => sc.status === 'Submitted').map((sc) => sc.interviewerId));
    const missingScorecards: MissingScorecardItem[] =
      record.status === 'Cancelled' || record.status === 'No-show'
        ? []
        : activeAttendees
            .filter((att) => !submittedIds.has(att.userId))
            .map((att) => ({
              interviewId: record.id,
              interviewTitle: record.title,
              roundName: record.interviewType,
              scheduledEnd: record.scheduledEnd.toISOString(),
              interviewerId: att.userId,
              interviewerName: att.user?.displayName ?? 'Interviewer',
              scorecardRoute: `/v2/interviews/${record.id}/scorecard`,
            }));
    const hasPendingScorecards = missingScorecards.length > 0;
    const ended = record.scheduledEnd.getTime() < Date.now();
    const displayStatus: InterviewDisplayStatus = record.status === 'Cancelled'
      ? 'Cancelled'
      : record.status === 'No-show'
        ? 'No-show'
        : (record.status === 'Completed' || ended) && hasPendingScorecards
          ? 'Completed — awaiting assessment'
          : record.status === 'Completed'
            ? 'Completed'
            : 'Scheduled';
    return {
      id: record.id,
      organizationId: record.organizationId,
      interviewCode: record.interviewCode,
      applicationId: record.applicationId,
      applicationCode: record.application?.applicationCode,
      candidateName: record.application?.candidate
        ? `${record.application.candidate.firstName} ${record.application.candidate.lastName}`
        : undefined,
      candidateProfile: record.application?.candidate ? (() => {
        const metadata = metadataRecord(record.application.candidate.metadata);
        return {
          nationality: record.application.candidate.nationality,
          location: record.application.candidate.location,
          totalExperienceYears: record.application.candidate.experienceYears,
          currentEmployer: record.application.candidate.currentCompany,
          currentJobTitle: record.application.candidate.currentTitle,
          certifications: record.application.candidate.certifications,
          languages: record.application.candidate.languages,
          skills: record.application.candidate.skills,
          availability: record.application.candidate.availability,
          noticePeriodDays: record.application.screeningLogs[0]?.noticePeriodDays ?? null,
          education: metadataString(metadata?.education)
            ?? summarizeCandidateHistory(metadata?.educationHistory, ['degree', 'major', 'organization']),
          relevantExperience: summarizeCandidateHistory(metadata?.workHistory, ['jobTitle', 'organization', 'startDate', 'endDate']),
        };
      })() : undefined,
      positionTitle: record.application?.vacancy?.position?.title,
      vacancyCode: record.application?.vacancy?.vacancyCode,
      branchName: record.application?.vacancy?.branch?.name,
      departmentName: posMeta?.department ?? undefined,
      jdTechnicalCriteria: Array.isArray(record.application?.vacancy?.requiredSkills)
        ? record.application.vacancy.requiredSkills
        : undefined,
      title: record.title,
      interviewType: record.interviewType as InterviewType,
      roundName: record.interviewType,
      scorecardRoute: `/v2/interviews/${record.id}/scorecard`,
      stageContext: record.stageContext ?? null,
      scheduledStart: record.scheduledStart.toISOString(),
      scheduledEnd: record.scheduledEnd.toISOString(),
      timezone: record.timezone,
      locationUrl: record.locationUrl,
      interviewerName: activeAttendees[0]?.user?.displayName ?? null,
      legacyInterviewerName: record.legacyInterviewerName,
      roomName: record.roomName,
      interviewerJobTitle: record.interviewerJobTitle,
      status: record.status as InterviewStatus,
      displayStatus,
      attendees: activeAttendees.map((att) => ({
        id: att.id,
        interviewId: att.interviewId,
        userId: att.userId,
        userName: att.user?.displayName,
        role: att.role,
        jobTitle: att.jobTitle,
        response: att.response,
      })),
      scorecards: record.scorecards.map((sc) => this.scorecardToView(sc)),
      missingScorecards,
      missingScorecardCount: missingScorecards.length,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}

/** Interviewer-only callers see their own evaluation and schedule, not the rest of the file. */
export function assignedInterviewView(interview: InterviewWithReadiness, userId: string): InterviewWithReadiness {
  const mine = (interview.attendees ?? []).filter((attendee) => attendee.userId === userId);
  const myMissing = (interview.missingScorecards ?? []).filter((m) => m.interviewerId === userId);
  const { readinessSummary: _omitReadiness, ...rest } = interview;
  void _omitReadiness;
  return {
    ...rest,
    applicationCode: undefined,
    interviewerName: mine[0]?.userName ?? null,
    attendees: mine,
    scorecards: (interview.scorecards ?? []).filter((card) => card.interviewerId === userId),
    ...(interview.missingScorecards !== undefined
      ? { missingScorecards: myMissing, missingScorecardCount: myMissing.length }
      : {}),
  };
}
