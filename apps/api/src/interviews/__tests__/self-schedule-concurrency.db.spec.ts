import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../database/prisma.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import { SelfScheduleService } from '../self-schedule.service';
import { InterviewsService } from '../interviews.service';
import type { EmailService } from '../../email/email.service';
import type { ApplicationsService } from '../../applications/applications.service';
import type { DocumentsService } from '../../documents/documents.service';

const dbUrl = process.env.H02_TEST_DATABASE_URL;

/**
 * Picks a future UTC weekday slot (Sun-Thu, 09:00 UTC) so scheduling rules accept it.
 */
function nextWeekdaySlot(offsetDays: number): string {
  const date = new Date();
  date.setUTCHours(9, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  while (date.getUTCDay() === 5 || date.getUTCDay() === 6) {
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return date.toISOString();
}

describe.skipIf(!dbUrl)('SelfScheduleService concurrency invariants (PostgreSQL)', () => {
  let prisma: PrismaService;
  let service: SelfScheduleService;
  let interviewsService: InterviewsService;
  const tag = randomUUID().slice(0, 8);
  const orgId = randomUUID();
  const branchId = randomUUID();
  const positionId = randomUUID();
  const vacancyRequestId = randomUUID();
  const interviewerId = randomUUID();
  const vacancyId = randomUUID();
  const candidateAId = randomUUID();
  const candidateBId = randomUUID();
  const appAId = randomUUID();
  const appBId = randomUUID();

  beforeAll(async () => {
    prisma = new PrismaService({ datasources: { db: { url: dbUrl } } });
    await prisma.$connect();

    await prisma.organization.create({
      data: { id: orgId, code: `H02-${tag}`, name: `H02 Test Org ${tag}` },
    });
    await prisma.branch.create({
      data: { id: branchId, organizationId: orgId, code: `BR-${tag}`, name: `Branch ${tag}` },
    });
    await prisma.position.create({
      data: { id: positionId, organizationId: orgId, code: `POS-${tag}`, title: `Role ${tag}` },
    });
    await prisma.user.create({
      data: {
        id: interviewerId,
        organizationId: orgId,
        email: `interviewer-${tag}@h02.test`,
        emailNormalized: `interviewer-${tag}@h02.test`,
        displayName: `Interviewer ${tag}`,
        passwordHash: 'not-a-real-hash',
        status: 'Active',
        emailNotifications: false,
      },
    });
    await prisma.vacancyRequest.create({
      data: {
        id: vacancyRequestId,
        organizationId: orgId,
        branchId,
        positionId,
        requesterId: interviewerId,
        requestCode: `REQ-H02-${tag}`,
        status: 'Approved',
        requestedHeadcount: 2,
      },
    });
    await prisma.vacancy.create({
      data: {
        id: vacancyId,
        organizationId: orgId,
        vacancyCode: `VAC-H02-${tag}`,
        branchId,
        positionId,
        vacancyRequestId,
        status: 'Open',
        approvedHeadcount: 2,
      },
    });
    await prisma.candidate.createMany({
      data: [
        {
          id: candidateAId,
          organizationId: orgId,
          candidateCode: `CAND-A-${tag}`,
          firstName: 'Test',
          lastName: 'Alpha',
          email: `alpha-${tag}@h02.test`,
        },
        {
          id: candidateBId,
          organizationId: orgId,
          candidateCode: `CAND-B-${tag}`,
          firstName: 'Test',
          lastName: 'Beta',
          email: `beta-${tag}@h02.test`,
        },
      ],
    });
    await prisma.application.createMany({
      data: [
        {
          id: appAId,
          organizationId: orgId,
          applicationCode: `APP-A-${tag}`,
          candidateId: candidateAId,
          vacancyId,
          stage: 'Interview',
        },
        {
          id: appBId,
          organizationId: orgId,
          applicationCode: `APP-B-${tag}`,
          candidateId: candidateBId,
          vacancyId,
          stage: 'Interview',
        },
      ],
    });

    const notifications = {
      create: vi.fn().mockResolvedValue({ id: 'notif-h02' }),
    } as unknown as NotificationsService;
    const accessControl = {
      assertApplicationAccess: vi.fn().mockResolvedValue(undefined),
      getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: orgId }),
    } as unknown as AccessControlService;

    service = new SelfScheduleService(prisma, notifications, accessControl);
    interviewsService = new InterviewsService(
      prisma,
      notifications,
      accessControl,
      { recalculateApplicationStatus: vi.fn() } as unknown as ApplicationsService,
      {} as unknown as DocumentsService,
      {} as unknown as EmailService,
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('prevents duplicate interviews on concurrent same-application bookings (READ COMMITTED race)', async () => {
    const previousMail = process.env.MAIL_DELIVERY_ENABLED;
    process.env.MAIL_DELIVERY_ENABLED = 'false';
    try {
      const token = service.signPayload({
        applicationId: appAId,
        organizationId: orgId,
        title: `Race App ${tag}`,
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: [],
        expiresAt: Date.now() + 3_600_000,
        nonce: `app-${tag}`,
      });
      const slot = nextWeekdaySlot(3);
      const results = await Promise.allSettled([
        service.bookSelfSchedule(token, { selectedSlot: slot, timezone: 'Asia/Riyadh' }),
        service.bookSelfSchedule(token, { selectedSlot: slot, timezone: 'Asia/Riyadh' }),
        service.bookSelfSchedule(token, { selectedSlot: slot, timezone: 'Asia/Riyadh' }),
        service.bookSelfSchedule(token, { selectedSlot: slot, timezone: 'Asia/Riyadh' }),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      const count = await prisma.interview.count({
        where: { applicationId: appAId, title: `Race App ${tag}` },
      });
      expect(count).toBe(1);
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(3);
      for (const rej of rejected) {
        expect(rej.reason).toBeInstanceOf(ConflictException);
      }
    } finally {
      if (previousMail === undefined) delete process.env.MAIL_DELIVERY_ENABLED;
      else process.env.MAIL_DELIVERY_ENABLED = previousMail;
    }
  });

  it('prevents double-booking the same interviewer slot across different applications', async () => {
    const previousMail = process.env.MAIL_DELIVERY_ENABLED;
    process.env.MAIL_DELIVERY_ENABLED = 'false';
    try {
      const slot = nextWeekdaySlot(5);
      const tokenA = service.signPayload({
        applicationId: appAId,
        organizationId: orgId,
        title: `Race Slot A ${tag}`,
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: [interviewerId],
        expiresAt: Date.now() + 3_600_000,
        nonce: `slot-a-${tag}`,
      });
      const tokenB = service.signPayload({
        applicationId: appBId,
        organizationId: orgId,
        title: `Race Slot B ${tag}`,
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: [interviewerId],
        expiresAt: Date.now() + 3_600_000,
        nonce: `slot-b-${tag}`,
      });
      const results = await Promise.allSettled([
        service.bookSelfSchedule(tokenA, { selectedSlot: slot, timezone: 'Asia/Riyadh' }),
        service.bookSelfSchedule(tokenB, { selectedSlot: slot, timezone: 'Asia/Riyadh' }),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      const slotCount = await prisma.interview.count({
        where: {
          organizationId: orgId,
          scheduledStart: new Date(slot),
          attendees: { some: { userId: interviewerId } },
        },
      });
      expect(slotCount).toBe(1);
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(ConflictException);
    } finally {
      if (previousMail === undefined) delete process.env.MAIL_DELIVERY_ENABLED;
      else process.env.MAIL_DELIVERY_ENABLED = previousMail;
    }
  });

  it('prevents cross-path double-booking between manual createInterview and self-schedule', async () => {
    const previousMail = process.env.MAIL_DELIVERY_ENABLED;
    process.env.MAIL_DELIVERY_ENABLED = 'false';
    try {
      const slot = nextWeekdaySlot(8);
      const end = new Date(new Date(slot).getTime() + 45 * 60_000).toISOString();
      const token = service.signPayload({
        applicationId: appBId,
        organizationId: orgId,
        title: `Cross Path Self ${tag}`,
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: [interviewerId],
        expiresAt: Date.now() + 3_600_000,
        nonce: `cross-${tag}`,
      });
      const results = await Promise.allSettled([
        interviewsService.createInterview(orgId, {
          applicationId: appAId,
          title: `Cross Path Manual ${tag}`,
          interviewType: 'Technical',
          scheduledStart: slot,
          scheduledEnd: end,
          timezone: 'Asia/Riyadh',
          attendeeUserIds: [interviewerId],
        }),
        service.bookSelfSchedule(token, { selectedSlot: slot, timezone: 'Asia/Riyadh' }),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      const slotCount = await prisma.interview.count({
        where: {
          organizationId: orgId,
          scheduledStart: new Date(slot),
          attendees: { some: { userId: interviewerId } },
        },
      });
      expect(slotCount).toBe(1);
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(ConflictException);
    } finally {
      if (previousMail === undefined) delete process.env.MAIL_DELIVERY_ENABLED;
      else process.env.MAIL_DELIVERY_ENABLED = previousMail;
    }
  });

  it('prevents a concurrent reschedule from resurrecting a cancelled interview', async () => {
    const start = nextWeekdaySlot(10);
    const end = new Date(new Date(start).getTime() + 45 * 60_000).toISOString();
    const rescheduledStart = nextWeekdaySlot(11);
    const rescheduledEnd = new Date(new Date(rescheduledStart).getTime() + 45 * 60_000).toISOString();

    const created = await interviewsService.createInterview(orgId, {
      applicationId: appAId,
      title: `Cancel Race ${tag}`,
      interviewType: 'Technical',
      scheduledStart: start,
      scheduledEnd: end,
      timezone: 'Asia/Riyadh',
      attendeeUserIds: [interviewerId],
    });

    const results = await Promise.allSettled([
      interviewsService.updateInterview(orgId, created.id, { status: 'Cancelled' }),
      interviewsService.updateInterview(orgId, created.id, {
        scheduledStart: rescheduledStart,
        scheduledEnd: rescheduledEnd,
      }),
    ]);

    const finalRow = await prisma.interview.findUniqueOrThrow({ where: { id: created.id } });
    // Either cancel won (status stays Cancelled, reschedule rejected with 409)
    // or reschedule won first and cancel then transitioned it to Cancelled.
    // Under NO interleaving may the interview be resurrected to Rescheduled after Cancelled.
    expect(finalRow.status).toBe('Cancelled');
    expect(results[0]?.status).toBe('fulfilled');
    if (results[1]?.status === 'rejected') {
      expect(results[1].reason).toBeInstanceOf(ConflictException);
    }
  });
});
