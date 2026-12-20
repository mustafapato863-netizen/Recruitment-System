import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import { ApplicationsService } from '../applications.service';
import { assertReopenEvidence } from '../application-gates';

const ORG = '10000000-0000-4000-8000-000000000001';
const USER_ID = 'rec-1';
const RECRUITER: AuthUser = { userId: USER_ID, organizationId: ORG, tokenVersion: 1, roleCodes: ['RECRUITER'] };

describe('R9 Reopen Evidence Bypass Regression', () => {
  it('assertReopenEvidence must NOT treat a Failed screening log (e.g. auto-created on Applied->Rejected) as fresh reopen evidence', async () => {
    const rejectedAt = new Date('2026-12-20T11:04:03.894Z');
    const autoFailedScreeningAt = new Date('2026-12-20T11:04:03.896Z');

    const prisma = {
      applicationStatusHistory: {
        findFirst: vi.fn().mockResolvedValue({ createdAt: rejectedAt }),
      },
      candidateDocument: {
        findFirst: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(0),
      },
      offer: { findFirst: vi.fn().mockResolvedValue(null) },
      hiringCase: { findUnique: vi.fn().mockResolvedValue(null) },
      screeningLog: {
        findFirst: vi.fn().mockImplementation(async (args: { where?: Record<string, unknown> }) => {
          // Simulate real DB contents: only a Failed CV-review log created 2ms after rejection history
          const outcomeFilter = args?.where?.outcome as { not?: string; in?: string[]; notIn?: string[] } | string | undefined;
          const isOnlyNotDiscarded =
            typeof outcomeFilter === 'object' &&
            outcomeFilter !== null &&
            outcomeFilter.not === '__discarded__' &&
            !('in' in outcomeFilter) &&
            !('notIn' in outcomeFilter);
          if (isOnlyNotDiscarded && autoFailedScreeningAt > rejectedAt) {
            return { id: 'slog-failed-reject', outcome: 'Failed', createdAt: autoFailedScreeningAt };
          }
          return null;
        }),
      },
      interview: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };

    await expect(
      assertReopenEvidence(prisma as never, ORG, { id: 'app-1', candidateId: 'cand-1' }),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'REOPEN_EVIDENCE_REQUIRED' }),
    });
  });

  it('rejects Rejected -> Interview reopen without fresh evidence (409 REOPEN_EVIDENCE_REQUIRED) even after auto-created Failed rejection screening log', async () => {
    const rejectedAt = new Date('2026-12-20T11:04:03.894Z');
    const autoFailedScreeningAt = new Date('2026-12-20T11:04:03.896Z');

    const appRecord = {
      id: 'app-1',
      organizationId: ORG,
      applicationCode: 'APP-2026-901',
      vacancyId: 'vac-1',
      candidateId: 'cand-1',
      stage: 'Rejected',
      version: 2,
      source: 'Direct',
      referrerName: null,
      primaryRecruiterId: USER_ID,
      taskOwnerId: USER_ID,
      appliedAt: new Date('2026-12-20T11:04:03.000Z'),
      createdAt: new Date('2026-12-20T11:04:03.000Z'),
      updatedAt: rejectedAt,
      rejectionReason: 'Not a fit',
      candidate: { id: 'cand-1', organizationId: ORG, candidateCode: 'CND-1', firstName: 'Omar', lastName: 'Reopen', status: 'Active', anonymizedAt: null, createdAt: new Date(), updatedAt: new Date() },
      vacancy: { vacancyCode: 'VAC-1', position: { title: 'Nurse' }, branch: { name: 'Riyadh' } },
      primaryRecruiter: { displayName: 'Recruiter' },
      taskOwner: { displayName: 'Recruiter' },
    };

    const prisma = {
      application: {
        findFirst: vi.fn().mockResolvedValue(appRecord),
        findUnique: vi.fn().mockResolvedValue(appRecord),
      },
      candidate: {
        findUnique: vi.fn().mockResolvedValue({ status: 'Active', anonymizedAt: null }),
      },
      vacancyAssignment: {
        findMany: vi.fn().mockResolvedValue([{ userId: USER_ID }]),
      },
      pipelineTemplate: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'tpl-1',
          stages: [
            { id: 's1', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 1, status: 'Active', isHiredStage: false },
            { id: 's2', name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 2, status: 'Active', isHiredStage: false },
            { id: 's3', name: 'Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 3, status: 'Active', isHiredStage: false },
            { id: 's4', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 4, status: 'Active', isHiredStage: false },
            { id: 's5', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 5, status: 'Active', isHiredStage: false },
            { id: 's6', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 6, status: 'Active', isHiredStage: true },
          ],
        }),
      },
      applicationStatusHistory: {
        findFirst: vi.fn().mockResolvedValue({ createdAt: rejectedAt }),
        create: vi.fn().mockResolvedValue({}),
      },
      candidateDocument: {
        findFirst: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(0),
      },
      offer: { findFirst: vi.fn().mockResolvedValue(null) },
      hiringCase: { findUnique: vi.fn().mockResolvedValue(null) },
      screeningLog: {
        findFirst: vi.fn().mockImplementation(async (args: { where?: Record<string, unknown> }) => {
          const outcomeFilter = args?.where?.outcome as { not?: string; in?: string[]; notIn?: string[] } | string | undefined;
          const isOnlyNotDiscarded =
            typeof outcomeFilter === 'object' &&
            outcomeFilter !== null &&
            outcomeFilter.not === '__discarded__' &&
            !('in' in outcomeFilter) &&
            !('notIn' in outcomeFilter);
          if (isOnlyNotDiscarded && autoFailedScreeningAt > rejectedAt) {
            return { id: 'slog-failed-reject', outcome: 'Failed', createdAt: autoFailedScreeningAt };
          }
          return null;
        }),
      },
      interview: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      offerVersion: { count: vi.fn().mockResolvedValue(0) },
      task: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      applicationNote: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          application: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            findUnique: vi.fn().mockResolvedValue({ ...appRecord, stage: 'Interview', version: 3 }),
          },
          applicationStatusHistory: { create: vi.fn().mockResolvedValue({}) },
        }),
      ),
    };

    const svc = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as never,
      {} as never,
      {
        getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
        getApplicationReadVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
        getUserEffectiveScope: vi.fn().mockResolvedValue({ canViewPii: true }),
      } as unknown as AccessControlService,
    );

    await expect(
      svc.updateStage(
        ORG,
        'app-1',
        USER_ID,
        { stage: 'Interview', expectedStage: 'Rejected', expectedVersion: 2, reason: 'Skip straight to Interview' },
        RECRUITER,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'REOPEN_EVIDENCE_REQUIRED' }),
    });
  });
});
