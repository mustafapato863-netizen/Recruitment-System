import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  LightweightReadinessSummary,
  MissingScorecardItem,
  WorkflowBehaviorCode,
  WorkflowNextAction,
  WorkflowNextStageOption,
  WorkflowPendingApproval,
  WorkflowReadinessSummary,
  WorkflowRequirementStatus,
  WorkflowStageRef,
} from '@recruitflow/contracts';
import {
  inferStageBehaviorCode,
  isScreeningOutcomeReadyForInterview,
  resolveScreeningOutcomeBehavior,
} from '@recruitflow/validation';
import { PrismaService } from '../database/prisma.service';
import { pipelineSteps } from '../pipeline-settings/pipeline-steps';
import { hasEligibleCvDocument, type EligibleCvDocLike } from '../documents/cv-eligibility';
import {
  JOINING_CHECK_LABELS,
  caseFingerprint,
  joiningTypeForRequirement,
  panelAssessmentFacts,
  resolveSnapshot,
} from '../hiring/joining-policy';
import {
  evaluateInterviewReadiness,
  parseNoShowDecisionNote,
} from '../interviews/interview-rules';

type PipelineStageRow = {
  id: string;
  name: string;
  stageType: string;
  behaviorCode?: string | null;
  sortOrder: number;
  slaDays?: number | null;
  defaultOwner?: string | null;
  entryGate?: string | null;
  exitGate?: string | null;
  required?: boolean;
  isHiredStage?: boolean;
};

type ApplicationReadinessRow = {
  id: string;
  organizationId: string;
  candidateId: string;
  vacancyId: string;
  stage: string;
  rejectionReason: string | null;
  followUpDate: Date | null;
  infoRequestedAt: Date | null;
  infoRequestNote: string | null;
  appliedAt: Date;
  updatedAt: Date;
  reopenEvidenceVerified?: boolean;
  primaryRecruiterId: string | null;
  taskOwnerId: string | null;
  primaryRecruiter?: { id: string; displayName: string } | null;
  taskOwner?: { id: string; displayName: string } | null;
  candidate?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    status: string;
    anonymizedAt: Date | null;
  } | null;
  vacancy?: {
    id: string;
    status: string;
    approvedHeadcount: number;
    joinedHeadcount: number;
    primaryRecruiterId: string | null;
    primaryRecruiter?: { id: string; displayName: string } | null;
    position?: { title: string; metadata: unknown } | null;
  } | null;
  joiningChecks?: Array<{
    type: string;
    verified: boolean;
    expiryDate: Date | null;
    documentId: string | null;
  }>;
  statusHistory?: Array<{
    toStage: string;
    createdAt: Date;
  }>;
};

type ScreeningLogRow = {
  applicationId: string;
  outcome: string;
  notes: string | null;
  expectedSalary: unknown;
  salaryCurrency: string | null;
  salaryPeriod?: string | null;
  screenedAt: Date;
  createdAt: Date;
};

type InterviewRow = {
  id: string;
  applicationId: string;
  title: string;
  interviewType: string;
  stageContext?: string | null;
  status: string;
  scheduledStart?: Date;
  scheduledEnd: Date;
  createdAt?: Date;
  attendees: Array<{ userId: string; response?: string | null; user?: { displayName: string } | null }>;
  scorecards: Array<{ interviewerId: string; status: string; notes?: string | null }>;
};

type OfferRow = {
  id: string;
  applicationId: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  versions: Array<{
    id: string;
    versionNumber: number;
    status: string;
    updatedAt: Date;
    approvals: Array<{
      status: string;
      approverUserId: string | null;
      roleCode: string;
      createdAt: Date;
      approver?: { id: string; displayName: string } | null;
    }>;
  }>;
};

type HiringCaseRow = {
  id: string;
  applicationId: string;
  status: string;
  plannedJoiningDate: Date | null;
  actualJoiningDate: Date | null;
  requirementSnapshot: unknown;
  approvalFingerprint: string | null;
  ownerUserId: string | null;
  complianceRequirements: Array<{
    type: string;
    name: string;
    status: string;
    isRequired: boolean;
    expiryDate: Date | null;
  }>;
  approvals: Array<{
    status: string;
    roleCode: string;
    invalidatedAt: Date | null;
    decisionFingerprint: string | null;
    approverUserId: string | null;
    createdAt: Date;
    approver?: { id: string; displayName: string } | null;
  }>;
};

type OutcomeCatalogRow = {
  code: string | null;
  name: string;
  metadata: unknown;
};

const CANONICAL_FALLBACK_STAGES: PipelineStageRow[] = [
  { id: 'canonical-applied', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0, required: true },
  { id: 'canonical-screening', name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 1, required: true },
  { id: 'canonical-interview', name: 'Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 2, required: true },
  { id: 'canonical-offer', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 3, required: true },
  { id: 'canonical-prehire', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 4, required: true },
  { id: 'canonical-joined', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 5, required: true, isHiredStage: true },
];

@Injectable()
export class WorkflowReadinessService {
  constructor(
    @Optional() @Inject(PrismaService) private readonly prisma?: PrismaService,
  ) {}

  async evaluateForApplication(
    organizationId: string,
    applicationId: string,
    now: Date = new Date(),
  ): Promise<WorkflowReadinessSummary | null> {
    const map = await this.computeBatchForApplications(organizationId, [applicationId], now);
    return map.get(applicationId) ?? null;
  }

  async computeBatchForApplications(
    organizationId: string,
    applicationIds: readonly string[],
    now: Date = new Date(),
  ): Promise<Map<string, WorkflowReadinessSummary>> {
    const result = new Map<string, WorkflowReadinessSummary>();
    const uniqueIds = [...new Set(applicationIds.filter(Boolean))];
    if (uniqueIds.length === 0 || !this.prisma) return result;

    const hasDelegate = <K extends keyof PrismaService>(key: K, method: string): boolean => {
      const delegate = this.prisma?.[key] as unknown as Record<string, unknown> | undefined;
      return Boolean(delegate && typeof delegate[method] === 'function');
    };

    const [
      template,
      apps,
      screeningLogs,
      interviews,
      offers,
      hiringCases,
      outcomeCatalog,
      noShowNotes,
    ] = await Promise.all([
      hasDelegate('pipelineTemplate', 'findFirst')
        ? this.prisma.pipelineTemplate.findFirst({
            where: { organizationId, isDefault: true, status: { not: 'Archived' } },
            include: {
              stages: {
                where: { status: { not: 'Archived' } },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
              },
            },
          })
        : Promise.resolve(null),
      hasDelegate('application', 'findMany')
        ? (this.prisma.application.findMany({
            where: { organizationId, id: { in: uniqueIds } },
            include: {
              candidate: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                  status: true,
                  anonymizedAt: true,
                },
              },
              vacancy: {
                select: {
                  id: true,
                  status: true,
                  approvedHeadcount: true,
                  joinedHeadcount: true,
                  primaryRecruiterId: true,
                  primaryRecruiter: { select: { id: true, displayName: true } },
                  position: { select: { title: true, metadata: true } },
                },
              },
              primaryRecruiter: { select: { id: true, displayName: true } },
              taskOwner: { select: { id: true, displayName: true } },
              joiningChecks: { select: { type: true, verified: true, expiryDate: true, documentId: true } },
              statusHistory: {
                orderBy: { createdAt: 'desc' },
                take: 15,
                select: { toStage: true, createdAt: true },
              },
            },
          }) as Promise<ApplicationReadinessRow[]>)
        : Promise.resolve([] as ApplicationReadinessRow[]),
      hasDelegate('screeningLog', 'findMany')
        ? (this.prisma.screeningLog.findMany({
            where: { organizationId, applicationId: { in: uniqueIds }, outcome: { not: '__discarded__' } },
            orderBy: [{ screenedAt: 'desc' }, { createdAt: 'desc' }],
            select: {
              applicationId: true,
              outcome: true,
              notes: true,
              expectedSalary: true,
              salaryCurrency: true,
              salaryPeriod: true,
              screenedAt: true,
              createdAt: true,
            },
          }) as Promise<ScreeningLogRow[]>)
        : Promise.resolve([] as ScreeningLogRow[]),
      hasDelegate('interview', 'findMany')
        ? (this.prisma.interview.findMany({
            where: { organizationId, applicationId: { in: uniqueIds } },
            orderBy: { scheduledEnd: 'asc' },
            select: {
              id: true,
              applicationId: true,
              title: true,
              interviewType: true,
              stageContext: true,
              status: true,
              scheduledStart: true,
              scheduledEnd: true,
              createdAt: true,
              attendees: { select: { userId: true, response: true, user: { select: { displayName: true } } } },
              scorecards: { select: { interviewerId: true, status: true, notes: true } },
            },
          }) as Promise<InterviewRow[]>)
        : Promise.resolve([] as InterviewRow[]),
      hasDelegate('offer', 'findMany')
        ? (this.prisma.offer.findMany({
            where: { organizationId, applicationId: { in: uniqueIds } },
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              applicationId: true,
              status: true,
              createdAt: true,
              updatedAt: true,
              versions: {
                orderBy: { versionNumber: 'desc' },
                take: 2,
                select: {
                  id: true,
                  versionNumber: true,
                  status: true,
                  updatedAt: true,
                  approvals: {
                    orderBy: { createdAt: 'asc' },
                    select: {
                      status: true,
                      approverUserId: true,
                      roleCode: true,
                      createdAt: true,
                      approver: { select: { id: true, displayName: true } },
                    },
                  },
                },
              },
            },
          }) as Promise<OfferRow[]>)
        : Promise.resolve([] as OfferRow[]),
      hasDelegate('hiringCase', 'findMany')
        ? (this.prisma.hiringCase.findMany({
            where: { organizationId, applicationId: { in: uniqueIds } },
            select: {
              id: true,
              applicationId: true,
              status: true,
              plannedJoiningDate: true,
              actualJoiningDate: true,
              requirementSnapshot: true,
              approvalFingerprint: true,
              ownerUserId: true,
              complianceRequirements: {
                select: { type: true, name: true, status: true, isRequired: true, expiryDate: true },
              },
              approvals: {
                orderBy: { createdAt: 'desc' },
                select: {
                  status: true,
                  roleCode: true,
                  invalidatedAt: true,
                  decisionFingerprint: true,
                  approverUserId: true,
                  createdAt: true,
                  approver: { select: { id: true, displayName: true } },
                },
              },
            },
          }) as Promise<HiringCaseRow[]>)
        : Promise.resolve([] as HiringCaseRow[]),
      hasDelegate('masterDataValue', 'findMany')
        ? (this.prisma.masterDataValue.findMany({
            where: { organizationId, category: 'screening-outcomes', status: 'Active' },
            select: { code: true, name: true, metadata: true },
          }) as Promise<OutcomeCatalogRow[]>)
        : Promise.resolve([] as OutcomeCatalogRow[]),
      hasDelegate('applicationNote', 'findMany')
        ? (this.prisma.applicationNote.findMany({
            where: {
              organizationId,
              applicationId: { in: uniqueIds },
              content: { startsWith: '[No-show Decision:' },
            },
            orderBy: { createdAt: 'asc' },
            select: { applicationId: true, content: true },
          }) as Promise<Array<{ applicationId: string; content: string }>>)
        : Promise.resolve([] as Array<{ applicationId: string; content: string }>),
    ]);

    const candidateIds = [...new Set(apps.map((a) => a.candidateId).filter(Boolean))];
    const candidateDocs: Array<EligibleCvDocLike & { candidateId: string }> =
      candidateIds.length > 0 && hasDelegate('candidateDocument', 'findMany')
        ? await this.prisma.candidateDocument.findMany({
            where: { organizationId, candidateId: { in: candidateIds }, deletedAt: null, anonymizedAt: null },
            select: {
              id: true,
              candidateId: true,
              documentType: true,
              deletedAt: true,
              anonymizedAt: true,
              scanStatus: true,
              cleanupStatus: true,
              storageProvider: true,
              storageKey: true,
              createdAt: true,
            },
          })
        : [];

    const configuredStages: PipelineStageRow[] =
      template?.stages && template.stages.length > 0
        ? template.stages
        : CANONICAL_FALLBACK_STAGES;

    const latestScreenByApp = new Map<string, ScreeningLogRow>();
    for (const log of screeningLogs) {
      if (!latestScreenByApp.has(log.applicationId)) {
        latestScreenByApp.set(log.applicationId, log);
      }
    }

    const interviewsByApp = new Map<string, InterviewRow[]>();
    for (const iv of interviews) {
      const list = interviewsByApp.get(iv.applicationId) ?? [];
      list.push(iv);
      interviewsByApp.set(iv.applicationId, list);
    }

    const latestOfferByApp = new Map<string, OfferRow>();
    for (const offer of offers) {
      if (!latestOfferByApp.has(offer.applicationId)) {
        latestOfferByApp.set(offer.applicationId, offer);
      }
    }

    const hiringCaseByApp = new Map<string, HiringCaseRow>();
    for (const hc of hiringCases) {
      hiringCaseByApp.set(hc.applicationId, hc);
    }

    const docsByCandidate = new Map<string, EligibleCvDocLike[]>();
    for (const doc of candidateDocs) {
      const list = docsByCandidate.get(doc.candidateId) ?? [];
      list.push(doc);
      docsByCandidate.set(doc.candidateId, list);
    }

    const noShowNotesByApp = new Map<string, Array<{ content: string }>>();
    for (const note of noShowNotes) {
      const list = noShowNotesByApp.get(note.applicationId) ?? [];
      list.push(note);
      noShowNotesByApp.set(note.applicationId, list);
    }

    for (const app of apps) {
      const summary = this.evaluateInMemory(
        {
          application: app,
          stages: configuredStages,
          latestScreening: latestScreenByApp.get(app.id) ?? null,
          interviews: interviewsByApp.get(app.id) ?? [],
          latestOffer: latestOfferByApp.get(app.id) ?? null,
          hiringCase: hiringCaseByApp.get(app.id) ?? null,
          candidateDocs: docsByCandidate.get(app.candidateId) ?? [],
          outcomeCatalog,
          noShowNotes: noShowNotesByApp.get(app.id) ?? [],
        },
        now,
      );
      result.set(app.id, summary);
    }

    return result;
  }

  evaluateInMemory(
    input: {
      application: ApplicationReadinessRow;
      stages: readonly PipelineStageRow[];
      latestScreening: ScreeningLogRow | null;
      interviews: readonly InterviewRow[];
      latestOffer: OfferRow | null;
      hiringCase: HiringCaseRow | null;
      candidateDocs: readonly EligibleCvDocLike[];
      outcomeCatalog?: readonly OutcomeCatalogRow[];
      noShowNotes?: readonly { content: string }[];
    },
    now: Date = new Date(),
  ): WorkflowReadinessSummary {
    const { application: app, stages, latestScreening, interviews, latestOffer, hiringCase, candidateDocs } = input;
    const outcomeCatalog = input.outcomeCatalog ?? [];
    const steps = pipelineSteps([...stages]);
    const stageById = new Map(stages.map((s) => [s.id, s]));

    const activeStages = steps.map((step) => {
      const raw = stageById.get(step.id);
      const behaviorCode: WorkflowBehaviorCode =
        step.behaviorCode ?? inferStageBehaviorCode(raw ?? step);
      return {
        id: step.id,
        name: step.name,
        stageKey: step.stageKey,
        behaviorCode,
        slaDays: raw?.slaDays ?? null,
        entryGate: raw?.entryGate ?? null,
        exitGate: raw?.exitGate ?? null,
        required: raw?.required ?? false,
      };
    });

    const isRejected = app.stage === 'Rejected' || inferStageBehaviorCode({ name: app.stage }) === 'Rejected';
    const isWithdrawn = app.stage === 'Withdrawn' || inferStageBehaviorCode({ name: app.stage }) === 'Withdrawn';

    let currentIndex = activeStages.findIndex((s) => s.name === app.stage || s.stageKey === app.stage);
    if (currentIndex < 0 && !isRejected && !isWithdrawn) {
      const appBehavior = inferStageBehaviorCode({ name: app.stage });
      currentIndex = activeStages.findIndex((s) => s.behaviorCode === appBehavior);
    }
    const currentStageCfg = currentIndex >= 0 ? activeStages[currentIndex] : null;
    const isJoined =
      app.stage === 'Joined' ||
      hiringCase?.status === 'Joined' ||
      currentStageCfg?.behaviorCode === 'Joined' ||
      inferStageBehaviorCode({ name: app.stage }) === 'Joined';
    const currentBehavior: WorkflowBehaviorCode = isRejected
      ? 'Rejected'
      : isWithdrawn
        ? 'Withdrawn'
        : isJoined
          ? 'Joined'
          : currentStageCfg?.behaviorCode ?? inferStageBehaviorCode({ name: app.stage });

    const ownerPerson = app.primaryRecruiter
      ? { id: app.primaryRecruiter.id, name: app.primaryRecruiter.displayName }
      : app.taskOwner
        ? { id: app.taskOwner.id, name: app.taskOwner.displayName }
        : app.vacancy?.primaryRecruiter
          ? { id: app.vacancy.primaryRecruiter.id, name: app.vacancy.primaryRecruiter.displayName }
          : null;

    const historyEntry = app.statusHistory?.find(
      (h) =>
        h.toStage === app.stage ||
        (currentStageCfg && (h.toStage === currentStageCfg.name || h.toStage === currentStageCfg.stageKey)),
    );
    const enteredAtDate = historyEntry?.createdAt ?? app.appliedAt ?? app.updatedAt;
    const slaDueAt =
      !isRejected && !isWithdrawn && !isJoined && currentStageCfg?.slaDays
        ? new Date(enteredAtDate.getTime() + currentStageCfg.slaDays * 86_400_000)
        : null;
    const dueAtDate = app.followUpDate ?? slaDueAt ?? null;
    const overdue = Boolean(!isRejected && !isWithdrawn && !isJoined && dueAtDate && dueAtDate.getTime() < now.getTime());

    const completedStages: WorkflowStageRef[] =
      currentIndex > 0
        ? activeStages.slice(0, currentIndex).map((s) => ({
            stageId: s.id,
            name: s.name,
            behaviorCode: s.behaviorCode,
          }))
        : [];

    const hasEligibleCv = hasEligibleCvDocument(candidateDocs);
    const completedRequirements: WorkflowRequirementStatus[] = [];
    const missingRequirements: WorkflowRequirementStatus[] = [];
    const missingScorecards: MissingScorecardItem[] = [];
    let pendingApproval: WorkflowPendingApproval | null = null;
    let responsibleRole: string | null = 'RECRUITER';
    let responsibleUser: { id: string; name: string } | null = ownerPerson;

    const appRoute = `/applications/${app.id}`;
    const addReq = (req: WorkflowRequirementStatus) => {
      if (req.complete) completedRequirements.push(req);
      else missingRequirements.push(req);
    };

    const nextStageCfg =
      !isRejected && !isWithdrawn && !isJoined && currentIndex >= 0 && currentIndex + 1 < activeStages.length
        ? activeStages[currentIndex + 1]
        : null;

    // 1. Evaluate custom / configured entry & exit gates on current & immediate next stage
    const checkConfiguredGateToken = (token: string) => {
      const norm = token.trim().toLowerCase();
      if (norm === 'cv' || norm === 'document') {
        addReq({
          code: 'ELIGIBLE_CV_REQUIRED',
          label: 'Eligible CV / Resume',
          blockingReason: hasEligibleCv ? null : 'Upload a clean CV or Resume document (non-CV attachments do not qualify).',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: hasEligibleCv ? null : { label: 'Upload CV', drawer: 'documents', route: `${appRoute}?tab=documents` },
          complete: hasEligibleCv,
          blocking: !hasEligibleCv,
        });
      } else if (norm === 'candidate' || norm === 'identity') {
        const ok = Boolean(app.candidate?.firstName && app.candidate?.lastName && (app.candidate.email || app.candidate.phone));
        addReq({
          code: 'CANDIDATE_IDENTITY',
          label: 'Candidate contact details',
          blockingReason: ok ? null : 'Complete candidate identity and contact details.',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: ok ? null : { label: 'Edit candidate', drawer: 'candidate', route: `${appRoute}?tab=overview` },
          complete: ok,
          blocking: !ok,
        });
      } else if (norm === 'assignment' || norm === 'owner') {
        const ok = Boolean(ownerPerson);
        addReq({
          code: 'FILE_OWNER_ASSIGNED',
          label: 'Responsible recruiter assigned',
          blockingReason: ok ? null : 'Assign a responsible recruiter to this application.',
          responsibleRole: 'TALENT_MANAGER',
          responsibleUser: null,
          resolutionAction: ok ? null : { label: 'Assign recruiter', drawer: 'reassign', route: `${appRoute}?tab=overview` },
          complete: ok,
          blocking: !ok,
        });
      }
    };

    for (const rawGate of [currentStageCfg?.exitGate, nextStageCfg?.entryGate]) {
      if (!rawGate?.trim()) continue;
      for (const token of rawGate.split(/[;,|]/).map((s) => s.trim()).filter(Boolean)) {
        checkConfiguredGateToken(token);
      }
    }

    // 2. Evaluate stage-behavior-specific workflow requirements
    if (currentBehavior === 'Applied') {
      if (hasEligibleCv) {
        addReq({
          code: 'ELIGIBLE_CV_REQUIRED',
          label: 'Eligible CV / Resume on file',
          blockingReason: null,
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: null,
          complete: true,
          blocking: false,
        });
      }
      if (nextStageCfg?.behaviorCode === 'Interview') {
        this.evaluateScreeningExit(app, latestScreening, outcomeCatalog, ownerPerson, appRoute, addReq);
      }
    } else if (currentBehavior === 'Screening') {
      this.evaluateScreeningExit(app, latestScreening, outcomeCatalog, ownerPerson, appRoute, addReq);
    } else if (currentBehavior === 'Interview' || currentBehavior === 'Assessment') {
      const noShowResolutions = (input.noShowNotes ?? [])
        .map((n) => parseNoShowDecisionNote(n.content))
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      const hasLaterInterviewStage =
        currentIndex >= 0 &&
        activeStages
          .slice(currentIndex + 1)
          .some((s) => s.behaviorCode === 'Interview' || s.behaviorCode === 'Assessment');
      const stagesForEval =
        hasLaterInterviewStage && currentStageCfg
          ? stages.filter((s) => s.id === currentStageCfg.id)
          : stages;

      const evalRes = evaluateInterviewReadiness({
        stages: stagesForEval,
        interviews: interviews.map((iv) => ({
          id: iv.id,
          title: iv.title,
          interviewType: iv.interviewType,
          stageContext: iv.stageContext ?? null,
          status: iv.status,
          scheduledStart: iv.scheduledStart ?? iv.scheduledEnd,
          scheduledEnd: iv.scheduledEnd,
          attendees: iv.attendees.map((a) => ({
            userId: a.userId,
            response: a.response ?? null,
            user: a.user ?? null,
          })),
          scorecards: iv.scorecards.map((s) => ({
            interviewerId: s.interviewerId,
            status: s.status,
          })),
        })),
        noShowResolutions,
      });

      missingScorecards.push(...evalRes.missingScorecards);

      if (evalRes.unresolvedNoShows.length > 0) {
        addReq({
          code: 'INTERVIEW_NOSHOW_UNRESOLVED',
          label: 'Resolve interview no-show',
          blockingReason: `Interview no-show requires rescheduling or a documented decision before advancing: ${evalRes.unresolvedNoShows.map((n) => n.title).join(', ')}.`,
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'Resolve no-show', drawer: 'schedule-interview', route: `${appRoute}?tab=interviews` },
          complete: false,
          blocking: true,
        });
      }

      if (evalRes.missingScorecards.length > 0) {
        const firstMissing = evalRes.missingScorecards[0]!;
        responsibleRole = 'INTERVIEWER';
        responsibleUser = { id: firstMissing.interviewerId, name: firstMissing.interviewerName };
        addReq({
          code: 'GATE_SCORECARD_NOT_SUBMITTED',
          label: `Submitted scorecards (${evalRes.missingScorecards.length} pending)`,
          blockingReason: `Waiting on submitted scorecards from: ${evalRes.missingScorecards.map((m) => `${m.interviewerName} (${m.roundName})`).join(', ')}.`,
          responsibleRole: 'INTERVIEWER',
          responsibleUser,
          resolutionAction: {
            label: 'Submit scorecard',
            drawer: 'scorecard',
            route: firstMissing.scorecardRoute,
          },
          complete: false,
          blocking: true,
        });
      }

      if (evalRes.missingRounds.length > 0) {
        addReq({
          code: 'INTERVIEW_SCHEDULE_REQUIRED',
          label: `Complete required round(s): ${evalRes.missingRounds.map((r) => r.stageName).join(', ')}`,
          blockingReason: `Schedule and complete all required interview rounds (${evalRes.missingRounds.map((r) => r.stageName).join(', ')}) before advancing.`,
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'Schedule interview', drawer: 'schedule-interview', route: `${appRoute}?tab=interviews` },
          complete: false,
          blocking: true,
        });
      }

      if (evalRes.activeInterviewCount === 0 && evalRes.unresolvedNoShows.length === 0 && evalRes.missingRounds.length === 0 && !evalRes.readyForOffer) {
        addReq({
          code: 'INTERVIEW_SCHEDULE_REQUIRED',
          label: 'Schedule and complete interview',
          blockingReason: 'Schedule an interview and collect all interviewer scorecards before advancing.',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'Schedule interview', drawer: 'schedule-interview', route: `${appRoute}?tab=interviews` },
          complete: false,
          blocking: true,
        });
      } else if (evalRes.readyForOffer) {
        addReq({
          code: 'GATE_SCORECARD_NOT_SUBMITTED',
          label: 'All required interview scorecards submitted',
          blockingReason: null,
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: null,
          complete: true,
          blocking: false,
        });
      }
    } else if (currentBehavior === 'Offer') {
      const currentVersion = latestOffer?.versions?.[0] ?? null;
      const offerStatus = latestOffer?.status ?? null;
      if (!latestOffer || !currentVersion) {
        addReq({
          code: 'OFFER_REQUIRED',
          label: 'Create and approve offer',
          blockingReason: 'Create an offer draft to start the offer approval flow.',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'Create offer', drawer: 'offer-create', route: `${appRoute}?tab=offer` },
          complete: false,
          blocking: true,
        });
      } else if (
        currentVersion.status === 'Withdrawn' ||
        currentVersion.status === 'Declined' ||
        currentVersion.status === 'Expired' ||
        offerStatus === 'Withdrawn' ||
        offerStatus === 'Declined' ||
        offerStatus === 'Expired'
      ) {
        addReq({
          code: 'OFFER_REVISION_REQUIRED',
          label: 'Create new offer version',
          blockingReason: `Current offer version is ${currentVersion.status}; create a new offer version to proceed.`,
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'New offer version', drawer: 'offer-revision', route: `${appRoute}?tab=offer` },
          complete: false,
          blocking: true,
        });
      } else if (offerStatus === 'Draft' || offerStatus === 'Changes Requested' || currentVersion.status === 'Changes Requested') {
        const sentBack = offerStatus === 'Changes Requested' || currentVersion.status === 'Changes Requested';
        addReq({
          code: 'OFFER_SUBMIT_REQUIRED',
          label: sentBack ? 'Revise and resubmit offer' : 'Submit offer for manager approval',
          blockingReason: sentBack
            ? 'Manager requested changes on the offer; revise and resubmit for approval.'
            : 'Offer draft must be submitted for manager approval.',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: {
            label: sentBack ? 'Revise offer' : 'Submit offer',
            drawer: 'offer-edit',
            route: `${appRoute}?tab=offer`,
          },
          complete: false,
          blocking: true,
        });
      } else if (offerStatus === 'Pending Approval' || currentVersion.status === 'Pending Approval') {
        const pendingStep = currentVersion.approvals.find((a) => a.status === 'Pending');
        const approver = pendingStep?.approver
          ? { id: pendingStep.approver.id, name: pendingStep.approver.displayName }
          : null;
        const waitingSince = pendingStep?.createdAt ?? currentVersion.updatedAt ?? latestOffer.updatedAt;
        const waitingDays = Math.max(0, Math.floor((now.getTime() - waitingSince.getTime()) / 86_400_000));
        pendingApproval = {
          kind: 'Offer',
          approver,
          waitingSince: waitingSince.toISOString(),
          waitingDays,
        };
        responsibleRole = pendingStep?.roleCode ?? 'OFFER_APPROVER';
        responsibleUser = approver;
        addReq({
          code: 'OFFER_PENDING_APPROVAL',
          label: 'Manager offer approval',
          blockingReason: approver
            ? `Waiting on offer approval from ${approver.name} (${waitingDays}d).`
            : `Waiting on manager offer approval (${waitingDays}d).`,
          responsibleRole,
          responsibleUser: approver,
          resolutionAction: { label: 'Review offer', drawer: 'offer-decision', route: `${appRoute}?tab=offer` },
          complete: false,
          blocking: true,
        });
      } else if (offerStatus === 'Approved' || currentVersion.status === 'Approved') {
        addReq({
          code: 'OFFER_SEND_REQUIRED',
          label: 'Send approved offer to candidate',
          blockingReason: 'Offer is approved and must be sent to the candidate.',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'Send offer', drawer: 'offer-send', route: `${appRoute}?tab=offer` },
          complete: false,
          blocking: true,
        });
      } else if (offerStatus === 'Sent' || currentVersion.status === 'Sent') {
        responsibleRole = 'CANDIDATE';
        addReq({
          code: 'GATE_OFFER_NOT_ACCEPTED',
          label: 'Candidate offer response',
          blockingReason: 'Offer has been sent; record candidate acceptance before moving to Pre-Hire.',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'Record response', drawer: 'offer-response', route: `${appRoute}?tab=offer` },
          complete: false,
          blocking: true,
        });
      } else if (offerStatus === 'Accepted' || currentVersion.status === 'Accepted') {
        addReq({
          code: 'GATE_OFFER_NOT_ACCEPTED',
          label: 'Offer accepted by candidate',
          blockingReason: null,
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: null,
          complete: true,
          blocking: false,
        });
      } else {
        addReq({
          code: 'OFFER_REVISION_REQUIRED',
          label: 'Create new offer version',
          blockingReason: `Current offer is ${offerStatus}; create a new offer version to proceed.`,
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'New offer version', drawer: 'offer-revision', route: `${appRoute}?tab=offer` },
          complete: false,
          blocking: true,
        });
      }
    } else if (currentBehavior === 'Pre-Hire') {
      const snapshot = resolveSnapshot(hiringCase?.requirementSnapshot, app.vacancy?.position?.metadata);
      const checks = app.joiningChecks ?? [];
      const acceptedOfferVersion = latestOffer?.versions.find((v) => v.status === 'Accepted') ?? null;

      if (!hiringCase) {
        addReq({
          code: 'HIRING_CASE_REQUIRED',
          label: 'Pre-Hire compliance case',
          blockingReason: 'Hiring case has not been provisioned yet.',
          responsibleRole: 'RECRUITER',
          responsibleUser: ownerPerson,
          resolutionAction: { label: 'Open Pre-Hire', drawer: 'pre-hire', route: `${appRoute}?tab=prehire` },
          complete: false,
          blocking: true,
        });
      } else {
        // Check compliance & joining checks
        for (const checkType of snapshot.checks) {
          const checkRow = checks.find((c) => c.type === checkType);
          const compRow = hiringCase.complianceRequirements.find(
            (r) => joiningTypeForRequirement(r) === checkType,
          );
          const verified = Boolean(checkRow?.verified) || compRow?.status === 'Verified' || compRow?.status === 'Not Required';
          const isLicence = checkType === 'SCFHS_LICENCE';
          addReq({
            code: `JOINING_CHECK_${checkType}`,
            label: `${JOINING_CHECK_LABELS[checkType]} verified`,
            blockingReason: verified ? null : `Verify ${JOINING_CHECK_LABELS[checkType]} before final approval and joining.`,
            responsibleRole: isLicence ? 'LICENSE_SPECIALIST' : 'RECRUITER',
            responsibleUser: isLicence ? null : ownerPerson,
            resolutionAction: verified
              ? null
              : { label: `Verify ${JOINING_CHECK_LABELS[checkType]}`, drawer: 'pre-hire', route: `${appRoute}?tab=prehire` },
            complete: verified,
            blocking: !verified,
          });
        }

        // Clinical SCFHS expiry validation
        if (snapshot.checks.includes('SCFHS_LICENCE')) {
          const lic = checks.find((c) => c.type === 'SCFHS_LICENCE');
          const expiry = lic?.expiryDate ?? hiringCase.complianceRequirements.find((r) => joiningTypeForRequirement(r) === 'SCFHS_LICENCE')?.expiryDate ?? null;
          const joinDay = (hiringCase.plannedJoiningDate ?? now).toISOString().slice(0, 10);
          const expDay = expiry ? new Date(expiry).toISOString().slice(0, 10) : null;
          if (snapshot.profile === 'clinical' && !expDay) {
            addReq({
              code: 'LICENCE_EXPIRY_REQUIRED',
              label: 'SCFHS licence expiry date',
              blockingReason: 'Record a valid SCFHS licence expiry date for this clinical hire.',
              responsibleRole: 'LICENSE_SPECIALIST',
              responsibleUser: null,
              resolutionAction: { label: 'Update licence expiry', drawer: 'pre-hire', route: `${appRoute}?tab=prehire` },
              complete: false,
              blocking: true,
            });
          } else if (expDay && expDay < joinDay) {
            addReq({
              code: 'LICENCE_EXPIRED',
              label: 'SCFHS licence valid on joining date',
              blockingReason: 'SCFHS licence expires before the planned joining date.',
              responsibleRole: 'LICENSE_SPECIALIST',
              responsibleUser: null,
              resolutionAction: { label: 'Renew licence check', drawer: 'pre-hire', route: `${appRoute}?tab=prehire` },
              complete: false,
              blocking: true,
            });
          }
        }

        // Pre-Hire Assessment requirement (respecting configured workflow)
        const hasAssessmentStage = activeStages.some((s) => s.behaviorCode === 'Assessment');
        const positionMeta = (
          app.vacancy?.position?.metadata && typeof app.vacancy.position.metadata === 'object' && !Array.isArray(app.vacancy.position.metadata)
            ? app.vacancy.position.metadata
            : {}
        ) as { assessmentRequired?: boolean; requiredChecks?: unknown[] };
        const metaRequiresAssessment =
          positionMeta.assessmentRequired === true ||
          (Array.isArray(positionMeta.requiredChecks) && positionMeta.requiredChecks.includes('ASSESSMENT'));
        const complianceRequiresAssessment = hiringCase.complianceRequirements.some(
          (r) => r.isRequired && (r.type === 'Assessment' || /assessment/i.test(r.name)),
        );
        const preHireAssessments = interviews.filter(
          (iv) => iv.interviewType === 'Assessment' && iv.stageContext === 'Pre-Hire',
        );
        const activeAssessments = preHireAssessments.filter(
          (iv) => iv.status !== 'Cancelled' && iv.status !== 'No-show',
        );
        const assessmentRequired =
          hasAssessmentStage ||
          metaRequiresAssessment ||
          complianceRequiresAssessment ||
          preHireAssessments.some((iv) => iv.status !== 'Cancelled');
        if (assessmentRequired) {
          const facts = panelAssessmentFacts(
            activeAssessments.map((iv) => ({
              title: iv.title,
              status: iv.status,
              attendees: iv.attendees.map((a) => ({ userId: a.userId })),
              scorecards: iv.scorecards.filter((s) => s.status === 'Submitted').map((s) => ({ interviewerId: s.interviewerId })),
            })),
          );
          if (facts.length === 0) {
            addReq({
              code: 'GATE_ASSESSMENT_INCOMPLETE',
              label: 'Pre-Hire assessment completed',
              blockingReason: 'Schedule and complete the required Pre-Hire assessment.',
              responsibleRole: 'RECRUITER',
              responsibleUser: ownerPerson,
              resolutionAction: { label: 'Schedule assessment', drawer: 'pre-hire', route: `${appRoute}?tab=prehire` },
              complete: false,
              blocking: true,
            });
          } else {
            const incomplete = facts.filter(
              (f) => f.status !== 'Completed' || !f.attendeeCount || f.submittedScorecardCount !== f.attendeeCount,
            );
            if (incomplete.length > 0) {
              for (const iv of activeAssessments) {
                const sub = new Set(iv.scorecards.filter((s) => s.status === 'Submitted').map((s) => s.interviewerId));
                for (const att of iv.attendees) {
                  if (!sub.has(att.userId)) {
                    missingScorecards.push({
                      interviewId: iv.id,
                      interviewTitle: iv.title,
                      roundName: iv.interviewType,
                      scheduledEnd: iv.scheduledEnd.toISOString(),
                      interviewerId: att.userId,
                      interviewerName: att.user?.displayName ?? 'Assessor',
                      scorecardRoute: `/v2/interviews/${iv.id}/scorecard`,
                    });
                  }
                }
              }
              addReq({
                code: 'GATE_ASSESSMENT_INCOMPLETE',
                label: 'Pre-Hire assessment scorecards submitted',
                blockingReason: `Pre-Hire assessment still awaiting completion/scorecards: ${incomplete.map((i) => i.title).join(', ')}.`,
                responsibleRole: 'INTERVIEWER',
                responsibleUser: missingScorecards[0]
                  ? { id: missingScorecards[0].interviewerId, name: missingScorecards[0].interviewerName }
                  : ownerPerson,
                resolutionAction: {
                  label: 'Complete assessment',
                  drawer: 'scorecard',
                  route: missingScorecards[0]?.scorecardRoute ?? `${appRoute}?tab=prehire`,
                },
                complete: false,
                blocking: true,
              });
            } else {
              addReq({
                code: 'GATE_ASSESSMENT_INCOMPLETE',
                label: 'Pre-Hire assessment completed',
                blockingReason: null,
                responsibleRole: 'RECRUITER',
                responsibleUser: ownerPerson,
                resolutionAction: null,
                complete: true,
                blocking: false,
              });
            }
          }
        }

        // Final Hiring Approval check
        const approvedRow = hiringCase.approvals.find(
          (a) => a.status === 'Approved' && !a.invalidatedAt && (a.roleCode || 'FINAL_HIRING_APPROVER') === 'FINAL_HIRING_APPROVER',
        );
        const currentFp = caseFingerprint({
          snapshot,
          acceptedOfferVersionId: acceptedOfferVersion?.id ?? null,
          checks,
        });
        const authorizedFp = approvedRow?.decisionFingerprint ?? hiringCase.approvalFingerprint;
        const approvalValid = Boolean(approvedRow && authorizedFp && authorizedFp === currentFp);
        if (!approvalValid) {
          if (hiringCase.status === 'Pending Final Approval') {
            const pendingFinal = hiringCase.approvals.find((a) => a.status === 'Pending');
            const approver = pendingFinal?.approver
              ? { id: pendingFinal.approver.id, name: pendingFinal.approver.displayName }
              : null;
            const waitingSince = pendingFinal?.createdAt ?? hiringCase.plannedJoiningDate ?? now;
            const waitingDays = Math.max(0, Math.floor((now.getTime() - waitingSince.getTime()) / 86_400_000));
            pendingApproval = {
              kind: 'FinalHiring',
              approver,
              waitingSince: waitingSince.toISOString(),
              waitingDays,
            };
            responsibleRole = 'FINAL_HIRING_APPROVER';
            responsibleUser = approver;
            addReq({
              code: approvedRow ? 'APPROVAL_STALE' : 'FINAL_APPROVAL_REQUIRED',
              label: 'Final hiring approval',
              blockingReason: approvedRow
                ? 'Checks or offer changed after final approval; re-approval is required.'
                : 'Awaiting final hiring approval decision before confirming joining.',
              responsibleRole: 'FINAL_HIRING_APPROVER',
              responsibleUser: approver,
              resolutionAction: { label: 'Open final approval', drawer: 'final-approval', route: `/hires/${hiringCase.id}` },
              complete: false,
              blocking: true,
            });
          } else if (hiringCase.status === 'Withdrawn') {
            addReq({
              code: 'FINAL_APPROVAL_REJECTED',
              label: 'Final hiring approval rejected',
              blockingReason: 'Final hiring approval was rejected. Review feedback, update compliance or offer details, and resubmit.',
              responsibleRole: 'RECRUITER',
              responsibleUser: ownerPerson,
              resolutionAction: { label: 'Revise & resubmit case', drawer: 'pre-hire', route: `/hires/${hiringCase.id}` },
              complete: false,
              blocking: true,
            });
          } else {
            addReq({
              code: approvedRow ? 'APPROVAL_STALE' : 'FINAL_APPROVAL_REQUIRED',
              label: 'Final hiring approval',
              blockingReason: approvedRow
                ? 'Checks or offer changed after final approval; submit for re-approval before confirming joining.'
                : 'Submit for final hiring approval before confirming joining.',
              responsibleRole: 'RECRUITER',
              responsibleUser: ownerPerson,
              resolutionAction: { label: 'Submit for final approval', drawer: 'pre-hire', route: `${appRoute}?tab=prehire` },
              complete: false,
              blocking: true,
            });
          }
        } else {
          addReq({
            code: 'FINAL_APPROVAL_REQUIRED',
            label: 'Final hiring approval granted',
            blockingReason: null,
            responsibleRole: 'RECRUITER',
            responsibleUser: ownerPerson,
            resolutionAction: null,
            complete: true,
            blocking: false,
          });
        }

        // Capacity check
        if (app.vacancy && app.vacancy.joinedHeadcount >= app.vacancy.approvedHeadcount) {
          addReq({
            code: 'CAPACITY_FULL',
            label: 'Approved vacancy seat available',
            blockingReason: `Approved headcount is full (${app.vacancy.joinedHeadcount}/${app.vacancy.approvedHeadcount}).`,
            responsibleRole: 'HIRING_MANAGER',
            responsibleUser: null,
            resolutionAction: { label: 'Review vacancy', drawer: 'vacancy', route: `/vacancies/${app.vacancyId}` },
            complete: false,
            blocking: true,
          });
        }
      }
    }

    const blockingReasons = missingRequirements
      .map((r) => r.blockingReason)
      .filter((r): r is string => Boolean(r));
    const canAdvance = Boolean(nextStageCfg) && missingRequirements.every((r) => !r.blocking);

    // Build availableNextStages
    const availableNextStages: WorkflowNextStageOption[] = [];
    if (isRejected) {
      const candidateEligible =
        app.candidate?.anonymizedAt == null &&
        app.candidate?.status !== 'Archived' &&
        app.candidate?.status !== 'Blacklisted';
      const rejectedAt =
        app.statusHistory?.find((h) => h.toStage === 'Rejected')?.createdAt ?? app.updatedAt;
      const freshScreeningPassed = (() => {
        if (!latestScreening || latestScreening.createdAt <= rejectedAt) return false;
        const catalogEntry = outcomeCatalog.find(
          (o) => o.name.toLowerCase() === latestScreening.outcome.toLowerCase(),
        );
        return isScreeningOutcomeReadyForInterview(resolveScreeningOutcomeBehavior(catalogEntry ?? latestScreening.outcome));
      })();
      const hasFreshEvidence =
        Boolean(app.reopenEvidenceVerified) ||
        candidateDocs.some(
          (d) =>
            hasEligibleCvDocument([d]) &&
            Boolean((d as { createdAt?: Date }).createdAt && (d as { createdAt: Date }).createdAt > rejectedAt),
        ) ||
        freshScreeningPassed ||
        interviews.some((iv) => iv.status !== 'Cancelled' && Boolean(iv.createdAt && iv.createdAt > rejectedAt));
      for (const target of ['Applied', 'Screening', 'Interview'] as const) {
        const targetStage = activeStages.find((s) => s.behaviorCode === target || s.name === target);
        const needsEvidence = target === 'Interview' && !hasFreshEvidence;
        const blockList: string[] = [];
        if (!candidateEligible) {
          blockList.push(`Candidate is ${app.candidate?.anonymizedAt ? 'anonymized' : app.candidate?.status ?? 'ineligible'} and cannot be reopened.`);
        } else if (needsEvidence) {
          blockList.push('Reopening past Screening requires fresh or revalidated evidence.');
        }
        availableNextStages.push({
          stageId: targetStage?.id ?? null,
          name: targetStage?.name ?? target,
          behaviorCode: target,
          allowed: candidateEligible && !needsEvidence,
          blockingReasons: blockList,
          missingRequirements: [],
        });
      }
    } else if (!isWithdrawn && !isJoined) {
      if (nextStageCfg) {
        availableNextStages.push({
          stageId: nextStageCfg.id,
          name: nextStageCfg.name,
          behaviorCode: nextStageCfg.behaviorCode,
          allowed: canAdvance,
          blockingReasons,
          missingRequirements,
        });
      }
      const rejectedStage = stages.find((s) => inferStageBehaviorCode(s) === 'Rejected');
      availableNextStages.push({
        stageId: rejectedStage?.id ?? null,
        name: rejectedStage?.name ?? 'Rejected',
        behaviorCode: 'Rejected',
        allowed: true,
        blockingReasons: [],
        missingRequirements: [],
      });
    }

    // Resolve single authoritative Next Action
    const nextAction = this.buildNextAction({
      appId: app.id,
      appRoute,
      currentBehavior,
      nextStageCfg: nextStageCfg ?? null,
      canAdvance,
      missingRequirements,
      missingScorecards,
      pendingApproval,
      isJoined,
      isRejected,
      isWithdrawn,
      candidateEligible:
        app.candidate?.anonymizedAt == null &&
        app.candidate?.status !== 'Archived' &&
        app.candidate?.status !== 'Blacklisted',
      offerStatus: latestOffer?.status ?? null,
      hiringCaseStatus: hiringCase?.status ?? null,
    });

    if (missingRequirements.length > 0 && responsibleRole === 'RECRUITER') {
      const firstBlock = missingRequirements[0]!;
      if (firstBlock.responsibleRole) responsibleRole = firstBlock.responsibleRole;
      if (firstBlock.responsibleUser) responsibleUser = firstBlock.responsibleUser;
    }

    return {
      applicationId: app.id,
      currentStage: {
        stageId: currentStageCfg?.id ?? null,
        name: currentStageCfg?.name ?? app.stage,
        behaviorCode: currentBehavior,
        enteredAt: enteredAtDate.toISOString(),
        dueAt: dueAtDate ? dueAtDate.toISOString() : null,
        overdue,
      },
      completedStages,
      availableNextStages,
      completedRequirements,
      missingRequirements,
      missingScorecards,
      blockingReasons,
      responsibleRole,
      responsibleUser,
      pendingApproval,
      nextAction,
      canAdvance,
    };
  }

  toLightweight(summary: WorkflowReadinessSummary): LightweightReadinessSummary {
    return {
      currentStage: summary.currentStage.name,
      behaviorCode: summary.currentStage.behaviorCode,
      nextAction: summary.nextAction,
      blockingReasons: summary.blockingReasons,
      responsibleRole: summary.responsibleRole,
      responsibleUser: summary.responsibleUser,
      dueAt: summary.currentStage.dueAt,
      overdue: summary.currentStage.overdue,
      missingScorecardCount: summary.missingScorecards.length,
      pendingApproval: summary.pendingApproval,
    };
  }

  private evaluateScreeningExit(
    app: ApplicationReadinessRow,
    latestScreening: ScreeningLogRow | null,
    outcomeCatalog: readonly OutcomeCatalogRow[],
    ownerPerson: { id: string; name: string } | null,
    appRoute: string,
    addReq: (req: WorkflowRequirementStatus) => void,
  ) {
    const hasNotes = Boolean(latestScreening?.notes?.trim());
    addReq({
      code: 'GATE_SCREEN_NOTE_MISSING',
      label: 'Screening notes recorded',
      blockingReason: hasNotes ? null : 'Save a screening note before advancing to Interview.',
      responsibleRole: 'RECRUITER',
      responsibleUser: ownerPerson,
      resolutionAction: hasNotes ? null : { label: 'Complete screening', drawer: 'screen', route: `${appRoute}?tab=screening` },
      complete: hasNotes,
      blocking: !hasNotes,
    });

    const matchedOutcome = latestScreening
      ? outcomeCatalog.find((o) => o.name.trim().toLowerCase() === latestScreening.outcome.trim().toLowerCase()) ??
        latestScreening.outcome
      : null;
    const outcomeBehavior = resolveScreeningOutcomeBehavior(matchedOutcome);
    const outcomePassed = isScreeningOutcomeReadyForInterview(outcomeBehavior);
    let outcomeReason: string | null = null;
    if (!latestScreening) {
      outcomeReason = 'Record a screening outcome before advancing to Interview.';
    } else if (outcomeBehavior === 'INFO_REQUESTED') {
      outcomeReason = 'Candidate information requested; complete follow-up and record a Passed outcome.';
    } else if (outcomeBehavior === 'HOLD') {
      outcomeReason = 'Screening is currently on hold; update outcome to Passed to advance.';
    } else if (outcomeBehavior === 'FAILED') {
      outcomeReason = 'Screening outcome is Failed; reject or re-screen before advancing.';
    } else if (!outcomePassed) {
      outcomeReason = 'Screening outcome must pass before advancing to Interview.';
    }
    addReq({
      code: 'SCREENING_OUTCOME_PASSED',
      label: 'Screening outcome passed',
      blockingReason: outcomeReason,
      responsibleRole: 'RECRUITER',
      responsibleUser: ownerPerson,
      resolutionAction: outcomePassed ? null : { label: 'Update screening', drawer: 'screen', route: `${appRoute}?tab=screening` },
      complete: outcomePassed,
      blocking: !outcomePassed,
    });

    const hasSalary = latestScreening?.expectedSalary !== null && latestScreening?.expectedSalary !== undefined && Number(latestScreening.expectedSalary) > 0;
    addReq({
      code: 'EXPECTED_SALARY_REQUIRED',
      label: 'Expected salary recorded',
      blockingReason: hasSalary ? null : 'Record the candidate’s Expected Salary during screening before moving to Interview.',
      responsibleRole: 'RECRUITER',
      responsibleUser: ownerPerson,
      resolutionAction: hasSalary ? null : { label: 'Add expected salary', drawer: 'screen', route: `${appRoute}?tab=screening` },
      complete: hasSalary,
      blocking: !hasSalary,
    });

    if (hasSalary && latestScreening && 'salaryCurrency' in latestScreening && !latestScreening.salaryCurrency?.trim()) {
      addReq({
        code: 'SALARY_CURRENCY_REQUIRED',
        label: 'Expected salary currency',
        blockingReason: 'Specify the candidate’s expected salary currency.',
        responsibleRole: 'RECRUITER',
        responsibleUser: ownerPerson,
        resolutionAction: { label: 'Specify currency', drawer: 'screen', route: `${appRoute}?tab=screening` },
        complete: false,
        blocking: true,
      });
    }

    if (hasSalary && latestScreening && 'salaryPeriod' in latestScreening && latestScreening.salaryPeriod === null) {
      addReq({
        code: 'SCREENING_SALARY_PERIOD_REQUIRED',
        label: 'Expected salary period (Monthly / Annual)',
        blockingReason: 'Specify whether the candidate’s expected salary is Monthly or Annual.',
        responsibleRole: 'RECRUITER',
        responsibleUser: ownerPerson,
        resolutionAction: { label: 'Specify salary period', drawer: 'screen', route: `${appRoute}?tab=screening` },
        complete: false,
        blocking: true,
      });
    } else if (latestScreening?.salaryPeriod) {
      addReq({
        code: 'SCREENING_SALARY_PERIOD_REQUIRED',
        label: 'Expected salary period specified',
        blockingReason: null,
        responsibleRole: 'RECRUITER',
        responsibleUser: ownerPerson,
        resolutionAction: null,
        complete: true,
        blocking: false,
      });
    }

    if (app.infoRequestedAt && outcomeBehavior === 'INFO_REQUESTED') {
      addReq({
        code: 'INFO_REQUEST_FOLLOWUP',
        label: 'Information request resolved',
        blockingReason: app.infoRequestNote
          ? `Awaiting requested info: ${app.infoRequestNote}`
          : 'Awaiting requested information from candidate.',
        responsibleRole: 'RECRUITER',
        responsibleUser: ownerPerson,
        resolutionAction: { label: 'Log screening update', drawer: 'screen', route: `${appRoute}?tab=screening` },
        complete: false,
        blocking: true,
      });
    }
  }

  private buildNextAction(input: {
    appId: string;
    appRoute: string;
    currentBehavior: WorkflowBehaviorCode;
    nextStageCfg: { name: string; behaviorCode: WorkflowBehaviorCode } | null;
    canAdvance: boolean;
    missingRequirements: readonly WorkflowRequirementStatus[];
    missingScorecards: readonly MissingScorecardItem[];
    pendingApproval: WorkflowPendingApproval | null;
    isJoined: boolean;
    isRejected: boolean;
    isWithdrawn: boolean;
    candidateEligible: boolean;
    offerStatus: string | null;
    hiringCaseStatus: string | null;
  }): WorkflowNextAction {
    const firstMissing = input.missingRequirements[0] ?? null;

    if (input.isJoined) {
      return {
        code: 'joined-complete',
        label: 'Joined',
        disabled: true,
        disabledReason: 'Candidate has already joined.',
        route: input.appRoute,
        drawer: null,
        resolutionAction: null,
      };
    }

    if (input.isWithdrawn) {
      return {
        code: 'withdrawn',
        label: 'Withdrawn',
        disabled: true,
        disabledReason: 'This application has been withdrawn.',
        route: input.appRoute,
        drawer: null,
        resolutionAction: null,
      };
    }

    if (input.isRejected) {
      return {
        code: 'reopen-application',
        label: 'Reopen application',
        disabled: !input.candidateEligible,
        disabledReason: input.candidateEligible ? null : 'Candidate is ineligible for reopening.',
        route: input.appRoute,
        drawer: 'reopen',
        resolutionAction: input.candidateEligible
          ? { label: 'Reopen application', drawer: 'reopen', route: input.appRoute }
          : null,
      };
    }

    if (input.pendingApproval) {
      return {
        code: input.pendingApproval.kind === 'Offer' ? 'awaiting-offer-approval' : 'awaiting-final-approval',
        label: input.pendingApproval.kind === 'Offer' ? 'Awaiting offer approval' : 'Awaiting final approval',
        disabled: true,
        disabledReason: firstMissing?.blockingReason ?? 'Pending manager approval.',
        route: input.pendingApproval.kind === 'Offer' ? `${input.appRoute}?tab=offer` : '/hires/approvals/inbox',
        drawer: input.pendingApproval.kind === 'Offer' ? 'offer-decision' : 'final-approval',
        resolutionAction: firstMissing?.resolutionAction ?? null,
      };
    }

    if (input.currentBehavior === 'Pre-Hire' && input.hiringCaseStatus === 'Withdrawn') {
      return {
        code: 'resubmit-final-approval',
        label: 'Revise & resubmit case',
        disabled: false,
        disabledReason: null,
        route: `${input.appRoute}?tab=prehire`,
        drawer: 'pre-hire',
        resolutionAction: firstMissing?.resolutionAction ?? {
          label: 'Revise & resubmit case',
          drawer: 'pre-hire',
          route: `${input.appRoute}?tab=prehire`,
        },
      };
    }

    if (
      input.currentBehavior === 'Pre-Hire' &&
      input.missingRequirements.length > 0 &&
      input.missingRequirements.every((r) => r.code === 'FINAL_APPROVAL_REQUIRED' || r.code === 'APPROVAL_STALE')
    ) {
      return {
        code: 'submit-final-approval',
        label: 'Submit for final approval',
        disabled: false,
        disabledReason: null,
        route: `${input.appRoute}?tab=prehire`,
        drawer: 'pre-hire',
        resolutionAction: firstMissing?.resolutionAction ?? {
          label: 'Submit for final approval',
          drawer: 'pre-hire',
          route: `${input.appRoute}?tab=prehire`,
        },
      };
    }

    if (input.currentBehavior === 'Interview' && input.missingScorecards.length > 0) {
      const first = input.missingScorecards[0]!;
      return {
        code: 'submit-scorecard',
        label: 'Submit scorecard',
        disabled: false,
        disabledReason: null,
        route: first.scorecardRoute,
        drawer: 'scorecard',
        resolutionAction: { label: 'Submit scorecard', drawer: 'scorecard', route: first.scorecardRoute },
      };
    }

    if (input.currentBehavior === 'Offer' && input.offerStatus === 'Approved') {
      return {
        code: 'send-offer',
        label: 'Send offer',
        disabled: false,
        disabledReason: null,
        route: `${input.appRoute}?tab=offer`,
        drawer: 'offer-send',
        resolutionAction: { label: 'Send offer', drawer: 'offer-send', route: `${input.appRoute}?tab=offer` },
      };
    }

    if (input.currentBehavior === 'Offer' && input.offerStatus === 'Sent') {
      return {
        code: 'record-offer-response',
        label: 'Record offer response',
        disabled: false,
        disabledReason: null,
        route: `${input.appRoute}?tab=offer`,
        drawer: 'offer-response',
        resolutionAction: { label: 'Record response', drawer: 'offer-response', route: `${input.appRoute}?tab=offer` },
      };
    }

    if (input.currentBehavior === 'Pre-Hire' && input.canAdvance) {
      return {
        code: 'record-joining',
        label: 'Confirm joining',
        disabled: false,
        disabledReason: null,
        route: `${input.appRoute}?tab=prehire`,
        drawer: 'confirm-joining',
        resolutionAction: { label: 'Confirm joining', drawer: 'confirm-joining', route: `${input.appRoute}?tab=prehire` },
      };
    }

    if (input.canAdvance && input.nextStageCfg) {
      return {
        code: `advance-to-${input.nextStageCfg.behaviorCode.toLowerCase()}`,
        label: `Move to ${input.nextStageCfg.name}`,
        disabled: false,
        disabledReason: null,
        route: input.appRoute,
        drawer: null,
        resolutionAction: null,
      };
    }

    const fallbackResolution = firstMissing?.resolutionAction ?? {
      label: input.currentBehavior === 'Screening' ? 'Complete screening' : 'Open file',
      drawer: input.currentBehavior === 'Screening' ? 'screen' : null,
      route: input.appRoute,
    };

    return {
      code: firstMissing?.code ?? 'resolve-blocker',
      label: fallbackResolution.label,
      disabled: Boolean(firstMissing),
      disabledReason: firstMissing?.blockingReason ?? 'Complete required step before advancing.',
      route: fallbackResolution.route ?? input.appRoute,
      drawer: fallbackResolution.drawer ?? null,
      resolutionAction: fallbackResolution,
    };
  }
}
