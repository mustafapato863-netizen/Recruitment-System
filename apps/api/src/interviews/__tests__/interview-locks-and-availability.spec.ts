import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import { buildInterviewLockKeys, normalizeInterviewLockTitle } from '../interview-locks';
import { InterviewsService } from '../interviews.service';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { ApplicationsService } from '../../applications/applications.service';
import type { DocumentsService } from '../../documents/documents.service';
import type { EmailService } from '../../email/email.service';

describe('interview-locks', () => {
  it('normalizes title casing and whitespace for advisory lock equality', () => {
    expect(normalizeInterviewLockTitle('  Technical   Panel  ')).toBe('technical panel');
  });

  it('produces sorted deduplicated keys regardless of attendee order', () => {
    const a = buildInterviewLockKeys({
      organizationId: 'org-1',
      applicationId: 'app-1',
      title: '  HR   Screen ',
      attendeeUserIds: ['u-2', 'u-1', 'u-2'],
    });
    const b = buildInterviewLockKeys({
      organizationId: 'org-1',
      applicationId: 'app-1',
      title: 'hr screen',
      attendeeUserIds: ['u-1', 'u-2'],
    });
    expect(a).toEqual(b);
    expect(a).toEqual([
      'interview:app:org-1:app-1:hr screen',
      'interview:interviewer:org-1:u-1',
      'interview:interviewer:org-1:u-2',
    ]);
  });
});

describe('InterviewsService.getAvailability scoping', () => {
  it('redacts title and interviewId for conflicts outside caller scope while preserving visible ones', async () => {
    const start = new Date('2026-12-30T09:00:00.000Z');
    const end = new Date('2026-12-30T09:45:00.000Z');
    const findMany = vi.fn()
      // First call: checkConflicts
      .mockResolvedValueOnce([
        {
          id: 'int-visible',
          title: 'Visible Candidate · Nurse · HR Interview',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [{ userId: 'u-iv', user: { displayName: 'Dr. Panel' } }],
        },
        {
          id: 'int-private',
          title: 'Private Candidate · Surgeon · Technical Interview',
          scheduledStart: start,
          scheduledEnd: end,
          attendees: [{ userId: 'u-iv', user: { displayName: 'Dr. Panel' } }],
        },
      ])
      // Second call: visibility filter
      .mockResolvedValueOnce([{ id: 'int-visible' }]);

    const accessControl = {
      getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: 'org-1', primaryRecruiterId: 'rec-1' }),
    } as unknown as AccessControlService;

    const service = new InterviewsService(
      { interview: { findMany } } as unknown as PrismaService,
      {} as unknown as NotificationsService,
      accessControl,
      {} as unknown as ApplicationsService,
      {} as unknown as DocumentsService,
      {} as unknown as EmailService,
    );

    const caller: AuthUser = { userId: 'rec-1', organizationId: 'org-1', tokenVersion: 1, roleCodes: ['RECRUITER'] };
    const result = await service.getAvailability(
      'org-1',
      ['u-iv'],
      start.toISOString(),
      end.toISOString(),
      undefined,
      caller,
    );

    expect(result.hasConflict).toBe(true);
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        interviewId: 'int-visible',
        title: 'Visible Candidate · Nurse · HR Interview',
      }),
      expect.objectContaining({
        interviewId: '',
        title: 'Busy (scheduled interview)',
      }),
    ]);
  });
});
