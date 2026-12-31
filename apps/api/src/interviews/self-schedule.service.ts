import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  AuthUser,
  GenerateSelfScheduleInput,
  GenerateSelfScheduleResult,
  SelfScheduleInvitationView,
  CandidateSelfScheduleSlot,
  BookSelfScheduleInput,
  BookSelfScheduleResult,
  InterviewType,
} from '@recruitflow/contracts';
import { PrismaService } from '../database/prisma.service';
// Runtime service import must remain a value import for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { AccessControlService } from '../access-control/access-control.service';
import { NotificationsService } from '../notifications/notifications.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { generateIcsCalendar } from './ics-generator';
import { lockInterviewSlots } from './interview-locks';
import { resolveActiveInterviewType, validateInterviewRoom } from './interview-rules';
import { ACCEPTING_JOB_STATUSES, CLOSED_APPLICATION_STAGES } from '../vacancy-core/vacancy-lifecycle';
import { lockVacancyLifecycleByApplication } from '../vacancy-core/vacancy-lifecycle-lock.helper';

export interface SelfScheduleTokenPayload {
  applicationId: string;
  organizationId: string;
  title: string;
  interviewType: InterviewType;
  durationMinutes: number;
  attendeeUserIds: string[];
  locationUrl?: string | null;
  expiresAt: number; // timestamp in ms
  nonce: string;
}

function resolveHmacSecret(): string {
  const configured = process.env.SELF_SCHEDULE_SECRET;
  if (configured && configured.length >= 32) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SELF_SCHEDULE_SECRET must be configured (min 32 chars) in production');
  }
  return 'recruitflow-dev-self-schedule-secret-key-2026';
}

const HMAC_SECRET = resolveHmacSecret();

@Injectable()
export class SelfScheduleService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly accessControl: AccessControlService,
  ) {}

  signPayload(payload: SelfScheduleTokenPayload): string {
    const jsonStr = JSON.stringify(payload);
    const dataPart = Buffer.from(jsonStr, 'utf8').toString('base64url');
    const hmac = createHmac('sha256', HMAC_SECRET).update(dataPart).digest('base64url');
    return `${dataPart}.${hmac}`;
  }

  verifyToken(token: string): SelfScheduleTokenPayload {
    if (!token || typeof token !== 'string') {
      throw new BadRequestException('Self-schedule token is required.');
    }
    const parts = token.split('.');
    if (parts.length !== 2) {
      throw new BadRequestException('Malformed self-schedule token.');
    }

    const dataPart = parts[0];
    const signaturePart = parts[1];
    if (!dataPart || !signaturePart) {
      throw new BadRequestException('Malformed self-schedule token parts.');
    }

    const expectedSignature = createHmac('sha256', HMAC_SECRET).update(dataPart).digest('base64url');

    const sigA = Buffer.from(signaturePart, 'utf8');
    const sigB = Buffer.from(expectedSignature, 'utf8');

    if (sigA.length !== sigB.length || !timingSafeEqual(sigA, sigB)) {
      throw new BadRequestException('Invalid self-schedule token signature.');
    }

    try {
      const decodedJson = Buffer.from(dataPart, 'base64url').toString('utf8');
      const payload = JSON.parse(decodedJson) as SelfScheduleTokenPayload;

      if (Date.now() > payload.expiresAt) {
        throw new BadRequestException('This self-scheduling invitation link has expired. Please contact the recruiter for a new link.');
      }

      return payload;
    } catch (err: unknown) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Invalid self-schedule token content.');
    }
  }

  async createInvitationLink(
    organizationId: string,
    input: GenerateSelfScheduleInput,
    user?: AuthUser,
  ): Promise<GenerateSelfScheduleResult> {
    if (user) {
      await this.accessControl.assertApplicationAccess(user, input.applicationId);
    }
    const app = await this.prisma.application.findUnique({
      where: { id: input.applicationId },
      include: { candidate: true, vacancy: { include: { position: true } } },
    });

    if (!app || app.organizationId !== organizationId) {
      throw new NotFoundException(`Application ${input.applicationId} was not found.`);
    }

    if (app.vacancy?.status) {
      this.assertSchedulingOpen(app.vacancy.status);
    }

    const durationMinutes = input.durationMinutes && input.durationMinutes > 0 ? input.durationMinutes : 45;
    const expiresInHours = input.expiresInHours && input.expiresInHours > 0 ? input.expiresInHours : 72;
    const expiresAt = Date.now() + expiresInHours * 3600 * 1000;
    const nonce = randomBytes(8).toString('hex');

    const attendeeUserIds = [...new Set(input.attendeeUserIds || [])];
    if (attendeeUserIds.length > 0) {
      const users = await this.prisma.user.findMany({
        where: { id: { in: attendeeUserIds }, organizationId, status: 'Active' },
        select: { id: true },
      });
      if (users.length !== attendeeUserIds.length) {
        throw new BadRequestException('One or more selected interviewers were not found or are inactive.');
      }
    }

    const resolvedInterviewType = await resolveActiveInterviewType(this.prisma, organizationId, input.interviewType);
    const room = validateInterviewRoom({ locationUrl: input.locationUrl });
    const payload: SelfScheduleTokenPayload = {
      applicationId: app.id,
      organizationId,
      title: input.title.trim(),
      interviewType: resolvedInterviewType as InterviewType,
      durationMinutes,
      attendeeUserIds,
      locationUrl: room.locationUrl,
      expiresAt,
      nonce,
    };

    const token = this.signPayload(payload);
    const scheduleUrl = `/schedule/${token}`;

    // Add note to candidate application activity chatter
    await this.prisma.applicationNote.create({
      data: {
        organizationId,
        applicationId: app.id,
        authorId: user?.userId ?? null,
        content: `Generated candidate self-schedule invitation link for "${payload.title}" (${durationMinutes} mins, expires in ${expiresInHours}h).`,
      },
    });

    return {
      token,
      scheduleUrl,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async getInvitationView(token: string): Promise<SelfScheduleInvitationView> {
    const payload = this.verifyToken(token);

    const app = await this.prisma.application.findUnique({
      where: { id: payload.applicationId },
      include: {
        candidate: true,
        vacancy: { include: { position: true } },
      },
    });

    if (!app || app.organizationId !== payload.organizationId) {
      throw new NotFoundException('Application associated with this link is no longer available.');
    }
    this.assertSchedulingOpen(app.vacancy?.status);

    // Check if an interview has already been scheduled from this or matching title
    const existing = await this.prisma.interview.findFirst({
      where: {
        applicationId: app.id,
        title: payload.title,
        status: { in: ['Scheduled', 'Rescheduled', 'Completed'] },
      },
    });

    if (existing) {
      throw new BadRequestException(
        `An interview for "${payload.title}" has already been scheduled on ${existing.scheduledStart.toUTCString()}.`,
      );
    }

    // Compute candidate available slots
    const availableSlots = await this.computeAvailableSlots(
      payload.organizationId,
      payload.attendeeUserIds,
      payload.durationMinutes,
    );

    const candidateName = app.candidate
      ? `${app.candidate.firstName} ${app.candidate.lastName}`
      : 'Applicant';
    const positionTitle = app.vacancy?.position?.title || 'Open Position';

    return {
      valid: true,
      candidateName,
      positionTitle,
      interviewTitle: payload.title,
      interviewType: payload.interviewType,
      durationMinutes: payload.durationMinutes,
      timezone: 'Asia/Riyadh',
      availableSlots,
      expiresAt: new Date(payload.expiresAt).toISOString(),
    };
  }

  async bookSelfSchedule(
    token: string,
    input: BookSelfScheduleInput,
  ): Promise<BookSelfScheduleResult> {
    const payload = this.verifyToken(token);

    const app = await this.prisma.application.findUnique({
      where: { id: payload.applicationId },
      include: {
        candidate: true,
        vacancy: { include: { position: true } },
      },
    });

    if (!app || app.organizationId !== payload.organizationId) {
      throw new NotFoundException('Application not found.');
    }
    this.assertSchedulingOpen(app.vacancy?.status);

    const proposedStart = new Date(input.selectedSlot);
    if (isNaN(proposedStart.getTime())) {
      throw new BadRequestException('Invalid selected slot date time.');
    }

    if (proposedStart.getTime() < Date.now()) {
      throw new BadRequestException('Selected time slot is in the past.');
    }

    const proposedEnd = new Date(proposedStart.getTime() + payload.durationMinutes * 60 * 1000);

    const created = await this.prisma.$transaction(async (tx) => {
      // Global lock order: vacancy_requests -> vacancies -> applications -> interviews -> interview slot advisory locks -> code_sequences.
      // Acquire lifecycle row locks before slot advisory locks so self-scheduling
      // serializes cleanly with requisition cancellation/close and manual writers.
      await lockVacancyLifecycleByApplication(tx, payload.organizationId, payload.applicationId);
      const lockedApp = await tx.application.findFirst({
        where: { id: payload.applicationId, organizationId: payload.organizationId },
        select: {
          id: true,
          stage: true,
          vacancy: {
            select: {
              status: true,
              vacancyRequest: { select: { status: true } },
            },
          },
        },
      });
      if (!lockedApp) {
        throw new NotFoundException('Application not found.');
      }
      if (lockedApp.vacancy?.vacancyRequest?.status === 'Cancelled') {
        throw new ConflictException({
          code: 'REQUISITION_CANCELLED',
          message: 'This requisition is cancelled and is not open for interview scheduling.',
        });
      }
      if (lockedApp.vacancy?.status && !ACCEPTING_JOB_STATUSES.includes(lockedApp.vacancy.status)) {
        this.assertSchedulingOpen(lockedApp.vacancy.status);
      }
      if (CLOSED_APPLICATION_STAGES.includes(lockedApp.stage)) {
        throw new ConflictException({
          code: 'FILE_CLOSED',
          message: `This file is ${lockedApp.stage} (closed); new interviews cannot be scheduled.`,
        });
      }

      // Acquire shared transaction-scoped advisory locks before conflict/duplicate checks
      // so self-scheduling serializes with manual interview create/reschedule writers.
      await lockInterviewSlots(tx, {
        organizationId: payload.organizationId,
        applicationId: payload.applicationId,
        title: payload.title,
        attendeeUserIds: payload.attendeeUserIds,
      });

      if (payload.attendeeUserIds.length > 0) {
        const conflicts = await tx.interview.findMany({
          where: {
            organizationId: payload.organizationId,
            status: { not: 'Cancelled' },
            scheduledStart: { lt: proposedEnd },
            scheduledEnd: { gt: proposedStart },
            attendees: {
              some: {
                userId: { in: payload.attendeeUserIds },
              },
            },
          },
          include: {
            attendees: { include: { user: true } },
          },
        });

        if (conflicts.length > 0) {
          throw new ConflictException(
            'The selected slot is no longer available as an interviewer became occupied. Please select another time slot.',
          );
        }
      }

      const alreadyBooked = await tx.interview.findFirst({
        where: {
          applicationId: lockedApp.id,
          title: payload.title,
          status: { in: ['Scheduled', 'Rescheduled', 'Completed'] },
        },
      });
      if (alreadyBooked) {
        throw new ConflictException('An interview for this invitation has already been booked.');
      }

      const interviewCode = await this.nextInterviewCode(tx);

      const item = await tx.interview.create({
        data: {
          organizationId: payload.organizationId,
          interviewCode,
          applicationId: payload.applicationId,
          title: payload.title,
          interviewType: payload.interviewType,
          stageContext: app.stage === 'Pre-Hire' ? 'Pre-Hire' : 'Interview',
          scheduledStart: proposedStart,
          scheduledEnd: proposedEnd,
          timezone: input.timezone || 'Asia/Riyadh',
          locationUrl: payload.locationUrl || null,
          status: 'Scheduled',
        },
      });

      if (payload.attendeeUserIds.length > 0) {
        await tx.interviewAttendee.createMany({
          data: payload.attendeeUserIds.map((userId) => ({
            interviewId: item.id,
            userId,
            role: 'Interviewer',
            response: 'Pending',
          })),
        });
      }

      await tx.applicationNote.create({
        data: {
          organizationId: payload.organizationId,
          applicationId: payload.applicationId,
          authorId: null,
          content: `Candidate self-scheduled "${payload.title}" for ${proposedStart.toUTCString()} (Asia/Riyadh). Notes: ${
            input.candidateNotes?.trim() || 'None provided'
          }`,
        },
      });

      return item;
    });

    const candidateName = app.candidate
      ? `${app.candidate.firstName} ${app.candidate.lastName}`
      : 'Candidate';

    // Notify attendees
    for (const attendeeUserId of payload.attendeeUserIds) {
      await this.notifications.create({
        organizationId: payload.organizationId,
        recipientUserId: attendeeUserId,
        type: 'InterviewScheduled',
        title: 'Interview Self-Scheduled by Candidate',
        message: `${candidateName} has booked their "${payload.title}" interview for ${proposedStart.toLocaleString(
          'en-US',
          { timeZone: 'Asia/Riyadh' },
        )} (Asia/Riyadh).`,
        entityType: 'Interview',
        entityId: created.id,
      });
    }

    // Receipt stays on the local test mailbox. Never the candidate's own address.
    if (mailDeliveryEnabled()) {
      const icsData = generateIcsCalendar({
        uid: `${created.interviewCode}@recruitflow.local`,
        title: created.title,
        description: `RecruitFlow: ${created.title} for ${candidateName}.`,
        location: created.locationUrl,
        start: created.scheduledStart,
        end: created.scheduledEnd,
        organizerName: 'RecruitFlow',
        organizerEmail: 'local-test@recruitflow.local',
        attendees: [{ name: candidateName, email: 'local-test@recruitflow.local' }],
      });

      await this.prisma.emailOutbox.create({
        data: {
          organizationId: payload.organizationId,
          toEmail: 'local-test@recruitflow.local',
          subject: `Interview Confirmed: ${created.title}`,
          template: 'interview-self-schedule-confirmation',
          payload: {
            candidateName,
            interviewTitle: created.title,
            scheduledStart: created.scheduledStart.toISOString(),
            scheduledEnd: created.scheduledEnd.toISOString(),
            timezone: created.timezone,
            locationUrl: created.locationUrl,
            icsContent: icsData,
            receipt: 'local-test',
          },
          status: 'Pending',
        },
      });
    }

    return {
      success: true,
      interviewId: created.id,
      interviewCode: created.interviewCode,
      scheduledStart: created.scheduledStart.toISOString(),
      scheduledEnd: created.scheduledEnd.toISOString(),
      message: mailDeliveryEnabled()
        ? 'Interview booked successfully. The receipt stays on the local test mailbox.'
        : 'Interview booked successfully. The confirmation stays on this screen.',
    };
  }

  /**
   * Generates next 5 business days of available slots (09:00 - 17:00 Asia/Riyadh)
   * excluding any existing interviews of the assigned interviewers.
   */
  private async computeAvailableSlots(
    organizationId: string,
    attendeeUserIds: string[],
    durationMinutes: number,
  ): Promise<CandidateSelfScheduleSlot[]> {
    const slots: CandidateSelfScheduleSlot[] = [];
    const now = new Date();

    // Start from tomorrow
    const currentDay = new Date(now);
    currentDay.setUTCDate(currentDay.getUTCDate() + 1);
    currentDay.setUTCHours(0, 0, 0, 0);

    // Business hours in Asia/Riyadh (UTC+3):
    // 09:00 AST = 06:00 UTC
    // 17:00 AST = 14:00 UTC
    const startHourUtc = 6;
    const endHourUtc = 14;

    // Fetch all existing interviews for these interviewers in the next 10 days
    const rangeEnd = new Date(currentDay);
    rangeEnd.setUTCDate(rangeEnd.getUTCDate() + 10);

    const existingInterviews = attendeeUserIds.length > 0
      ? await this.prisma.interview.findMany({
          where: {
            organizationId,
            status: { not: 'Cancelled' },
            scheduledStart: { gte: currentDay, lte: rangeEnd },
            attendees: {
              some: { userId: { in: attendeeUserIds } },
            },
          },
          select: { scheduledStart: true, scheduledEnd: true },
        })
      : [];

    let businessDaysAdded = 0;
    let dayOffset = 0;

    while (businessDaysAdded < 5 && dayOffset < 14) {
      const candidateDate = new Date(currentDay);
      candidateDate.setUTCDate(candidateDate.getUTCDate() + dayOffset);
      dayOffset++;

      const dayOfWeek = candidateDate.getUTCDay();
      // Skip Friday (5) and Saturday (6) in Saudi healthcare calendar
      if (dayOfWeek === 5 || dayOfWeek === 6) {
        continue;
      }

      businessDaysAdded++;

      // Slot generator across business hours
      let slotTimeUtc = new Date(candidateDate);
      slotTimeUtc.setUTCHours(startHourUtc, 0, 0, 0);

      const dayEndUtc = new Date(candidateDate);
      dayEndUtc.setUTCHours(endHourUtc, 0, 0, 0);

      while (slotTimeUtc.getTime() + durationMinutes * 60 * 1000 <= dayEndUtc.getTime()) {
        const slotStart = new Date(slotTimeUtc);
        const slotEnd = new Date(slotStart.getTime() + durationMinutes * 60 * 1000);

        // Check if slot clashes with any existing interview
        const hasClash = existingInterviews.some((int) => {
          return slotStart < int.scheduledEnd && int.scheduledStart < slotEnd;
        });

        if (!hasClash) {
          const formatted = slotStart.toLocaleString('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Asia/Riyadh',
          });

          slots.push({
            start: slotStart.toISOString(),
            end: slotEnd.toISOString(),
            formattedTime: `${formatted} AST`,
          });
        }

        // Advance by slot duration (or 60 mins for 45 min slots)
        const stepMinutes = durationMinutes <= 45 ? 60 : durationMinutes;
        slotTimeUtc = new Date(slotTimeUtc.getTime() + stepMinutes * 60 * 1000);
      }
    }

    return slots;
  }

  private assertSchedulingOpen(status: string | null | undefined): void {
    if (status === 'Open' || status === 'Partially Filled') return;
    if (status === 'On Hold') {
      throw new BadRequestException('This job is on hold and is not open for scheduling.');
    }
    throw new BadRequestException('This job is closed and is not open for scheduling.');
  }

  private async nextInterviewCode(
    db: Pick<PrismaService, 'codeSequence'> = this.prisma,
  ): Promise<string> {
    const year = new Date().getUTCFullYear();
    const seq = await db.codeSequence.upsert({
      where: { key: `INT:${year}` },
      create: { key: `INT:${year}`, lastIssued: 1 },
      update: { lastIssued: { increment: 1 } },
    });
    return `INT-${year}-${String(seq.lastIssued).padStart(3, '0')}`;
  }
}

function mailDeliveryEnabled(): boolean {
  return !['false', '0'].includes(process.env.MAIL_DELIVERY_ENABLED?.trim().toLowerCase() ?? 'true');
}
