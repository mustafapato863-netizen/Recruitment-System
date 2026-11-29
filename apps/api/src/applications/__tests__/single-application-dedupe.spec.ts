import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import type { EmailOutboxService } from '../../email/email-outbox.service';
import type { EmailTemplatesService } from '../../email-templates/email-templates.service';
import { ApplicationsService } from '../applications.service';
import { CandidatesService } from '../../candidates/candidates.service';

const ORG_ID = 'org-1';

describe('Ticket 09 — single application per candidate per vacancy, concurrency, and identity conflicts', () => {
  it('returns 409 APPLICATION_EXISTS with existing applicationId and stage when candidate already applied (including closed)', async () => {
    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-1',
          organizationId: ORG_ID,
          vacancyCode: 'VAC-001',
          status: 'Open',
          primaryRecruiterId: 'rec-1',
          assignments: [{ id: 'assign-1' }],
        }),
      },
      candidate: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cand-1',
          organizationId: ORG_ID,
          firstName: 'Nour',
          lastName: 'Adel',
          source: 'CV import',
        }),
      },
      application: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'app-closed-1',
          applicationCode: 'APP-2026-010',
          stage: 'Rejected',
        }),
      },
    };
    const service = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as EmailOutboxService,
      {} as EmailTemplatesService,
      {} as AccessControlService,
    );

    await expect(
      service.createApplication(ORG_ID, { vacancyId: 'vac-1', candidateId: 'cand-1' }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'APPLICATION_EXISTS',
        details: { applicationId: 'app-closed-1', applicationCode: 'APP-2026-010', stage: 'Rejected' },
      },
    });
  });

  it('handles simultaneous createApplication race (Prisma P2002) cleanly as 409 APPLICATION_EXISTS', async () => {
    let findCalls = 0;
    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-1',
          organizationId: ORG_ID,
          vacancyCode: 'VAC-001',
          status: 'Open',
          primaryRecruiterId: 'rec-1',
          assignments: [{ id: 'assign-1' }],
        }),
      },
      candidate: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cand-1',
          organizationId: ORG_ID,
          firstName: 'Nour',
          lastName: 'Adel',
          source: 'CV import',
        }),
      },
      application: {
        findUnique: vi.fn().mockImplementation(async () => {
          findCalls += 1;
          return findCalls === 1
            ? null
            : { id: 'app-winner', applicationCode: 'APP-2026-011', stage: 'Applied' };
        }),
      },
      codeSequence: {
        upsert: vi.fn().mockResolvedValue({ lastIssued: 12 }),
      },
      $transaction: vi.fn().mockRejectedValue(Object.assign(new Error('Unique constraint'), { code: 'P2002' })),
    };
    const service = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as EmailOutboxService,
      {} as EmailTemplatesService,
      {} as AccessControlService,
    );

    await expect(
      service.createApplication(ORG_ID, { vacancyId: 'vac-1', candidateId: 'cand-1' }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'APPLICATION_EXISTS',
        details: { applicationId: 'app-winner', applicationCode: 'APP-2026-011', stage: 'Applied' },
      },
    });
  });

  it('rejects candidate creation with 409 IDENTITY_CONFLICT when email matches person A and phone matches person B', async () => {
    const prisma = {
      candidate: {
        findFirst: vi.fn().mockImplementation(async (args: { where: { OR?: unknown[]; phoneNormalized?: string } }) => {
          if (args.where.OR) return { id: 'cand-a', candidateCode: 'CND-001', email: 'a@example.com' };
          if (args.where.phoneNormalized) return { id: 'cand-b', candidateCode: 'CND-002', phone: '+966501112233' };
          return null;
        }),
      },
    };
    const service = new CandidatesService(prisma as unknown as PrismaService);

    await expect(
      service.createCandidate(ORG_ID, {
        firstName: 'Conflict',
        lastName: 'Case',
        email: 'a@example.com',
        phone: '+966501112233',
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'IDENTITY_CONFLICT',
        details: { emailCandidateId: 'cand-a', phoneCandidateId: 'cand-b' },
      },
    });
  });

  it('maps simultaneous candidate create P2002 race cleanly to 409 CANDIDATE_EXISTS', async () => {
    let lookedUp = 0;
    const prisma = {
      candidate: {
        findFirst: vi.fn().mockImplementation(async () => {
          lookedUp += 1;
          return lookedUp <= 1 ? null : { id: 'cand-raced', candidateCode: 'CND-099' };
        }),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockRejectedValue(Object.assign(new Error('Unique constraint'), { code: 'P2002' })),
      },
      codeSequence: {
        upsert: vi.fn().mockResolvedValue({ lastIssued: 99 }),
      },
    };
    const service = new CandidatesService(prisma as unknown as PrismaService);

    await expect(
      service.createCandidate(ORG_ID, {
        firstName: 'Race',
        lastName: 'Upload',
        email: 'race@example.com',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('requires referrerName when source is Referral on both Candidate and Application creation', async () => {
    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-1',
          organizationId: ORG_ID,
          vacancyCode: 'VAC-001',
          status: 'Open',
          primaryRecruiterId: 'rec-1',
          assignments: [{ id: 'a1' }],
        }),
      },
      candidate: {
        findFirst: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'cand-1',
            organizationId: ORG_ID,
            firstName: 'Nour',
            lastName: 'Adel',
            source: 'LinkedIn',
          }),
      },
      application: { findUnique: vi.fn().mockResolvedValue(null) },
      codeSequence: { upsert: vi.fn().mockResolvedValue({ lastIssued: 12 }) },
    };
    const candSvc = new CandidatesService(prisma as unknown as PrismaService);
    await expect(
      candSvc.createCandidate(ORG_ID, { firstName: 'Rana', lastName: 'Ali', email: 'rana-ref-test@example.com', source: 'Referral' }),
    ).rejects.toMatchObject({ status: 400, response: { code: 'REFERRER_REQUIRED' } });

    const appSvc = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as EmailOutboxService,
      {} as EmailTemplatesService,
      {} as AccessControlService,
    );
    await expect(
      appSvc.createApplication(ORG_ID, { vacancyId: 'vac-1', candidateId: 'cand-1', source: 'Referral' }),
    ).rejects.toMatchObject({ status: 400, response: { code: 'REFERRER_REQUIRED' } });
  });

  it('records requestInformation without prematurely advancing stage out of Applied', async () => {
    const appUpdate = vi.fn().mockResolvedValue({
      id: 'app-1',
      organizationId: ORG_ID,
      vacancyId: 'vac-1',
      candidateId: 'cand-1',
      applicationCode: 'APP-001',
      stage: 'Applied',
      status: 'Active',
      source: 'LinkedIn',
      referrerName: null,
      infoRequestedAt: new Date(),
      infoRequestNote: 'Need SCFHS license',
      appliedAt: new Date(),
      updatedAt: new Date(),
      createdAt: new Date(),
      version: 1,
      candidate: { id: 'cand-1', firstName: 'Nour', lastName: 'Adel', candidateCode: 'CND-1', currentTitle: null, location: null, source: 'LinkedIn', createdAt: new Date(), updatedAt: new Date() },
      vacancy: { id: 'vac-1', vacancyCode: 'VAC-1', department: 'ICU', position: { id: 'p1', title: 'ICU Nurse' }, branch: null },
      primaryRecruiter: null,
      taskOwner: null,
    });
    const noteCreate = vi.fn().mockResolvedValue({ id: 'note-1' });
    const prisma = {
      application: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'app-1',
          organizationId: ORG_ID,
          vacancyId: 'vac-1',
          candidateId: 'cand-1',
          applicationCode: 'APP-001',
          primaryRecruiterId: 'rec-1',
          stage: 'Applied',
          status: 'Active',
          appliedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          version: 1,
          vacancy: { id: 'vac-1', vacancyCode: 'VAC-1', department: 'ICU', position: { id: 'p1', title: 'ICU Nurse' }, branch: null, primaryRecruiterId: 'rec-1', assignments: [] },
          candidate: { id: 'cand-1', firstName: 'Nour', lastName: 'Adel', candidateCode: 'CND-1', currentTitle: null, location: null, source: 'LinkedIn', createdAt: new Date(), updatedAt: new Date() },
          primaryRecruiter: null,
          taskOwner: null,
        }),
      },
      $transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ application: { update: appUpdate }, applicationNote: { create: noteCreate } }),
      ),
    };
    const appSvc = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as EmailOutboxService,
      {} as EmailTemplatesService,
      { hasPermission: vi.fn().mockResolvedValue(true) } as unknown as AccessControlService,
    );
    const out = await appSvc.requestInformation(ORG_ID, 'app-1', 'rec-1', { note: 'Need SCFHS license', followUpDate: '2099-05-01' });
    expect(out.stage).toBe('Applied');
    expect(appUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ infoRequestNote: 'Need SCFHS license' }),
      }),
    );
    expect(noteCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ content: '[Information Requested] Need SCFHS license' }),
      }),
    );
  });
});
