import { describe, expect, it, vi } from 'vitest';
import { WorkflowReadinessService } from '../workflow-readiness.service';

const ORG = 'org-1';
const NOW = new Date('2026-12-20T10:00:00Z');

const BASE_STAGES = [
  { id: 'st-1', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0, slaDays: 2, entryGate: null, exitGate: 'cv', required: true },
  { id: 'st-2', name: 'Initial Screen', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 1, slaDays: 3, entryGate: null, exitGate: null, required: true },
  { id: 'st-3', name: 'Clinical Panel', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 2, slaDays: 5, entryGate: null, exitGate: null, required: true },
  { id: 'st-4', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 3, slaDays: 5, entryGate: null, exitGate: null, required: true },
  { id: 'st-5', name: 'Onboarding Checks', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 4, slaDays: 7, entryGate: null, exitGate: null, required: true },
  { id: 'st-6', name: 'Hired', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 5, slaDays: null, entryGate: null, exitGate: null, required: true, isHiredStage: true },
  { id: 'st-7', name: 'Rejected', stageType: 'exit', behaviorCode: 'Rejected', sortOrder: 6, slaDays: null, entryGate: null, exitGate: null, required: false },
];

function baseApp(overrides: Record<string, unknown> = {}) {
  return {
    id: 'app-1',
    organizationId: ORG,
    candidateId: 'cand-1',
    vacancyId: 'vac-1',
    stage: 'Applied',
    rejectionReason: null,
    followUpDate: null,
    infoRequestedAt: null,
    infoRequestNote: null,
    appliedAt: new Date('2026-12-10T08:00:00Z'),
    updatedAt: new Date('2026-12-15T08:00:00Z'),
    reopenEvidenceVerified: false,
    primaryRecruiterId: 'rec-1',
    taskOwnerId: null,
    primaryRecruiter: { id: 'rec-1', displayName: 'Sarah Ahmed' },
    taskOwner: null,
    candidate: {
      id: 'cand-1',
      firstName: 'Nour',
      lastName: 'Adel',
      email: 'nour@example.com',
      phone: '+201001234567',
      status: 'Active',
      anonymizedAt: null,
    },
    vacancy: {
      id: 'vac-1',
      status: 'Open',
      approvedHeadcount: 2,
      joinedHeadcount: 0,
      primaryRecruiterId: 'rec-1',
      primaryRecruiter: { id: 'rec-1', displayName: 'Sarah Ahmed' },
      position: { title: 'ICU Nurse', metadata: { requirementProfile: 'clinical' } },
    },
    joiningChecks: [],
    statusHistory: [{ toStage: 'Applied', createdAt: new Date('2026-12-10T08:00:00Z') }],
    ...overrides,
  };
}

describe('WorkflowReadinessService (R4 & R8)', () => {
  const service = new WorkflowReadinessService();

  it('requires an eligible Clean CV or Resume document and ignores unrelated attachments like Passport/ID', () => {
    const blocked = service.evaluateInMemory(
      {
        application: baseApp(),
        stages: BASE_STAGES,
        latestScreening: null,
        interviews: [],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [
          { id: 'doc-id', documentType: 'Passport', scanStatus: 'Clean', deletedAt: null, cleanupStatus: 'None' },
          { id: 'doc-bad', documentType: 'CV', scanStatus: 'Rejected', deletedAt: null, cleanupStatus: 'None' },
        ],
      },
      NOW,
    );
    expect(blocked.canAdvance).toBe(false);
    expect(blocked.missingRequirements[0]).toMatchObject({
      code: 'ELIGIBLE_CV_REQUIRED',
      resolutionAction: { label: 'Upload CV', drawer: 'documents' },
    });
    expect(blocked.currentStage.overdue).toBe(true); // entered Dec 10 + 2 SLA days < Dec 20

    const allowed = service.evaluateInMemory(
      {
        application: baseApp(),
        stages: BASE_STAGES,
        latestScreening: null,
        interviews: [],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [
          { id: 'doc-res', documentType: 'Resume', scanStatus: 'Clean', deletedAt: null, cleanupStatus: 'None' },
        ],
      },
      NOW,
    );
    expect(allowed.canAdvance).toBe(true);
    expect(allowed.nextAction).toMatchObject({
      code: 'advance-to-screening',
      label: 'Move to Initial Screen',
      disabled: false,
    });
  });

  it('evaluates renamed screening stages & renamed screening outcomes by behaviorCode', () => {
    const infoBlocked = service.evaluateInMemory(
      {
        application: baseApp({ stage: 'Initial Screen' }),
        stages: BASE_STAGES,
        latestScreening: {
          applicationId: 'app-1',
          outcome: 'Awaiting Docs',
          notes: 'Checked basics',
          expectedSalary: 15000,
          salaryCurrency: 'AED',
          salaryPeriod: 'Monthly',
          screenedAt: NOW,
          createdAt: NOW,
        },
        interviews: [],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [],
        outcomeCatalog: [
          { code: 'INFO_REQUESTED', name: 'Awaiting Docs', metadata: { behaviorCode: 'INFO_REQUESTED' } },
          { code: 'PASSED', name: 'Shortlisted', metadata: { behaviorCode: 'PASSED' } },
        ],
      },
      NOW,
    );
    expect(infoBlocked.currentStage.behaviorCode).toBe('Screening');
    expect(infoBlocked.canAdvance).toBe(false);
    expect(infoBlocked.missingRequirements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'SCREENING_OUTCOME_PASSED' }),
      ]),
    );

    const missingPeriod = service.evaluateInMemory(
      {
        application: baseApp({ stage: 'Initial Screen' }),
        stages: BASE_STAGES,
        latestScreening: {
          applicationId: 'app-1',
          outcome: 'Shortlisted',
          notes: 'Strong clinical background',
          expectedSalary: 15000,
          salaryCurrency: 'AED',
          salaryPeriod: null,
          screenedAt: NOW,
          createdAt: NOW,
        },
        interviews: [],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [],
        outcomeCatalog: [{ code: 'PASSED', name: 'Shortlisted', metadata: { behaviorCode: 'PASSED' } }],
      },
      NOW,
    );
    expect(missingPeriod.canAdvance).toBe(false);
    expect(missingPeriod.missingRequirements.map((r) => r.code)).toContain('SCREENING_SALARY_PERIOD_REQUIRED');

    const ready = service.evaluateInMemory(
      {
        application: baseApp({ stage: 'Initial Screen' }),
        stages: BASE_STAGES,
        latestScreening: {
          applicationId: 'app-1',
          outcome: 'Shortlisted',
          notes: 'Strong clinical background',
          expectedSalary: 15000,
          salaryCurrency: 'AED',
          salaryPeriod: 'Monthly',
          screenedAt: NOW,
          createdAt: NOW,
        },
        interviews: [],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [],
        outcomeCatalog: [{ code: 'PASSED', name: 'Shortlisted', metadata: { behaviorCode: 'PASSED' } }],
      },
      NOW,
    );
    expect(ready.canAdvance).toBe(true);
    expect(ready.nextAction.label).toBe('Move to Clinical Panel');
  });

  it('requires submitted scorecards from every interviewer across rounds and exposes direct scorecard routes', () => {
    const res = service.evaluateInMemory(
      {
        application: baseApp({ stage: 'Clinical Panel' }),
        stages: BASE_STAGES,
        latestScreening: null,
        interviews: [
          {
            id: 'iv-1',
            applicationId: 'app-1',
            title: 'Round 1 Clinical',
            interviewType: 'Technical',
            status: 'Completed',
            scheduledEnd: new Date('2026-12-18T12:00:00Z'),
            attendees: [
              { userId: 'u-1', user: { displayName: 'Dr. Ali' } },
              { userId: 'u-2', user: { displayName: 'Nurse Mona' } },
            ],
            scorecards: [
              { interviewerId: 'u-1', status: 'Submitted', notes: 'Good' },
              { interviewerId: 'u-2', status: 'Draft', notes: 'Draft only' },
            ],
          },
        ],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [],
      },
      NOW,
    );
    expect(res.canAdvance).toBe(false);
    expect(res.missingScorecards).toEqual([
      expect.objectContaining({
        interviewId: 'iv-1',
        roundName: 'Technical',
        interviewerId: 'u-2',
        interviewerName: 'Nurse Mona',
        scorecardRoute: '/v2/interviews/iv-1/scorecard',
      }),
    ]);
    expect(res.responsibleRole).toBe('INTERVIEWER');
    expect(res.responsibleUser).toEqual({ id: 'u-2', name: 'Nurse Mona' });
    expect(res.nextAction).toMatchObject({
      code: 'submit-scorecard',
      route: '/v2/interviews/iv-1/scorecard',
      disabled: false,
    });
  });

  it('surfaces Offer Pending Approval with approver and waiting days', () => {
    const res = service.evaluateInMemory(
      {
        application: baseApp({ stage: 'Offer' }),
        stages: BASE_STAGES,
        latestScreening: null,
        interviews: [],
        latestOffer: {
          id: 'off-1',
          applicationId: 'app-1',
          status: 'Pending Approval',
          createdAt: new Date('2026-12-16T10:00:00Z'),
          updatedAt: new Date('2026-12-16T10:00:00Z'),
          versions: [
            {
              id: 'ov-1',
              versionNumber: 1,
              status: 'Pending Approval',
              updatedAt: new Date('2026-12-16T10:00:00Z'),
              approvals: [
                {
                  status: 'Pending',
                  approverUserId: 'mgr-1',
                  roleCode: 'HIRING_MANAGER',
                  createdAt: new Date('2026-12-16T10:00:00Z'),
                  approver: { id: 'mgr-1', displayName: 'Hassan Ali' },
                },
              ],
            },
          ],
        },
        hiringCase: null,
        candidateDocs: [],
      },
      NOW,
    );
    expect(res.canAdvance).toBe(false);
    expect(res.pendingApproval).toEqual({
      kind: 'Offer',
      approver: { id: 'mgr-1', name: 'Hassan Ali' },
      waitingSince: '2026-12-16T10:00:00.000Z',
      waitingDays: 4,
    });
    expect(res.responsibleRole).toBe('HIRING_MANAGER');
    expect(res.nextAction.code).toBe('awaiting-offer-approval');
    expect(res.nextAction.disabled).toBe(true);
  });

  it('handles terminal Joined and Rejected reopenability/ineligibility', () => {
    const joined = service.evaluateInMemory(
      {
        application: baseApp({ stage: 'Hired' }),
        stages: BASE_STAGES,
        latestScreening: null,
        interviews: [],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [],
      },
      NOW,
    );
    expect(joined.currentStage.behaviorCode).toBe('Joined');
    expect(joined.availableNextStages).toEqual([]);
    expect(joined.nextAction).toMatchObject({ code: 'joined-complete', disabled: true });

    const rejected = service.evaluateInMemory(
      {
        application: baseApp({ stage: 'Rejected', candidate: { ...baseApp().candidate, status: 'Blacklisted' } }),
        stages: BASE_STAGES,
        latestScreening: null,
        interviews: [],
        latestOffer: null,
        hiringCase: null,
        candidateDocs: [],
      },
      NOW,
    );
    expect(rejected.currentStage.behaviorCode).toBe('Rejected');
    expect(rejected.availableNextStages.every((s) => s.allowed === false)).toBe(true);
    expect(rejected.nextAction.disabled).toBe(true);
  });

  it('batches queries in computeBatchForApplications without N+1 calls', async () => {
    const prisma = {
      pipelineTemplate: { findFirst: vi.fn().mockResolvedValue({ stages: BASE_STAGES }) },
      application: { findMany: vi.fn().mockResolvedValue([baseApp({ id: 'app-1' }), baseApp({ id: 'app-2', candidateId: 'cand-2' })]) },
      screeningLog: { findMany: vi.fn().mockResolvedValue([]) },
      interview: { findMany: vi.fn().mockResolvedValue([]) },
      offer: { findMany: vi.fn().mockResolvedValue([]) },
      hiringCase: { findMany: vi.fn().mockResolvedValue([]) },
      masterDataValue: { findMany: vi.fn().mockResolvedValue([]) },
      candidateDocument: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const batchSvc = new WorkflowReadinessService(prisma as never);
    const map = await batchSvc.computeBatchForApplications(ORG, ['app-1', 'app-2'], NOW);
    expect(map.size).toBe(2);
    expect(prisma.application.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.screeningLog.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.interview.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.offer.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.hiringCase.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.candidateDocument.findMany).toHaveBeenCalledTimes(1);
  });
});
