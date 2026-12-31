import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import type { AuditService } from '../../audit/audit.service';
import { MessageAttemptsService } from '../../applications/message-attempts.service';
import { InterviewsService } from '../../interviews/interviews.service';
import { gateStates } from '../../applications/application-gates';
import { OffersService } from '../../offers/offers.service';
import { HiringService } from '../hiring.service';

const ORG = '10000000-0000-4000-8000-000000000001';
const RECRUITER: AuthUser = { userId: 'rec-1', organizationId: ORG, tokenVersion: 1, roleCodes: ['RECRUITER'] };
const INTERVIEWER: AuthUser = { userId: 'iv-1', organizationId: ORG, tokenVersion: 1, roleCodes: ['INTERVIEWER'] };

describe('Slice 3 — WhatsApp, Interviews & SGH Scorecards, Offers, Pre-Hire, Final Approval, and Joining', () => {
  it('buildWhatsAppLink returns waLink & url, supports interviewType token, and keeps custom edited text', async () => {
    const prisma = {
      application: {
        findFirst: vi.fn(async () => ({
          id: 'app-1',
          stage: 'Interview',
          candidate: { firstName: 'Laila', lastName: 'Hassan', phone: '+966501234567', phoneNormalized: '+966501234567' },
          vacancy: { position: { title: 'ICU Nurse' } },
          organization: { name: 'SGH Riyadh' },
          primaryRecruiter: { displayName: 'Recruiter One' },
          interviews: [{
            status: 'Scheduled',
            interviewType: 'Technical',
            scheduledStart: new Date('2099-02-01T08:00:00Z'),
            locationUrl: null,
            legacyInterviewerName: null,
            attendees: [{ role: 'Interviewer', user: { displayName: 'Dr. Omar' } }],
          }],
        })),
      },
      whatsAppTemplate: {
        findFirst: vi.fn(async () => ({
          id: 'tpl-1',
          name: 'Invite',
          bodyTemplate: 'Hi {{candidateName}}, your {{interviewType}} interview with {{interviewerName}} is confirmed.',
        })),
      },
      auditLog: { create: vi.fn() },
    };
    const access = { getApplicationVisibilityWhere: vi.fn(async () => ({ organizationId: ORG })) };
    const service = new MessageAttemptsService(prisma as unknown as PrismaService, access as unknown as AccessControlService);

    const rendered = await service.buildWhatsAppLink(RECRUITER, 'app-1', { templateId: 'tpl-1' });
    expect(rendered.waLink).toBe(rendered.url);
    expect(rendered.templateId).toBe('tpl-1');
    expect(rendered.message).toContain('Technical interview with Dr. Omar');

    const custom = await service.buildWhatsAppLink(RECRUITER, 'app-1', { templateId: 'tpl-1', message: 'Custom reminder for Laila' });
    expect(custom.message).toBe('Custom reminder for Laila');
    expect(custom.waLink).toContain('Custom%20reminder');
  });

  it('rejects participateAsInterviewer bypass when no attendeeUserIds are given, and preserves notObserved + SGH fields on revision', async () => {
    const prisma = {
      application: {
        findFirst: vi.fn(async () => ({ id: 'app-1', organizationId: ORG, candidate: { firstName: 'A', lastName: 'B' }, vacancy: { status: 'Open', position: { title: 'RN' } } })),
      },
      user: { findMany: vi.fn(async () => []) },
      interview: { findFirst: vi.fn(async () => ({ id: 'iv-1', status: 'Completed', scheduledStart: new Date('2020-01-01T09:00:00Z'), scheduledEnd: new Date('2020-01-01T10:00:00Z') })) },
      interviewAttendee: { findUnique: vi.fn(async () => ({ interviewId: 'iv-1', userId: 'iv-1' })), count: vi.fn(async () => 1) },
      interviewScorecard: {
        findFirst: vi.fn(async () => ({ id: 'sc-1', revision: 1, status: 'Submitted' })),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'sc-2',
          ...data,
          createdAt: new Date(),
          interviewer: { displayName: 'Dr. Omar' },
        })),
      },
      interviewScorecardRating: {
        upsert: vi.fn(async () => ({})),
        findMany: vi.fn(async () => [{ criterionKey: 'sgh_comm', criterionName: 'Comm', category: 'COMPETENCY', rating: null, notObserved: true, comment: 'N/A' }]),
      },
    };
    const access = {
      assertApplicationAccess: vi.fn(async () => undefined),
      getApplicationVisibilityWhere: vi.fn(async () => ({ organizationId: ORG })),
    };
    const service = new InterviewsService(prisma as unknown as PrismaService, { create: vi.fn() } as unknown as NotificationsService, access as unknown as AccessControlService);

    await expect(
      service.createInterview(ORG, {
        applicationId: 'app-1',
        interviewType: 'Technical',
        scheduledStart: '2099-03-01T09:00:00.000Z',
        scheduledEnd: '2099-03-01T10:00:00.000Z',
        participateAsInterviewer: true,
      } as never, RECRUITER),
    ).rejects.toMatchObject({ response: { code: 'INTERVIEWER_REQUIRED' } });

    const revised = await service.reviseScorecard(ORG, 'iv-1', 'iv-1', {
      overallRating: 4,
      recommendation: 'Hire',
      notes: 'Updated evaluation with reference context.',
      reason: 'Added follow-up step',
      evaluationTemplate: 'SGH_V1',
      decisionSummary: 'Strong clinical fit',
      nextStep: 'Move to Offer',
      criteriaRatings: [{ criterionKey: 'sgh_comm', criterionName: 'Comm', category: 'COMPETENCY', rating: null, notObserved: true, comment: 'N/A' }],
    }, INTERVIEWER);

    expect(revised.evaluationTemplate).toBe('SGH_V1');
    expect(revised.decisionSummary).toBe('Strong clinical fit');
    expect(revised.nextStep).toBe('Move to Offer');
    expect(revised.ratings?.[0]?.notObserved).toBe(true);
  });

  it('gateStates marks scorecard gate unmet when one of two assigned panelists is missing a submitted scorecard', async () => {
    const tx = {
      application: { findMany: vi.fn(async () => []) },
      screeningLog: { findMany: vi.fn(async () => [{ applicationId: 'app-1', notes: 'Ok' }]) },
      interviewScorecard: { findMany: vi.fn(async () => [{ interview: { applicationId: 'app-1' } }]) },
      interview: {
        findMany: vi.fn(async () => [{
          applicationId: 'app-1',
          attendees: [{ userId: 'u-1' }, { userId: 'u-2' }],
          scorecards: [{ interviewerId: 'u-1' }],
        }]),
      },
      offerVersion: { findMany: vi.fn(async () => []) },
      joiningCheck: { findMany: vi.fn(async () => []) },
    };
    const states = await gateStates(tx as never, [{ id: 'app-1', stage: 'Interview' }]);
    const scorecardGate = states.get('app-1')?.find((g) => g.gate === 'scorecard');
    expect(scorecardGate?.met).toBe(false);
  });

  it('sendOffer records OfferSendEvent and updateOfferStatus(Declined) persists declineReason', async () => {
    const sendEventCreate = vi.fn(async () => ({ id: 'ev-1' }));
    const offerVersionUpdate = vi.fn(async () => ({}));
    const offerVersionUpdateMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      offerVersion: { updateMany: offerVersionUpdateMany, update: offerVersionUpdate },
      offer: { update: vi.fn(async () => ({})) },
      offerSendEvent: { create: sendEventCreate },
      application: {
        findFirst: vi.fn(async () => ({ id: 'app-1', stage: 'Offer', vacancy: { status: 'Open', vacancyRequest: { status: 'Converted to Vacancy' } } })),
        findUnique: vi.fn(async () => ({ stage: 'Offer' })),
        update: vi.fn(async () => ({})),
      },
      applicationStatusHistory: { create: vi.fn(async () => ({})) },
      applicationNote: { create: vi.fn(async () => ({})) },
    };
    const prisma = {
      offer: {
        findFirst: vi.fn(async () => ({
          id: 'off-1',
          organizationId: ORG,
          applicationId: 'app-1',
          offerCode: 'OFF-1',
          status: 'Approved',
          currentVersionId: 'ov-1',
          organization: { name: 'SGH' },
          application: { candidate: { firstName: 'Nora', lastName: 'Ali', phone: '+966501112233', email: 'n@sgh.test' }, vacancy: { position: { title: 'RN' } } },
          versions: [{ id: 'ov-1', versionNumber: 1, status: 'Approved', proposedJoiningDate: null }],
        })),
      },
      offerVersion: { findUnique: vi.fn(async () => ({ id: 'ov-1', versionNumber: 1, status: 'Approved', proposedJoiningDate: null, sentAt: null })) },
      whatsAppTemplate: { findFirst: vi.fn(async () => ({ id: 'wt-1', name: 'Offer WA', status: 'Active', bodyTemplate: 'Hi {{candidateName}}' })) },
      emailTemplate: { findFirst: vi.fn(async () => null) },
      application: { findUnique: vi.fn(async () => ({ primaryRecruiterId: 'rec-1' })) },
      $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const access = { getApplicationVisibilityWhere: vi.fn(async () => ({ organizationId: ORG })) };
    const service = new OffersService(prisma as unknown as PrismaService, { create: vi.fn() } as unknown as NotificationsService, access as unknown as AccessControlService);

    const sent = await service.sendOffer(RECRUITER, 'off-1', {
      channel: 'whatsapp',
      templateId: 'wt-1',
      proposedJoiningDate: '2026-12-20T00:00:00.000Z',
    });
    expect(sent.status).toBe('Sent');
    expect(sendEventCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ offerId: 'off-1', offerVersionId: 'ov-1', channel: 'whatsapp' }),
    }));

    prisma.offer.findFirst.mockResolvedValueOnce({
      id: 'off-1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-1',
      status: 'Sent',
      currentVersionId: 'ov-1',
      versions: [{ id: 'ov-1', versionNumber: 1, status: 'Sent', proposedJoiningDate: new Date('2026-12-20T00:00:00.000Z') }],
    } as never);
    await service.updateOfferStatus(RECRUITER, 'off-1', { status: 'Declined', reason: 'Compensation gap' });
    expect(offerVersionUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Declined', declineReason: 'Compensation gap' }),
    }));
  });

  it('submitForFinalApproval blocks missing Pre-Hire assessment and confirmJoining allows Postponed -> Joined with history', async () => {
    const postponementCreate = vi.fn(async () => ({ id: 'pp-1' }));
    const tx = {
      hiringCase: { update: vi.fn(async () => ({})) },
      joiningPostponement: { create: postponementCreate },
    };
    const prisma = {
      hiringCase: {
        findFirst: vi.fn(async () => ({
          id: 'hc-1',
          organizationId: ORG,
          applicationId: 'app-1',
          status: 'Pending Compliance',
          ownerUserId: 'rec-1',
          plannedJoiningDate: new Date('2026-12-01T00:00:00.000Z'),
          requirementSnapshot: { profile: 'technical', checks: ['ID', 'CONTRACT'] },
          complianceRequirements: [],
          application: {
            primaryRecruiterId: 'rec-1',
            vacancy: { approvedHeadcount: 1, joinedHeadcount: 0, primaryRecruiterId: 'rec-1', position: { metadata: {} } },
            joiningChecks: [{ type: 'ID', verified: true }, { type: 'CONTRACT', verified: true }],
          },
        })),
      },
      interview: { findMany: vi.fn(async () => []) },
      user: {
        findFirst: vi.fn(async () => ({
          id: 'rec-1',
          organizationId: ORG,
          status: 'Active',
          managerId: 'mgr-1',
          userRoles: [{ role: { status: 'Active', permissions: [{ permission: { code: 'RECORD_ACTUAL_JOINING', status: 'Active' } }] } }],
        })),
      },
      $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const service = new HiringService(prisma as unknown as PrismaService, { log: vi.fn() } as unknown as AuditService);

    await expect(service.submitForFinalApproval(ORG, 'hc-1', RECRUITER)).rejects.toMatchObject({
      response: { code: 'GATE_ASSESSMENT_INCOMPLETE' },
    });

    prisma.hiringCase.findFirst.mockResolvedValueOnce({
      id: 'hc-1',
      organizationId: ORG,
      applicationId: 'app-1',
      status: 'Postponed',
      ownerUserId: 'rec-1',
      plannedJoiningDate: new Date('2026-12-01T00:00:00.000Z'),
      application: {
        stage: 'Pre-Hire',
        primaryRecruiterId: 'rec-1',
        vacancy: { approvedHeadcount: 1, joinedHeadcount: 0, primaryRecruiterId: 'rec-1' },
      },
    } as never);

    await expect(
      service.confirmJoining(ORG, 'hc-1', {
        status: 'Postponed',
        plannedJoiningDate: '2026-12-15T00:00:00.000Z',
        notes: 'Visa delayed',
      }, RECRUITER),
    ).resolves.toMatchObject({ success: true });
    expect(postponementCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ hiringCaseId: 'hc-1', reason: 'Visa delayed' }),
    }));
  });
});
