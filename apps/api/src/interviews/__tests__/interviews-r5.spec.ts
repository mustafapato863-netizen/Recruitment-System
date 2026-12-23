import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import {
  doesInterviewMatchRound,
  evaluateInterviewReadiness,
  resolveActiveInterviewType,
  resolvePipelineInterviewRounds,
  validateInterviewRoom,
} from '../interview-rules';
import { InterviewsService, assignedInterviewView } from '../interviews.service';

const ORG = '10000000-0000-4000-8000-000000000001';
const APP = '20000000-0000-4000-8000-000000000001';
const REC_USER: AuthUser = {
  userId: 'rec-1',
  organizationId: ORG,
  tokenVersion: 0,
  roleCodes: ['RECRUITER'],
};

const MULTI_ROUND_STAGES = [
  { id: 'st-1', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0 },
  { id: 'st-2', name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 1 },
  { id: 'st-3', name: 'HR Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 2 },
  { id: 'st-4', name: 'Technical Panel', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 3 },
  { id: 'st-5', name: 'Clinical Assessment', stageType: 'Custom', behaviorCode: 'Assessment', sortOrder: 4 },
  { id: 'st-6', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 5 },
  { id: 'st-7', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 6 },
  { id: 'st-8', name: 'Pre-Hire Assessment', stageType: 'Custom', behaviorCode: 'Assessment', sortOrder: 7 },
];

describe('R5 Interviews: Round Mapping, Draft vs Submitted, Cancelled & No-show Readiness', () => {
  it('maps single-round and multi-round pipeline stages (HR, Technical, Assessment, custom) and excludes post-Offer stages', () => {
    const multiRounds = resolvePipelineInterviewRounds(MULTI_ROUND_STAGES);
    expect(multiRounds.map((r) => ({ stageName: r.stageName, behaviorCode: r.behaviorCode, isGeneric: r.isGenericSingleRound }))).toEqual([
      { stageName: 'HR Interview', behaviorCode: 'Interview', isGeneric: false },
      { stageName: 'Technical Panel', behaviorCode: 'Interview', isGeneric: false },
      { stageName: 'Clinical Assessment', behaviorCode: 'Assessment', isGeneric: false },
    ]);

    expect(doesInterviewMatchRound({ interviewType: 'Behavioral', stageContext: 'Interview' }, multiRounds[0]!)).toBe(true);
    expect(doesInterviewMatchRound({ interviewType: 'Technical', stageContext: 'Interview' }, multiRounds[1]!)).toBe(true);
    expect(doesInterviewMatchRound({ interviewType: 'Assessment', stageContext: 'Interview' }, multiRounds[2]!)).toBe(true);
    expect(doesInterviewMatchRound({ interviewType: 'Assessment', stageContext: 'Pre-Hire' }, multiRounds[2]!)).toBe(false);

    const singleRounds = resolvePipelineInterviewRounds([
      { id: 's1', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0 },
      { id: 's2', name: 'Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 1 },
      { id: 's3', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 2 },
    ]);
    expect(singleRounds[0]?.isGenericSingleRound).toBe(true);
    expect(doesInterviewMatchRound({ interviewType: 'Custom Panel', stageContext: 'Interview' }, singleRounds[0]!)).toBe(true);
  });

  it('requires Submitted scorecards from every required interviewer across all rounds (Draft never counts) and excludes Cancelled', () => {
    const start = new Date('2026-12-18T09:00:00Z');
    const end = new Date('2026-12-18T10:00:00Z');

    const evalPending = evaluateInterviewReadiness({
      stages: MULTI_ROUND_STAGES,
      interviews: [
        {
          id: 'iv-hr',
          title: 'HR Round',
          interviewType: 'HR',
          status: 'Completed',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [{ userId: 'u-hr', user: { displayName: 'Heba HR' } }],
          scorecards: [{ interviewerId: 'u-hr', status: 'Submitted' }],
        },
        {
          id: 'iv-cancelled',
          title: 'Cancelled Tech Slot',
          interviewType: 'Technical',
          status: 'Cancelled',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [{ userId: 'u-tech-old', user: { displayName: 'Old Tech' } }],
          scorecards: [],
        },
        {
          id: 'iv-tech',
          title: 'Technical Panel',
          interviewType: 'Technical',
          status: 'Scheduled',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [
            { userId: 'u-tech-1', user: { displayName: 'Dr. Tarek' } },
            { userId: 'u-tech-2', user: { displayName: 'Eng. Salma' } },
          ],
          scorecards: [
            { interviewerId: 'u-tech-1', status: 'Submitted' },
            { interviewerId: 'u-tech-2', status: 'Draft' },
          ],
        },
      ],
    });

    expect(evalPending.readyForOffer).toBe(false);
    expect(evalPending.cancelledInterviewCount).toBe(1);
    expect(evalPending.missingScorecards).toEqual([
      {
        interviewId: 'iv-tech',
        interviewTitle: 'Technical Panel',
        roundName: 'Technical Panel',
        scheduledEnd: end.toISOString(),
        interviewerId: 'u-tech-2',
        interviewerName: 'Eng. Salma',
        scorecardRoute: '/v2/interviews/iv-tech/scorecard',
      },
    ]);
    // Clinical Assessment round not scheduled yet
    expect(evalPending.missingRounds.map((r) => r.stageName)).toEqual(['Clinical Assessment']);

    const evalReady = evaluateInterviewReadiness({
      stages: MULTI_ROUND_STAGES,
      interviews: [
        {
          id: 'iv-hr',
          title: 'HR Round',
          interviewType: 'HR',
          status: 'Completed',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [{ userId: 'u-hr', user: { displayName: 'Heba HR' } }],
          scorecards: [{ interviewerId: 'u-hr', status: 'Submitted' }],
        },
        {
          id: 'iv-cancelled',
          title: 'Cancelled Tech Slot',
          interviewType: 'Technical',
          status: 'Cancelled',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [{ userId: 'u-tech-old', user: { displayName: 'Old Tech' } }],
          scorecards: [],
        },
        {
          id: 'iv-tech',
          title: 'Technical Panel',
          interviewType: 'Technical',
          status: 'Completed',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [
            { userId: 'u-tech-1', user: { displayName: 'Dr. Tarek' } },
            { userId: 'u-tech-2', user: { displayName: 'Eng. Salma' } },
          ],
          scorecards: [
            { interviewerId: 'u-tech-1', status: 'Submitted' },
            { interviewerId: 'u-tech-2', status: 'Submitted' },
          ],
        },
        {
          id: 'iv-assess',
          title: 'Clinical Assessment',
          interviewType: 'Assessment',
          status: 'Completed',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [{ userId: 'u-assess', user: { displayName: 'Dr. Mona' } }],
          scorecards: [{ interviewerId: 'u-assess', status: 'Submitted' }],
        },
      ],
    });

    expect(evalReady.readyForOffer).toBe(true);
    expect(evalReady.missingScorecards).toEqual([]);
    expect(evalReady.missingRounds).toEqual([]);
  });

  it('prevents No-show from silently unlocking Offer; allows either rescheduled active interview or explicit documented Proceed decision', async () => {
    const start = new Date('2026-12-18T09:00:00Z');
    const end = new Date('2026-12-18T10:00:00Z');
    const notes: Array<{ content: string }> = [];
    const auditCreates: Array<Record<string, unknown>> = [];
    const interviewRow = {
      id: 'iv-ns',
      organizationId: ORG,
      interviewCode: 'INT-2026-001',
      applicationId: APP,
      title: 'Technical Interview',
      interviewType: 'Technical',
      stageContext: 'Interview',
      scheduledStart: start,
      scheduledEnd: end,
      timezone: 'UTC',
      locationUrl: null,
      legacyInterviewerName: null,
      roomName: null,
      interviewerJobTitle: null,
      status: 'No-show',
      createdAt: start,
      updatedAt: start,
      attendees: [{ id: 'att-1', interviewId: 'iv-ns', userId: 'u-1', role: 'Interviewer', jobTitle: null, response: 'Confirmed', user: { displayName: 'Dr. Tarek' } }],
      scorecards: [],
      application: {
        candidate: { firstName: 'Noura', lastName: 'Adel' },
        screeningLogs: [],
        vacancy: { position: { title: 'ICU Nurse', metadata: {} }, branch: { name: 'Riyadh' }, requiredSkills: [] },
      },
    };

    const prisma = {
      application: { findFirst: vi.fn().mockResolvedValue({ id: APP, organizationId: ORG }) },
      pipelineTemplate: {
        findFirst: vi.fn().mockResolvedValue({
          stages: [
            { id: 's1', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0 },
            { id: 's2', name: 'Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 1 },
            { id: 's3', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 2 },
          ],
        }),
      },
      interview: {
        findFirst: vi.fn().mockResolvedValue(interviewRow),
        findMany: vi.fn().mockResolvedValue([interviewRow]),
        update: vi.fn().mockResolvedValue(interviewRow),
      },
      applicationNote: {
        create: vi.fn(async (args: { data: { content: string } }) => {
          notes.push(args.data);
          return args.data;
        }),
        findMany: vi.fn(async () => notes),
      },
      auditLog: {
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          auditCreates.push(args.data);
          return args.data;
        }),
      },
      user: { findMany: vi.fn().mockResolvedValue([{ id: 'u-1', displayName: 'Dr. Tarek' }]) },
    };
    const accessControl = {
      getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
    };
    const service = new InterviewsService(
      prisma as unknown as PrismaService,
      { create: vi.fn() } as unknown as NotificationsService,
      accessControl as unknown as AccessControlService,
    );

    // 1. Unresolved No-show blocks Offer readiness
    const before = await service.getApplicationInterviewReadiness(ORG, APP, REC_USER);
    expect(before.readyForOffer).toBe(false);
    expect(before.unresolvedNoShows).toHaveLength(1);

    // 2. Providing noShowResolution without decisionNotes fails 400
    await expect(
      service.updateInterview(ORG, 'iv-ns', { noShowResolution: 'Proceed' }, REC_USER),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 3. Reschedule resolution still blocks Offer until a new active interview completes
    await service.resolveNoShow(ORG, 'iv-ns', {
      resolution: 'Reschedule',
      decisionNotes: 'Candidate had an emergency; reschedule next week.',
    }, REC_USER);
    const afterRescheduleDecision = await service.getApplicationInterviewReadiness(ORG, APP, REC_USER);
    expect(afterRescheduleDecision.readyForOffer).toBe(false);
    expect(afterRescheduleDecision.unresolvedNoShows).toHaveLength(1);

    // 4. Explicit Proceed decision with notes unlocks readiness
    notes.length = 0;
    await service.resolveNoShow(ORG, 'iv-ns', {
      resolution: 'Proceed',
      decisionNotes: 'Hiring director reviewed portfolio and waived second live interview.',
    }, REC_USER);
    expect(auditCreates.at(-1)?.action).toBe('INTERVIEW_NOSHOW_DECISION');

    const afterProceed = await service.getApplicationInterviewReadiness(ORG, APP, REC_USER);
    expect(afterProceed.readyForOffer).toBe(true);
    expect(afterProceed.unresolvedNoShows).toHaveLength(0);

    // 5. Rescheduled active interview with submitted scorecard also resolves No-show without Proceed decision
    notes.length = 0;
    prisma.interview.findMany.mockResolvedValueOnce([
      interviewRow,
      {
        ...interviewRow,
        id: 'iv-rescheduled',
        status: 'Completed',
        scorecards: [{ interviewerId: 'u-1', status: 'Submitted' }],
      },
    ]);
    const afterNewActive = await service.getApplicationInterviewReadiness(ORG, APP, REC_USER);
    expect(afterNewActive.readyForOffer).toBe(true);
    expect(afterNewActive.unresolvedNoShows).toHaveLength(0);
  });

  it('exposes missingScorecards and direct scorecardRoute on interview views and scopes narrow interviewer view', async () => {
    const start = new Date('2026-12-18T09:00:00Z');
    const end = new Date('2026-12-18T10:00:00Z');
    const record = {
      id: 'iv-1',
      organizationId: ORG,
      interviewCode: 'INT-2026-009',
      applicationId: APP,
      title: 'Technical Panel',
      interviewType: 'Technical',
      stageContext: 'Interview',
      scheduledStart: start,
      scheduledEnd: end,
      timezone: 'UTC',
      locationUrl: null,
      legacyInterviewerName: null,
      roomName: 'Room 2',
      interviewerJobTitle: null,
      status: 'Scheduled',
      createdAt: start,
      updatedAt: start,
      attendees: [
        { id: 'a1', interviewId: 'iv-1', userId: 'u-1', role: 'Interviewer', jobTitle: null, response: 'Confirmed', user: { displayName: 'Dr. Ali' } },
        { id: 'a2', interviewId: 'iv-1', userId: 'u-2', role: 'Interviewer', jobTitle: null, response: 'Confirmed', user: { displayName: 'Nurse Mona' } },
      ],
      scorecards: [
        {
          id: 'sc-1',
          interviewId: 'iv-1',
          interviewerId: 'u-1',
          interviewer: { displayName: 'Dr. Ali' },
          overallRating: 3,
          recommendation: 'Neutral',
          strengths: null,
          concerns: null,
          notes: 'Draft only',
          status: 'Draft',
          revision: 1,
          previousRevisionId: null,
          revisedById: null,
          revisionReason: null,
          submittedAt: null,
          createdAt: start,
        },
      ],
      application: {
        applicationCode: 'APP-2026-001',
        candidate: { firstName: 'Noura', lastName: 'Adel', metadata: null },
        screeningLogs: [],
        vacancy: { vacancyCode: 'VAC-1', requiredSkills: [], position: { title: 'ICU Nurse', metadata: {} }, branch: { name: 'Jeddah' } },
      },
    };

    const prisma = {
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      interview: {
        findMany: vi.fn().mockResolvedValue([record]),
        findFirst: vi.fn().mockResolvedValue(record),
      },
    };
    const accessControl = {
      getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
    };
    const readinessStub = {
      computeBatchForApplications: vi.fn().mockResolvedValue(new Map([[APP, { applicationId: APP, stage: 'Interview' }]])),
      evaluateForApplication: vi.fn().mockResolvedValue({ applicationId: APP, stage: 'Interview' }),
      toLightweight: vi.fn().mockReturnValue({
        currentStage: 'Interview',
        behaviorCode: 'Interview',
        nextAction: { code: 'submit-scorecard', label: 'Submit scorecard', disabled: false, disabledReason: null, route: '/v2/interviews/iv-1/scorecard', drawer: 'scorecard', resolutionAction: null },
        blockingReasons: ['Waiting on scorecards'],
        responsibleRole: 'INTERVIEWER',
      }),
    };
    const service = new InterviewsService(
      prisma as unknown as PrismaService,
      {} as unknown as NotificationsService,
      accessControl as unknown as AccessControlService,
      undefined,
      undefined,
      readinessStub as never,
    );
    vi.spyOn(service as unknown as { isNarrowInterview: () => Promise<boolean> }, 'isNarrowInterview').mockResolvedValue(false);

    const list = await service.listInterviews(ORG, {}, REC_USER);
    expect(list[0]?.missingScorecardCount).toBe(2);
    expect(list[0]?.scorecardRoute).toBe('/v2/interviews/iv-1/scorecard');
    expect(list[0]?.readinessSummary).toMatchObject({ currentStage: 'Interview', behaviorCode: 'Interview' });
    expect(list[0]?.missingScorecards).toEqual([
      expect.objectContaining({ interviewerId: 'u-1', roundName: 'Technical', scorecardRoute: '/v2/interviews/iv-1/scorecard' }),
      expect.objectContaining({ interviewerId: 'u-2', roundName: 'Technical', scorecardRoute: '/v2/interviews/iv-1/scorecard' }),
    ]);

    const detail = await service.getInterview(ORG, 'iv-1', REC_USER);
    expect(detail.readinessSummary).toMatchObject({ currentStage: 'Interview', behaviorCode: 'Interview' });

    const narrowView = assignedInterviewView(list[0]!, 'u-2');
    expect(narrowView.missingScorecards).toHaveLength(1);
    expect(narrowView.missingScorecards?.[0]?.interviewerId).toBe('u-2');
    expect(narrowView.readinessSummary).toBeUndefined();

    const myRes = await service.listMyInterviews(ORG, 'u-1', 'upcoming', start);
    expect(myRes.data[0]).toMatchObject({
      id: 'iv-1',
      scorecardStatus: 'draft',
    });
    expect(Object.keys(myRes.data[0]!).sort()).toEqual([
      'candidateName', 'id', 'interviewType', 'locationUrl', 'myResponse', 'positionTitle', 'roomName',
      'scheduledEnd', 'scheduledStart', 'scorecardStatus', 'status', 'timezone', 'title',
    ]);
  });

  it('blocks scorecard reminders on No-show interviews, allows custom pipeline interview stage types, and keeps meeting link optional', async () => {
    const prisma = {
      interview: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'iv-ns',
          title: 'Panel',
          status: 'No-show',
          application: { id: APP, primaryRecruiterId: 'rec-1', vacancy: { assignments: [] } },
          attendees: [{ userId: 'u-1' }],
        }),
      },
    };
    const service = new InterviewsService(
      prisma as unknown as PrismaService,
      {} as unknown as NotificationsService,
      {} as unknown as AccessControlService,
    );

    await expect(service.sendScorecardReminder(ORG, 'iv-ns', REC_USER)).rejects.toBeInstanceOf(ConflictException);

    // Custom pipeline stage name accepted when MasterData interview-types is configured
    const catalogPrisma = {
      masterDataValue: { findMany: vi.fn().mockResolvedValue([{ name: 'Technical', code: 'TECHNICAL' }]) },
      pipelineStage: { findMany: vi.fn().mockResolvedValue([{ name: 'Clinical Case Panel', stageType: 'Custom', behaviorCode: 'Interview' }]) },
    };
    await expect(resolveActiveInterviewType(catalogPrisma, ORG, 'clinical case panel')).resolves.toBe('Clinical Case Panel');

    // Optional meeting link + HTTPS allowlist enforcement
    expect(validateInterviewRoom({ locationUrl: null, roomName: null })).toEqual({ locationUrl: null, roomName: null });
    expect(() => validateInterviewRoom({ locationUrl: 'http://teams.microsoft.com/meet/1' })).toThrow(BadRequestException);
    expect(validateInterviewRoom({ locationUrl: 'https://teams.microsoft.com/l/meetup-join/123' })).toEqual({
      locationUrl: 'https://teams.microsoft.com/l/meetup-join/123',
      roomName: null,
    });
  });
});
