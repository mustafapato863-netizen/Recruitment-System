import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { SelfScheduleService, type SelfScheduleTokenPayload } from '../self-schedule.service';
import type { PrismaService } from '../../database/prisma.service';
import { ForbiddenException } from '@nestjs/common';
import type { AccessControlService } from '../../access-control/access-control.service';
import type { AuthUser } from '@recruitflow/contracts';
import type { NotificationsService } from '../../notifications/notifications.service';

type MockFn = ReturnType<typeof vi.fn>;

interface MockPrisma {
  application: { findUnique: MockFn; findFirst: MockFn };
  user: { findMany: MockFn };
  interview: { findFirst: MockFn; findMany: MockFn; create: MockFn };
  interviewAttendee: { createMany: MockFn };
  applicationNote: { create: MockFn };
  emailOutbox: { create: MockFn };
  codeSequence: { upsert: MockFn };
  $executeRaw: MockFn;
  $transaction: MockFn;
}

interface MockNotifications {
  create: MockFn;
}

interface MockAccessControl {
  assertApplicationAccess: MockFn;
}

describe('SelfScheduleService', () => {
  let service: SelfScheduleService;
  let mockPrisma: MockPrisma;
  let mockNotifications: MockNotifications;
  let mockAccessControl: MockAccessControl;

  beforeEach(() => {
    mockPrisma = {
      application: {
        findUnique: vi.fn(),
        findFirst: vi.fn().mockResolvedValue({
          id: 'app-uuid-1',
          stage: 'Interview',
          vacancy: { status: 'Open', vacancyRequest: { status: 'Converted to Vacancy' } },
        }),
      },
      user: { findMany: vi.fn() },
      interview: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
      interviewAttendee: { createMany: vi.fn() },
      applicationNote: { create: vi.fn() },
      emailOutbox: { create: vi.fn() },
      codeSequence: { upsert: vi.fn().mockResolvedValue({ lastIssued: 5 }) },
      $executeRaw: vi.fn().mockResolvedValue(1),
      $transaction: vi.fn((cb: (tx: MockPrisma) => unknown) => cb(mockPrisma)),
    };

    mockNotifications = {
      create: vi.fn().mockResolvedValue({ id: 'notif-1' }),
    };

    mockAccessControl = {
      assertApplicationAccess: vi.fn().mockResolvedValue(undefined),
    };

    service = new SelfScheduleService(
      mockPrisma as unknown as PrismaService,
      mockNotifications as unknown as NotificationsService,
      mockAccessControl as unknown as AccessControlService,
    );
  });

  describe('HMAC Token signing & verification', () => {
    it('signs and verifies a valid self-schedule payload', () => {
      const payload: SelfScheduleTokenPayload = {
        applicationId: 'app-uuid-1',
        organizationId: 'org-uuid-1',
        title: 'Technical Assessment',
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: ['user-1'],
        expiresAt: Date.now() + 3600 * 1000,
        nonce: 'abc123nonce',
      };

      const token = service.signPayload(payload);
      expect(token).toBeTruthy();
      expect(token.split('.')).toHaveLength(2);

      const verified = service.verifyToken(token);
      expect(verified.applicationId).toBe('app-uuid-1');
      expect(verified.title).toBe('Technical Assessment');
      expect(verified.durationMinutes).toBe(45);
    });

    it('rejects a token with tampered payload', () => {
      const payload: SelfScheduleTokenPayload = {
        applicationId: 'app-uuid-1',
        organizationId: 'org-uuid-1',
        title: 'Technical Assessment',
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: ['user-1'],
        expiresAt: Date.now() + 3600 * 1000,
        nonce: 'abc123nonce',
      };

      const token = service.signPayload(payload);
      const parts = token.split('.');
      // Tamper data part
      const tampered = `tampered${parts[0]}.${parts[1]}`;

      expect(() => service.verifyToken(tampered)).toThrow(BadRequestException);
    });

    it('rejects an expired self-schedule token', () => {
      const payload: SelfScheduleTokenPayload = {
        applicationId: 'app-uuid-1',
        organizationId: 'org-uuid-1',
        title: 'Technical Assessment',
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: ['user-1'],
        expiresAt: Date.now() - 5000, // Expired 5 seconds ago
        nonce: 'abc123nonce',
      };

      const token = service.signPayload(payload);
      expect(() => service.verifyToken(token)).toThrow(/expired/i);
    });
  });

  function futureToken() {
    return service.signPayload({
      applicationId: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      title: 'Technical Assessment',
      interviewType: 'Technical',
      durationMinutes: 45,
      attendeeUserIds: ['user-1'],
      expiresAt: Date.now() + 3600_000,
      nonce: 'live-nonce',
    });
  }

  it('does not offer slots when the job is on hold', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight', email: 'person@example.com' },
      vacancy: { status: 'On Hold', position: { title: 'Sample' } },
    });
    await expect(service.getInvitationView(futureToken())).rejects.toThrow(/on hold/i);
    expect(mockPrisma.interview.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.interview.create).not.toHaveBeenCalled();
  });

  it('does not book a slot when the job is closed', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight', email: 'person@example.com' },
      vacancy: { status: 'Closed', position: { title: 'Sample' } },
    });
    await expect(service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    })).rejects.toThrow(/closed/i);
    expect(mockPrisma.interview.create).not.toHaveBeenCalled();
  });

  it('rejects an occupied interviewer slot', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight', email: 'person@example.com' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    mockPrisma.interview.findMany.mockResolvedValue([{ id: 'busy' }]);
    await expect(service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    })).rejects.toThrow(/occupied/i);
    expect(mockPrisma.interview.create).not.toHaveBeenCalled();
  });

  it('records a booking receipt on the local test mailbox only', async () => {
    const previous = process.env.MAIL_DELIVERY_ENABLED;
    process.env.MAIL_DELIVERY_ENABLED = 'true';
    mockPrisma.application.findUnique.mockResolvedValue({
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight', email: 'person@example.com' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    mockPrisma.application.findFirst = vi.fn().mockResolvedValue({
      id: 'app-uuid-1',
      stage: 'Interview',
      vacancy: { status: 'Open', vacancyRequest: { status: 'Converted to Vacancy' } },
    });
    mockPrisma.interview.findMany.mockResolvedValue([]);
    mockPrisma.interview.findFirst.mockResolvedValue(null);
    mockPrisma.interview.create.mockResolvedValue({
      id: 'int-1',
      interviewCode: 'INT-2026-008',
      title: 'Technical Assessment',
      scheduledStart: new Date('2026-11-02T06:00:00.000Z'),
      scheduledEnd: new Date('2026-11-02T06:45:00.000Z'),
      timezone: 'Asia/Riyadh',
      locationUrl: null,
    });
    try {
      await service.bookSelfSchedule(service.signPayload({
        applicationId: 'app-uuid-1',
        organizationId: 'org-uuid-1',
        title: 'Technical Assessment',
        interviewType: 'Technical',
        durationMinutes: 45,
        attendeeUserIds: [],
        expiresAt: Date.now() + 3600_000,
        nonce: 'mail-nonce',
      }), {
        selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
        timezone: 'Asia/Riyadh',
      });
      expect(mockPrisma.emailOutbox.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ toEmail: 'local-test@recruitflow.local' }),
      }));
      expect(JSON.stringify(mockPrisma.emailOutbox.create.mock.calls)).not.toContain('person@example.com');
    } finally {
      if (previous === undefined) delete process.env.MAIL_DELIVERY_ENABLED;
      else process.env.MAIL_DELIVERY_ENABLED = previous;
    }
  });

  it('does not issue a self-schedule link when the job is on hold', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      id: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight' },
      vacancy: { status: 'On Hold', position: { title: 'Sample' } },
    });
    await expect(service.createInvitationLink('org-uuid-1', {
      applicationId: 'app-uuid-1',
      title: 'Technical Assessment',
      interviewType: 'Technical',
      attendeeUserIds: [],
    })).rejects.toThrow(/on hold/i);
    expect(mockPrisma.applicationNote.create).not.toHaveBeenCalled();
  });

  it('rejects a second booking for the same invitation', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      id: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight', email: 'person@example.com' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    mockPrisma.interview.findMany.mockResolvedValue([]);
    mockPrisma.interview.findFirst.mockResolvedValue({ id: 'already-booked', status: 'Scheduled' });
    await expect(service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    })).rejects.toThrow('An interview for this invitation has already been booked.');
    expect(mockPrisma.interview.findFirst).toHaveBeenCalledWith({
      where: {
        applicationId: 'app-uuid-1',
        title: 'Technical Assessment',
        status: { in: ['Scheduled', 'Rescheduled', 'Completed'] },
      },
    });
    expect(mockPrisma.interview.create).not.toHaveBeenCalled();
  });

  it('denies issuing a self-schedule link when the caller lacks access to the application', async () => {
    const actor: AuthUser = { userId: 'recruiter-other', organizationId: 'org-uuid-1', tokenVersion: 1, roleCodes: ['RECRUITER'] };
    mockAccessControl.assertApplicationAccess.mockRejectedValueOnce(new ForbiddenException('Access denied'));
    await expect(service.createInvitationLink('org-uuid-1', {
      applicationId: 'app-uuid-1',
      title: 'Technical Assessment',
      interviewType: 'Technical',
      attendeeUserIds: [],
    }, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(mockPrisma.application.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.applicationNote.create).not.toHaveBeenCalled();
  });

  it('attributes the generated self-schedule note to the issuing user', async () => {
    const actor: AuthUser = { userId: 'recruiter-owner', organizationId: 'org-uuid-1', tokenVersion: 1, roleCodes: ['RECRUITER'] };
    mockPrisma.application.findUnique.mockResolvedValue({
      id: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    await service.createInvitationLink('org-uuid-1', {
      applicationId: 'app-uuid-1',
      title: 'Technical Assessment',
      interviewType: 'Technical',
      attendeeUserIds: [],
    }, actor);
    expect(mockAccessControl.assertApplicationAccess).toHaveBeenCalledWith(actor, 'app-uuid-1');
    expect(mockPrisma.applicationNote.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ authorId: 'recruiter-owner' }),
    }));
  });

  it('treats a Rescheduled interview as already booked on the invitation view', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      id: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    mockPrisma.interview.findFirst.mockResolvedValue({
      id: 'int-resched',
      status: 'Rescheduled',
      scheduledStart: new Date('2026-12-30T09:00:00.000Z'),
    });
    await expect(service.getInvitationView(futureToken())).rejects.toThrow(/already been scheduled/i);
    expect(mockPrisma.interview.findFirst).toHaveBeenCalledWith({
      where: {
        applicationId: 'app-uuid-1',
        title: 'Technical Assessment',
        status: { in: ['Scheduled', 'Rescheduled', 'Completed'] },
      },
    });
  });

  it('checks conflicts and duplicate bookings inside the transaction', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      id: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    const txOrder: string[] = [];
    mockPrisma.interview.findMany.mockImplementation(async () => {
      txOrder.push('findMany');
      return [];
    });
    mockPrisma.interview.findFirst.mockImplementation(async () => {
      txOrder.push('findFirst');
      return null;
    });
    mockPrisma.interview.create.mockImplementation(async () => {
      txOrder.push('create');
      return {
        id: 'int-tx',
        interviewCode: 'INT-2026-009',
        title: 'Technical Assessment',
        scheduledStart: new Date('2026-12-30T09:00:00.000Z'),
        scheduledEnd: new Date('2026-12-30T09:45:00.000Z'),
        timezone: 'Asia/Riyadh',
        locationUrl: null,
      };
    });
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: MockPrisma) => unknown) => {
      txOrder.push('tx:start');
      const result = await cb(mockPrisma);
      txOrder.push('tx:end');
      return result;
    });
    mockPrisma.$executeRaw.mockImplementation(async () => {
      txOrder.push('lock');
      return 1;
    });
    await service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    });
    expect(txOrder).toEqual(['tx:start', 'lock', 'lock', 'findMany', 'findFirst', 'create', 'tx:end']);
  });

  it('rejects booking when the locked transactional re-read sees a cancelled requisition or closed file', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      id: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight', email: 'person@example.com' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    mockPrisma.application.findFirst.mockResolvedValueOnce({
      id: 'app-uuid-1',
      stage: 'Interview',
      vacancy: { status: 'Open', vacancyRequest: { status: 'Cancelled' } },
    });
    await expect(service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    })).rejects.toMatchObject({ status: 409, response: { code: 'REQUISITION_CANCELLED' } });
    expect(mockPrisma.interview.create).not.toHaveBeenCalled();

    mockPrisma.application.findFirst.mockResolvedValueOnce({
      id: 'app-uuid-1',
      stage: 'Rejected',
      vacancy: { status: 'Open', vacancyRequest: { status: 'Converted to Vacancy' } },
    });
    await expect(service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    })).rejects.toMatchObject({ status: 409, response: { code: 'FILE_CLOSED' } });
    expect(mockPrisma.interview.create).not.toHaveBeenCalled();
  });

  it('acquires lifecycle row locks strictly before advisory slot locks when $queryRaw is available', async () => {
    mockPrisma.application.findUnique.mockResolvedValue({
      id: 'app-uuid-1',
      organizationId: 'org-uuid-1',
      candidate: { firstName: 'Phase', lastName: 'Eight', email: 'person@example.com' },
      vacancy: { status: 'Open', position: { title: 'Sample' } },
    });
    const callOrder: string[] = [];
    const txWithRaw = {
      ...mockPrisma,
      application: {
        findFirst: vi.fn().mockImplementation(async (args: { select?: { vacancyId?: boolean } }) => {
          if (args.select?.vacancyId) {
            callOrder.push('resolve-app');
            return { id: 'app-uuid-1', vacancyId: 'vac-1', vacancy: { vacancyRequestId: 'req-1' } };
          }
          callOrder.push('reread-app');
          return {
            id: 'app-uuid-1',
            stage: 'Interview',
            vacancy: { status: 'Open', vacancyRequest: { status: 'Converted to Vacancy' } },
          };
        }),
      },
      $queryRaw: vi.fn().mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
        const text = query.sql ?? query.strings?.join('') ?? '';
        if (text.includes('"vacancy_requests"')) callOrder.push('lock:vacancy_requests');
        else if (text.includes('"vacancies"')) callOrder.push('lock:vacancies');
        else if (text.includes('"applications"')) callOrder.push('lock:applications');
        return [{ id: 'locked-id' }];
      }),
      $executeRaw: vi.fn().mockImplementation(async () => {
        callOrder.push('lock:advisory');
        return 1;
      }),
    };
    mockPrisma.$transaction.mockImplementationOnce(async (cb: (tx: typeof txWithRaw) => unknown) => cb(txWithRaw));
    mockPrisma.interview.findMany.mockResolvedValueOnce([]);
    mockPrisma.interview.findFirst.mockResolvedValueOnce(null);
    mockPrisma.interview.create.mockResolvedValueOnce({
      id: 'int-order',
      interviewCode: 'INT-2026-010',
      title: 'Technical Assessment',
      scheduledStart: new Date('2026-12-30T09:00:00.000Z'),
      scheduledEnd: new Date('2026-12-30T09:45:00.000Z'),
      timezone: 'Asia/Riyadh',
      locationUrl: null,
    });

    await service.bookSelfSchedule(futureToken(), {
      selectedSlot: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: 'Asia/Riyadh',
    });

    expect(callOrder).toEqual([
      'resolve-app',
      'lock:vacancy_requests',
      'lock:vacancies',
      'lock:applications',
      'reread-app',
      'lock:advisory',
      'lock:advisory',
    ]);
  });
});
