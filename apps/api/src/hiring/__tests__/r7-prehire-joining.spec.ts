import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { AuditService } from '../../audit/audit.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import { HiringService } from '../hiring.service';
import { HiringController } from '../hiring.controller';
import { RECORD_ACTUAL_JOINING, caseFingerprint, decideJoining } from '../joining-policy';
import { ApplicationsService } from '../../applications/applications.service';

const ORG = '10000000-0000-4000-8000-000000000001';
const RECRUITER_ID = 'rec-1';
const MANAGER_ID = 'mgr-1';

const RECRUITER: AuthUser = {
  userId: RECRUITER_ID,
  organizationId: ORG,
  tokenVersion: 1,
  roleCodes: ['RECRUITER'],
};

const APPROVER: AuthUser = {
  userId: MANAGER_ID,
  organizationId: ORG,
  tokenVersion: 1,
  roleCodes: ['FINAL_HIRING_APPROVER'],
};

const BASE_CHECKS = [
  { type: 'ID', verified: true, expiryDate: null, documentId: 'doc-id' },
  { type: 'CONTRACT', verified: true, expiryDate: null, documentId: 'doc-contract' },
];
const TECH_SNAPSHOT = { profile: 'technical' as const, checks: ['ID', 'CONTRACT'] as const };
const TECH_FINGERPRINT = caseFingerprint({
  snapshot: TECH_SNAPSHOT,
  acceptedOfferVersionId: 'ov-1',
  checks: BASE_CHECKS,
});

function createInMemoryJoiningEnv(opts: {
  hasAssessmentStage?: boolean;
  assessmentInterviews?: Array<{
    title: string;
    status: string;
    attendees: Array<{ userId: string }>;
    scorecards: Array<{ interviewerId: string }>;
  }>;
  approvedHeadcount?: number;
  joinedHeadcount?: number;
  hiringCaseStatus?: string;
  applicationStage?: string;
  existingTargetsTask?: boolean;
  finalApprovals?: Array<{
    id: string;
    roleCode: string;
    status: string;
    approverUserId: string | null;
    invalidatedAt: Date | null;
    decisionFingerprint: string | null;
  }>;
} = {}) {
  const state = {
    applicationStage: opts.applicationStage ?? 'Pre-Hire',
    applicationVersion: 5,
    hiringCaseStatus: opts.hiringCaseStatus ?? 'Awaiting Joining',
    approvedHeadcount: opts.approvedHeadcount ?? 1,
    joinedHeadcount: opts.joinedHeadcount ?? 0,
    vacancyStatus: 'Open',
    tasks: opts.existingTargetsTask
      ? [{ id: 'task-existing-targets', type: 'NewJoinerTargets', entityType: 'HiringCase', entityId: 'hc-1', status: 'Open' }]
      : [
          { id: 'task-fu-1', type: 'ApplicationFollowUp', entityType: 'Application', entityId: 'app-1', status: 'Open' },
          { id: 'task-pre-1', type: 'PreHireFollowUp', entityType: 'HiringCase', entityId: 'hc-1', status: 'Open' },
        ],
    history: [] as Array<Record<string, unknown>>,
    notes: [] as Array<Record<string, unknown>>,
    postponements: [] as Array<Record<string, unknown>>,
    approvals: opts.finalApprovals ?? [
      {
        id: 'hca-1',
        roleCode: 'FINAL_HIRING_APPROVER',
        status: 'Approved',
        approverUserId: MANAGER_ID,
        invalidatedAt: null,
        decisionFingerprint: TECH_FINGERPRINT,
      },
    ],
  };

  const stages = [
    { id: 's1', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0, status: 'Active', isHiredStage: false },
    { id: 's2', name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 1, status: 'Active', isHiredStage: false },
    { id: 's3', name: 'Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 2, status: 'Active', isHiredStage: false },
    { id: 's4', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 3, status: 'Active', isHiredStage: false },
    ...(opts.hasAssessmentStage
      ? [{ id: 's4b', name: 'Pre-Hire Assessment', stageType: 'Assessment', behaviorCode: 'Assessment', sortOrder: 4, status: 'Active', isHiredStage: false }]
      : []),
    { id: 's5', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 5, status: 'Active', isHiredStage: false },
    { id: 's6', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 6, status: 'Active', isHiredStage: true },
  ];

  const loadFullApp = () => ({
    id: 'app-1',
    organizationId: ORG,
    applicationCode: 'APP-001',
    vacancyId: 'vac-1',
    candidateId: 'cand-1',
    stage: state.applicationStage,
    version: state.applicationVersion,
    primaryRecruiterId: RECRUITER_ID,
    taskOwnerId: null,
    appliedAt: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-15T00:00:00Z'),
    candidate: {
      id: 'cand-1',
      organizationId: ORG,
      candidateCode: 'CND-001',
      firstName: 'Sara',
      lastName: 'Ali',
      email: 'sara@example.com',
      phone: '+966500000001',
      status: 'Active',
      anonymizedAt: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    },
    vacancy: {
      id: 'vac-1',
      vacancyCode: 'VAC-001',
      status: state.vacancyStatus,
      vacancyRequestId: 'req-1',
      approvedHeadcount: state.approvedHeadcount,
      joinedHeadcount: state.joinedHeadcount,
      primaryRecruiterId: RECRUITER_ID,
      position: { id: 'pos-1', title: 'Software Engineer', metadata: { requirementProfile: 'technical' } },
      branch: { id: 'br-1', name: 'Riyadh' },
      assignments: [{ userId: RECRUITER_ID, isActive: true, assignmentKind: 'PRIMARY' }],
    },
    offers: [{ versions: [{ id: 'ov-1', status: 'Accepted', versionNumber: 1 }] }],
    hiringCase: {
      id: 'hc-1',
      status: state.hiringCaseStatus,
      ownerUserId: RECRUITER_ID,
      requirementSnapshot: TECH_SNAPSHOT,
      approvalFingerprint: state.approvals.some((a) => a.status === 'Approved') ? TECH_FINGERPRINT : null,
      approvals: state.approvals,
      complianceRequirements: [
        { type: 'Document', name: 'Identity Document', status: 'Verified', isRequired: true },
        { type: 'Document', name: 'Employment contract', status: 'Verified', isRequired: true },
      ],
    },
    joiningChecks: BASE_CHECKS,
    interviews: opts.assessmentInterviews ?? [],
  });

  const db = {
    pipelineTemplate: {
      findFirst: vi.fn(async () => ({ id: 'tpl-1', name: 'Default', stages })),
    },
    user: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string } }) => {
        if (where?.id === RECRUITER_ID) {
          return {
            id: RECRUITER_ID,
            organizationId: ORG,
            status: 'Active',
            managerId: MANAGER_ID,
            userRoles: [
              {
                role: {
                  code: 'RECRUITER',
                  permissions: [{ permission: { code: RECORD_ACTUAL_JOINING } }],
                },
              },
            ],
          };
        }
        return {
          id: MANAGER_ID,
          organizationId: ORG,
          status: 'Active',
          userRoles: [
            {
              role: {
                code: 'FINAL_HIRING_APPROVER',
                permissions: [{ permission: { code: 'FINAL_HIRING_APPROVAL' } }],
              },
            },
          ],
        };
      }),
      findMany: vi.fn(async () => [{ id: RECRUITER_ID }]),
    },
    application: {
      findFirst: vi.fn(async () => loadFullApp()),
      findUnique: vi.fn(async () => loadFullApp()),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.stage && typeof where.stage === 'string' && where.stage !== state.applicationStage) {
          return { count: 0 };
        }
        if (where.stage && typeof where.stage === 'object' && 'not' in (where.stage as object)) {
          if (state.applicationStage === (where.stage as { not: string }).not) return { count: 0 };
        }
        if (typeof where.version === 'number' && where.version !== state.applicationVersion) {
          return { count: 0 };
        }
        if (typeof data.stage === 'string') state.applicationStage = data.stage;
        state.applicationVersion += 1;
        return { count: 1 };
      }),
    },
    hiringCase: {
      findFirst: vi.fn(async () => ({
        id: 'hc-1',
        organizationId: ORG,
        applicationId: 'app-1',
        offerId: 'off-1',
        status: state.hiringCaseStatus,
        ownerUserId: RECRUITER_ID,
        submittedById: RECRUITER_ID,
        plannedJoiningDate: new Date('2026-12-10T00:00:00Z'),
        actualJoiningDate: state.hiringCaseStatus === 'Joined' ? new Date('2026-12-01T00:00:00Z') : null,
        requirementSnapshot: TECH_SNAPSHOT,
        approvalFingerprint: state.approvals.some((a) => a.status === 'Approved') ? TECH_FINGERPRINT : null,
        approvals: state.approvals,
        complianceRequirements: [
          { type: 'Document', name: 'Identity Document', status: 'Verified', isRequired: true },
          { type: 'Document', name: 'Employment contract', status: 'Verified', isRequired: true },
        ],
        application: {
          id: 'app-1',
          stage: state.applicationStage,
          candidateId: 'cand-1',
          vacancyId: 'vac-1',
          primaryRecruiterId: RECRUITER_ID,
          joiningChecks: BASE_CHECKS,
          vacancy: {
            id: 'vac-1',
            vacancyRequestId: 'req-1',
            approvedHeadcount: state.approvedHeadcount,
            joinedHeadcount: state.joinedHeadcount,
            primaryRecruiterId: RECRUITER_ID,
            position: { metadata: { requirementProfile: 'technical' } },
          },
        },
      })),
      findUnique: vi.fn(async () => ({
        id: 'hc-1',
        status: state.hiringCaseStatus,
        actualJoiningDate: state.hiringCaseStatus === 'Joined' ? new Date('2026-12-01T00:00:00Z') : null,
        complianceRequirements: [
          { status: 'Verified', isRequired: true },
        ],
      })),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.status && typeof where.status === 'string' && where.status !== state.hiringCaseStatus) {
          return { count: 0 };
        }
        if (where.status && typeof where.status === 'object') {
          const st = where.status as { not?: string; notIn?: string[] };
          if (st.not && state.hiringCaseStatus === st.not) return { count: 0 };
          if (st.notIn && st.notIn.includes(state.hiringCaseStatus)) return { count: 0 };
        }
        if (typeof data.status === 'string') state.hiringCaseStatus = data.status;
        return { count: 1 };
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (typeof data.status === 'string') state.hiringCaseStatus = data.status;
        return { id: 'hc-1', ...data };
      }),
    },
    hiringCaseApproval: {
      findFirst: vi.fn(async () => state.approvals.find((a) => a.status === 'Pending') ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: { id?: string; hiringCaseId?: string; status: string }; data: Record<string, unknown> }) => {
        let count = 0;
        for (const a of state.approvals) {
          if (a.status === where.status && (!where.id || a.id === where.id)) {
            a.status = String(data.status ?? a.status);
            if (data.decisionFingerprint !== undefined) a.decisionFingerprint = data.decisionFingerprint as string | null;
            if (data.invalidatedAt !== undefined) a.invalidatedAt = data.invalidatedAt as Date | null;
            count += 1;
          }
        }
        return { count };
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `hca-${state.approvals.length + 1}`,
          roleCode: String(data.roleCode ?? 'FINAL_HIRING_APPROVER'),
          status: String(data.status ?? 'Pending'),
          approverUserId: (data.approverUserId as string | null) ?? null,
          invalidatedAt: null,
          decisionFingerprint: null,
        };
        state.approvals.push(row);
        return row;
      }),
    },
    vacancy: {
      findUnique: vi.fn(async () => ({
        id: 'vac-1',
        status: state.vacancyStatus,
        joinedHeadcount: state.joinedHeadcount,
        approvedHeadcount: state.approvedHeadcount,
      })),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.joinedHeadcount && typeof where.joinedHeadcount === 'object' && 'lt' in where.joinedHeadcount) {
          const lt = (where.joinedHeadcount as { lt: number }).lt;
          if (!(state.joinedHeadcount < lt) || !(state.joinedHeadcount < state.approvedHeadcount)) {
            return { count: 0 };
          }
          state.joinedHeadcount += 1;
          return { count: 1 };
        }
        if (typeof data.status === 'string') {
          if (where.status && where.status !== state.vacancyStatus) return { count: 0 };
          state.vacancyStatus = data.status;
          return { count: 1 };
        }
        return { count: 1 };
      }),
    },
    vacancyStatusHistory: { create: vi.fn(async () => ({})) },
    vacancyRequest: { findUnique: vi.fn(async () => ({ requesterId: MANAGER_ID })) },
    candidate: {
      findUnique: vi.fn(async () => ({ id: 'cand-1', firstName: 'Sara', lastName: 'Ali', status: 'Active', anonymizedAt: null })),
    },
    task: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        return state.tasks.find((t) => t.type === where.type && t.entityType === where.entityType && t.entityId === where.entityId) ?? null;
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `task-${state.tasks.length + 1}`,
          type: String(data.type),
          entityType: String(data.entityType),
          entityId: String(data.entityId),
          status: String(data.status ?? 'Open'),
          assigneeUserId: String(data.assigneeUserId),
        };
        state.tasks.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        let count = 0;
        for (const t of state.tasks) {
          if (t.entityType !== where.entityType || t.entityId !== where.entityId) continue;
          if (typeof where.type === 'string' && t.type !== where.type) continue;
          if (where.type && typeof where.type === 'object' && 'not' in where.type) {
            if (t.type === (where.type as { not: string }).not) continue;
          }
          if (where.status && typeof where.status === 'object' && 'in' in where.status) {
            if (!(where.status as { in: string[] }).in.includes(t.status)) continue;
          }
          t.status = String(data.status ?? t.status);
          count += 1;
        }
        return { count };
      }),
    },
    applicationStatusHistory: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.history.push(data);
        return data;
      }),
    },
    applicationNote: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.notes.push(data);
        return data;
      }),
    },
    joiningPostponement: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.postponements.push(data);
        return data;
      }),
    },
    screeningLog: { findFirst: vi.fn(async () => null) },
    interview: { findMany: vi.fn(async () => opts.assessmentInterviews ?? []) },
    offer: { findFirst: vi.fn(async () => ({ status: 'Accepted' })) },
    offerVersion: { count: vi.fn(async () => 1) },
    joiningCheck: { findMany: vi.fn(async () => BASE_CHECKS) },
    candidateDocument: { count: vi.fn(async () => 1) },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };

  const audit = { log: vi.fn().mockResolvedValue(undefined) };
  const hiringService = new HiringService(
    db as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  const accessControl = {
    getApplicationVisibilityWhere: vi.fn(async () => ({ organizationId: ORG })),
    getApplicationReadVisibilityWhere: vi.fn(async () => ({ organizationId: ORG })),
    getUserEffectiveScope: vi.fn(async () => ({ canViewPii: true })),
  } as unknown as AccessControlService;
  const applicationsService = new ApplicationsService(
    db as unknown as PrismaService,
    {} as never,
    {} as never,
    accessControl,
    undefined,
    audit as unknown as AuditService,
  );

  return { state, db, audit, hiringService, applicationsService };
}

describe('R7 — Unified Pre-Hire & Joining', () => {
  it('keeps Offer approval strictly separate from Final Hiring Approval', () => {
    const decision = decideJoining({
      organizationId: ORG,
      actor: { userId: RECRUITER_ID, organizationId: ORG, permissions: [RECORD_ACTUAL_JOINING] },
      enforceActor: true,
      enforceRecord: true,
      actualJoiningDate: new Date('2026-12-01'),
      caseOwnerId: RECRUITER_ID,
      primaryRecruiterId: RECRUITER_ID,
      vacancyPrimaryRecruiterId: RECRUITER_ID,
      snapshot: { profile: 'technical', checks: ['ID', 'CONTRACT'] },
      acceptedOfferVersionId: 'ov-1',
      hiringCaseStatus: 'Awaiting Joining',
      approvalFingerprint: TECH_FINGERPRINT,
      approvals: [
        { status: 'Approved', roleCode: 'OFFER_APPROVER', invalidatedAt: null, decisionFingerprint: TECH_FINGERPRINT },
      ],
      checks: BASE_CHECKS,
      joinedHeadcount: 0,
      approvedHeadcount: 1,
      assessmentRequired: false,
    });
    expect(decision).toMatchObject({ ok: false, code: 'FINAL_APPROVAL_REQUIRED', httpStatus: 409 });
  });

  it('respects configurable Assessment workflow: non-assessment workflow joins cleanly, configured Assessment blocks until completed', async () => {
    const nonAssessment = createInMemoryJoiningEnv({ hasAssessmentStage: false });
    const ok = await nonAssessment.hiringService.confirmJoining(
      ORG,
      'hc-1',
      { status: 'Joined', actualJoiningDate: '2026-12-05' },
      RECRUITER,
    );
    expect(ok).toMatchObject({ success: true, alreadyJoined: false });
    expect(nonAssessment.state.joinedHeadcount).toBe(1);
    expect(nonAssessment.state.vacancyStatus).toBe('Filled');

    const withAssessment = createInMemoryJoiningEnv({ hasAssessmentStage: true, assessmentInterviews: [] });
    await expect(
      withAssessment.hiringService.confirmJoining(
        ORG,
        'hc-1',
        { status: 'Joined', actualJoiningDate: '2026-12-05' },
        RECRUITER,
      ),
    ).rejects.toMatchObject({ response: { code: 'GATE_ASSESSMENT_INCOMPLETE' } });
    expect(withAssessment.state.joinedHeadcount).toBe(0);
  });

  it('unifies updateStage(..., Joined) with confirmJoining: identical checks, single NewJoinerTargets task, follow-up dismissal, seat claim & audit', async () => {
    const env = createInMemoryJoiningEnv({ hasAssessmentStage: false, approvedHeadcount: 2, joinedHeadcount: 0 });
    const updated = await env.applicationsService.updateStage(
      ORG,
      'app-1',
      RECRUITER_ID,
      {
        stage: 'Joined',
        expectedStage: 'Pre-Hire',
        expectedVersion: 5,
        actualJoiningDate: '2026-12-05',
      },
      RECRUITER,
    );
    expect(updated.stage).toBe('Joined');
    expect(env.state.hiringCaseStatus).toBe('Joined');
    expect(env.state.joinedHeadcount).toBe(1);
    expect(env.state.vacancyStatus).toBe('Partially Filled');
    expect(env.state.tasks.filter((t) => t.type === 'NewJoinerTargets')).toHaveLength(1);
    expect(env.state.tasks.find((t) => t.id === 'task-fu-1')?.status).toBe('Dismissed');
    expect(env.state.tasks.find((t) => t.id === 'task-pre-1')?.status).toBe('Dismissed');
    expect(env.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'Confirm Joining' }));
  });

  it('enforces at most ONE NewJoinerTargets task when one already exists', async () => {
    const env = createInMemoryJoiningEnv({ hasAssessmentStage: false, existingTargetsTask: true });
    await env.hiringService.confirmJoining(
      ORG,
      'hc-1',
      { status: 'Joined', actualJoiningDate: '2026-12-05' },
      RECRUITER,
    );
    expect(env.state.tasks.filter((t) => t.type === 'NewJoinerTargets')).toHaveLength(1);
  });

  it('handles parallel joining requests safely: 1 wins and 1 returns 409 Conflict without double-incrementing headcount', async () => {
    const env = createInMemoryJoiningEnv({ hasAssessmentStage: false });
    const [r1, r2] = await Promise.allSettled([
      env.hiringService.confirmJoining(ORG, 'hc-1', { status: 'Joined', actualJoiningDate: '2026-12-05' }, RECRUITER),
      env.hiringService.confirmJoining(ORG, 'hc-1', { status: 'Joined', actualJoiningDate: '2026-12-05' }, RECRUITER),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(ConflictException);
    expect(env.state.joinedHeadcount).toBe(1);
  });

  it('handles parallel decideFinalApproval requests safely: 1 wins and 1 returns 409 APPROVAL_ALREADY_DECIDED', async () => {
    const env = createInMemoryJoiningEnv({
      hasAssessmentStage: false,
      hiringCaseStatus: 'Pending Final Approval',
      finalApprovals: [
        {
          id: 'hca-pending',
          roleCode: 'FINAL_HIRING_APPROVER',
          status: 'Pending',
          approverUserId: MANAGER_ID,
          invalidatedAt: null,
          decisionFingerprint: null,
        },
      ],
    });
    const [r1, r2] = await Promise.allSettled([
      env.hiringService.decideFinalApproval(ORG, 'hc-1', { decision: 'Approve', comment: 'Approved' }, APPROVER),
      env.hiringService.decideFinalApproval(ORG, 'hc-1', { decision: 'Approve', comment: 'Approved' }, APPROVER),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ response: { code: 'APPROVAL_ALREADY_DECIDED' } });
  });

  it('enforces mandatory reason on Postponed via HTTP controller and updates history + audit', async () => {
    const env = createInMemoryJoiningEnv({ hasAssessmentStage: false });
    const controller = new HiringController(env.hiringService);
    await expect(
      controller.confirmJoining(RECRUITER, 'hc-1', { status: 'Postponed', plannedJoiningDate: '2026-12-28' }),
    ).rejects.toThrow(BadRequestException);

    const res = await controller.confirmJoining(RECRUITER, 'hc-1', {
      status: 'Postponed',
      plannedJoiningDate: '2026-12-28',
      reason: 'Notice period extension',
    });
    expect(res).toMatchObject({ success: true, status: 'Postponed' });
    expect(env.state.hiringCaseStatus).toBe('Postponed');
    expect(env.state.postponements).toHaveLength(1);
    expect(env.state.postponements[0]).toMatchObject({ reason: 'Notice period extension' });
  });

  it('handles No-show cleanly without incrementing headcount and closes open pre-hire tasks', async () => {
    const env = createInMemoryJoiningEnv({ hasAssessmentStage: false });
    const res = await env.hiringService.confirmJoining(
      ORG,
      'hc-1',
      { status: 'No-show', reason: 'Candidate unreachable on start date' },
      RECRUITER,
    );
    expect(res).toMatchObject({ success: true, status: 'No-show' });
    expect(env.state.hiringCaseStatus).toBe('No-show');
    expect(env.state.applicationStage).toBe('Rejected');
    expect(env.state.joinedHeadcount).toBe(0);
    expect(env.state.tasks.find((t) => t.id === 'task-fu-1')?.status).toBe('Dismissed');
    expect(env.state.tasks.find((t) => t.id === 'task-pre-1')?.status).toBe('Dismissed');
    expect(env.state.notes[0]).toMatchObject({ content: '[Pre-Hire No-show] Candidate unreachable on start date' });
  });

  it('treats Joined as terminal across confirmJoining (Postponed/No-show), updatePlannedJoiningDate, and updateStage', async () => {
    const env = createInMemoryJoiningEnv({
      hasAssessmentStage: false,
      hiringCaseStatus: 'Joined',
      applicationStage: 'Joined',
    });
    await expect(
      env.hiringService.confirmJoining(ORG, 'hc-1', { status: 'Postponed', reason: 'Late' }, RECRUITER),
    ).rejects.toMatchObject({ response: { code: 'JOINING_ALREADY_RECORDED' } });
    await expect(
      env.hiringService.confirmJoining(ORG, 'hc-1', { status: 'No-show', reason: 'Absent' }, RECRUITER),
    ).rejects.toMatchObject({ response: { code: 'JOINING_ALREADY_RECORDED' } });
    await expect(
      env.hiringService.updatePlannedJoiningDate(ORG, 'hc-1', { plannedJoiningDate: '2027-01-01' }, RECRUITER),
    ).rejects.toMatchObject({ response: { code: 'JOINING_ALREADY_RECORDED' } });
    await expect(
      env.applicationsService.updateStage(
        ORG,
        'app-1',
        RECRUITER_ID,
        { stage: 'Rejected', expectedStage: 'Joined', expectedVersion: 5, reason: 'Other' },
        RECRUITER,
      ),
    ).rejects.toMatchObject({ response: { code: 'FILE_CLOSED' } });
    await expect(
      env.hiringService.confirmJoining(ORG, 'hc-1', { status: 'Joined', actualJoiningDate: '2026-12-01' }, {
        userId: 'other-recruiter',
        organizationId: ORG,
        tokenVersion: 1,
        roleCodes: ['RECRUITER'],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('aligns WorkflowReadiness Pre-Hire approval states, valid V2 routes, and attaches readinessSummary/readiness in HiringService', async () => {
    const { WorkflowReadinessService } = await import('../../applications/workflow-readiness.service');
    const readinessSvc = new WorkflowReadinessService();
    const baseStages = [
      { id: 's-1', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 0, required: true },
      { id: 's-2', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 1, required: true, isHiredStage: true },
    ];
    const baseApp = {
      id: 'app-1',
      organizationId: ORG,
      candidateId: 'cand-1',
      vacancyId: 'vac-1',
      stage: 'Pre-Hire',
      rejectionReason: null,
      followUpDate: null,
      infoRequestedAt: null,
      infoRequestNote: null,
      appliedAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-10T00:00:00Z'),
      primaryRecruiterId: RECRUITER_ID,
      taskOwnerId: null,
      vacancy: {
        id: 'vac-1',
        status: 'Open',
        approvedHeadcount: 1,
        joinedHeadcount: 1,
        primaryRecruiterId: RECRUITER_ID,
        position: { title: 'Nurse', metadata: { joiningProfile: 'technical' } },
      },
      joiningChecks: BASE_CHECKS.map((c) => ({ ...c, expiryDate: null, documentId: 'doc-1' })),
    };

    const complianceRes = readinessSvc.evaluateInMemory({
      application: { ...baseApp, vacancy: { ...baseApp.vacancy, joinedHeadcount: 0 } },
      stages: baseStages,
      latestScreening: null,
      interviews: [],
      latestOffer: {
        id: 'off-1',
        applicationId: 'app-1',
        status: 'Accepted',
        createdAt: new Date(),
        updatedAt: new Date(),
        versions: [{ id: 'ov-1', versionNumber: 1, status: 'Accepted', updatedAt: new Date(), approvals: [] }],
      },
      hiringCase: {
        id: 'hc-1',
        applicationId: 'app-1',
        status: 'Pending Compliance',
        plannedJoiningDate: new Date('2026-12-20T00:00:00Z'),
        actualJoiningDate: null,
        requirementSnapshot: { profile: 'technical', checks: ['ID', 'CONTRACT'] },
        approvalFingerprint: null,
        ownerUserId: RECRUITER_ID,
        complianceRequirements: [],
        approvals: [],
      },
      candidateDocs: [],
    });
    expect(complianceRes.pendingApproval).toBeNull();
    expect(complianceRes.nextAction).toMatchObject({
      code: 'submit-final-approval',
      drawer: 'pre-hire',
      disabled: false,
      route: '/applications/app-1?tab=prehire',
    });

    const capacityFullRes = readinessSvc.evaluateInMemory({
      application: baseApp,
      stages: baseStages,
      latestScreening: null,
      interviews: [],
      latestOffer: null,
      hiringCase: {
        id: 'hc-1',
        applicationId: 'app-1',
        status: 'Pending Compliance',
        plannedJoiningDate: null,
        actualJoiningDate: null,
        requirementSnapshot: { profile: 'technical', checks: ['ID', 'CONTRACT'] },
        approvalFingerprint: null,
        ownerUserId: RECRUITER_ID,
        complianceRequirements: [],
        approvals: [],
      },
      candidateDocs: [],
    });
    expect(capacityFullRes.missingRequirements.find((r) => r.code === 'CAPACITY_FULL')?.resolutionAction?.route).toBe('/vacancies/vac-1');

    const pendingApprovalRes = readinessSvc.evaluateInMemory({
      application: { ...baseApp, vacancy: { ...baseApp.vacancy, joinedHeadcount: 0 } },
      stages: baseStages,
      latestScreening: null,
      interviews: [],
      latestOffer: {
        id: 'off-1',
        applicationId: 'app-1',
        status: 'Accepted',
        createdAt: new Date(),
        updatedAt: new Date(),
        versions: [{ id: 'ov-1', versionNumber: 1, status: 'Accepted', updatedAt: new Date(), approvals: [] }],
      },
      hiringCase: {
        id: 'hc-1',
        applicationId: 'app-1',
        status: 'Pending Final Approval',
        plannedJoiningDate: new Date('2026-12-20T00:00:00Z'),
        actualJoiningDate: null,
        requirementSnapshot: { profile: 'technical', checks: ['ID', 'CONTRACT'] },
        approvalFingerprint: null,
        ownerUserId: RECRUITER_ID,
        complianceRequirements: [],
        approvals: [{ status: 'Pending', roleCode: 'FINAL_HIRING_APPROVER', invalidatedAt: null, decisionFingerprint: null, approverUserId: MANAGER_ID, createdAt: new Date('2026-12-12T00:00:00Z'), approver: { id: MANAGER_ID, displayName: 'Director' } }],
      },
      candidateDocs: [],
    });
    expect(pendingApprovalRes.pendingApproval?.kind).toBe('FinalHiring');
    expect(pendingApprovalRes.nextAction.route).toBe('/hires/approvals/inbox');
    expect(pendingApprovalRes.missingRequirements.find((r) => r.code === 'FINAL_APPROVAL_REQUIRED')?.resolutionAction?.route).toBe('/hires/hc-1');

    const withdrawnRes = readinessSvc.evaluateInMemory({
      application: { ...baseApp, vacancy: { ...baseApp.vacancy, joinedHeadcount: 0 } },
      stages: baseStages,
      latestScreening: null,
      interviews: [],
      latestOffer: null,
      hiringCase: {
        id: 'hc-1',
        applicationId: 'app-1',
        status: 'Withdrawn',
        plannedJoiningDate: null,
        actualJoiningDate: null,
        requirementSnapshot: { profile: 'technical', checks: ['ID', 'CONTRACT'] },
        approvalFingerprint: null,
        ownerUserId: RECRUITER_ID,
        complianceRequirements: [],
        approvals: [],
      },
      candidateDocs: [],
    });
    expect(withdrawnRes.pendingApproval).toBeNull();
    expect(withdrawnRes.nextAction).toMatchObject({
      code: 'resubmit-final-approval',
      drawer: 'pre-hire',
      disabled: false,
    });

    // HiringService attaches readinessSummary and readiness across listHiringCases, getHiringCase, and getFinalApprovalInbox
    const env = createInMemoryJoiningEnv({ hasAssessmentStage: false });
    const fakeReadiness = {
      computeBatchForApplications: vi.fn(async () => new Map([['app-1', pendingApprovalRes]])),
      evaluateForApplication: vi.fn(async () => pendingApprovalRes),
      toLightweight: (s: typeof pendingApprovalRes) => readinessSvc.toLightweight(s),
    };
    const svc = new HiringService(
      env.db as unknown as PrismaService,
      env.audit as unknown as AuditService,
      undefined,
      undefined,
      fakeReadiness as never,
    );
    (env.db.hiringCase as Record<string, unknown>).findMany = vi.fn().mockResolvedValue([
      {
        id: 'hc-1',
        organizationId: ORG,
        applicationId: 'app-1',
        offerId: 'off-1',
        status: 'Pending Final Approval',
        plannedJoiningDate: null,
        actualJoiningDate: null,
        reportingCycle: null,
        ownerUserId: RECRUITER_ID,
        submittedById: RECRUITER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
        application: {
          candidate: { firstName: 'Nour', lastName: 'Adel' },
          primaryRecruiterId: RECRUITER_ID,
          vacancy: { position: { title: 'Nurse' }, branch: { name: 'Riyadh' }, approvedHeadcount: 1, joinedHeadcount: 0 },
        },
        complianceRequirements: [],
        approvals: [],
      },
    ]);
    (env.db.task as Record<string, unknown>).findMany = vi.fn().mockResolvedValue([]);
    const listRes = await svc.listHiringCases(ORG);
    expect((listRes[0] as { readinessSummary?: { pendingApproval?: { kind: string } | null } }).readinessSummary?.pendingApproval?.kind).toBe('FinalHiring');

    (env.db.hiringCase as Record<string, unknown>).findFirst = vi.fn().mockResolvedValue({
      id: 'hc-1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerId: 'off-1',
      status: 'Pending Final Approval',
      plannedJoiningDate: null,
      actualJoiningDate: null,
      reportingCycle: null,
      ownerUserId: RECRUITER_ID,
      submittedById: RECRUITER_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
      application: {
        candidate: { firstName: 'Nour', lastName: 'Adel' },
        primaryRecruiterId: RECRUITER_ID,
        vacancy: { position: { title: 'Nurse' }, branch: { name: 'Riyadh' }, approvedHeadcount: 1, joinedHeadcount: 0 },
      },
      complianceRequirements: [],
      approvals: [],
      postponements: [],
    });
    const detailRes = await svc.getHiringCase(ORG, 'hc-1');
    expect((detailRes as { readiness?: { nextAction: { route: string } }; readinessSummary?: unknown }).readiness?.nextAction.route).toBe('/hires/approvals/inbox');
    expect((detailRes as { readinessSummary?: { pendingApproval?: { kind: string } | null } }).readinessSummary?.pendingApproval?.kind).toBe('FinalHiring');

    const inboxRes = await svc.getFinalApprovalInbox(ORG, { userId: MANAGER_ID, organizationId: ORG, tokenVersion: 1, roleCodes: ['FINAL_HIRING_APPROVER'] });
    expect((inboxRes[0] as { readinessSummary?: { pendingApproval?: { kind: string } | null } }).readinessSummary?.pendingApproval?.kind).toBe('FinalHiring');
  });
});
