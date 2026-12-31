/**
 * B3 against a real Postgres (migrated + seeded scratch DB). Skipped unless
 * B3_TEST_DATABASE_URL is set. NEVER point this at production.
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../database/prisma.service';
import { ownedVacancyWhere } from '../job-ownership';
import { VacancyDocumentsService } from '../vacancy-documents.service';
import { JdParserService } from '../jd-parser.service';
import { VacancyCoreService } from '../vacancy-core.service';
import { PrismaVacancyCoreRepository } from '../prisma-vacancy-core.repository';
import { ApplicationsService } from '../../applications/applications.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PublicJobsService } from '../../public-jobs/public-jobs.service';
import { AdminOverrideService } from '../../admin-override/admin-override.service';

const url = process.env.B3_TEST_DATABASE_URL;
const ORG = '10000000-0000-4000-8000-000000000001';
const tag = randomUUID().slice(0, 8);

describe.skipIf(!url)('B3 requisition and job lifecycle (scratch Postgres)', () => {
  let prisma: PrismaService;
  let service: VacancyCoreService;
  let applications: ApplicationsService;
  const ids: Record<string, string> = {};
  const as = (userId: string) => ({ userId, organizationId: ORG, tokenVersion: 0, roleCodes: ['RECRUITER'] });

  async function makeRequest(status = 'Approved', extra: Record<string, unknown> = {}) {
    const branch = await prisma.branch.findFirstOrThrow({ where: { organizationId: ORG } });
    const position = await prisma.position.findFirstOrThrow({ where: { organizationId: ORG } });
    const id = randomUUID();
    await prisma.vacancyRequest.create({ data: {
      id, organizationId: ORG, branchId: branch.id, positionId: position.id, requesterId: ids.manager,
      requestCode: `B3-${tag}-${id.slice(0, 13)}`, status, requestedHeadcount: 2, budgetMin: 10000, budgetMax: 14000, budgetCurrency: 'EGP', targetFillDate: new Date('2026-10-19'),
      jobSummary: 'HRIS developer', ...extra,
    } });
    return id;
  }
  async function makeCandidate() {
    const id = randomUUID();
    await prisma.candidate.create({ data: { id, organizationId: ORG, candidateCode: `B3-${tag}-${id.slice(0, 13)}`, firstName: 'B3', lastName: 'Candidate', email: `${id}@b3.test` } });
    return id;
  }

  beforeAll(async () => {
    prisma = new PrismaService({ datasources: { db: { url } } });
    const repo = new PrismaVacancyCoreRepository(prisma);
    service = new VacancyCoreService(repo, prisma, new NotificationsService(prisma, {} as never));
    applications = new ApplicationsService(prisma, {} as never, {} as never, {} as never);
    const recruiter = await prisma.role.findFirstOrThrow({ where: { code: 'RECRUITER' } });
    const adminRole = await prisma.role.findFirstOrThrow({ where: { code: 'ADMINISTRATOR' } });
    for (const [key, extra] of [['manager', {}], ['owner', {}], ['other', {}], ['inactive', { status: 'Inactive' }], ['admin', {}]] as const) {
      ids[key] = randomUUID();
      await prisma.user.create({ data: {
        id: ids[key], organizationId: ORG, email: `${key}-${tag}@b3.test`, emailNormalized: `${key}-${tag}@b3.test`, displayName: `B3 ${key}`, passwordHash: 'x', ...extra,
        userRoles: { create: { roleId: key === 'admin' ? adminRole.id : recruiter.id } },
      } });
    }
    await prisma.user.update({ where: { id: ids.owner }, data: { managerId: ids.manager } });
    ids.grade = (await prisma.masterDataValue.create({ data: { organizationId: ORG, category: 'grades', code: `G-${tag}`, name: `Grade ${tag}` } })).id;
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  it('requisition takes grade (master data) and an active, non-admin assigned employee', async () => {
    const id = await makeRequest('Draft');
    await expect(service.updateRequest(id, ORG, { gradeId: ids.admin })).rejects.toThrow(BadRequestException);
    await expect(service.updateRequest(id, ORG, { assignedEmployeeId: ids.admin })).rejects.toThrow(/administrator/);
    await expect(service.updateRequest(id, ORG, { assignedEmployeeId: ids.inactive })).rejects.toThrow(/active/);
    const saved = await service.updateRequest(id, ORG, { gradeId: ids.grade, assignedEmployeeId: ids.owner, dueDate: '2026-10-19' });
    expect(saved).toMatchObject({ gradeId: ids.grade, assignedEmployeeId: ids.owner, dueDate: '2026-10-19' });
  });

  it('activating an approved requisition creates its Open job, assigns the employee, writes history; idempotent', async () => {
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const result = await service.activateRequest(id, ORG, ids.manager, {});
    expect(result.vacancy?.status).toBe('Open');
    expect(result.request.status).toBe('Converted to Vacancy');
    expect(result.request.activatedAt).toBeTruthy();
    const job = result.vacancy!;
    ids.job = job.id;
    expect(await prisma.vacancyAssignment.count({ where: { vacancyId: job.id, userId: ids.owner, assignmentKind: 'PRIMARY', isActive: true } })).toBe(1);
    expect(await prisma.vacancyStatusHistory.findMany({ where: { vacancyId: job.id } })).toEqual([expect.objectContaining({ fromStatus: null, toStatus: 'Open', reason: 'Requisition activated' })]);
    const again = await service.activateRequest(id, ORG, ids.manager, {});
    expect(again.idempotent).toBe(true);
    expect(await prisma.notification.findMany({ where: { entityId: job.id } })).toEqual([
      expect.objectContaining({ recipientUserId: ids.owner, entityType: 'Vacancy', type: 'VacancyOpened', message: expect.stringContaining(job.vacancyCode) }),
    ]);
    ids.jobRequest = id;
  });

  it('activation needs a due date and an eligible assignee', async () => {
    const noDate = await makeRequest('Approved', { targetFillDate: null, assignedEmployeeId: ids.owner });
    await expect(service.activateRequest(noDate, ORG, ids.manager, {})).rejects.toThrow(/due date/);
    const noOwner = await makeRequest('Approved');
    await expect(service.activateRequest(noOwner, ORG, ids.manager, {})).rejects.toThrow(/assigned employee/);
    await expect(service.activateRequest(noOwner, ORG, ids.manager, { assignedEmployeeId: ids.admin })).rejects.toThrow(/administrator/);
  });

  it('a Cancelled requisition cannot activate (409)', async () => {
    const id = await makeRequest('Cancelled', { assignedEmployeeId: ids.owner });
    await expect(service.activateRequest(id, ORG, ids.manager, {})).rejects.toThrow(ConflictException);
  });

  it('NEW-3: only the owner or the owner\'s manager closes a job; the requester alone gets 403 JOB_NOT_OWNED', async () => {
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const job = (await service.activateRequest(id, ORG, null, {})).vacancy!;
    await prisma.vacancyRequest.update({ where: { id }, data: { requesterId: ids.other } }); // requester who is not the owner's manager
    const as2 = (userId: string) => ({ userId, organizationId: ORG, tokenVersion: 0, roleCodes: ['RECRUITER'] });
    await expect(service.closeVacancy(job.id, ORG, 'Position no longer needed', as2(ids.other!))).rejects.toMatchObject({ status: 403, response: { code: 'JOB_NOT_OWNED' } });
    expect((await service.closeVacancy(job.id, ORG, 'Position no longer needed', as2(ids.manager!))).status).toBe('Closed');
  });

  it('B2R-1: a skip-level manager (owner -> manager -> skip) can hold the job too', async () => {
    const rec = await prisma.role.findFirstOrThrow({ where: { code: 'RECRUITER' } });
    const skip = randomUUID();
    await prisma.user.create({ data: { id: skip, organizationId: ORG, email: `skip-${tag}@b3.test`, emailNormalized: `skip-${tag}@b3.test`, displayName: 'B3 skip', passwordHash: 'x', userRoles: { create: { roleId: rec.id } } } });
    await prisma.user.update({ where: { id: ids.manager! }, data: { managerId: skip } });
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const job = (await service.activateRequest(id, ORG, null, {})).vacancy!;
    const as2 = (userId: string) => ({ userId, organizationId: ORG, tokenVersion: 0, roleCodes: ['RECRUITER'] });
    expect((await service.holdVacancy(job.id, ORG, 'Hiring freeze', as2(skip))).status).toBe('On Hold');
    await prisma.user.update({ where: { id: ids.manager! }, data: { managerId: null } });
  });

  it('an administrator can never hold, reopen or close a job (even as requester)', async () => {
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner, requesterId: ids.admin });
    const job = (await service.activateRequest(id, ORG, null, {})).vacancy!;
    const admin = { userId: ids.admin!, organizationId: ORG, tokenVersion: 0, roleCodes: ['ADMINISTRATOR'] };
    await expect(service.holdVacancy(job.id, ORG, 'admin hold', admin)).rejects.toThrow(/administrator cannot/);
    await expect(service.closeVacancy(job.id, ORG, 'admin close', admin)).rejects.toThrow(ForbiddenException);
    await service.holdVacancy(job.id, ORG, 'Budget review', as(ids.manager!));
    await expect(service.reopenVacancy(job.id, ORG, 'admin reopen', admin)).rejects.toThrow(/administrator cannot/);
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('On Hold');
  });

  it('requisition label: stored Converted to Vacancy is shown as Active', async () => {
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const result = await service.activateRequest(id, ORG, ids.manager, {});
    expect(result.request.status).toBe('Converted to Vacancy');
    expect(result.request.statusLabel).toBe('Active');
  });

  it('a requisition cannot leave Draft without a due date (400 DUE_DATE_REQUIRED)', async () => {
    const id = await makeRequest('Draft', { requesterId: ids.owner, targetFillDate: null, recruitmentTiming: 'After Approval', budgetMin: 1000, budgetMax: 2000, budgetCurrency: 'AED' });
    await expect(service.submitRequest(id, ORG, ids.owner!)).rejects.toMatchObject({ response: { code: 'DUE_DATE_REQUIRED' } });
    expect((await prisma.vacancyRequest.findUniqueOrThrow({ where: { id } })).status).toBe('Draft');
    await service.updateRequest(id, ORG, { dueDate: '2026-10-19' });
    expect((await service.submitRequest(id, ORG, ids.owner!)).status).toBe('Pending Approval');
  });

  it('public apply accepts Open and Partially Filled jobs, not held ones', async () => {
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: ORG } });
    const pub = new PublicJobsService(
      prisma,
      { enforcePublicRequestLimit: async () => undefined } as never,
      {} as never,
      {} as never,
      { issueGrant: async () => ({ token: 'stub', portalPath: '/portal/applications/stub' }) } as never,
    );
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const job = (await service.activateRequest(id, ORG, ids.manager, {})).vacancy!;
    await prisma.vacancy.update({ where: { id: job.id }, data: { status: 'Partially Filled', joinedHeadcount: 1, openedAt: new Date(Date.now() - 60_000) } });
    expect((await pub.getJob(org.code, job.vacancyCode)).vacancyCode).toBe(job.vacancyCode);
    const listed = await pub.listJobs(org.code, { pageSize: 100 } as never);
    expect(listed.data.some((j) => j.vacancyCode === job.vacancyCode)).toBe(true);
    const applied = await pub.apply(org.code, job.vacancyCode, { firstName: 'Pub', lastName: 'Applicant', email: `pub-${tag}@b3.test`, consentAccepted: true } as never, '127.0.0.1');
    expect(applied).toBeTruthy();
    expect(await prisma.application.count({ where: { vacancyId: job.id } })).toBe(1);
    await prisma.vacancy.update({ where: { id: job.id }, data: { status: 'On Hold' } });
    await expect(pub.getJob(org.code, job.vacancyCode)).rejects.toThrow();
    await expect(pub.apply(org.code, job.vacancyCode, { firstName: 'Pub', lastName: 'Two', email: `pub2-${tag}@b3.test`, consentAccepted: true } as never, '127.0.0.1')).rejects.toThrow();
  });

  it('hold/reopen: owner or manager only, reason required, history written, held job blocks new applications', async () => {
    await expect(service.holdVacancy(ids.job!, ORG, 'budget freeze', as(ids.other!))).rejects.toThrow(ForbiddenException);
    await expect(service.holdVacancy(ids.job!, ORG, ' ', as(ids.manager!))).rejects.toThrow(BadRequestException);
    expect((await service.holdVacancy(ids.job!, ORG, 'Hiring freeze', as(ids.manager!))).status).toBe('On Hold');
    await expect(service.holdVacancy(ids.job!, ORG, 'Hiring freeze', as(ids.manager!))).rejects.toThrow(ConflictException);

    const candidate = await makeCandidate();
    await expect(applications.createApplication(ORG, { vacancyId: ids.job!, candidateId: candidate } as never)).rejects.toThrow(/accepts no new applications/);

    expect((await service.reopenVacancy(ids.job!, ORG, 'budget back', as(ids.manager!))).status).toBe('Open');
    const history = await prisma.vacancyStatusHistory.findMany({ where: { vacancyId: ids.job }, orderBy: { createdAt: 'asc' } });
    expect(history.map((h) => [h.fromStatus, h.toStatus, h.reason, h.changedById])).toEqual([
      [null, 'Open', 'Requisition activated', ids.manager],
      ['Open', 'On Hold', 'Hiring freeze', ids.manager],
      ['On Hold', 'Open', 'budget back', ids.manager],
    ]);
    const app = await applications.createApplication(ORG, { vacancyId: ids.job!, candidateId: candidate } as never);
    expect(app.stage).toBe('Applied');
    ids.liveApp = app.id;
  });

  it('quick pause is authorized, records one start on concurrent clicks, and resumes into open jobs', async () => {
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const job = (await service.activateRequest(id, ORG, ids.manager, {})).vacancy!;
    await expect(service.pauseVacancy(job.id, ORG, as(ids.other!))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.pauseVacancy(job.id, ORG, as(ids.admin!))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.pauseVacancy(job.id, ORG, as(ids.owner!))).rejects.toMatchObject({ status: 403, response: { code: 'JOB_NOT_OWNED' } });
    await expect(service.updateVacancyStatus(job.id, ORG, 'On Hold', as(ids.owner!), 'Hiring freeze')).rejects.toMatchObject({ status: 403 });
    const results = await Promise.allSettled([service.pauseVacancy(job.id, ORG, as(ids.manager!)), service.pauseVacancy(job.id, ORG, as(ids.manager!))]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { response: { code: 'ILLEGAL_JOB_TRANSITION' } } });
    const held = await service.getVacancyStatusHistory(ORG, job.id);
    const pauses = held.filter((entry) => entry.toStatus === 'On Hold');
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toMatchObject({ reason: 'Paused from the job pipeline', createdAt: expect.any(Date) });
    await prisma.vacancyStatusHistory.create({ data: {
      vacancyId: job.id, fromStatus: 'On Hold', toStatus: 'On Hold', reason: 'Target changed', changedById: ids.manager,
    } });
    expect(await service.getVacancyDetail(ORG, job.id)).toMatchObject({ heldAt: pauses[0]!.createdAt.toISOString() });
    const heldQueue = await service.getWorkQueue(ORG, { pageSize: 100, mine: 'true' } as never, as(ids.owner!));
    expect(heldQueue.data.find((entry) => entry.id === job.id)).toMatchObject({ status: 'On Hold', heldAt: pauses[0]!.createdAt.toISOString() });
    await expect(service.reopenVacancy(job.id, ORG, 'Resumed from the job pipeline', as(ids.owner!))).rejects.toMatchObject({ status: 403 });
    expect((await service.reopenVacancy(job.id, ORG, 'Resumed from the job pipeline', as(ids.manager!))).status).toBe('Open');
    expect(await prisma.notification.findMany({ where: { entityId: job.id, type: 'VacancyReopened' } })).toEqual([
      expect.objectContaining({ recipientUserId: ids.owner, entityType: 'Vacancy' }),
    ]);
    const openQueue = await service.getWorkQueue(ORG, { pageSize: 100, mine: 'true' } as never, as(ids.owner!));
    expect(openQueue.data.find((entry) => entry.id === job.id)?.status).toBe('Open');
  });

  it('saves reviewed JD fields on a draft, retains them through upload, and carries them to the active job', async () => {
    const draftId = await makeRequest('Draft', { assignedEmployeeId: ids.owner, targetFillDate: new Date(Date.now() + 7 * 86_400_000) });
    const data = {
      requiredSkills: ['Node.js', 'TypeScript', 'typescript'],
      requiredCertifications: ['AZ-204'],
      minExperienceYears: 4,
      languages: ['English'],
    };
    const saved = await service.updateRequest(draftId, ORG, {
      reviewedRequirements: data,
      qualifications: 'Degree in computer science',
      jobSummary: 'Build internal software',
    });
    expect(saved.jdCriteria).toMatchObject({
      requiredCertifications: ['AZ-204'], minExperienceYears: 4,
      mustHaveSkills: [{ name: 'Node.js' }, { name: 'typescript' }],
      reviewedOnRequisition: true,
    });
    const documents = new VacancyDocumentsService(prisma, {
      put: async () => ({ storageKey: 'fixture/requirements.txt', provider: 'local-private' }),
    } as never, new JdParserService(), {} as never);
    const raw = Buffer.from('Required skills: React and Python');
    const uploaded = await documents.uploadRequisitionJd(ORG, draftId, { originalname: 'requirements.txt', mimetype: 'text/plain', buffer: raw, size: raw.length }, as(ids.manager!));
    expect(uploaded.criteria.requiredCertifications).toEqual(['AZ-204']);
    const job = (await service.activateRequest(draftId, ORG, ids.manager, {})).vacancy!;
    expect(job).toMatchObject({ requiredSkills: ['Node.js', 'typescript'], minExperienceYears: 4, qualifications: 'Degree in computer science' });
    const live = await documents.getVacancyJd(ORG, job.id);
    expect(live.document?.fileName).toBe('requirements.txt');
    expect(live.criteria?.requiredCertifications).toEqual(['AZ-204']);
    expect(live.criteria?.languages).toEqual([{ language: 'English' }]);
  });

  it('cancel after approval needs a reason; with a live job it closes the job and rejects live files in one go; idempotent', async () => {
    const joined = await makeCandidate();
    const joinedApp = randomUUID();
    await prisma.application.create({ data: { id: joinedApp, organizationId: ORG, applicationCode: `B3J-${tag}`, vacancyId: ids.job!, candidateId: joined, stage: 'Joined' } });
    const screening = await makeCandidate();
    const screeningApp = randomUUID();
    await prisma.application.create({ data: { id: screeningApp, organizationId: ORG, applicationCode: `B3S-${tag}`, vacancyId: ids.job!, candidateId: screening, stage: 'Screening' } });

    await expect(service.cancelRequest(ids.jobRequest!, ORG, ids.owner!, 'Budget withdrawn')).rejects.toMatchObject({ status: 403 });
    await expect(service.cancelRequest(ids.jobRequest!, ORG, ids.manager!, '')).rejects.toMatchObject({ status: 400, response: { code: 'REASON_REQUIRED', field: 'reason' } });
    // B2F-9: the reason comes from the close-reason list; "Other" needs a note
    await expect(service.cancelRequest(ids.jobRequest!, ORG, ids.manager!, 'Changed my mind')).rejects.toMatchObject({ response: { code: 'REASON_NOT_IN_LIST', field: 'reason' } });
    await expect(service.cancelRequest(ids.jobRequest!, ORG, ids.manager!, 'Other')).rejects.toMatchObject({ response: { code: 'REASON_REQUIRED', field: 'note' } });
    const result = await service.cancelRequest(ids.jobRequest!, ORG, ids.manager!, 'Budget withdrawn');
    expect(result).toMatchObject({ idempotent: false, closedJob: true, rejectedApplications: 2 });
    expect(result.request).toMatchObject({ status: 'Cancelled', cancelReason: 'Budget withdrawn' });
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id: ids.job } })).status).toBe('Closed');
    for (const id of [ids.liveApp!, screeningApp]) {
      expect((await prisma.application.findUniqueOrThrow({ where: { id } })).stage).toBe('Rejected');
      expect(await prisma.applicationStatusHistory.findFirst({ where: { applicationId: id, toStage: 'Rejected', reason: 'Requisition cancelled' } })).toBeTruthy();
    }
    expect((await prisma.application.findUniqueOrThrow({ where: { id: joinedApp } })).stage).toBe('Joined');
    expect(await prisma.vacancyStatusHistory.findFirst({ where: { vacancyId: ids.job, toStatus: 'Closed' } })).toMatchObject({ reason: 'Budget withdrawn' }); // B2F-6: same reason as the cancel

    const again = await service.cancelRequest(ids.jobRequest!, ORG, ids.manager!, 'Budget withdrawn');
    expect(again.idempotent).toBe(true);
    expect(await prisma.vacancyStatusHistory.count({ where: { vacancyId: ids.job, toStatus: 'Closed' } })).toBe(1);
    await expect(service.reopenVacancy(ids.job!, ORG, 'try', as(ids.manager!))).rejects.toThrow(ConflictException);
    await expect(service.activateRequest(ids.jobRequest!, ORG, ids.manager, {})).rejects.toThrow(ConflictException);
  });

  it('an already closed job still blocks cancellation until commitments are resolved; candidates and other jobs stay intact', async () => {
    const reqId = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const job = (await service.activateRequest(reqId, ORG, ids.manager, {})).vacancy!;
    const candidateId = await makeCandidate();
    const app = await prisma.application.create({ data: {
      organizationId: ORG, applicationCode: `B3C-${randomUUID()}`, vacancyId: job.id, candidateId, stage: 'Interview',
    } });
    const futureStart = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const futureEnd = new Date(futureStart.getTime() + 60 * 60 * 1000);
    const interview = await prisma.interview.create({ data: {
      organizationId: ORG, interviewCode: `B3I-${randomUUID()}`, applicationId: app.id, title: 'Synthetic interview',
      interviewType: 'Technical', scheduledStart: futureStart, scheduledEnd: futureEnd,
    } });
    const otherReq = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const otherJob = (await service.activateRequest(otherReq, ORG, ids.manager, {})).vacancy!;
    const otherApp = await prisma.application.create({ data: {
      organizationId: ORG, applicationCode: `B3O-${randomUUID()}`, vacancyId: otherJob.id, candidateId, stage: 'Screening',
    } });
    await service.closeVacancy(job.id, ORG, 'Position no longer needed', as(ids.manager!));
    expect(await service.getCancellationImpact(reqId, ORG)).toMatchObject({ canClose: false, activeApplications: 1 });
    await expect(service.cancelRequest(reqId, ORG, ids.manager!, 'Budget withdrawn')).rejects.toMatchObject({
      response: { code: 'COMMITMENTS_UNRESOLVED' },
    });
    expect(await prisma.application.findUniqueOrThrow({ where: { id: app.id } })).toMatchObject({ stage: 'Interview' });
    expect(await prisma.vacancyRequest.findUniqueOrThrow({ where: { id: reqId } })).toMatchObject({ status: 'Converted to Vacancy' });
    await prisma.interview.update({ where: { id: interview.id }, data: { status: 'Cancelled' } });
    await expect(service.cancelRequest(reqId, ORG, ids.other!, 'Budget withdrawn')).rejects.toMatchObject({ status: 403 });
    const cancelled = await service.cancelRequest(reqId, ORG, ids.manager!, 'Budget withdrawn');
    expect(cancelled).toMatchObject({ request: { status: 'Cancelled' }, closedJob: false, rejectedApplications: 1 });
    expect(await prisma.application.findUniqueOrThrow({ where: { id: app.id } })).toMatchObject({ stage: 'Rejected', rejectionReason: 'Requisition cancelled', version: app.version + 1 });
    expect(await prisma.applicationStatusHistory.findFirst({ where: { applicationId: app.id, fromStage: 'Interview', toStage: 'Rejected', reason: 'Requisition cancelled' } })).toBeTruthy();
    expect(await prisma.auditLog.count({ where: { entityId: reqId, action: 'VACANCY_REQUEST_CANCEL' } })).toBe(1);
    expect(await prisma.application.findUniqueOrThrow({ where: { id: otherApp.id } })).toMatchObject({ stage: 'Screening' });
    expect(await prisma.vacancy.findUniqueOrThrow({ where: { id: otherJob.id } })).toMatchObject({ status: 'Open' });
    expect(await prisma.candidate.findUniqueOrThrow({ where: { id: candidateId } })).toBeTruthy();
    expect(await prisma.vacancyStatusHistory.count({ where: { vacancyId: job.id, toStatus: 'Closed' } })).toBe(1);
    // Repeat cancellation is idempotent and unauthorized actor is still denied (403).
    await expect(service.cancelRequest(reqId, ORG, ids.other!, 'Budget withdrawn')).rejects.toMatchObject({ status: 403 });
    expect((await service.cancelRequest(reqId, ORG, ids.manager!, 'Budget withdrawn')).idempotent).toBe(true);
    expect(await prisma.auditLog.count({ where: { entityId: reqId, action: 'VACANCY_REQUEST_CANCEL' } })).toBe(1);
    expect(await prisma.vacancyStatusHistory.count({ where: { vacancyId: job.id, toStatus: 'Closed' } })).toBe(1);
    // Cross-org access fails cleanly with 404 and zero disclosure.
    await expect(service.cancelRequest(reqId, randomUUID(), ids.manager!, 'Budget withdrawn')).rejects.toMatchObject({ status: 404 });
    await expect(service.getCancellationImpact(reqId, randomUUID())).rejects.toMatchObject({ status: 404 });
  });

  it('closed jobs (normal close and admin override) reject target edits, drop from Open Jobs, and still block cancellation on sent/accepted offers and awaiting joining', async () => {
    const adminOverride = new AdminOverrideService(prisma, service);
    const adminUser = { userId: ids.admin!, organizationId: ORG, tokenVersion: 0, roleCodes: ['ADMINISTRATOR'] };

    // Normal close: verify target edits rejected (seats & due-date-only), Open Jobs excludes closed job.
    const openReq = await makeRequest('Approved', { assignedEmployeeId: ids.owner, targetFillDate: new Date('2031-05-01T00:00:00Z') });
    const openJob = (await service.activateRequest(openReq, ORG, ids.manager, {})).vacancy!;
    const reqForNormal = await makeRequest('Approved', { assignedEmployeeId: ids.owner, targetFillDate: new Date('2031-05-01T00:00:00Z') });
    const normalJob = (await service.activateRequest(reqForNormal, ORG, ids.manager, {})).vacancy!;
    await service.closeVacancy(normalJob.id, ORG, 'Position no longer needed', as(ids.manager!));

    expect((await service.getRequest(ORG, reqForNormal)).status).toBe('Converted to Vacancy');
    expect((await service.getRequest(ORG, reqForNormal)).vacancyStatus).toBe('Closed');
    const visibleJobs = await service.listVacancies(ORG, as(ids.owner!));
    expect(visibleJobs.map((v) => v.id)).toContain(openJob.id);
    expect(visibleJobs.map((v) => v.id)).not.toContain(normalJob.id);

    await expect(service.updateRequisitionTarget(reqForNormal, ORG, ids.manager!, { seats: 5, reason: 'Try seat change' }))
      .rejects.toMatchObject({ status: 409, response: { code: 'JOB_NOT_EDITABLE' } });
    await expect(service.updateRequisitionTarget(reqForNormal, ORG, ids.manager!, { dueDate: '2031-08-01', reason: 'Try date change' }))
      .rejects.toMatchObject({ status: 409, response: { code: 'JOB_NOT_EDITABLE' } });
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id: normalJob.id } })).approvedHeadcount).toBe(2);
    expect((await prisma.vacancyRequest.findUniqueOrThrow({ where: { id: reqForNormal } })).targetFillDate?.toISOString().slice(0, 10)).toBe('2031-05-01');
    expect(await prisma.auditLog.count({ where: { entityId: reqForNormal, action: 'REQUISITION_TARGET_UPDATE' } })).toBe(0);
    expect(await prisma.vacancyStatusHistory.count({ where: { vacancyId: normalJob.id } })).toBe(2); // Open + Closed only

    // Admin override close: verify offer (Sent/Accepted) and HiringCase (Awaiting Joining) block cancel until resolved.
    const reqForAdmin = await makeRequest('Approved', { assignedEmployeeId: ids.owner, targetFillDate: new Date('2031-05-01T00:00:00Z') });
    const adminJob = (await service.activateRequest(reqForAdmin, ORG, ids.manager, {})).vacancy!;
    const cand = await makeCandidate();
    const app = await prisma.application.create({
      data: { organizationId: ORG, applicationCode: `B3AO-${randomUUID()}`, vacancyId: adminJob.id, candidateId: cand, stage: 'Offer' },
    });
    const offer = await prisma.offer.create({
      data: { organizationId: ORG, applicationId: app.id, offerCode: `OFF-${randomUUID().slice(0, 8)}`, status: 'Sent' },
    });
    const hiringCase = await prisma.hiringCase.create({
      data: { organizationId: ORG, applicationId: app.id, offerId: offer.id, status: 'Awaiting Joining' },
    });
    await adminOverride.override(adminUser, { action: 'job.close', entityId: adminJob.id, reason: 'Position no longer needed' });
    expect((await service.getRequest(ORG, reqForAdmin))).toMatchObject({ status: 'Converted to Vacancy', vacancyStatus: 'Closed' });
    await expect(service.updateRequisitionTarget(reqForAdmin, ORG, ids.manager!, { seats: 3, reason: 'After admin close' }))
      .rejects.toMatchObject({ status: 409, response: { code: 'JOB_NOT_EDITABLE' } });

    // Both sent offer and awaiting-joining block cancel.
    await expect(service.cancelRequest(reqForAdmin, ORG, ids.manager!, 'Budget withdrawn'))
      .rejects.toMatchObject({ status: 409, response: { code: 'COMMITMENTS_UNRESOLVED', counts: { offers: 1, joining: 1 } } });
    // Resolving only offer still blocks on awaiting-joining.
    await prisma.offer.update({ where: { id: offer.id }, data: { status: 'Withdrawn' } });
    await expect(service.cancelRequest(reqForAdmin, ORG, ids.manager!, 'Budget withdrawn'))
      .rejects.toMatchObject({ status: 409, response: { code: 'COMMITMENTS_UNRESOLVED', counts: { offers: 0, joining: 1 } } });
    // Accepted offer also blocks cancel once hiring case is resolved.
    await prisma.hiringCase.update({ where: { id: hiringCase.id }, data: { status: 'Withdrawn' } });
    await prisma.offer.update({ where: { id: offer.id }, data: { status: 'Accepted' } });
    await expect(service.cancelRequest(reqForAdmin, ORG, ids.manager!, 'Budget withdrawn'))
      .rejects.toMatchObject({ status: 409, response: { code: 'COMMITMENTS_UNRESOLVED', counts: { offers: 1, joining: 0 } } });
    // Once all commitments resolved, cancel succeeds without duplicating Closed history.
    await prisma.offer.update({ where: { id: offer.id }, data: { status: 'Declined' } });
    const done = await service.cancelRequest(reqForAdmin, ORG, ids.manager!, 'Budget withdrawn');
    expect(done).toMatchObject({ request: { status: 'Cancelled' }, closedJob: false, rejectedApplications: 1, idempotent: false });
    expect(await prisma.vacancyStatusHistory.count({ where: { vacancyId: adminJob.id, toStatus: 'Closed' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: adminJob.id, action: 'ADMIN_OVERRIDE' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: reqForAdmin, action: 'VACANCY_REQUEST_CANCEL' } })).toBe(1);
  });

  it('B2F-9: draft requisitions need a close reason too ("Other" + note works)', async () => {
    const id = await makeRequest('Draft');
    await expect(service.cancelRequest(id, ORG, ids.manager!)).rejects.toMatchObject({ response: { code: 'REASON_REQUIRED' } });
    const res = await service.cancelRequest(id, ORG, ids.manager!, 'Other', 'Duplicate request');
    expect(res.request).toMatchObject({ status: 'Cancelled', cancelReason: 'Other: Duplicate request' });
  });

  it('the B3 data mapping left no Cancelled or Pending Activation jobs', async () => {
    expect(await prisma.vacancy.count({ where: { status: { in: ['Cancelled', 'Pending Activation'] } } })).toBe(0);
  });

  it('E3: hold takes a list reason ("Other" needs a note), optional future holdUntil stored on job + history; close reasons too', async () => {
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner });
    const job = (await service.activateRequest(id, ORG, ids.manager, {})).vacancy!;
    const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { getResponse?: () => { code?: string } }) => e.getResponse?.()?.code ?? 'error');
    expect(await code(service.holdVacancy(job.id, ORG, 'just because', as(ids.manager!)))).toBe('REASON_NOT_IN_LIST');
    expect(await code(service.holdVacancy(job.id, ORG, 'Other', as(ids.manager!)))).toBe('REASON_REQUIRED');
    expect(await code(service.holdVacancy(job.id, ORG, 'Budget review', as(ids.manager!), { holdUntil: '2020-01-01' }))).toBe('HOLD_UNTIL_NOT_FUTURE');
    expect(await code(service.holdVacancy(job.id, ORG, 'Budget review', as(ids.manager!), { holdUntil: '01/02/2031' }))).toBe('VALIDATION_ERROR');
    const held = await service.holdVacancy(job.id, ORG, 'other', as(ids.manager!), { note: 'Clinic renovation', holdUntil: '2031-02-01' });
    expect(held.status).toBe('On Hold');
    expect(typeof held.heldAt).toBe('string');
    const heldQueue = await service.getWorkQueue(ORG, { pageSize: 100 } as never);
    expect(heldQueue.data.find((j) => j.id === job.id)?.heldAt).toBe(held.heldAt);
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id: job.id } })).holdUntil?.toISOString().slice(0, 10)).toBe('2031-02-01');
    const history = await service.getVacancyStatusHistory(ORG, job.id, as(ids.owner!));
    expect(history.at(-1)).toMatchObject({ toStatus: 'On Hold', reason: 'Other: Clinic renovation' });
    expect(history.at(-1)!.holdUntil?.toISOString().slice(0, 10)).toBe('2031-02-01');
    // Deactivated reasons are no longer accepted (deactivate-only list).
    const md = await prisma.masterDataValue.findFirstOrThrow({ where: { organizationId: ORG, category: 'close-reasons', name: 'Budget withdrawn' } });
    await prisma.masterDataValue.update({ where: { id: md.id }, data: { status: 'Inactive' } });
    try {
      expect(await code(service.closeVacancy(job.id, ORG, 'Budget withdrawn', as(ids.manager!)))).toBe('REASON_NOT_IN_LIST');
    } finally { await prisma.masterDataValue.update({ where: { id: md.id }, data: { status: 'Active' } }); }
    const reopened = await service.reopenVacancy(job.id, ORG, 'renovation done', as(ids.manager!));
    expect(reopened.status).toBe('Open');
    expect(reopened.heldAt).toBeNull();
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id: job.id } })).holdUntil).toBeNull();
    expect((await service.closeVacancy(job.id, ORG, 'Position no longer needed', as(ids.manager!))).status).toBe('Closed');
  });

  it('E3: work queue items carry dueDate + department; ?mine=true returns only jobs the caller owns', async () => {
    const id = await makeRequest('Approved', { assignedEmployeeId: ids.owner, targetFillDate: new Date('2031-03-15T00:00:00Z') });
    const job = (await service.activateRequest(id, ORG, ids.manager, {})).vacancy!;
    await prisma.vacancy.update({ where: { id: job.id }, data: { department: 'Nursing' } });
    const all = await service.getWorkQueue(ORG, { pageSize: 100 } as never);
    expect(all.data.find((j) => j.id === job.id)).toMatchObject({ dueDate: '2031-03-15', department: 'Nursing' });
    await service.assignTeamMember(job.id, ORG, { userId: ids.owner!, roleCode: 'RECRUITER', assignmentKind: 'PRIMARY' } as never);
    const mineQueue = await service.getWorkQueue(ORG, { pageSize: 100, mine: 'true' } as never, as(ids.owner!));
    expect(mineQueue.data.length).toBeGreaterThan(0);
    const owned = new Set((await prisma.vacancy.findMany({ where: { organizationId: ORG, ...ownedVacancyWhere(ids.owner!) }, select: { id: true } })).map((a) => a.id));
    expect(mineQueue.data.every((j) => owned.has(j.id))).toBe(true);
    const mineList = await service.listVacancies(ORG, as(ids.owner!), { mine: true });
    expect(mineList.map((v) => v.id)).toContain(job.id);
    expect(mineList.every((v) => owned.has(v.id))).toBe(true);
    expect(await service.listVacancies(ORG, as(ids.other!), { mine: true })).toEqual([]);
  });
});
