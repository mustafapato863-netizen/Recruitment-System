import { pipelineSteps, stageFilterValues } from '../pipeline-settings/pipeline-steps';
import {
  gateStates,
  REOPEN_EVIDENCE_TARGETS,
  REOPEN_TARGETS,
  WITHDRAWN_BY_CANDIDATE_REASON,
  assertReopenAllowed,
  assertReopenEvidence,
  assertStageGate,
  resolveRejectionReason,
} from './application-gates';
import { assertJobAcceptsApplications } from '../vacancy-core/vacancy-lifecycle';
import {
  lockVacancyLifecycleByApplication,
  lockVacancyLifecycleByVacancy,
} from '../vacancy-core/vacancy-lifecycle-lock.helper';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { inferStageBehaviorCode } from '@recruitflow/validation';
import type { Prisma } from '@recruitflow/database';
import type {
  Application,
  ApplicationNote,
  ApplicationStage,
  ApplicationStatusHistoryItem,
  ApplicationStageRequirement,
  ApplicationWorkspaceResponse,
  ApplicationWorkspaceStage,
  AuthUser,
  Candidate,
  PaginatedResult,
} from '@recruitflow/contracts';
import { PrismaService } from '../database/prisma.service';
// Runtime service import must remain a value import for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { EmailOutboxService } from '../email/email-outbox.service';
import { AccessControlService } from '../access-control/access-control.service';
import { AuditService } from '../audit/audit.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { EmailTemplatesService } from '../email-templates/email-templates.service';
import { assertEligibleOwner, loadAccessProfile } from '../common/access/file-access';
import {
  assertCanMarkJoined,
  dismissClosedApplicationTasks,
  executeJoiningTransition,
  type JoiningExecutionTx,
} from '../hiring/joining-policy';
import { eligibleCvDocumentWhere } from '../documents/cv-eligibility';
import { WorkflowReadinessService } from './workflow-readiness.service';
import type {
  ApplicationQueryDto,
  CreateApplicationDto,
  UpdateApplicationStageDto,
  UpdateApplicationDto,
} from './applications.dto';

const ALLOWED_STAGE_TRANSITIONS: Record<ApplicationStage, ApplicationStage[]> = {
  // B5: the only exit is Rejected (with a reason). Withdrawn is legacy history.
  Applied: ['Screening', 'Rejected'],
  Screening: ['Interview', 'Rejected'],
  Interview: ['Offer', 'Rejected'],
  Offer: ['Pre-Hire', 'Rejected'],
  'Pre-Hire': ['Joined', 'Rejected'],
  Joined: [],
  Rejected: ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire'],
  Withdrawn: [],
};

const CV_SCREENING_STAGES = new Set<string>(['Applied', 'Screening']);
const NON_SCREENING_REJECTION_REASONS = new Set<string>([
  'requisition cancelled',
  'declined offer',
  'withdrawn by candidate',
  'position filled',
]);

type GateContext = {
  application: Application;
  screeningOutcome: string | null;
  interviews: Array<{
    status: string;
    scorecards: Array<{ status: string; notes: string | null }>;
  }>;
  offerStatus: string | null;
  hiringStatus: string | null;
  actualJoiningDate: Date | null;
  complianceRequirements: Array<{ status: string; isRequired: boolean }>;
  documentCount: number;
};

const KNOWN_GATE_CODES = new Set([
  'candidate',
  'identity',
  'cv',
  'document',
  'assignment',
  'owner',
  'screening',
  'interview',
  'feedback',
  'scorecard',
  'offer',
  'prehire',
  'compliance',
  'license',
  'joined',
]);

function normalizeGateCode(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (normalized.includes('pre hire') || normalized.includes('pre-hire')) return 'prehire';
  for (const code of KNOWN_GATE_CODES) {
    if (normalized === code || normalized.includes(code)) return code;
  }
  return normalized.replace(/\s+/g, '_') || 'custom';
}

function gateIncompleteReason(code: string): string {
  const reasons: Record<string, string> = {
    candidate: 'Complete the candidate identity and contact details.',
    identity: 'Complete the candidate identity and contact details.',
    cv: 'Upload and verify a candidate document.',
    document: 'Upload and verify a candidate document.',
    assignment: 'Assign a recruiter or owner to this application.',
    owner: 'Assign a recruiter or owner to this application.',
    screening: 'Save a Passed screening result.',
    interview: 'Complete an interview or lock an interviewer scorecard.',
    feedback: 'Lock at least one interviewer scorecard with written notes.',
    scorecard: 'Lock at least one interviewer scorecard with written notes.',
    offer: 'Create a non-rejected offer for this application.',
    prehire: 'Complete required pre-hire compliance checks.',
    compliance: 'Complete required compliance checks.',
    license: 'Verify required licenses or mark them not required.',
    joined: 'Record the candidate as joined.',
  };
  return reasons[code] ?? 'Complete this stage requirement before advancing.';
}

function gateActionLabel(code: string): string {
  if (code === 'screening') return 'Open Screening';
  if (code === 'interview' || code === 'feedback' || code === 'scorecard') return 'Open Interviews';
  if (code === 'offer') return 'Open Offer';
  if (code === 'prehire' || code === 'compliance' || code === 'license') return 'Open Pre-Hire';
  if (code === 'cv' || code === 'document') return 'Open Resume';
  return 'Open Overview';
}

function gateActionTab(code: string): string {
  if (code === 'screening') return 'Screening';
  if (code === 'interview' || code === 'feedback' || code === 'scorecard') return 'Interview';
  if (code === 'offer') return 'Offer';
  if (code === 'prehire' || code === 'compliance' || code === 'license') return 'Pre-Hire';
  if (code === 'cv' || code === 'document') return 'Applied';
  return 'Applied';
}

/** B2-4: terminal file stages nothing moves. Rejected is not here: B5's audited reopen moves it back. */
export const CLOSED_STAGES = ['Joined'];

function assertCandidateEligibleForApplication(
  candidate: { status?: string | null; anonymizedAt?: Date | string | null } | null | undefined,
): void {
  if (!candidate) return;
  if (candidate.anonymizedAt != null || candidate.status === 'Archived' || candidate.status === 'Blacklisted') {
    throw new ConflictException({
      code: 'CANDIDATE_NOT_ELIGIBLE',
      message:
        candidate.anonymizedAt != null
          ? 'Anonymized candidates cannot be added to or reopened on an application.'
          : `Candidate is ${candidate.status} and cannot be added to or reopened on an application.`,
    });
  }
}

@Injectable()
export class ApplicationsService {
  private readonly logger = new Logger(ApplicationsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly emailOutbox: EmailOutboxService,
    private readonly emailTemplates: EmailTemplatesService,
    private readonly accessControl: AccessControlService,
    @Optional() @Inject(WorkflowReadinessService) private readonly workflowReadiness?: WorkflowReadinessService,
    @Optional() @Inject(AuditService) private readonly auditService?: AuditService,
  ) {}

  /**
   * A stage filter names a stage the way the pipeline shows it. Files on a configured
   * round store that round's own name ("Technical Interview"), so filtering by
   * "Interview" has to reach every configured round in that group, and filtering by a
   * round name has to reach its whole group too. The default pipeline's order decides
   * the groups: a stage belongs to the group of the last canonical stage before it.
   */
  private async expandStageFilter(organizationId: string, requested: string): Promise<string[]> {
    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { organizationId, isDefault: true, status: { not: 'Archived' } },
      include: {
        stages: {
          where: { status: { not: 'Archived' } },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
      },
    });
    return stageFilterValues(pipelineSteps(template?.stages ?? []), requested);
  }

  async listApplications(
    organizationId: string,
    query: ApplicationQueryDto,
    user?: AuthUser,
  ): Promise<PaginatedResult<Application>> {
    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize = query.pageSize && query.pageSize > 0 ? query.pageSize : 20;
    const skip = (page - 1) * pageSize;

    const where: Prisma.ApplicationWhereInput = { organizationId };

    let canViewPii = true;

    if (user) {
      const policy = await this.accessControl.getUserEffectiveScope(
        organizationId,
        user.userId,
        user.roleCodes,
      );
      canViewPii = policy.canViewPii;

      const visibility = await this.accessControl.getApplicationVisibilityWhere(user);
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        visibility,
      ];
    }

    if (query.vacancyId) where.vacancyId = query.vacancyId;
    if (query.candidateId) where.candidateId = query.candidateId;
    if (query.stage) {
      const stageValues = await this.expandStageFilter(organizationId, query.stage);
      const [first, ...rest] = stageValues;
      where.stage = rest.length > 0 ? { in: stageValues } : (first ?? query.stage);
    }    if (query.primaryRecruiterId) where.primaryRecruiterId = query.primaryRecruiterId;
    if (query.source) where.source = query.source;

    if (query.search?.trim()) {
      const term = query.search.trim();
      const searchClause: Prisma.ApplicationWhereInput[] = [
        { applicationCode: { contains: term, mode: 'insensitive' } },
        { candidate: { firstName: { contains: term, mode: 'insensitive' } } },
        { candidate: { lastName: { contains: term, mode: 'insensitive' } } },
        { candidate: { currentTitle: { contains: term, mode: 'insensitive' } } },
        { vacancy: { position: { title: { contains: term, mode: 'insensitive' } } } },
        ...(canViewPii && query.includeEmail !== 'false'
          ? [{ candidate: { email: { contains: term, mode: 'insensitive' as const } } }]
          : []),
      ];
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        { OR: searchClause },
      ];
    }

    const sortBy = query.sortBy ?? 'updatedAt';
    const sortDirection = query.sortDirection ?? 'desc';

    const [total, items] = await Promise.all([
      this.prisma.application.count({ where }),
      this.prisma.application.findMany({
        where,
        include: {
          candidate: true,
          vacancy: {
            include: { position: true, branch: true },
          },
          primaryRecruiter: true,
          taskOwner: true,
        },
        orderBy: { [sortBy]: sortDirection },
        skip,
        take: pageSize,
      }),
    ]);

    const data = items.map((app) => this.toApplication(app, canViewPii));
    if (items.length > 0) {
      const applicationIds = items.map((app) => app.id);
      const [histories, notes, screenings, followUps] = await Promise.all([
        this.prisma.applicationStatusHistory.findMany({
          where: { applicationId: { in: applicationIds } },
          orderBy: { createdAt: 'desc' },
          select: { applicationId: true, toStage: true, createdAt: true },
        }),
        this.prisma.applicationNote.findMany({
          where: { organizationId, applicationId: { in: applicationIds } },
          orderBy: { createdAt: 'desc' },
          select: { applicationId: true, createdAt: true },
        }),
        typeof this.prisma.screeningLog?.findMany === 'function'
          ? this.prisma.screeningLog.findMany({
              where: { organizationId, applicationId: { in: applicationIds } },
              orderBy: { screenedAt: 'desc' },
              select: { applicationId: true, outcome: true, screenedAt: true },
            })
          : Promise.resolve([]),
        this.prisma.task.findMany({
          where: {
            organizationId,
            entityType: 'Candidate',
            entityId: { in: items.map((app) => app.candidateId) },
            type: { startsWith: 'CandidateActivity:' },
            status: { in: ['Open', 'In Progress'] },
            dueAt: { not: null },
          },
          orderBy: { dueAt: 'asc' },
          select: { entityId: true, dueAt: true },
        }),
      ]);
      const latest = new Map<string, { at: Date; label: string }>();
      const nextFollowUpByCandidate = new Map<string, Date>();
      for (const history of histories) {
        if (!latest.has(history.applicationId)) latest.set(history.applicationId, { at: history.createdAt, label: `Moved to ${history.toStage}` });
      }
      for (const screen of screenings) {
        const current = latest.get(screen.applicationId);
        if (!current || screen.screenedAt > current.at) {
          latest.set(screen.applicationId, { at: screen.screenedAt, label: `Screened (${screen.outcome})` });
        }
      }
      for (const note of notes) {
        const current = latest.get(note.applicationId);
        if (!current || note.createdAt > current.at) latest.set(note.applicationId, { at: note.createdAt, label: 'Note added' });
      }
      for (const followUp of followUps) {
        if (followUp.entityId && followUp.dueAt && !nextFollowUpByCandidate.has(followUp.entityId)) {
          nextFollowUpByCandidate.set(followUp.entityId, followUp.dueAt);
        }
      }
      // E3: gate state per file, and the card's interview (next upcoming, else the last one).
      const [gates, interviews, offers] = await Promise.all([
        gateStates(this.prisma, items.map((a) => ({ id: a.id, stage: a.stage, rejectionReason: a.rejectionReason }))),
        this.prisma.interview.findMany({
          where: { applicationId: { in: applicationIds }, status: { not: 'Cancelled' } },
          select: { applicationId: true, scheduledStart: true, scheduledEnd: true, roomName: true, locationUrl: true },
          orderBy: { scheduledStart: 'asc' },
        }),
        this.prisma.offer.findMany({
          where: { applicationId: { in: applicationIds }, status: { not: 'Withdrawn' } },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            applicationId: true,
            status: true,
            createdAt: true,
            versions: {
              orderBy: { versionNumber: 'desc' },
              take: 1,
              select: { status: true, approvals: { select: { status: true } } },
            },
          },
        }),
      ]);
      const now = Date.now();
      const cardInterview = new Map<string, { when: 'next' | 'last'; startAt: string; endAt: string; room: { name: string | null; url: string | null } }>();
      for (const id of applicationIds) {
        const mine = interviews.filter((i) => i.applicationId === id);
        const next = mine.find((i) => i.scheduledEnd.getTime() >= now);
        const pick = next ?? mine[mine.length - 1];
        if (pick) cardInterview.set(id, { when: next ? 'next' : 'last', startAt: pick.scheduledStart.toISOString(), endAt: pick.scheduledEnd.toISOString(), room: { name: pick.roomName, url: pick.locationUrl } });
      }
      const latestOffer = new Map<string, (typeof offers)[number]>();
      for (const offer of offers) {
        if (!latestOffer.has(offer.applicationId)) latestOffer.set(offer.applicationId, offer);
      }
      for (const item of data) {
        item.gates = gates.get(item.id) ?? [];
        item.interview = cardInterview.get(item.id) ?? null;
        const event = latest.get(item.id);
        item.lastActivityAt = event?.at.toISOString() ?? item.updatedAt;
        item.lastActivityLabel = event?.label ?? 'Application updated';
        item.nextFollowUpAt = nextFollowUpByCandidate.get(item.candidateId)?.toISOString() ?? null;
        const offer = latestOffer.get(item.id);
        const version = offer?.versions[0];
        item.offerStatus = offer?.status ?? null;
        item.offerSentBack = Boolean(
          version?.status === 'Changes Requested'
          || version?.approvals.some((approval) => approval.status === 'Changes Requested'),
        );
      }
      if (this.workflowReadiness) {
        const readinessMap = await this.workflowReadiness.computeBatchForApplications(organizationId, applicationIds);
        for (const item of data) {
          const r = readinessMap.get(item.id);
          if (r) item.readiness = r;
        }
      }
    }

    return {
      data,
      total,
      page,
      pageSize,
    };
  }

  async getApplication(
    organizationId: string,
    id: string,
    user?: AuthUser,
  ): Promise<Application> {
    const policy = user
      ? await this.accessControl.getUserEffectiveScope(organizationId, user.userId, user.roleCodes)
      : null;
    // Read-only file view: also open to the current offer/final-hire approver (B1 follow-up).
    const visibility = user
      ? await this.accessControl.getApplicationReadVisibilityWhere(user)
      : { organizationId };
    const application = await this.prisma.application.findFirst({
      where: { AND: [visibility, { id }] },
      include: {
        candidate: true,
        vacancy: {
          include: {
            position: true,
            branch: true,
            assignments: true,
          },
        },
        primaryRecruiter: true,
        taskOwner: true,
      },
    });

    if (!application || application.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${id} was not found.`);
    }

    return this.toApplication(application, policy?.canViewPii ?? true);
  }

  /**
   * Return the persisted pipeline context used by the unified Applicant Profile.
   * Pipeline templates are organization-scoped today, so the active default
   * template is the effective workflow until vacancies gain an explicit
   * template relationship.
   */
  async getWorkspace(
    organizationId: string,
    id: string,
    user?: AuthUser,
  ): Promise<ApplicationWorkspaceResponse> {
    const application = await this.getApplication(organizationId, id, user);
    const [template, screening, interviews, offer, hiringCase, documentCount] = await Promise.all([
      this.prisma.pipelineTemplate.findFirst({
        where: { organizationId, isDefault: true, status: { not: 'Archived' } },
        include: {
          stages: {
            where: { status: { not: 'Archived' } },
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          },
        },
      }),
      this.prisma.screeningLog.findFirst({
        where: { organizationId, applicationId: id },
        orderBy: [{ screenedAt: 'desc' }, { createdAt: 'desc' }],
        select: { outcome: true },
      }),
      this.prisma.interview.findMany({
        where: { organizationId, applicationId: id },
        select: {
          status: true,
          scorecards: { where: { status: 'Submitted' }, select: { status: true, notes: true } },
        },
      }),
      this.prisma.offer.findFirst({
        where: { organizationId, applicationId: id },
        orderBy: { createdAt: 'desc' },
        select: { status: true },
      }),
      this.prisma.hiringCase.findUnique({
        where: { applicationId: id },
        select: {
          status: true,
          actualJoiningDate: true,
          complianceRequirements: { select: { status: true, isRequired: true } },
        },
      }),
      this.prisma.candidateDocument.count({
        where: {
          organizationId,
          candidateId: application.candidateId,
          ...eligibleCvDocumentWhere(),
        },
      }),
    ]);

    const configured = template?.stages ?? [];
    const steps = pipelineSteps(configured);
    const byId = new Map(configured.map(stage => [stage.id, stage]));
    const stages = steps.map(step => ({
      ...byId.get(step.id)!,
      stageKey: step.stageKey,
      behaviorCode: step.behaviorCode ?? null,
    }));
    let currentIndex = stages.findIndex(stage =>
      stage.name === application.stage || stage.stageKey === application.stage);
    if (currentIndex < 0) {
      currentIndex = stages.findIndex(stage => stage.behaviorCode === application.stage);
    }
    const hasCurrentStage = currentIndex >= 0;
    const allowedTransitions = new Set(application.allowedTransitions);
    const context: GateContext = {
      application,
      screeningOutcome: screening?.outcome ?? null,
      interviews,
      offerStatus: offer?.status ?? null,
      hiringStatus: hiringCase?.status ?? null,
      actualJoiningDate: hiringCase?.actualJoiningDate ?? null,
      complianceRequirements: hiringCase?.complianceRequirements ?? [],
      documentCount,
    };

    const workspaceStages: ApplicationWorkspaceStage[] = stages.map((stage, index) => {
      const isCurrent = index === currentIndex;
      const isNext = hasCurrentStage && index === currentIndex + 1;
      const isAvailable =
        isCurrent ||
        (hasCurrentStage && index <= currentIndex) ||
        isNext || (!hasCurrentStage && allowedTransitions.has(stage.stageKey));
      const requirements = [
        ...this.buildGateRequirements(stage.id, stage.entryGate, 'entry', stage.required, context),
        ...this.buildGateRequirements(stage.id, stage.exitGate, 'exit', stage.required, context),
      ];

      return {
        id: stage.id,
        name: stage.name,
        stageType: stage.stageType,
        behaviorCode: stage.behaviorCode ?? null,
        stageKey: stage.stageKey,
        sortOrder: stage.sortOrder,
        slaDays: stage.slaDays,
        defaultOwner: stage.defaultOwner,
        entryGate: stage.entryGate,
        exitGate: stage.exitGate,
        required: stage.required,
        isCurrent,
        isCompleted: hasCurrentStage && index < currentIndex,
        isNext,
        isAvailable,
        requirements,
      };
    });

    // Keep the legacy transition contract usable when an organization has not
    // configured a default pipeline yet (or an existing application predates
    // the current template). The persisted pipeline remains authoritative when
    // it contains the current stage; this fallback only prevents the workspace
    // from becoming read-only during migration/setup.
    const legacyNextStage = application.allowedTransitions.find(
      (stage) => stage !== 'Rejected' && stage !== 'Withdrawn',
    ) ?? null;
    const currentStageConfig = stages[currentIndex];
    const nextStageConfig = hasCurrentStage ? stages[currentIndex + 1] : stages.find((stage) => stage.stageKey === legacyNextStage);
    const nextStage = nextStageConfig?.stageKey ?? (hasCurrentStage ? null : legacyNextStage);
    const nextStageRequirements = [
      ...this.buildGateRequirements(
        currentStageConfig?.id ?? `${id}:current`,
        currentStageConfig?.exitGate,
        'exit',
        currentStageConfig?.required ?? false,
        context,
      ),
      ...this.buildGateRequirements(
        nextStageConfig?.id ?? `${id}:next`,
        nextStageConfig?.entryGate,
        'entry',
        nextStageConfig?.required ?? false,
        context,
      ),
    ];

    const readiness = this.workflowReadiness
      ? await this.workflowReadiness.evaluateForApplication(organizationId, id)
      : null;

    return {
      application,
      templateId: template?.id ?? null,
      templateName: template?.name ?? null,
      stages: workspaceStages,
      nextStage,
      nextStageRequirements,
      canAdvance: readiness ? readiness.canAdvance : Boolean(nextStage) && !nextStageRequirements.some((requirement) => requirement.blocking),
      ...(readiness ? { readiness } : {}),
      summary: {
        screeningOutcome: screening?.outcome ?? null,
        interviewCount: interviews.length,
        completedInterviewCount: interviews.filter((item) => item.status === 'Completed').length,
        offerStatus: offer?.status ?? null,
        hiringStatus: hiringCase?.status ?? null,
        actualJoiningDate: hiringCase?.actualJoiningDate?.toISOString() ?? null,
        documentCount,
      },
    };
  }

  async createApplication(
    organizationId: string,
    dto: CreateApplicationDto,
    user?: AuthUser,
  ): Promise<Application> {
    const vacancyVisibility = user
      ? await this.accessControl.getVacancyVisibilityWhere(user)
      : { organizationId };
    // B2-12 (v2 §7 "Import links a person already in the bank"): linking a bank person to a job the caller
    // fully sees (vacancyVisibility below) is allowed for any candidate in the organization. Nothing about the
    // person is returned beyond the new file, which the caller owns.
    const candidateVisibility: Prisma.CandidateWhereInput = { organizationId };

    const [vacancy, candidate] = await Promise.all([
      this.prisma.vacancy.findFirst({
        where: { id: dto.vacancyId, ...vacancyVisibility },
        include: {
          assignments: {
            where: { isActive: true, assignmentKind: 'PRIMARY' },
            select: { id: true },
          },
        },
      }),
      this.prisma.candidate.findFirst({ where: { id: dto.candidateId, ...candidateVisibility } }),
    ]);

    if (!vacancy || vacancy.organizationId !== organizationId) {
      throw new NotFoundException(`Vacancy ${dto.vacancyId} was not found.`);
    }

    // B3 (v2 §3 Hold): a held, filled or closed job accepts no new applications.
    assertJobAcceptsApplications(vacancy);

    if (vacancy.status === 'Open' && vacancy.assignments.length === 0) {
      throw new BadRequestException(
        `Vacancy ${vacancy.vacancyCode} has no assigned primary recruiter. Assign the vacancy before adding candidates.`,
      );
    }

    if (!candidate || candidate.organizationId !== organizationId) {
      throw new NotFoundException(`Candidate ${dto.candidateId} was not found.`);
    }

    assertCandidateEligibleForApplication(candidate);

    // B1: an administrator or inactive user can never own a file.
    for (const ownerId of new Set([dto.primaryRecruiterId, dto.taskOwnerId].filter((id): id is string => Boolean(id)))) {
      await assertEligibleOwner(this.prisma, organizationId, ownerId);
    }

    const relatedUserIds = [dto.primaryRecruiterId, dto.taskOwnerId].filter(
      (id): id is string => Boolean(id),
    );
    if (relatedUserIds.length > 0) {
      const users = await this.prisma.user.findMany({
        where: {
          id: { in: [...new Set(relatedUserIds)] },
          organizationId,
          status: 'Active',
        },
        select: { id: true },
      });
      if (users.length !== new Set(relatedUserIds).size) {
        throw new NotFoundException('One or more assigned users were not found in this organization.');
      }
    }

    const existing = await this.prisma.application.findUnique({
      where: {
        vacancyId_candidateId: {
          vacancyId: dto.vacancyId,
          candidateId: dto.candidateId,
        },
      },
    });

    if (existing) {
      throw new ConflictException({
        code: 'APPLICATION_EXISTS',
        message: `Candidate ${candidate.firstName} ${candidate.lastName} has already applied to vacancy ${vacancy.vacancyCode}.`,
        details: {
          applicationId: existing.id,
          applicationCode: existing.applicationCode,
          stage: existing.stage,
        },
      });
    }

    const applicationCode = await this.nextApplicationCode();
    const resolvedSource = dto.source?.trim() ?? candidate.source ?? null;
    const isReferral = Boolean(resolvedSource && /\breferral\b/i.test(resolvedSource));
    const resolvedReferrer = isReferral
      ? (dto.referrerName?.trim() || candidate.referrerName?.trim() || null)
      : null;
    if (isReferral && (!resolvedReferrer || resolvedReferrer.length < 2)) {
      throw new BadRequestException({ code: 'REFERRER_REQUIRED', field: 'referrerName', message: 'Referrer name is required when source is Referral.' });
    }
    const defaultOwnerId = dto.primaryRecruiterId ?? vacancy.primaryRecruiterId ?? (user?.userId && !user.roleCodes.includes('ADMINISTRATOR') ? user.userId : null);

    let created;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        await lockVacancyLifecycleByVacancy(tx, organizationId, dto.vacancyId);
        const lockedVacancy = await tx.vacancy.findFirst({
          where: { id: dto.vacancyId, organizationId },
          select: {
            id: true,
            status: true,
            vacancyCode: true,
            vacancyRequest: { select: { status: true } },
          },
        });
        if (!lockedVacancy) {
          throw new NotFoundException(`Vacancy ${dto.vacancyId} was not found.`);
        }
        if (lockedVacancy.vacancyRequest?.status === 'Cancelled') {
          throw new ConflictException({
            code: 'REQUISITION_CANCELLED',
            message: 'This requisition is cancelled and accepts no new applications.',
          });
        }
        assertJobAcceptsApplications(lockedVacancy);
        const app = await tx.application.create({
          data: {
            organizationId,
            applicationCode,
            vacancyId: dto.vacancyId,
            candidateId: dto.candidateId,
            stage: 'Applied',
            source: resolvedSource,
            referrerName: resolvedReferrer,
            // Default the file owner to the job owner (B1), or acting recruiter if job unowned; never an admin.
            primaryRecruiterId: defaultOwnerId,
            taskOwnerId: dto.taskOwnerId ?? null,
          },
          include: {
            candidate: true,
            vacancy: { include: { position: true, branch: true } },
            primaryRecruiter: true,
            taskOwner: true,
          },
        });

        await tx.applicationStatusHistory.create({
          data: {
            applicationId: app.id,
            fromStage: null,
            toStage: 'Applied',
            reason: 'Initial application submitted',
          },
        });

        return app;
      });
    } catch (error) {
      // Ticket 09: concurrent uploads racing on unique (vacancyId, candidateId) map cleanly to 409 APPLICATION_EXISTS.
      const code = (error as { code?: string } | null)?.code;
      if (code === 'P2002') {
        const raced = await this.prisma.application.findUnique({
          where: {
            vacancyId_candidateId: {
              vacancyId: dto.vacancyId,
              candidateId: dto.candidateId,
            },
          },
        });
        throw new ConflictException({
          code: 'APPLICATION_EXISTS',
          message: `Candidate ${candidate.firstName} ${candidate.lastName} has already applied to vacancy ${vacancy.vacancyCode}.`,
          ...(raced
            ? { details: { applicationId: raced.id, applicationCode: raced.applicationCode, stage: raced.stage } }
            : {}),
        });
      }
      throw error;
    }

    return this.toApplication(created);
  }

  async updateStage(
    organizationId: string,
    id: string,
    actorUserId: string,
    dto: UpdateApplicationStageDto,
    user?: AuthUser,
  ): Promise<Application> {
    const application = await this.getApplication(organizationId, id, user);

    if (application.stage !== dto.expectedStage || application.version !== dto.expectedVersion) {
      this.throwTransitionConflict(application);
    }
    // B2-4 (v2 §7 "Closed files do not move"): Joined is terminal; nothing moves it (not even to Rejected).
    if (CLOSED_STAGES.includes(application.stage)) {
      throw new ConflictException({ code: 'FILE_CLOSED', message: `This file is ${application.stage} (closed); it cannot move to ${dto.stage}.` });
    }

    // Applications created before a pipeline template was configured (or
    // using a custom stage name) do not have a canonical transition map
    // entry. When a persisted pipeline contains the current stage, its
    // ordering is authoritative; only the immediate next stage (plus the
    // terminal rejection paths) can be selected. The canonical map remains
    // the fallback for legacy records without a matching pipeline stage.
    if (dto.stage === 'Withdrawn') {
      throw new ConflictException({
        code: 'WITHDRAWN_NOT_AN_EXIT',
        message: `Withdrawn is not a manual exit. Reject with the reason "${WITHDRAWN_BY_CANDIDATE_REASON}".`,
      });
    }
    const allowed = ALLOWED_STAGE_TRANSITIONS[application.stage] ?? [];
    const workspace = await this.getWorkspace(organizationId, id, user);
    const configuredNext = workspace.stages.find((stage) => stage.isNext);
    const currentWorkspaceStage = workspace.stages.find((stage) => stage.isCurrent);
    const fromBehavior = inferStageBehaviorCode({
      name: application.stage,
      behaviorCode: currentWorkspaceStage?.behaviorCode,
      stageType: currentWorkspaceStage?.stageType,
    });
    if (fromBehavior === 'Joined') {
      throw new ConflictException({ code: 'FILE_CLOSED', message: `This file is ${application.stage} (closed); it cannot move to ${dto.stage}.` });
    }
    if (configuredNext?.name === dto.stage && (configuredNext.stageKey || configuredNext.behaviorCode === 'Joined')) {
      dto = { ...dto, stage: configuredNext.stageKey ?? 'Joined' };
    } else if (fromBehavior === 'Rejected') {
      const matchedReopenStage = workspace.stages.find((s) => s.name === dto.stage || s.stageKey === dto.stage);
      if (matchedReopenStage?.stageKey) {
        dto = { ...dto, stage: matchedReopenStage.stageKey };
      }
    }
    const targetWorkspaceStage = workspace.stages.find(
      (stage) => (stage.stageKey ?? stage.name) === dto.stage || stage.name === dto.stage,
    );
    const toBehavior = inferStageBehaviorCode({
      name: dto.stage,
      behaviorCode: targetWorkspaceStage?.behaviorCode,
      stageType: targetWorkspaceStage?.stageType,
    });
    const REOPEN_TARGET_BEHAVIORS = new Set(['Applied', 'Screening', 'Interview', 'Assessment', 'Offer', 'Pre-Hire']);
    const isReopenTransition =
      fromBehavior === 'Rejected' &&
      (REOPEN_TARGETS.includes(dto.stage) || REOPEN_TARGET_BEHAVIORS.has(toBehavior));
    const configuredNextAllowed = configuredNext && workspace.nextStage === dto.stage;
    const hasPersistedCurrentStage = workspace.stages.some((stage) => stage.isCurrent);
    const isTerminalEscape = dto.stage === 'Rejected' || toBehavior === 'Rejected';
    const transitionAllowed = isReopenTransition
      ? true
      : hasPersistedCurrentStage
        ? configuredNextAllowed || isTerminalEscape
        : allowed.includes(dto.stage);
    if (!transitionAllowed) {
      const choices = hasPersistedCurrentStage
        ? [workspace.nextStage, 'Rejected'].filter((stage) => stage && stage !== 'Withdrawn')
        : allowed;
      throw new BadRequestException(
        `Cannot transition application from ${application.stage} to ${dto.stage}. Allowed transitions: ${[...new Set(choices)].join(', ')}.`,
      );
    }

    // B5 / R9: Reopening a Rejected application checks candidate eligibility, owner/manager + reason,
    // and requires fresh or revalidated evidence when reopening past Screening BEFORE assertStageGate.
    let reopenReason: string | null = null;
    let reopenEvidenceVerified = false;
    if (isReopenTransition) {
      const candidateRow =
        typeof this.prisma.candidate?.findUnique === 'function'
          ? await this.prisma.candidate.findUnique({
              where: { id: application.candidateId },
              select: { status: true, anonymizedAt: true },
            })
          : null;
      assertCandidateEligibleForApplication(candidateRow ?? application.candidate);
      reopenReason = await assertReopenAllowed(this.prisma, application, actorUserId, dto.reason);
      if (REOPEN_EVIDENCE_TARGETS.has(toBehavior) || REOPEN_EVIDENCE_TARGETS.has(dto.stage)) {
        reopenEvidenceVerified = await assertReopenEvidence(this.prisma, organizationId, application, {
          reopenEvidenceVerified: dto.reopenEvidenceVerified,
        });
      } else {
        reopenEvidenceVerified = Boolean(dto.reopenEvidenceVerified);
      }
    }
    const rejectionReason = toBehavior === 'Rejected'
      ? await resolveRejectionReason(this.prisma, organizationId, dto.reason, dto.note)
      : null;
    const gateStage = configuredNextAllowed && workspace.nextStage === 'Interview' ? 'Interview' : dto.stage;
    const pipelineStageRounds = workspace.stages.map((stage) => ({
      id: stage.id,
      name: stage.name,
      stageType: stage.stageType,
      behaviorCode: stage.behaviorCode ?? null,
      sortOrder: stage.sortOrder,
      status: 'Active',
      isHiredStage: stage.behaviorCode === 'Joined',
    }));
    await assertStageGate(this.prisma, application, gateStage, {
      fromBehavior,
      toBehavior,
      fromStageId: currentWorkspaceStage?.id ?? null,
      ...(pipelineStageRounds.length > 0 ? { stages: pipelineStageRounds } : {}),
    });

    const gateRequirements = workspace.nextStage === gateStage
      ? workspace.nextStageRequirements
      : workspace.stages.find((stage) => (stage.stageKey ?? stage.name) === dto.stage)?.requirements ?? [];
    const blockingRequirements = gateRequirements.filter((requirement) => requirement.blocking);
    if (blockingRequirements.length > 0) {
      throw new BadRequestException({
        code: 'STAGE_GATE_BLOCKED',
        message: `Cannot move to ${dto.stage} until all required stage requirements are complete.`,
        details: { targetStage: dto.stage, requirements: blockingRequirements },
      });
    }

    const joiningProfile =
      toBehavior === 'Joined' && user && typeof this.prisma.user?.findFirst === 'function'
        ? await loadAccessProfile(this.prisma, user)
        : null;
    const joiningDate = dto.actualJoiningDate ? new Date(dto.actualJoiningDate) : null;
    const plannedJoiningDate =
      dto.plannedJoiningDate !== undefined
        ? (dto.plannedJoiningDate ? new Date(dto.plannedJoiningDate) : null)
        : undefined;
    if (toBehavior === 'Joined') {
      await assertCanMarkJoined(this.prisma, {
        applicationId: id,
        actor: joiningProfile,
        actualJoiningDate: joiningDate,
        enforceActor: Boolean(joiningProfile),
        enforceRecord: true,
      });
    }

    let joinedHiringCaseId: string | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockVacancyLifecycleByApplication(tx, organizationId, id);
      if (reopenReason) {
        const lockedApp = await tx.application.findFirst({
          where: { id, organizationId },
          select: {
            id: true,
            stage: true,
            vacancy: {
              select: {
                status: true,
                vacancyCode: true,
                vacancyRequest: { select: { status: true } },
              },
            },
          },
        });
        if (!lockedApp) return null;
        if (lockedApp.vacancy?.vacancyRequest?.status === 'Cancelled') {
          throw new ConflictException({
            code: 'REQUISITION_CANCELLED',
            message: 'This requisition is cancelled; applications cannot be reopened.',
          });
        }
        if (lockedApp.vacancy?.status === 'Closed') {
          throw new ConflictException({
            code: 'JOB_NOT_ACCEPTING_APPLICATIONS',
            message: `Job ${lockedApp.vacancy.vacancyCode} is Closed and applications cannot be reopened.`,
            status: 'Closed',
          });
        }
      }
      if (toBehavior === 'Joined') {
        const joinResult = await executeJoiningTransition(tx as unknown as JoiningExecutionTx, {
          organizationId,
          applicationId: id,
          fromStage: dto.expectedStage,
          actor: joiningProfile,
          actorUserId: actorUserId ?? null,
          actualJoiningDate: joiningDate,
          ...(plannedJoiningDate !== undefined ? { plannedJoiningDate } : {}),
          expectedStage: dto.expectedStage,
          expectedVersion: dto.expectedVersion,
          reason: dto.reason,
        });
        joinedHiringCaseId = joinResult.hiringCaseId;
        if (joinResult.status !== 'joined') {
          return null;
        }
        return tx.application.findUnique({
          where: { id },
          include: {
            candidate: true,
            vacancy: { include: { position: true, branch: true } },
            primaryRecruiter: true,
            taskOwner: true,
          },
        });
      }

      const changed = await tx.application.updateMany({
        where: {
          id,
          organizationId,
          stage: dto.expectedStage,
          version: dto.expectedVersion,
        },
        data: {
          stage: dto.stage,
          version: { increment: 1 },
          ...(rejectionReason ? { rejectionReason, reopenEvidenceVerified: false } : {}),
          // Reopen clears the current rejection reason; history keeps the rejection row.
          ...(reopenReason
            ? {
                rejectionReason: null,
                reopenedAt: new Date(),
                reopenedById: actorUserId,
                reopenEvidenceVerified,
              }
            : {}),
        },
      });

      if (changed.count !== 1) return null;

      if (CLOSED_STAGES.includes(dto.stage) || toBehavior === 'Rejected') {
        const hiringCaseId =
          typeof (tx as { hiringCase?: { findFirst?: (a: unknown) => Promise<{ id: string } | null> } }).hiringCase?.findFirst === 'function'
            ? (await tx.hiringCase.findFirst({ where: { applicationId: id, organizationId }, select: { id: true } }))?.id ?? null
            : null;
        await dismissClosedApplicationTasks(tx, organizationId, id, hiringCaseId);
      }

      await tx.applicationStatusHistory.create({
        data: {
          applicationId: id,
          fromStage: dto.expectedStage,
          toStage: dto.stage,
          changedById: actorUserId,
          reason: rejectionReason ?? reopenReason ?? dto.reason?.trim() ?? null,
        },
      });

      // Rejecting a candidate in Applied/Screening for suitability counts as a completed CV screening
      // unless a finalized screening log was already recorded or the closure is administrative.
      if (
        toBehavior === 'Rejected' &&
        (CV_SCREENING_STAGES.has(dto.expectedStage) || fromBehavior === 'Applied' || fromBehavior === 'Screening') &&
        actorUserId &&
        rejectionReason &&
        !NON_SCREENING_REJECTION_REASONS.has(rejectionReason.trim().toLowerCase())
      ) {
        const screeningDelegate = (tx as { screeningLog?: PrismaService['screeningLog'] }).screeningLog;
        if (typeof screeningDelegate?.findFirst === 'function' && typeof screeningDelegate?.create === 'function') {
          const existing = await screeningDelegate.findFirst({
            where: { organizationId, applicationId: id, outcome: { not: '__discarded__' } },
            select: { id: true },
          });
          if (!existing) {
            const extraNote = dto.note?.trim();
            const notes = extraNote && !rejectionReason.startsWith('Other:')
              ? `${rejectionReason} (${extraNote})`
              : rejectionReason;
            await screeningDelegate.create({
              data: {
                organizationId,
                applicationId: id,
                screenerId: actorUserId,
                outcome: 'Failed',
                notes,
                method: 'CV Review',
                evidenceSource: 'CV / Application Review',
                nextStep: 'Do not proceed',
              },
            });
          }
        }
      }

      return tx.application.findUnique({
        where: { id },
        include: {
          candidate: true,
          vacancy: { include: { position: true, branch: true } },
          primaryRecruiter: true,
          taskOwner: true,
        },
      });
    });

    if (!updated) {
      const current = await this.getApplication(organizationId, id, user);
      this.throwTransitionConflict(current);
    }

    if (dto.stage === 'Joined') {
      await this.auditService?.log({
        organizationId,
        actorUserId,
        action: 'Confirm Joining',
        entityType: 'HiringCase',
        entityId: joinedHiringCaseId ?? id,
        result: 'Success',
        afterData: {
          applicationId: id,
          status: 'Joined',
          actualJoiningDate: joiningDate?.toISOString() ?? null,
        },
      });
    } else if (reopenReason) {
      await this.auditService?.log({
        organizationId,
        actorUserId,
        action: 'APPLICATION_REOPEN',
        entityType: 'Application',
        entityId: id,
        result: 'Success',
        reason: reopenReason,
        beforeData: {
          stage: dto.expectedStage,
          rejectionReason: application.rejectionReason ?? null,
        },
        afterData: {
          stage: dto.stage,
          reopenEvidenceVerified,
        },
      });
    }

    // C2 — Enter-stage runner (post-commit, best-effort; errors are logged but never surface to caller)
    this.fireStageAutomation(organizationId, updated!, dto.stage).catch((err: unknown) => {
      this.logger.error(`[automation] stage-enter runner failed for application ${id} → ${dto.stage}: ${err instanceof Error ? err.message : String(err)}`);
    });

    return this.toApplication(updated);
  }

  async updateApplication(
    organizationId: string,
    id: string,
    _actorUserId: string,
    dto: UpdateApplicationDto,
    user?: AuthUser,
  ): Promise<Application> {
    await this.getApplication(organizationId, id, user);

    // B1: Admin never owns or reassigns files (reassignment proper is B7).
    if ((dto.primaryRecruiterId !== undefined || dto.taskOwnerId !== undefined) && user && this.accessControl) {
      const profile = await this.accessControl.getAccessProfile(user);
      if (profile.isAdmin) {
        throw new ForbiddenException({ code: 'ADMIN_CANNOT_REASSIGN', message: 'Administrators cannot assign or reassign file owners.' });
      }
    }
    for (const ownerId of [dto.primaryRecruiterId, dto.taskOwnerId]) {
      if (ownerId) await assertEligibleOwner(this.prisma, organizationId, ownerId);
    }

    const updateData: Prisma.ApplicationUpdateInput = {};

    if (dto.primaryRecruiterId !== undefined) {
      if (dto.primaryRecruiterId === null) {
        updateData.primaryRecruiter = { disconnect: true };
      } else {
        const recruiter = await this.prisma.user.findFirst({
          where: { id: dto.primaryRecruiterId, organizationId, status: 'Active' },
        });
        if (!recruiter) {
          throw new NotFoundException('Recruiter not found in this organization');
        }
        updateData.primaryRecruiter = { connect: { id: dto.primaryRecruiterId } };
      }
    }

    if (dto.taskOwnerId !== undefined) {
      if (dto.taskOwnerId === null) {
        updateData.taskOwner = { disconnect: true };
      } else {
        const owner = await this.prisma.user.findFirst({
          where: { id: dto.taskOwnerId, organizationId, status: 'Active' },
        });
        if (!owner) {
          throw new NotFoundException('Task owner not found in this organization');
        }
        updateData.taskOwner = { connect: { id: dto.taskOwnerId } };
      }
    }

    const updated = await this.prisma.application.update({
      where: { id },
      data: updateData,
      include: {
        candidate: true,
        vacancy: { include: { position: true, branch: true } },
        primaryRecruiter: true,
        taskOwner: true,
      },
    });

    return this.toApplication(updated);
  }

  async requestInformation(
    organizationId: string,
    id: string,
    actorUserId: string,
    dto: { note: string; followUpDate?: string | null },
    user?: AuthUser,
  ): Promise<Application> {
    await this.getApplication(organizationId, id, user);
    const note = dto.note.trim();
    if (!note) throw new BadRequestException('Information request details are required.');
    let followUp: Date | null = null;
    if (dto.followUpDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.followUpDate) || Number.isNaN(Date.parse(`${dto.followUpDate}T00:00:00Z`))) {
        throw new BadRequestException('followUpDate must be YYYY-MM-DD.');
      }
      followUp = new Date(`${dto.followUpDate}T00:00:00Z`);
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const app = await tx.application.update({
        where: { id },
        data: {
          infoRequestedAt: new Date(),
          infoRequestNote: note.slice(0, 500),
          ...(followUp ? { followUpDate: followUp } : {}),
        },
        include: {
          candidate: true,
          vacancy: { include: { position: true, branch: true } },
          primaryRecruiter: true,
          taskOwner: true,
        },
      });
      await tx.applicationNote.create({
        data: {
          organizationId,
          applicationId: id,
          authorId: actorUserId,
          content: `[Information Requested] ${note}`,
        },
      });
      return app;
    });
    return this.toApplication(updated);
  }

  async getApplicationHistory(
    organizationId: string,
    id: string,
    user?: AuthUser,
  ): Promise<ApplicationStatusHistoryItem[]> {
    await this.getApplication(organizationId, id, user);

    const history = await this.prisma.applicationStatusHistory.findMany({
      where: { applicationId: id },
      include: { changedBy: true },
      orderBy: { createdAt: 'desc' },
    });

    return history.map((h) => ({
      id: h.id,
      applicationId: h.applicationId,
      fromStage: h.fromStage,
      toStage: h.toStage,
      changedById: h.changedById,
      changedByName: h.changedBy?.displayName,
      reason: h.reason,
      createdAt: h.createdAt.toISOString(),
    }));
  }

  async listNotes(
    organizationId: string,
    applicationId: string,
    user?: AuthUser,
  ): Promise<ApplicationNote[]> {
    await this.getApplication(organizationId, applicationId, user);

    const notes = await this.prisma.applicationNote.findMany({
      where: {
        applicationId,
        organizationId,
      },
      include: {
        author: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return notes.map((note) => this.toApplicationNote(note));
  }

  async createNote(
    organizationId: string,
    applicationId: string,
    authorId: string,
    content: string,
    user?: AuthUser,
  ): Promise<ApplicationNote> {
    await this.getApplication(organizationId, applicationId, user);

    const trimmed = content.trim();
    if (!trimmed) {
      throw new BadRequestException('Note content cannot be empty.');
    }

    const note = await this.prisma.applicationNote.create({
      data: {
        organizationId,
        applicationId,
        authorId,
        content: trimmed,
      },
      include: {
        author: true,
      },
    });

    return this.toApplicationNote(note);
  }

  private async nextApplicationCode(): Promise<string> {
    const year = new Date().getUTCFullYear();
    const seq = await this.prisma.codeSequence.upsert({
      where: { key: `APP:${year}` },
      create: { key: `APP:${year}`, lastIssued: 1 },
      update: { lastIssued: { increment: 1 } },
    });
    return `APP-${year}-${String(seq.lastIssued).padStart(3, '0')}`;
  }

  private maskEmail(email: string | null | undefined): string {
    if (!email || !email.includes('@')) return '***';
    const parts = email.split('@');
    const local = parts[0] ?? '';
    const domain = parts[1] ?? '';
    const visible = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
    return `${visible}***@${domain}`;
  }

  private maskPhone(phone: string | null | undefined): string | null {
    if (!phone) return null;
    return phone.length > 4 ? `${phone.slice(0, 4)}****${phone.slice(-2)}` : '****';
  }

  private buildGateRequirements(
    stageId: string,
    rawGate: string | null | undefined,
    kind: 'entry' | 'exit',
    stageRequired: boolean,
    context: GateContext,
  ): ApplicationStageRequirement[] {
    if (!rawGate?.trim()) return [];

    return rawGate
      .split(/[;,|]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((label, index) => {
        const code = normalizeGateCode(label);
        const complete = this.evaluateGate(code, context);
        const required = stageRequired;
        const isKnown = KNOWN_GATE_CODES.has(code);
        return {
          id: `${stageId}:${kind}:${index}`,
          code,
          label,
          kind,
          required,
          complete,
          blocking: required && !complete,
          reason: complete
            ? null
            : isKnown
              ? gateIncompleteReason(code)
              : 'This custom requirement needs a supported completion signal.',
          actionLabel: complete ? null : gateActionLabel(code),
          actionTab: complete ? null : gateActionTab(code),
        } satisfies ApplicationStageRequirement;
      });
  }

  private evaluateGate(code: string, context: GateContext): boolean {
    switch (code) {
      case 'candidate':
      case 'identity':
        return Boolean(
          context.application.candidate?.firstName &&
            context.application.candidate?.lastName &&
            (context.application.candidate.email || context.application.candidate.phone),
        );
      case 'cv':
      case 'document':
        return context.documentCount > 0;
      case 'assignment':
      case 'owner':
        return Boolean(context.application.primaryRecruiterId || context.application.taskOwnerId);
      case 'screening':
        return context.screeningOutcome === 'Passed';
      case 'interview':
        return context.interviews.some(
          (interview) =>
            interview.status === 'Completed' ||
            interview.scorecards.some((scorecard) => scorecard.status === 'Submitted'),
        );
      case 'feedback':
      case 'scorecard':
        return context.interviews.some((interview) =>
          interview.scorecards.some((scorecard) => scorecard.status === 'Submitted' && Boolean(scorecard.notes?.trim())),
        );
      case 'offer':
        return Boolean(context.offerStatus && context.offerStatus !== 'Rejected');
      case 'prehire':
      case 'compliance':
      case 'license':
        return (
          context.hiringStatus === 'Pending Final Approval' ||
          context.hiringStatus === 'Awaiting Joining' ||
          context.hiringStatus === 'Joined'
        ) &&
          context.complianceRequirements.every(
            (requirement) => !requirement.isRequired || requirement.status === 'Verified' || requirement.status === 'Not Required',
          );
      case 'joined':
        return context.hiringStatus === 'Joined' || Boolean(context.actualJoiningDate);
      default:
        return false;
    }
  }

  private toApplication(
    record: Prisma.ApplicationGetPayload<{
      include: {
        candidate: true;
        vacancy: { include: { position: true, branch: true } };
        primaryRecruiter: true;
        taskOwner: true;
      };
    }>,
    canViewPii = true,
  ): Application {
    return {
      id: record.id,
      organizationId: record.organizationId,
      applicationCode: record.applicationCode,
      vacancyId: record.vacancyId,
      candidateId: record.candidateId,
      stage: record.stage as ApplicationStage,
      rejectionReason: record.rejectionReason ?? null,
      allowedTransitions: ALLOWED_STAGE_TRANSITIONS[record.stage as ApplicationStage] ?? [],
      version: record.version ?? 1,
      source: record.source,
      referrerName: record.referrerName ?? null,
      infoRequestedAt: record.infoRequestedAt?.toISOString() ?? null,
      infoRequestNote: record.infoRequestNote ?? null,
      primaryRecruiterId: record.primaryRecruiterId,
      primaryRecruiterName: record.primaryRecruiter?.displayName,
      taskOwnerId: record.taskOwnerId,
      taskOwnerName: record.taskOwner?.displayName,
      /** B5: owner-editable follow-up date (YYYY-MM-DD). */
      followUpDate: record.followUpDate ? record.followUpDate.toISOString().slice(0, 10) : null,
      candidate: record.candidate
        ? {
            id: record.candidate.id,
            organizationId: record.candidate.organizationId,
            candidateCode: record.candidate.candidateCode,
            firstName: record.candidate.firstName,
            lastName: record.candidate.lastName,
            email: canViewPii ? record.candidate.email : this.maskEmail(record.candidate.email),
            phone: canViewPii ? record.candidate.phone : this.maskPhone(record.candidate.phone),
            currentTitle: record.candidate.currentTitle,
            currentCompany: record.candidate.currentCompany,
            summary: record.candidate.summary,
            skills: record.candidate.skills,
            experienceYears: record.candidate.experienceYears,
            location: record.candidate.location,
            certifications: record.candidate.certifications,
            languages: record.candidate.languages,
            availability: record.candidate.availability,
            source: record.candidate.source,
            status: record.candidate.status as Candidate['status'],
            consentStatus: record.candidate.consentStatus,
            consentCapturedAt: record.candidate.consentCapturedAt?.toISOString() ?? null,
            consentSource: record.candidate.consentSource,
            createdAt: record.candidate.createdAt.toISOString(),
            updatedAt: record.candidate.updatedAt.toISOString(),
          }
        : undefined,
      vacancyCode: record.vacancy?.vacancyCode,
      positionTitle: record.vacancy?.position?.title,
      vacancyLocation: record.vacancy?.location ?? record.vacancy?.branch?.name ?? null,
      vacancyBranchName: record.vacancy?.branch?.name ?? null,
      reopenedAt: record.reopenedAt?.toISOString() ?? null,
      reopenedById: record.reopenedById ?? null,
      reopenEvidenceVerified: record.reopenEvidenceVerified ?? false,
      appliedAt: record.appliedAt.toISOString(),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  private throwTransitionConflict(current: Application): never {
    throw new ConflictException({
      code: 'CONFLICT',
      message: 'This application changed before the stage update could be saved.',
      details: {
        currentApplication: current,
        currentStage: current.stage,
        currentVersion: current.version,
      },
    });
  }

  private toApplicationNote(
    record: Prisma.ApplicationNoteGetPayload<{
      include: {
        author: true;
      };
    }>,
  ): ApplicationNote {
    return {
      id: record.id,
      organizationId: record.organizationId,
      applicationId: record.applicationId,
      authorId: record.authorId,
      authorName: record.author?.displayName,
      authorEmail: record.author?.email,
      content: record.content,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  /**
   * C2 — Enter-stage automation runner.
   *
   * Runs AFTER the 409-safe stage commit. Finds the pipeline stage whose name
   * matches `stageName` in the org's default template, then:
   * 1. Resolves the linked EmailTemplate (if any).
   * 2. Interpolates {{candidateName}} / {{positionTitle}} / {{stageName}} / {{organizationName}}.
   * 3. Enqueues a candidate-facing email via the transactional outbox.
   * 4. Creates an ApplicationNote tagged [Automation] for the timeline.
   *
   * All steps run in a single transaction. Failures are caught by the caller
   * and only logged — they never surface as a 5xx to the recruiter.
   */
  private async fireStageAutomation(
    organizationId: string,
    app: Prisma.ApplicationGetPayload<{
      include: {
        candidate: true;
        vacancy: { include: { position: true, branch: true } };
        primaryRecruiter: true;
        taskOwner: true;
      };
    }>,
    stageName: string,
  ): Promise<void> {
    // Look up default pipeline template for the org
    const defaultTemplate = await this.prisma.pipelineTemplate.findFirst({
      where: { organizationId, isDefault: true, status: { not: 'Archived' } },
      include: {
        stages: {
          where: { status: { not: 'Archived' }, name: stageName },
          include: { emailTemplate: true },
        },
      },
    });

    const matchedStage = defaultTemplate?.stages[0];
    if (!matchedStage?.emailTemplate || matchedStage.emailTemplate.status === 'Archived') {
      return; // No automation configured for this stage
    }

    const template = matchedStage.emailTemplate;
    const candidateName = app.candidate
      ? `${app.candidate.firstName} ${app.candidate.lastName}`.trim()
      : 'Candidate';
    const positionTitle = app.vacancy?.position?.title ?? 'the position';

    // Resolve organization name
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });

    const vars: Record<string, string> = {
      candidateName,
      positionTitle,
      stageName,
      organizationName: org?.name ?? 'Our Organization',
    };

    const renderedSubject = EmailTemplatesService.render(template.subject, vars);
    const renderedBody = EmailTemplatesService.render(template.bodyTemplate, vars);
    const toEmail = app.candidate?.email;

    if (!toEmail) {
      this.logger.warn(`[automation] skipping email for application ${app.id}: candidate has no email address`);
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await this.emailOutbox.enqueueWithTx(tx, {
        toEmail,
        subject: renderedSubject,
        template: 'notification',
        payload: { title: renderedSubject, message: renderedBody },
        organizationId,
      });

      await tx.applicationNote.create({
        data: {
          organizationId,
          applicationId: app.id,
          authorId: null,
          content: `[Automation] Stage email queued: "${renderedSubject}" → ${toEmail}`,
        },
      });
    });

    this.logger.log(`[automation] stage-enter email queued for application ${app.id} (stage=${stageName}, template="${template.name}")`);
  }
}

