import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import { ScreeningService } from '../screening.service';
import { CreateScreeningLogDto } from '../screening.dto';

const ORG = '10000000-0000-4000-8000-000000000001';
const APP = '20000000-0000-4000-8000-000000000001';
const USER = '30000000-0000-4000-8000-00000000000a';
const NOW = new Date('2026-12-20T10:00:00.000Z');

function makeScreeningHarness(overrides: {
  app?: Record<string, unknown>;
  outcomes?: Array<{ name: string; code: string | null; metadata?: unknown }>;
  existingLogs?: Array<Record<string, unknown>>;
  existingTasks?: Array<Record<string, unknown>>;
  failDraftUpdate?: boolean;
  failOnP2002Once?: boolean;
} = {}) {
  const createdLogs: Array<Record<string, unknown>> = [...(overrides.existingLogs ?? [])];
  const drafts = [
    {
      id: 'draft-1',
      organizationId: ORG,
      userId: USER,
      applicationId: APP,
      outcome: 'Passed',
      notes: 'Draft note',
      noticePeriodDays: 30,
      method: 'Phone',
      evidenceSource: 'Call',
      nextStep: 'Move to interview',
      moveToInterview: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];
  const appUpdates: Array<Record<string, unknown>> = [];
  const tasks: Array<Record<string, unknown>> = [...(overrides.existingTasks ?? [])];
  const appNotes: Array<Record<string, unknown>> = [];
  let p2002Triggered = false;

  const appRecord = {
    id: APP,
    organizationId: ORG,
    stage: 'Screening',
    primaryRecruiterId: USER,
    taskOwnerId: USER,
    infoRequestedAt: null,
    infoRequestNote: null,
    candidate: { firstName: 'Noura', lastName: 'Mansour' },
    vacancy: {
      vacancyCode: 'VAC-001',
      position: { title: 'ICU Nurse', metadata: {} },
      vacancyRequest: {
        budgetMin: 10000,
        budgetMax: 15000,
        budgetCurrency: 'AED',
        budgetPeriod: 'Monthly',
      },
    },
    ...(overrides.app ?? {}),
  };

  const txClient = {
    masterDataValue: {
      findMany: vi.fn().mockResolvedValue(
        overrides.outcomes ?? [
          { name: 'Passed', code: 'PASSED', metadata: { behaviorCode: 'PASSED' } },
          { name: 'Failed', code: 'FAILED', metadata: { behaviorCode: 'FAILED' } },
          { name: 'On Hold', code: 'HOLD', metadata: { behaviorCode: 'HOLD' } },
          { name: 'Information Requested', code: 'INFO_REQUESTED', metadata: { behaviorCode: 'INFO_REQUESTED' } },
        ],
      ),
    },
    application: {
      findFirst: vi.fn().mockResolvedValue(appRecord),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => {
        appUpdates.push(args.data);
        return { ...appRecord, ...args.data };
      }),
    },
    screeningLog: {
      findFirst: vi.fn(async (args: { where: Record<string, unknown> }) => {
        if (args.where.idempotencyKey) {
          if (overrides.failOnP2002Once && !p2002Triggered) {
            return null;
          }
          return createdLogs.find((l) => l.idempotencyKey === args.where.idempotencyKey) ?? null;
        }
        if (args.where.createdAt) {
          return createdLogs.find((l) => l.outcome === args.where.outcome && l.notes === args.where.notes) ?? null;
        }
        return null;
      }),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        if (overrides.failOnP2002Once && !p2002Triggered) {
          p2002Triggered = true;
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        const row = {
          id: `log-${createdLogs.length + 1}`,
          screener: { displayName: 'Mariam' },
          screenedAt: NOW,
          createdAt: NOW,
          ...args.data,
        };
        createdLogs.push(row);
        return row;
      }),
    },
    screeningDraft: {
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: { outcome: string } }) => {
        if (overrides.failDraftUpdate) {
          throw new Error('Simulated draft retirement failure');
        }
        let count = 0;
        for (const d of drafts) {
          if (d.organizationId === where.organizationId && d.userId === where.userId && d.applicationId === where.applicationId && d.outcome !== '__discarded__') {
            d.outcome = data.outcome;
            count += 1;
          }
        }
        return { count };
      }),
    },
    task: {
      findFirst: vi.fn(async () => tasks.find((t) => t.status === 'Open') ?? null),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        const t = { id: `task-${tasks.length + 1}`, ...args.data };
        tasks.push(t);
        return t;
      }),
      update: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        const idx = tasks.findIndex((t) => t.id === args.where.id);
        if (idx >= 0) tasks[idx] = { ...tasks[idx], ...args.data };
        return tasks[idx];
      }),
      updateMany: vi.fn(async (args: { data: Record<string, unknown> }) => {
        for (const t of tasks) Object.assign(t, args.data);
        return { count: tasks.length };
      }),
    },
    applicationNote: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        appNotes.push(args.data);
        return { id: `note-${appNotes.length}`, ...args.data };
      }),
    },
  };

  const prisma = {
    ...txClient,
    $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => {
      // Snapshot for simulated rollback
      const logsLen = createdLogs.length;
      const draftSnapshot = drafts.map((d) => ({ ...d }));
      const appUpdatesLen = appUpdates.length;
      try {
        return await fn(txClient);
      } catch (err) {
        createdLogs.length = logsLen;
        drafts.splice(0, drafts.length, ...draftSnapshot);
        appUpdates.length = appUpdatesLen;
        throw err;
      }
    }),
  };

  const accessControl = {
    assertApplicationAccess: vi.fn().mockResolvedValue(undefined),
    getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
  };

  const service = new ScreeningService(prisma as unknown as PrismaService, accessControl as unknown as AccessControlService);
  return { service, prisma, createdLogs, drafts, appUpdates, tasks, appNotes };
}

describe('R5 Screening Validation, Atomic Retirement, Info Requests & Idempotency', () => {
  it('resolves renamed active Master Data outcomes by code/behaviorCode and rejects deactivated outcomes', async () => {
    const { service } = makeScreeningHarness({
      outcomes: [
        { name: 'Shortlisted', code: 'PASSED', metadata: { behaviorCode: 'PASSED' } },
        { name: 'Awaiting Candidate Docs', code: 'INFO_REQUESTED', metadata: { behaviorCode: 'INFO_REQUESTED' } },
      ],
    });

    // Calling with canonical "Passed" resolves to renamed active label "Shortlisted"
    const log = await service.createScreeningLog(
      ORG,
      USER,
      {
        applicationId: APP,
        outcome: 'Passed',
        notes: 'Strong clinical background.',
        expectedSalary: 12000,
        salaryCurrency: 'AED',
        salaryPeriod: 'Monthly',
        advanceToInterview: true,
      },
      { viewSalary: true },
    );
    expect(log.outcome).toBe('Shortlisted');
    expect(log.salaryPeriod).toBe('Monthly');

    // Calling with deactivated "On Hold" fails cleanly
    await expect(
      service.createScreeningLog(ORG, USER, {
        applicationId: APP,
        outcome: 'On Hold',
        notes: 'Wait',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'SCREENING_OUTCOME_INVALID', field: 'outcome' },
    });
  });

  it('enforces outcome=Passed, notes, expectedSalary>0, salaryCurrency, and salaryPeriod when advanceToInterview=true with actionable 400 fields', async () => {
    const { service, createdLogs, drafts } = makeScreeningHarness();

    const err = await service
      .createScreeningLog(ORG, USER, {
        applicationId: APP,
        outcome: 'On Hold',
        notes: '   ',
        expectedSalary: 0,
        advanceToInterview: true,
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    const resp = (err as BadRequestException).getResponse() as { code: string; fields: Record<string, string[]> };
    expect(resp.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(resp.fields)).toEqual(
      expect.arrayContaining(['outcome', 'notes', 'expectedSalary', 'salaryCurrency', 'salaryPeriod']),
    );
    // Nothing written and draft preserved on 400
    expect(createdLogs).toHaveLength(0);
    expect(drafts[0]?.outcome).toBe('Passed');
  });

  it('validates configured salary range & currency policy when enforceSalaryRange is enabled', async () => {
    const { service } = makeScreeningHarness();

    // Currency mismatch
    await expect(
      service.createScreeningLog(ORG, USER, {
        applicationId: APP,
        outcome: 'Passed',
        notes: 'Good candidate',
        expectedSalary: 12000,
        salaryCurrency: 'USD',
        salaryPeriod: 'Monthly',
        advanceToInterview: true,
        enforceSalaryRange: true,
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'SCREENING_SALARY_OUT_OF_RANGE', field: 'salaryCurrency' },
    });

    // Annual salary 240,000 AED = 20,000/mo > 15,000/mo max
    await expect(
      service.createScreeningLog(ORG, USER, {
        applicationId: APP,
        outcome: 'Passed',
        notes: 'Good candidate',
        expectedSalary: 240000,
        salaryCurrency: 'AED',
        salaryPeriod: 'Annual',
        advanceToInterview: true,
        enforceSalaryRange: true,
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'SCREENING_SALARY_OUT_OF_RANGE', field: 'expectedSalary' },
    });

    // Annual 144,000 AED = 12,000/mo is within [10,000, 15,000]
    const valid = await service.createScreeningLog(
      ORG,
      USER,
      {
        applicationId: APP,
        outcome: 'Passed',
        notes: 'Within budget annualized.',
        expectedSalary: 144000,
        salaryCurrency: 'AED',
        salaryPeriod: 'Annual',
        advanceToInterview: true,
        enforceSalaryRange: true,
      },
      { viewSalary: true },
    );
    expect(valid.expectedSalary).toBe(144000);
    expect(valid.salaryPeriod).toBe('Annual');
  });

  it('records InformationRequested note, ApplicationFollowUp task, and retires draft atomically in $transaction', async () => {
    const { service, prisma, appUpdates, tasks, appNotes, drafts } = makeScreeningHarness({
      outcomes: [
        { name: 'Passed', code: 'PASSED', metadata: { behaviorCode: 'PASSED' } },
        { name: 'Awaiting Candidate Info', code: 'INFO_REQUESTED', metadata: { behaviorCode: 'INFO_REQUESTED' } },
      ],
    });

    await expect(
      service.createScreeningLog(ORG, USER, {
        applicationId: APP,
        outcome: 'Information Requested',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { fields: { infoRequestNote: expect.any(Array) } },
    });

    const log = await service.createScreeningLog(ORG, USER, {
      applicationId: APP,
      outcome: 'Information Requested',
      notes: 'Missing SCFHS registration number.',
      infoRequestNote: 'Provide valid SCFHS licence copy.',
      followUpDate: '2026-12-28',
    });

    expect(log.outcome).toBe('Awaiting Candidate Info');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(appUpdates[0]).toMatchObject({
      infoRequestNote: 'Provide valid SCFHS licence copy.',
      infoRequestedAt: expect.any(Date),
      followUpDate: new Date('2026-12-28T00:00:00Z'),
    });
    expect(tasks[0]).toMatchObject({
      type: 'ApplicationFollowUp',
      entityType: 'Application',
      entityId: APP,
      status: 'Open',
      description: 'Provide valid SCFHS licence copy.',
    });
    expect(appNotes[0]?.content).toContain('[Information Requested] Provide valid SCFHS licence copy.');
    expect(drafts[0]?.outcome).toBe('__discarded__');
  });

  it('rolls back screeningLog creation if draft retirement fails inside $transaction', async () => {
    const { service, createdLogs, drafts } = makeScreeningHarness({ failDraftUpdate: true });

    await expect(
      service.createScreeningLog(ORG, USER, {
        applicationId: APP,
        outcome: 'Passed',
        notes: 'Valid note',
      }),
    ).rejects.toThrow('Simulated draft retirement failure');

    expect(createdLogs).toHaveLength(0);
    expect(drafts[0]?.outcome).toBe('Passed');
  });

  it('deduplicates retries by idempotencyKey (pre-check and P2002) and short-window duplicate guard when omitted', async () => {
    const { service, prisma, createdLogs } = makeScreeningHarness();

    const first = await service.createScreeningLog(ORG, USER, {
      applicationId: APP,
      outcome: 'Passed',
      notes: 'Submitted once.',
      idempotencyKey: 'idem-key-1',
    });
    const replay = await service.createScreeningLog(ORG, USER, {
      applicationId: APP,
      outcome: 'Passed',
      notes: 'Submitted once.',
      idempotencyKey: 'idem-key-1',
    });

    expect(first.id).toBe(replay.id);
    expect(createdLogs).toHaveLength(1);
    expect(prisma.screeningLog.create).toHaveBeenCalledTimes(1);

    // P2002 race fallback
    const raceHarness = makeScreeningHarness({
      failOnP2002Once: true,
      existingLogs: [
        {
          id: 'log-existing-race',
          organizationId: ORG,
          applicationId: APP,
          screenerId: USER,
          screener: { displayName: 'Mariam' },
          outcome: 'Passed',
          notes: 'Concurrent retry',
          noticePeriodDays: null,
          expectedSalary: null,
          currentSalary: null,
          salaryCurrency: '',
          salaryPeriod: null,
          method: null,
          evidenceSource: null,
          nextStep: null,
          idempotencyKey: 'idem-race-1',
          screenedAt: NOW,
          createdAt: NOW,
        },
      ],
    });
    const raceResult = await raceHarness.service.createScreeningLog(ORG, USER, {
      applicationId: APP,
      outcome: 'Passed',
      notes: 'Concurrent retry',
      idempotencyKey: 'idem-race-1',
    });
    expect(raceResult.id).toBe('log-existing-race');

    // Short-window guard without idempotencyKey
    const noKeyFirst = await service.createScreeningLog(ORG, USER, {
      applicationId: APP,
      outcome: 'On Hold',
      notes: 'No key retry test',
    });
    const noKeyRetry = await service.createScreeningLog(ORG, USER, {
      applicationId: APP,
      outcome: 'On Hold',
      notes: 'No key retry test',
    });
    expect(noKeyRetry.id).toBe(noKeyFirst.id);
    expect(createdLogs).toHaveLength(2);
  });

  it('validates new CreateScreeningLogDto fields cleanly via ValidationPipe', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    const dto = await pipe.transform(
      {
        applicationId: APP,
        outcome: 'Passed',
        notes: 'Ready',
        expectedSalary: 12000,
        salaryCurrency: 'aed',
        salaryPeriod: 'Monthly',
        idempotencyKey: '  req-123  ',
        advanceToInterview: true,
      },
      { type: 'body', metatype: CreateScreeningLogDto },
    );
    expect(dto).toMatchObject({
      salaryCurrency: 'AED',
      salaryPeriod: 'Monthly',
      idempotencyKey: 'req-123',
      advanceToInterview: true,
    });

    await expect(
      pipe.transform(
        {
          applicationId: APP,
          outcome: 'Passed',
          salaryPeriod: 'Weekly',
        },
        { type: 'body', metatype: CreateScreeningLogDto },
      ),
    ).rejects.toThrow();
  });
});
