/**
 * Deterministic PostgreSQL concurrency and rollback proofs for MR !20 lifecycle locks.
 * Skipped unless B3_TEST_DATABASE_URL is set. NEVER point this at production.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@recruitflow/database';
import { PrismaService } from '../../database/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { AccessControlService } from '../../access-control/access-control.service';
import { AuditService } from '../../audit/audit.service';
import { VacancyCoreService } from '../vacancy-core.service';
import { PrismaVacancyCoreRepository } from '../prisma-vacancy-core.repository';
import { InterviewsService } from '../../interviews/interviews.service';
import { SelfScheduleService } from '../../interviews/self-schedule.service';
import { OffersService } from '../../offers/offers.service';
import { HiringService } from '../../hiring/hiring.service';
import { ApplicationsService } from '../../applications/applications.service';
import type { EmailTemplatesService } from '../../email-templates/email-templates.service';

const url = process.env.B3_TEST_DATABASE_URL;
const ORG = '10000000-0000-4000-8000-000000000001';
const tag = randomUUID().slice(0, 8);

function futureIso(daysAhead: number, hourUtc = 10): string {
  const date = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  date.setUTCHours(hourUtc, 0, 0, 0);
  return date.toISOString();
}

describe.skipIf(!url)('B3 lifecycle PostgreSQL concurrency & rollback (scratch Postgres)', () => {
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let vacanciesA: VacancyCoreService;
  let vacanciesB: VacancyCoreService;
  let interviews: InterviewsService;
  let selfSchedule: SelfScheduleService;
  let selfScheduleB: SelfScheduleService;
  let offers: OffersService;
  let hiring: HiringService;
  let applications: ApplicationsService;
  const ids: Record<string, string> = {};

  const asAdmin = () => ({ userId: ids.admin!, organizationId: ORG, tokenVersion: 0, roleCodes: ['ADMINISTRATOR'] });

  async function waitForBlockedByPid(db: PrismaService, holderPid: number): Promise<void> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const rows = await db.$queryRaw<Array<{ cnt: bigint }>>(
        Prisma.sql`SELECT COUNT(*)::bigint AS cnt FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND ${holderPid}::int = ANY(pg_blocking_pids(pid))`,
      );
      if (Number(rows[0]?.cnt ?? 0) > 0) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for competing transaction to block on PostgreSQL holder PID ${holderPid}.`);
  }

  /**
   * Holds a PostgreSQL FOR UPDATE lock on vacancy_requests in prismaB, starts `waiter` on prismaA,
   * asserts `waiter` genuinely blocks on this exact holder PID via pg_blocking_pids(pid), then runs
   * `releaseAction` inside the holding transaction before committing so the waiter observes the committed state.
   */
  async function runSerializedRace<T>(
    requestId: string,
    releaseAction: (tx: Prisma.TransactionClient) => Promise<void>,
    waiter: () => Promise<T>,
  ): Promise<PromiseSettledResult<T>> {
    let holderPid = 0;
    let signalLocked!: () => void;
    let releaseHold!: () => void;
    const lockedPromise = new Promise<void>((resolve) => { signalLocked = resolve; });
    const holdPromise = new Promise<void>((resolve) => { releaseHold = resolve; });

    const holder = prismaB.$transaction(async (tx) => {
      const pidRows = await tx.$queryRaw<Array<{ pid: number }>>(Prisma.sql`SELECT pg_backend_pid()::int AS pid`);
      holderPid = pidRows[0]!.pid;
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "vacancy_requests" WHERE "id" = ${requestId}::uuid AND "organizationId" = ${ORG}::uuid FOR UPDATE`,
      );
      signalLocked();
      await holdPromise;
      await releaseAction(tx);
    }, { timeout: 15000 });

    await lockedPromise;
    let waiterSettled = false;
    let earlyWaiterResult: PromiseSettledResult<T> | undefined;
    const waiterPromise = waiter().then(
      (value): PromiseSettledResult<T> => {
        waiterSettled = true;
        earlyWaiterResult = { status: 'fulfilled', value };
        return earlyWaiterResult;
      },
      (reason): PromiseSettledResult<T> => {
        waiterSettled = true;
        earlyWaiterResult = { status: 'rejected', reason };
        return earlyWaiterResult;
      },
    );
    try {
      await Promise.race([
        waitForBlockedByPid(prismaA, holderPid),
        waiterPromise.then(() => {
          throw new Error(`Waiter completed before blocking on PostgreSQL lock: ${JSON.stringify(earlyWaiterResult)}`);
        }),
      ]);
      if (waiterSettled) {
        throw new Error(`Waiter completed before releasing lock: ${JSON.stringify(earlyWaiterResult)}`);
      }
    } finally {
      releaseHold();
      await holder;
    }
    return waiterPromise;
  }

  async function makeRequest(status = 'Approved', extra: Record<string, unknown> = {}) {
    const id = randomUUID();
    await prismaA.vacancyRequest.create({
      data: {
        id,
        organizationId: ORG,
        branchId: ids.branch!,
        positionId: ids.position!,
        requesterId: ids.manager!,
        requestCode: `B3LK-${tag}-${id.slice(0, 11)}`,
        status,
        requestedHeadcount: 2,
        budgetMin: 10000,
        budgetMax: 14000,
        budgetCurrency: 'EGP',
        targetFillDate: new Date('2031-05-01T00:00:00Z'),
        assignedEmployeeId: ids.owner!,
        ...extra,
      },
    });
    return id;
  }

  async function makeActiveJob() {
    const reqId = await makeRequest('Approved');
    const activated = await vacanciesA.activateRequest(reqId, ORG, ids.manager!, {});
    return { reqId, job: activated.vacancy! };
  }

  async function makeCandidate() {
    const id = randomUUID();
    await prismaA.candidate.create({
      data: {
        id,
        organizationId: ORG,
        candidateCode: `B3LC-${tag}-${id.slice(0, 11)}`,
        firstName: 'Test',
        lastName: 'Candidate',
        email: `${id}@b3lc.test`,
        phone: '+201000000000',
      },
    });
    return id;
  }

  async function makeApplication(vacancyId: string, stage = 'Interview') {
    const candidateId = await makeCandidate();
    const id = randomUUID();
    await prismaA.application.create({
      data: {
        id,
        organizationId: ORG,
        applicationCode: `B3LA-${tag}-${id.slice(0, 11)}`,
        vacancyId,
        candidateId,
        stage,
        primaryRecruiterId: ids.owner!,
      },
    });
    return { id, candidateId };
  }

  beforeAll(async () => {
    prismaA = new PrismaService({ datasources: { db: { url } } });
    prismaB = new PrismaService({ datasources: { db: { url } } });
    const notifications = new NotificationsService(prismaA, {} as never);
    const notificationsB = new NotificationsService(prismaB, {} as never);
    const accessControl = new AccessControlService(prismaA);
    const accessControlB = new AccessControlService(prismaB);
    const audit = new AuditService(prismaA);
    vacanciesA = new VacancyCoreService(new PrismaVacancyCoreRepository(prismaA), prismaA, notifications);
    vacanciesB = new VacancyCoreService(new PrismaVacancyCoreRepository(prismaB), prismaB, notificationsB);
    interviews = new InterviewsService(prismaA, notifications, accessControl);
    selfSchedule = new SelfScheduleService(prismaA, notifications, accessControl);
    selfScheduleB = new SelfScheduleService(prismaB, notificationsB, accessControlB);
    offers = new OffersService(prismaA, notifications, accessControl);
    hiring = new HiringService(prismaA, audit, accessControl);
    applications = new ApplicationsService(prismaA, {} as never, {} as EmailTemplatesService, accessControl);

    ids.branch = (await prismaA.branch.findFirstOrThrow({ where: { organizationId: ORG } })).id;
    ids.position = (await prismaA.position.findFirstOrThrow({ where: { organizationId: ORG } })).id;
    const recruiterRole = await prismaA.role.findFirstOrThrow({ where: { code: 'RECRUITER' } });
    const hmRole = await prismaA.role.findFirstOrThrow({ where: { code: 'HIRING_MANAGER' } });
    const adminRole = await prismaA.role.findFirstOrThrow({ where: { code: 'ADMINISTRATOR' } });
    for (const [key, roleId] of [['boss', hmRole.id], ['manager', hmRole.id], ['owner', recruiterRole.id], ['admin', adminRole.id]] as const) {
      ids[key] = randomUUID();
      await prismaA.user.create({
        data: {
          id: ids[key],
          organizationId: ORG,
          email: `${key}-${tag}@b3lc.test`,
          emailNormalized: `${key}-${tag}@b3lc.test`,
          displayName: `B3LC ${key}`,
          passwordHash: 'x',
          userRoles: { create: { roleId } },
        },
      });
    }
    await prismaA.user.update({ where: { id: ids.manager }, data: { managerId: ids.boss } });
    await prismaA.user.update({ where: { id: ids.owner }, data: { managerId: ids.manager } });

    const existingEmailTemplate = await prismaA.emailTemplate.findFirst({ where: { organizationId: ORG, category: 'Offer', status: 'Active' } });
    if (existingEmailTemplate) {
      ids.emailTemplate = existingEmailTemplate.id;
    } else {
      ids.emailTemplate = (await prismaA.emailTemplate.create({
        data: {
          organizationId: ORG,
          name: `B3LC Offer ${tag}`,
          category: 'Offer',
          subject: 'Offer {{offerCode}}',
          bodyTemplate: 'Hello {{candidateName}}',
          status: 'Active',
        },
      })).id;
    }
  });

  afterAll(async () => {
    await prismaA?.$disconnect();
    await prismaB?.$disconnect();
  });

  it('serializes cancel vs interview creation (both orders)', async () => {
    // Order 1: cancel commits first -> createInterview blocks on lock and rejects.
    const { reqId: r1, job: j1 } = await makeActiveJob();
    const { id: app1 } = await makeApplication(j1.id, 'Interview');
    const createRes = await runSerializedRace(
      r1,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: r1 }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
        await tx.vacancy.update({ where: { id: j1.id }, data: { status: 'Closed' } });
        await tx.application.update({ where: { id: app1 }, data: { stage: 'Rejected', rejectionReason: 'Requisition cancelled', version: { increment: 1 } } });
      },
      () => interviews.createInterview(ORG, {
        applicationId: app1,
        interviewType: 'Technical',
        scheduledStart: futureIso(10, 9),
        scheduledEnd: futureIso(10, 10),
        attendeeUserIds: [ids.owner!],
        allowConflict: true,
      }),
    );
    expect(createRes.status).toBe('rejected');
    expect(await prismaA.interview.count({ where: { applicationId: app1 } })).toBe(0);

    // Order 2: interview creation commits first -> cancelRequest blocks on lock and rejects COMMITMENTS_UNRESOLVED.
    const { reqId: r2, job: j2 } = await makeActiveJob();
    const { id: app2 } = await makeApplication(j2.id, 'Interview');
    const cancelRes = await runSerializedRace(
      r2,
      async (tx) => {
        await tx.interview.create({
          data: {
            organizationId: ORG,
            interviewCode: `B3LI-${randomUUID().slice(0, 10)}`,
            applicationId: app2,
            title: 'Competing interview',
            interviewType: 'Technical',
            scheduledStart: new Date(futureIso(11, 10)),
            scheduledEnd: new Date(futureIso(11, 11)),
            status: 'Scheduled',
          },
        });
      },
      () => vacanciesA.cancelRequest(r2, ORG, ids.manager!, 'Budget withdrawn'),
    );
    expect(cancelRes.status).toBe('rejected');
    if (cancelRes.status === 'rejected') {
      expect(cancelRes.reason).toMatchObject({ response: { code: 'COMMITMENTS_UNRESOLVED' } });
    }
    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: r2 } })).status).toBe('Converted to Vacancy');
  });

  it('serializes cancel vs candidate self-scheduling', async () => {
    const { reqId, job } = await makeActiveJob();
    const { id: appId } = await makeApplication(job.id, 'Interview');
    const token = selfSchedule.signPayload({
      applicationId: appId,
      organizationId: ORG,
      title: 'Self-scheduled Technical',
      interviewType: 'Technical',
      durationMinutes: 60,
      attendeeUserIds: [ids.owner!],
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      nonce: randomUUID(),
    });
    const res = await runSerializedRace(
      reqId,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: reqId }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
        await tx.vacancy.update({ where: { id: job.id }, data: { status: 'Closed' } });
        await tx.application.update({ where: { id: appId }, data: { stage: 'Rejected', rejectionReason: 'Requisition cancelled', version: { increment: 1 } } });
      },
      () => selfSchedule.bookSelfSchedule(token, { selectedSlot: futureIso(12, 11), candidateNotes: 'Synthetic' }),
    );
    expect(res.status).toBe('rejected');
    expect(await prismaA.interview.count({ where: { applicationId: appId } })).toBe(0);
  });

  it('serializes cancel vs offer send and offer acceptance (both orders)', async () => {
    // Cancel wins before sendOffer.
    const { reqId: r1, job: j1 } = await makeActiveJob();
    const { id: app1 } = await makeApplication(j1.id, 'Offer');
    const offer1 = await prismaA.offer.create({
      data: { organizationId: ORG, applicationId: app1, offerCode: `B3LO-${randomUUID().slice(0, 8)}`, status: 'Approved' },
    });
    const v1 = await prismaA.offerVersion.create({
      data: {
        offerId: offer1.id,
        versionNumber: 1,
        status: 'Approved',
        approvalStatus: 'Approved',
        monthlyPackage: 10000,
        proposedJoiningDate: new Date(futureIso(30)),
      },
    });
    await prismaA.offer.update({ where: { id: offer1.id }, data: { currentVersionId: v1.id } });

    const sendRes = await runSerializedRace(
      r1,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: r1 }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
        await tx.vacancy.update({ where: { id: j1.id }, data: { status: 'Closed' } });
        await tx.application.update({ where: { id: app1 }, data: { stage: 'Rejected', rejectionReason: 'Requisition cancelled', version: { increment: 1 } } });
      },
      () => offers.sendOffer(asAdmin(), offer1.id, { channel: 'email', templateId: ids.emailTemplate! }),
    );
    expect(sendRes.status).toBe('rejected');
    expect((await prismaA.offer.findUniqueOrThrow({ where: { id: offer1.id } })).status).toBe('Approved');

    // Offer sent commits before cancel -> cancel rejects COMMITMENTS_UNRESOLVED.
    const { reqId: r2, job: j2 } = await makeActiveJob();
    const { id: app2 } = await makeApplication(j2.id, 'Offer');
    const offer2 = await prismaA.offer.create({
      data: { organizationId: ORG, applicationId: app2, offerCode: `B3LO2-${randomUUID().slice(0, 7)}`, status: 'Approved' },
    });
    const cancelAfterOffer = await runSerializedRace(
      r2,
      async (tx) => {
        await tx.offer.update({ where: { id: offer2.id }, data: { status: 'Sent' } });
      },
      () => vacanciesA.cancelRequest(r2, ORG, ids.manager!, 'Budget withdrawn'),
    );
    expect(cancelAfterOffer.status).toBe('rejected');
    if (cancelAfterOffer.status === 'rejected') {
      expect(cancelAfterOffer.reason).toMatchObject({ response: { code: 'COMMITMENTS_UNRESOLVED' } });
    }

    // Cancel wins before offer acceptance.
    const { reqId: r3, job: j3 } = await makeActiveJob();
    const { id: app3 } = await makeApplication(j3.id, 'Offer');
    const offer3 = await prismaA.offer.create({
      data: { organizationId: ORG, applicationId: app3, offerCode: `B3LO3-${randomUUID().slice(0, 7)}`, status: 'Sent' },
    });
    const v3 = await prismaA.offerVersion.create({
      data: { offerId: offer3.id, versionNumber: 1, status: 'Sent', approvalStatus: 'Approved', monthlyPackage: 10000 },
    });
    await prismaA.offer.update({ where: { id: offer3.id }, data: { currentVersionId: v3.id } });
    const acceptRes = await runSerializedRace(
      r3,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: r3 }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
        await tx.vacancy.update({ where: { id: j3.id }, data: { status: 'Closed' } });
        await tx.application.update({ where: { id: app3 }, data: { stage: 'Rejected', rejectionReason: 'Requisition cancelled', version: { increment: 1 } } });
      },
      () => offers.updateOfferStatus(asAdmin(), offer3.id, { status: 'Accepted' }),
    );
    expect(acceptRes.status).toBe('rejected');
    expect((await prismaA.offer.findUniqueOrThrow({ where: { id: offer3.id } })).status).toBe('Sent');
  });

  it('serializes cancel vs final hiring approval (Awaiting Joining)', async () => {
    const { reqId, job } = await makeActiveJob();
    const { id: appId } = await makeApplication(job.id, 'Pre-Hire');
    const offer = await prismaA.offer.create({
      data: { organizationId: ORG, applicationId: appId, offerCode: `B3LH-${randomUUID().slice(0, 8)}`, status: 'Accepted' },
    });
    const hiringCase = await prismaA.hiringCase.create({
      data: { organizationId: ORG, applicationId: appId, offerId: offer.id, status: 'Pending Final Approval', ownerUserId: ids.owner! },
    });
    const approval = await prismaA.hiringCaseApproval.create({
      data: { hiringCaseId: hiringCase.id, roleCode: 'FINAL_HIRING_APPROVER', status: 'Pending' },
    });

    const approveRes = await runSerializedRace(
      reqId,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: reqId }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
        await tx.vacancy.update({ where: { id: job.id }, data: { status: 'Closed' } });
        await tx.application.update({ where: { id: appId }, data: { stage: 'Rejected', rejectionReason: 'Requisition cancelled', version: { increment: 1 } } });
      },
      () => hiring.decideFinalApproval(ORG, hiringCase.id, { decision: 'Approve', comment: 'Synthetic' }, asAdmin()),
    );
    expect(approveRes.status).toBe('rejected');
    expect((await prismaA.hiringCase.findUniqueOrThrow({ where: { id: hiringCase.id } })).status).toBe('Pending Final Approval');
    expect((await prismaA.hiringCaseApproval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('Pending');
  });

  it('serializes cancel vs application create and reopen', async () => {
    // Cancel wins before createApplication.
    const { reqId: r1, job: j1 } = await makeActiveJob();
    const cand1 = await makeCandidate();
    const createAppRes = await runSerializedRace(
      r1,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: r1 }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
        await tx.vacancy.update({ where: { id: j1.id }, data: { status: 'Closed' } });
      },
      () => applications.createApplication(ORG, { vacancyId: j1.id, candidateId: cand1, source: 'Direct' }, asAdmin()),
    );
    expect(createAppRes.status).toBe('rejected');
    expect(await prismaA.application.count({ where: { vacancyId: j1.id } })).toBe(0);

    // Cancel wins before reopening a Rejected application.
    const { reqId: r2, job: j2 } = await makeActiveJob();
    const { id: app2 } = await makeApplication(j2.id, 'Rejected');
    const reopenRes = await runSerializedRace(
      r2,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: r2 }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
        await tx.vacancy.update({ where: { id: j2.id }, data: { status: 'Closed' } });
      },
      () => applications.updateStage(
        ORG,
        app2,
        ids.manager!,
        { stage: 'Applied', expectedStage: 'Rejected', expectedVersion: 1, reason: 'Reconsider candidate' },
        asAdmin(),
      ),
    );
    expect(reopenRes.status).toBe('rejected');
    expect((await prismaA.application.findUniqueOrThrow({ where: { id: app2 } })).stage).toBe('Rejected');
  });

  it('serializes cancel vs activate, cancel vs reject, cancel vs cancel, and close vs target update', async () => {
    // Cancel vs Activate: cancel wins -> activate fails REQUISITION_CANCELLED.
    const approvedReq = await makeRequest('Approved');
    const activateRes = await runSerializedRace(
      approvedReq,
      async (tx) => {
        await tx.vacancyRequest.update({ where: { id: approvedReq }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
      },
      () => vacanciesA.activateRequest(approvedReq, ORG, ids.manager!, {}),
    );
    expect(activateRes.status).toBe('rejected');
    expect(await prismaA.vacancy.count({ where: { vacancyRequestId: approvedReq } })).toBe(0);

    // Cancel vs Reject: cancel wins -> reject fails cleanly without overwriting Cancelled.
    const pendingReq = await makeRequest('Pending Approval');
    await prismaA.vacancyRequestApproval.create({
      data: { vacancyRequestId: pendingReq, revision: 1, step: 1, roleCode: 'HIRING_MANAGER', assigneeUserId: ids.boss!, status: 'Pending' },
    });
    const rejectRes = await runSerializedRace(
      pendingReq,
      async (tx) => {
        await tx.vacancyRequestApproval.updateMany({ where: { vacancyRequestId: pendingReq, status: 'Pending' }, data: { status: 'Rejected', comment: 'Cancelled' } });
        await tx.vacancyRequest.update({ where: { id: pendingReq }, data: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: 'Budget withdrawn' } });
      },
      () => vacanciesA.rejectRequest(pendingReq, ORG, ids.boss!, ['HIRING_MANAGER'], { comment: 'Rejecting late' }),
    );
    expect(rejectRes.status).toBe('rejected');
    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: pendingReq } })).status).toBe('Cancelled');

    // Parallel cancel x cancel: exactly one effective close & one cancel audit log.
    const { reqId: dupReq, job: dupJob } = await makeActiveJob();
    const [c1, c2] = await Promise.all([
      vacanciesA.cancelRequest(dupReq, ORG, ids.manager!, 'Budget withdrawn'),
      vacanciesB.cancelRequest(dupReq, ORG, ids.manager!, 'Budget withdrawn'),
    ]);
    expect([c1.idempotent, c2.idempotent].sort()).toEqual([false, true]);
    expect(await prismaA.vacancyStatusHistory.count({ where: { vacancyId: dupJob.id, toStatus: 'Closed' } })).toBe(1);
    expect(await prismaA.auditLog.count({ where: { entityId: dupReq, action: 'VACANCY_REQUEST_CANCEL' } })).toBe(1);

    // Close vs Target update: close wins -> target update fails JOB_NOT_EDITABLE.
    const { reqId: closeReq, job: closeJob } = await makeActiveJob();
    const targetRes = await runSerializedRace(
      closeReq,
      async (tx) => {
        await tx.vacancy.update({ where: { id: closeJob.id }, data: { status: 'Closed' } });
        await tx.vacancyStatusHistory.create({ data: { vacancyId: closeJob.id, fromStatus: 'Open', toStatus: 'Closed', reason: 'Position no longer needed', changedById: ids.manager! } });
      },
      () => vacanciesA.updateRequisitionTarget(closeReq, ORG, ids.manager!, { seats: 5, reason: 'Racing seat change' }),
    );
    expect(targetRes.status).toBe('rejected');
    if (targetRes.status === 'rejected') {
      expect(targetRes.reason).toMatchObject({ status: 409, response: { code: 'JOB_NOT_EDITABLE' } });
    }
    expect((await prismaA.vacancy.findUniqueOrThrow({ where: { id: closeJob.id } })).approvedHeadcount).toBe(2);
    expect(await prismaA.auditLog.count({ where: { entityId: closeReq, action: 'REQUISITION_TARGET_UPDATE' } })).toBe(0);
  });

  it('rolls back entire cancellation when audit write fails or an application version changes mid-flight', async () => {
    const { reqId, job } = await makeActiveJob();
    const { id: app1 } = await makeApplication(job.id, 'Applied');
    const { id: app2 } = await makeApplication(job.id, 'Screening');

    // Wrap $transaction to inject a failure right at auditLog.create after apps/vacancy/req were mutated.
    const failingPrisma = new Proxy(prismaA, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>, opts?: unknown) =>
            target.$transaction(async (tx) => {
              const wrappedTx = new Proxy(tx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'auditLog') {
                    return {
                      create: async () => {
                        throw new Error('Injected audit failure');
                      },
                    };
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return fn(wrappedTx);
            }, opts as Parameters<typeof target.$transaction>[1]);
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const failingService = new VacancyCoreService(new PrismaVacancyCoreRepository(failingPrisma), failingPrisma, new NotificationsService(prismaA, {} as never));
    await expect(failingService.cancelRequest(reqId, ORG, ids.manager!, 'Budget withdrawn')).rejects.toThrow('Injected audit failure');

    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: reqId } })).status).toBe('Converted to Vacancy');
    expect((await prismaA.vacancy.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('Open');
    expect((await prismaA.application.findUniqueOrThrow({ where: { id: app1 } }))).toMatchObject({ stage: 'Applied', version: 1, rejectionReason: null });
    expect((await prismaA.application.findUniqueOrThrow({ where: { id: app2 } }))).toMatchObject({ stage: 'Screening', version: 1, rejectionReason: null });
    expect(await prismaA.applicationStatusHistory.count({ where: { applicationId: { in: [app1, app2] } } })).toBe(0);
    expect(await prismaA.vacancyStatusHistory.count({ where: { vacancyId: job.id, toStatus: 'Closed' } })).toBe(0);
    expect(await prismaA.auditLog.count({ where: { entityId: reqId, action: 'VACANCY_REQUEST_CANCEL' } })).toBe(0);

    // Same-stage version mismatch triggers APPLICATION_CHANGED and rolls back cleanly.
    const racingPrisma = new Proxy(prismaA, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>, opts?: unknown) =>
            target.$transaction(async (tx) => {
              let bumped = false;
              const wrappedTx = new Proxy(tx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'application') {
                    return new Proxy(txTarget.application, {
                      get(appTarget, appProp, appReceiver) {
                        if (appProp === 'updateMany') {
                          return async (args: Parameters<typeof appTarget.updateMany>[0]) => {
                            if (!bumped) {
                              bumped = true;
                              return { count: 0 };
                            }
                            return appTarget.updateMany(args);
                          };
                        }
                        return Reflect.get(appTarget, appProp, appReceiver);
                      },
                    });
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return fn(wrappedTx);
            }, opts as Parameters<typeof target.$transaction>[1]);
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const racingService = new VacancyCoreService(new PrismaVacancyCoreRepository(racingPrisma), racingPrisma, new NotificationsService(prismaA, {} as never));
    await expect(racingService.cancelRequest(reqId, ORG, ids.manager!, 'Budget withdrawn')).rejects.toMatchObject({
      status: 409,
      response: { code: 'APPLICATION_CHANGED' },
    });
    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: reqId } })).status).toBe('Converted to Vacancy');
    expect((await prismaA.vacancy.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('Open');
    expect((await prismaA.application.findUniqueOrThrow({ where: { id: app1 } }))).toMatchObject({ stage: 'Applied', version: 1 });
    expect((await prismaA.application.findUniqueOrThrow({ where: { id: app2 } }))).toMatchObject({ stage: 'Screening', version: 1 });
  });

  it('enforces P1-A..P1-C: DELETE blocks unresolved commitments, activation rejects stale draft edits, and target re-checks auth under lock', async () => {
    // P1-A: DELETE /vacancies/:id with 0 open apps + unresolved interview on a Rejected app returns 409 COMMITMENTS_UNRESOLVED.
    const { reqId: delReq, job: delJob } = await makeActiveJob();
    const { id: rejectedApp } = await makeApplication(delJob.id, 'Rejected');
    await prismaA.interview.create({
      data: {
        organizationId: ORG,
        interviewCode: `B3LD-${randomUUID().slice(0, 10)}`,
        applicationId: rejectedApp,
        title: 'Still scheduled on rejected app',
        interviewType: 'Technical',
        scheduledStart: new Date(futureIso(15, 10)),
        scheduledEnd: new Date(futureIso(15, 11)),
        status: 'Scheduled',
      },
    });
    await expect(
      vacanciesA.deleteVacancy(delJob.id, ORG, asAdmin(), { reason: 'Position no longer needed' }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'COMMITMENTS_UNRESOLVED', counts: { interviews: 1 } } });
    expect((await prismaA.vacancy.findUniqueOrThrow({ where: { id: delJob.id } })).status).toBe('Open');
    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: delReq } })).status).toBe('Converted to Vacancy');

    // P1-B: Same-status Draft edit commits while activation waits -> 409 REQUISITION_CHANGED, zero vacancy created.
    const draftReq = await makeRequest('Draft');
    const staleActivate = await runSerializedRace(
      draftReq,
      async (tx) => {
        await tx.vacancyRequest.update({
          where: { id: draftReq },
          data: { requestedHeadcount: 9, updatedAt: new Date(Date.now() + 5000) },
        });
      },
      () => vacanciesA.activateRequest(draftReq, ORG, ids.manager!, {}),
    );
    expect(staleActivate.status).toBe('rejected');
    if (staleActivate.status === 'rejected') {
      expect(staleActivate.reason).toMatchObject({ status: 409, response: { code: 'REQUISITION_CHANGED' } });
    }
    expect(await prismaA.vacancy.count({ where: { vacancyRequestId: draftReq } })).toBe(0);
    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: draftReq } })).status).toBe('Draft');

    // P1-C: Removing boss -> manager reporting line while target update waits -> 403 FORBIDDEN, zero mutations.
    const { reqId: authReq, job: authJob } = await makeActiveJob();
    const origMgr = (await prismaA.user.findUniqueOrThrow({ where: { id: ids.manager! } })).managerId;
    try {
      const revokedTarget = await runSerializedRace(
        authReq,
        async (tx) => {
          await tx.user.update({ where: { id: ids.manager! }, data: { managerId: null } });
        },
        () => vacanciesA.updateRequisitionTarget(authReq, ORG, ids.boss!, { seats: 6, dueDate: '2032-01-01', reason: 'Stale boss edit' }),
      );
      expect(revokedTarget.status).toBe('rejected');
      if (revokedTarget.status === 'rejected') {
        expect(revokedTarget.reason).toMatchObject({ status: 403, response: { code: 'FORBIDDEN' } });
      }
      expect((await prismaA.vacancy.findUniqueOrThrow({ where: { id: authJob.id } })).approvedHeadcount).toBe(2);
      expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: authReq } })).targetFillDate?.toISOString().slice(0, 10)).toBe('2031-05-01');
      expect(await prismaA.auditLog.count({ where: { entityId: authReq, action: 'REQUISITION_TARGET_UPDATE' } })).toBe(0);
    } finally {
      await prismaA.user.update({ where: { id: ids.manager! }, data: { managerId: origMgr } });
    }
  });

  it('serializes real service-vs-service races with observed PostgreSQL blocking and exact conflict errors', async () => {
    function expectExactConflict(
      result: PromiseSettledResult<unknown>,
      opts: { code?: string; message?: RegExp },
    ): void {
      expect(result.status).toBe('rejected');
      if (result.status !== 'rejected') return;
      const err = result.reason;
      expect(err).toBeInstanceOf(ConflictException);
      expect(err).toMatchObject({ status: 409 });
      if (err instanceof Error) {
        expect(err.message).not.toMatch(/deadlock|40P01|P2034|timeout|timed out/i);
      }
      if (opts.code) {
        expect(err).toMatchObject({ response: { code: opts.code } });
      }
      if (opts.message) {
        const msg = err instanceof Error ? err.message : String(err);
        expect(msg).toMatch(opts.message);
      }
    }

    function wrapPrismaWithTxBarrier(
      base: PrismaService,
      hooks: {
        onPid?: (pid: number) => void;
        pauseBeforeCommit?: (pid: number) => Promise<void>;
      },
    ): PrismaService {
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === '$transaction') {
            return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>, opts?: unknown) =>
              target.$transaction(async (tx) => {
                const pidRows = await tx.$queryRaw<Array<{ pid: number }>>(
                  Prisma.sql`SELECT pg_backend_pid()::int AS pid`,
                );
                const pid = pidRows[0]!.pid;
                hooks.onPid?.(pid);
                const result = await fn(tx);
                if (hooks.pauseBeforeCommit) {
                  await hooks.pauseBeforeCommit(pid);
                }
                return result;
              }, { ...(typeof opts === 'object' && opts !== null ? opts : {}), timeout: 15000 } as Parameters<typeof target.$transaction>[1]);
          }
          return Reflect.get(target, prop, receiver);
        },
      });
    }

    async function waitForExactPairBlocked(holderPid: number, waiterPid: number): Promise<void> {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const rows = await prismaA.$queryRaw<Array<{ cnt: bigint }>>(
          Prisma.sql`
            SELECT COUNT(*)::bigint AS cnt
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND state = 'active'
              AND pid = ${waiterPid}::int
              AND ${holderPid}::int = ANY(pg_blocking_pids(pid))
          `,
        );
        if (Number(rows[0]?.cnt ?? 0) > 0) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for waiter PID ${waiterPid} to block on holder PID ${holderPid}.`);
    }

    async function runServiceBarrierRace<H, W>(
      runHolder: (wrap: (base: PrismaService) => PrismaService) => Promise<H>,
      runWaiter: (wrap: (base: PrismaService) => PrismaService) => Promise<W>,
    ): Promise<{ holder: PromiseSettledResult<H>; waiter: PromiseSettledResult<W> }> {
      let holderPid = 0;
      let waiterPid = 0;
      let signalHolderReady!: () => void;
      let releaseHolder!: () => void;
      const holderReady = new Promise<void>((resolve) => { signalHolderReady = resolve; });
      const holdPromise = new Promise<void>((resolve) => { releaseHolder = resolve; });

      let waiterSettled = false;
      let earlyWaiter: PromiseSettledResult<W> | undefined;

      const holderPromise = runHolder((base) =>
        wrapPrismaWithTxBarrier(base, {
          pauseBeforeCommit: async (pid) => {
            holderPid = pid;
            signalHolderReady();
            await holdPromise;
          },
        }),
      ).then(
        (value): PromiseSettledResult<H> => ({ status: 'fulfilled', value }),
        (reason): PromiseSettledResult<H> => ({ status: 'rejected', reason }),
      );

      await holderReady;
      const waiterPromise = runWaiter((base) =>
        wrapPrismaWithTxBarrier(base, {
          onPid: (pid) => { waiterPid = pid; },
        }),
      ).then(
        (value): PromiseSettledResult<W> => {
          waiterSettled = true;
          earlyWaiter = { status: 'fulfilled', value };
          return earlyWaiter;
        },
        (reason): PromiseSettledResult<W> => {
          waiterSettled = true;
          earlyWaiter = { status: 'rejected', reason };
          return earlyWaiter;
        },
      );

      try {
        await Promise.race([
          (async () => {
            const pidDeadline = Date.now() + 5000;
            while (waiterPid === 0 && Date.now() < pidDeadline) {
              await new Promise((r) => setTimeout(r, 10));
            }
            if (waiterPid === 0) {
              throw new Error('Waiter transaction did not start before timeout.');
            }
            await waitForExactPairBlocked(holderPid, waiterPid);
          })(),
          waiterPromise.then(() => {
            throw new Error(`Waiter completed before blocking on holder PID ${holderPid}: ${JSON.stringify(earlyWaiter)}`);
          }),
        ]);
        if (waiterSettled) {
          throw new Error(`Waiter settled before holder released: ${JSON.stringify(earlyWaiter)}`);
        }
      } finally {
        releaseHolder();
      }

      const [holder, waiter] = await Promise.all([holderPromise, waiterPromise]);
      return { holder, waiter };
    }

    const makeVacancies = (db: PrismaService) =>
      new VacancyCoreService(new PrismaVacancyCoreRepository(db), db, new NotificationsService(db, {} as never));
    const makeInterviews = (db: PrismaService) =>
      new InterviewsService(db, new NotificationsService(db, {} as never), new AccessControlService(db));
    const makeSelfSchedule = (db: PrismaService) =>
      new SelfScheduleService(db, new NotificationsService(db, {} as never), new AccessControlService(db));

    // 1. Real cancelRequest (holder) vs real createInterview (waiter) -> exact REQUISITION_CANCELLED.
    const { reqId: rCancelInt, job: jCancelInt } = await makeActiveJob();
    const { id: appCancelInt } = await makeApplication(jCancelInt.id, 'Interview');
    const race1 = await runServiceBarrierRace(
      (wrap) => makeVacancies(wrap(prismaA)).cancelRequest(rCancelInt, ORG, ids.manager!, 'Budget withdrawn'),
      (wrap) => makeInterviews(wrap(prismaB)).createInterview(ORG, {
        applicationId: appCancelInt,
        interviewType: 'Technical',
        scheduledStart: futureIso(20, 8),
        scheduledEnd: futureIso(20, 9),
        attendeeUserIds: [ids.owner!],
        allowConflict: true,
      }),
    );
    expect(race1.holder.status).toBe('fulfilled');
    expectExactConflict(race1.waiter, { code: 'REQUISITION_CANCELLED' });
    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: rCancelInt } })).status).toBe('Cancelled');
    expect(await prismaA.interview.count({ where: { applicationId: appCancelInt, status: 'Scheduled' } })).toBe(0);

    // 2. Real cancelRequest (holder) vs real bookSelfSchedule (waiter) -> exact REQUISITION_CANCELLED.
    const { reqId: rCancelSelf, job: jCancelSelf } = await makeActiveJob();
    const { id: appCancelSelf } = await makeApplication(jCancelSelf.id, 'Interview');
    const cancelSelfToken = selfScheduleB.signPayload({
      applicationId: appCancelSelf,
      organizationId: ORG,
      title: `Self race ${tag}`,
      interviewType: 'Technical',
      durationMinutes: 60,
      attendeeUserIds: [ids.owner!],
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      nonce: randomUUID(),
    });
    const race2 = await runServiceBarrierRace(
      (wrap) => makeVacancies(wrap(prismaA)).cancelRequest(rCancelSelf, ORG, ids.manager!, 'Budget withdrawn'),
      (wrap) => makeSelfSchedule(wrap(prismaB)).bookSelfSchedule(cancelSelfToken, {
        selectedSlot: futureIso(21, 9),
        candidateNotes: 'Synthetic race',
      }),
    );
    expect(race2.holder.status).toBe('fulfilled');
    expectExactConflict(race2.waiter, { code: 'REQUISITION_CANCELLED' });
    expect((await prismaA.vacancyRequest.findUniqueOrThrow({ where: { id: rCancelSelf } })).status).toBe('Cancelled');
    expect(await prismaA.interview.count({ where: { applicationId: appCancelSelf, status: 'Scheduled' } })).toBe(0);

    // 3. Independent requisitions sharing the same interviewer and slot:
    //    proves step-5 advisory lock contention independently of step-1 lifecycle locks.
    const { job: jIndA } = await makeActiveJob();
    const { job: jIndB } = await makeActiveJob();
    const { id: appIndA } = await makeApplication(jIndA.id, 'Interview');
    const { id: appIndB } = await makeApplication(jIndB.id, 'Interview');
    const indStart = futureIso(22, 11);
    const indEnd = futureIso(22, 12);
    const indToken = selfScheduleB.signPayload({
      applicationId: appIndB,
      organizationId: ORG,
      title: `Ind self ${tag}`,
      interviewType: 'Technical',
      durationMinutes: 60,
      attendeeUserIds: [ids.owner!],
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      nonce: randomUUID(),
    });
    const race3 = await runServiceBarrierRace(
      (wrap) => makeInterviews(wrap(prismaA)).createInterview(ORG, {
        applicationId: appIndA,
        title: `Ind manual ${tag}`,
        interviewType: 'Technical',
        scheduledStart: indStart,
        scheduledEnd: indEnd,
        attendeeUserIds: [ids.owner!],
      }),
      (wrap) => makeSelfSchedule(wrap(prismaB)).bookSelfSchedule(indToken, {
        selectedSlot: indStart,
        candidateNotes: 'Synthetic advisory race',
      }),
    );
    expect(race3.holder.status).toBe('fulfilled');
    expectExactConflict(race3.waiter, { message: /slot is no longer available/i });
    expect(await prismaA.interview.count({
      where: {
        organizationId: ORG,
        applicationId: { in: [appIndA, appIndB] },
        scheduledStart: new Date(indStart),
        status: { not: 'Cancelled' },
      },
    })).toBe(1);

    // 4a. Level-4 (updateInterview) waits on Level-1..3 + Level-5 (createInterview wins):
    //     asserts exact Reschedule conflict and original interview remains unchanged.
    const { job: jResched1A } = await makeActiveJob();
    const { job: jResched1B } = await makeActiveJob();
    const { id: appResched1A } = await makeApplication(jResched1A.id, 'Interview');
    const { id: appResched1B } = await makeApplication(jResched1B.id, 'Interview');
    const origStart1 = futureIso(23, 8);
    const origEnd1 = futureIso(23, 9);
    const clashStart1 = futureIso(24, 14);
    const clashEnd1 = futureIso(24, 15);
    const initial1 = await interviews.createInterview(ORG, {
      applicationId: appResched1A,
      title: `Resched loses ${tag}`,
      interviewType: 'Technical',
      scheduledStart: origStart1,
      scheduledEnd: origEnd1,
      attendeeUserIds: [ids.owner!],
    });
    const race4a = await runServiceBarrierRace(
      (wrap) => makeInterviews(wrap(prismaB)).createInterview(ORG, {
        applicationId: appResched1B,
        title: `Create wins ${tag}`,
        interviewType: 'Technical',
        scheduledStart: clashStart1,
        scheduledEnd: clashEnd1,
        attendeeUserIds: [ids.owner!],
      }),
      (wrap) => makeInterviews(wrap(prismaA)).updateInterview(ORG, initial1.id, {
        scheduledStart: clashStart1,
        scheduledEnd: clashEnd1,
      }, asAdmin()),
    );
    expect(race4a.holder.status).toBe('fulfilled');
    expectExactConflict(race4a.waiter, { message: /Reschedule conflict:/i });
    const initial1After = await prismaA.interview.findUniqueOrThrow({ where: { id: initial1.id } });
    expect(initial1After.status).toBe('Scheduled');
    expect(initial1After.scheduledStart.toISOString()).toBe(origStart1);
    expect(initial1After.scheduledEnd.toISOString()).toBe(origEnd1);
    expect(await prismaA.interview.count({
      where: {
        organizationId: ORG,
        applicationId: { in: [appResched1A, appResched1B] },
        scheduledStart: new Date(clashStart1),
        status: { not: 'Cancelled' },
      },
    })).toBe(1);

    // 4b. Level-1..3 + Level-5 (createInterview) waits on Level-4 + Level-5 (updateInterview wins):
    //     asserts exact Schedule clash and zero competing interview created.
    const { job: jResched2A } = await makeActiveJob();
    const { job: jResched2B } = await makeActiveJob();
    const { id: appResched2A } = await makeApplication(jResched2A.id, 'Interview');
    const { id: appResched2B } = await makeApplication(jResched2B.id, 'Interview');
    const clashStart2 = futureIso(25, 14);
    const clashEnd2 = futureIso(25, 15);
    const initial2 = await interviews.createInterview(ORG, {
      applicationId: appResched2A,
      title: `Resched wins ${tag}`,
      interviewType: 'Technical',
      scheduledStart: futureIso(26, 8),
      scheduledEnd: futureIso(26, 9),
      attendeeUserIds: [ids.owner!],
    });
    const race4b = await runServiceBarrierRace(
      (wrap) => makeInterviews(wrap(prismaA)).updateInterview(ORG, initial2.id, {
        scheduledStart: clashStart2,
        scheduledEnd: clashEnd2,
      }, asAdmin()),
      (wrap) => makeInterviews(wrap(prismaB)).createInterview(ORG, {
        applicationId: appResched2B,
        title: `Create loses ${tag}`,
        interviewType: 'Technical',
        scheduledStart: clashStart2,
        scheduledEnd: clashEnd2,
        attendeeUserIds: [ids.owner!],
      }),
    );
    expect(race4b.holder.status).toBe('fulfilled');
    expectExactConflict(race4b.waiter, { message: /Schedule clash:/i });
    const initial2After = await prismaA.interview.findUniqueOrThrow({ where: { id: initial2.id } });
    expect(initial2After.status).toBe('Rescheduled');
    expect(initial2After.scheduledStart.toISOString()).toBe(clashStart2);
    expect(await prismaA.interview.count({ where: { applicationId: appResched2B } })).toBe(0);
  });
});
