/** M1 (Frontend): activate from Draft, department, scoped GET with names, PATCH target. Scratch Postgres only. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../database/prisma.service';
import { VacancyCoreService } from '../vacancy-core.service';
import { PrismaVacancyCoreRepository } from '../prisma-vacancy-core.repository';
import { MasterDataService } from '../../master-data/master-data.service';
import { REASON_CATEGORIES, resolveListReason } from '../../master-data/reason-lists';

const url = process.env.B3_TEST_DATABASE_URL;
const ORG = '10000000-0000-4000-8000-000000000001';
const tag = randomUUID().slice(0, 8);

describe.skipIf(!url)('M1 requisitions (scratch Postgres)', () => {
  let prisma: PrismaService;
  let service: VacancyCoreService;
  const ids: Record<string, string> = {};
  const as = (userId: string, admin = false) => ({ userId, organizationId: ORG, tokenVersion: 0, roleCodes: [admin ? 'ADMINISTRATOR' : 'HIRING_MANAGER'] });

  async function makeRequest(requester: string, status = 'Draft', extra: Record<string, unknown> = {}) {
    const branch = await prisma.branch.findFirstOrThrow({ where: { organizationId: ORG } });
    const position = await prisma.position.findFirstOrThrow({ where: { organizationId: ORG } });
    const id = randomUUID();
    await prisma.vacancyRequest.create({ data: {
      id, organizationId: ORG, branchId: branch.id, positionId: position.id, requesterId: requester,
      requestCode: `M1-${tag}-${id.slice(0, 13)}`, status, requestedHeadcount: 2, budgetMin: 10000, budgetMax: 14000, budgetCurrency: 'EGP', ...extra,
    } });
    return id;
  }

  beforeAll(async () => {
    prisma = new PrismaService({ datasources: { db: { url } } });
    service = new VacancyCoreService(new PrismaVacancyCoreRepository(prisma), prisma, { create: async () => undefined } as never);
    const recruiter = await prisma.role.findFirstOrThrow({ where: { code: 'RECRUITER' } });
    for (const key of ['boss', 'mgr', 'report', 'stranger', 'emp']) {
      ids[key] = randomUUID();
      await prisma.user.create({ data: { id: ids[key], organizationId: ORG, email: `${key}-${tag}@m1.test`, emailNormalized: `${key}-${tag}@m1.test`, displayName: `M1 ${key}`, passwordHash: 'x', userRoles: { create: { roleId: recruiter.id } } } });
    }
    const tm = await prisma.role.findFirstOrThrow({ where: { code: 'TALENT_MANAGER' } });
    ids.tm = randomUUID();
    await prisma.user.create({ data: { id: ids.tm, organizationId: ORG, email: `tm-${tag}@m1.test`, emailNormalized: `tm-${tag}@m1.test`, displayName: 'M1 tm', passwordHash: 'x', userRoles: { create: { roleId: tm.id } } } });
    await prisma.user.update({ where: { id: ids.mgr }, data: { managerId: ids.boss } });
    await prisma.user.update({ where: { id: ids.report }, data: { managerId: ids.mgr } });
    await prisma.user.update({ where: { id: ids.emp }, data: { managerId: ids.mgr } }); // B2R-5: the picked employee is in the requester's team
    ids.dept = (await prisma.masterDataValue.create({ data: { organizationId: ORG, category: 'departments', code: `D-${tag}`, name: `Nursing ${tag}` } })).id;
    ids.grade = (await prisma.masterDataValue.create({ data: { organizationId: ORG, category: 'grades', code: `G-${tag}`, name: `Grade ${tag}` } })).id;
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  it('rolls the approval claim back when saving the requisition fails, allowing a retry', async () => {
    const id = await makeRequest(ids.mgr, 'Pending Approval');
    const otherId = await makeRequest(ids.mgr);
    const other = await prisma.vacancyRequest.findUniqueOrThrow({ where: { id: otherId } });
    const approval = await prisma.vacancyRequestApproval.create({
      data: { vacancyRequestId: id, revision: 1, step: 1, roleCode: 'HIRING_MANAGER', assigneeUserId: ids.boss },
    });
    const repository = new PrismaVacancyCoreRepository(prisma);
    const request = await repository.getRequest(ORG, id);
    if (!request) throw new Error('Missing test requisition');
    request.status = 'Approved';
    request.approvals[0].status = 'Approved';

    await expect(repository.saveRequest({ ...request, requestCode: other.requestCode }, approval.id)).rejects.toMatchObject({ code: 'P2002' });
    expect(await prisma.vacancyRequestApproval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'Pending' });
    expect(await repository.saveRequest(request, approval.id)).toMatchObject({ status: 'Approved' });
    await expect(repository.saveRequest(request, approval.id)).rejects.toMatchObject({ response: { code: 'APPROVAL_ALREADY_DECIDED' } });
  });

  it('department comes from master data (departments) and is stored', async () => {
    const id = await makeRequest(ids.mgr);
    await expect(service.updateRequest(id, ORG, { departmentId: ids.grade })).rejects.toMatchObject({ response: { code: 'DEPARTMENT_NOT_FOUND' } });
    expect(await service.updateRequest(id, ORG, { departmentId: ids.dept })).toMatchObject({ departmentId: ids.dept });
  });

  it('preserves shared departments and Critical priority across draft edits and activation', async () => {
    const finance = await prisma.masterDataValue.create({
      data: { organizationId: ORG, category: 'departments', code: `DF-${tag}`, name: `Finance ${tag}` },
    });
    const context = await service.getContext(ORG, ids.mgr);
    expect(context.departments).toContainEqual({ id: finance.id, name: finance.name });
    expect(context.departments?.some((department) => department.id === ids.grade)).toBe(false);

    const request = await service.createRequest(ORG, ids.mgr, {
      branchId: context.branch!.id,
      positionId: context.position!.id,
      requestedHeadcount: 1,
      departmentId: ids.dept,
      sharedDepartmentIds: [ids.dept, finance.id, finance.id],
      criticality: 'Critical',
      dueDate: '2031-04-10',
      budgetMin: 10000,
      budgetMax: 14000,
      budgetCurrency: 'EGP',
      assignedEmployeeId: ids.emp,
    });
    expect(request).toMatchObject({ departmentId: ids.dept, sharedDepartmentIds: [finance.id], criticality: 'Critical' });
    await expect(service.updateRequest(request.id, ORG, { sharedDepartmentIds: [ids.grade] }))
      .rejects.toMatchObject({ response: { code: 'DEPARTMENT_NOT_FOUND', field: 'sharedDepartmentIds' } });
    await expect(service.updateRequest(request.id, ORG, { justification: 'Shared coverage' })).resolves.toMatchObject({
      sharedDepartments: [{ id: finance.id, name: finance.name }], criticality: 'Critical',
    });
    await expect(service.updateRequest(request.id, ORG, { sharedDepartmentIds: [] })).resolves.toMatchObject({ sharedDepartments: [] });
    await service.updateRequest(request.id, ORG, { sharedDepartmentIds: [finance.id] });

    const activated = await service.activateRequest(request.id, ORG, ids.mgr, {});
    expect(activated.vacancy).toMatchObject({
      departments: [`Nursing ${tag}`, finance.name],
      priority: 'Critical',
    });
  });

  it('edits a live requisition and its job atomically with scoped access and stale-write protection', async () => {
    const id = await makeRequest(ids.mgr, 'Draft', {
      targetFillDate: new Date('2031-04-10'), assignedEmployeeId: ids.emp,
    });
    const activated = await service.activateRequest(id, ORG, ids.mgr, {});
    const vacancy = activated.vacancy!;
    const revision = activated.request.updatedAt;
    const nextTitle = await prisma.position.findFirstOrThrow({
      where: { organizationId: ORG, status: 'Active', id: { not: activated.request.positionId } },
    });
    await expect(service.updateRequest(id, ORG, { criticality: 'Critical' }, as(ids.stranger)))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.updateRequest(id, randomUUID(), { criticality: 'Critical' }, as(ids.mgr)))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.updateRequest(id, ORG, { requestedHeadcount: 4 }, as(ids.mgr)))
      .rejects.toMatchObject({ status: 400, response: { field: 'requestedHeadcount' } });

    const updated = await service.updateRequest(id, ORG, {
      expectedUpdatedAt: revision,
      positionId: nextTitle.id,
      departmentId: ids.dept,
      criticality: 'Critical',
      qualifications: 'Updated qualifications',
      justification: 'Coverage increased',
    }, as(ids.mgr));
    expect(updated).toMatchObject({ status: 'Converted to Vacancy', positionId: nextTitle.id, criticality: 'Critical', justification: 'Coverage increased' });
    expect(await service.getVacancy(ORG, vacancy.id)).toMatchObject({
      status: 'Open', title: nextTitle.title, priority: 'Critical', qualifications: 'Updated qualifications',
      department: `Nursing ${tag}`, approvedHeadcount: 2, primaryRecruiterId: ids.emp,
    });
    await expect(service.updateRequest(id, ORG, { expectedUpdatedAt: revision, criticality: 'Normal' }, as(ids.mgr)))
      .rejects.toMatchObject({ status: 409 });

    await prisma.vacancy.update({ where: { id: vacancy.id }, data: { status: 'Closed' } });
    await expect(service.updateRequest(id, ORG, { qualifications: 'Should roll back' }, as(ids.mgr)))
      .rejects.toMatchObject({ status: 409 });
    expect(await service.getRequest(ORG, id)).toMatchObject({ vacancyStatus: 'Closed', qualifications: 'Updated qualifications' });
  });

  it('Manager activates own Draft with a due date and eligible assignee; no sign-off', async () => {
    const noDue = await makeRequest(ids.mgr, 'Draft', { assignedEmployeeId: ids.emp });
    await expect(service.activateRequest(noDue, ORG, ids.mgr, {})).rejects.toMatchObject({ response: { code: 'DUE_DATE_REQUIRED' } });
    const id = await makeRequest(ids.mgr, 'Draft', { targetFillDate: new Date('2026-11-30') });
    await expect(service.activateRequest(id, ORG, ids.mgr, {})).rejects.toMatchObject({ response: { code: 'ASSIGNEE_REQUIRED' } });
    await expect(service.activateRequest(id, ORG, ids.stranger, { assignedEmployeeId: ids.emp })).rejects.toMatchObject({ status: 403 });
    await expect(service.activateRequest(id, ORG, ids.report, { assignedEmployeeId: ids.emp })).rejects.toMatchObject({ status: 403 });
    const res = await service.activateRequest(id, ORG, ids.mgr, { assignedEmployeeId: ids.emp });
    expect(res).toMatchObject({ request: { status: 'Converted to Vacancy' }, vacancy: { status: 'Open' } });
    // the requester's manager may activate too
    const byBoss = await makeRequest(ids.mgr, 'Draft', { targetFillDate: new Date('2026-11-30'), assignedEmployeeId: ids.emp });
    expect((await service.activateRequest(byBoss, ORG, ids.boss, {})).request.status).toBe('Converted to Vacancy');
    // the approval path still works, other statuses do not
    const approved = await makeRequest(ids.stranger, 'Approved', { targetFillDate: new Date('2026-11-30'), assignedEmployeeId: ids.stranger }); // B2R-5: the requester may own it himself
    // B2-2: Approved: the requester (or his manager) or a VACANCY_MANAGE holder; nobody else
    await expect(service.activateRequest(approved, ORG, ids.boss, {})).rejects.toMatchObject({ status: 403 });
    expect((await service.activateRequest(approved, ORG, ids.tm, {})).request.status).toBe('Converted to Vacancy');
    const ownApproved = await makeRequest(ids.mgr, 'Approved', { targetFillDate: new Date('2026-11-30'), assignedEmployeeId: ids.emp });
    expect((await service.activateRequest(ownApproved, ORG, ids.mgr, {})).request.status).toBe('Converted to Vacancy');
    const pending = await makeRequest(ids.mgr, 'Pending Approval', { targetFillDate: new Date('2026-11-30'), assignedEmployeeId: ids.emp });
    await expect(service.activateRequest(pending, ORG, ids.mgr, {})).rejects.toMatchObject({ status: 409, response: { code: 'REQUISITION_NOT_APPROVED' } });
    const changes = await makeRequest(ids.mgr, 'Changes Requested', { targetFillDate: new Date('2026-11-30'), assignedEmployeeId: ids.emp });
    await expect(service.activateRequest(changes, ORG, ids.mgr, {})).rejects.toMatchObject({ status: 409, response: { code: 'REQUISITION_NOT_APPROVED' } });
    await prisma.vacancyRequest.update({ where: { id: changes }, data: { status: 'Approved' } }); // resubmitted + approved
    expect((await service.activateRequest(changes, ORG, ids.mgr, {})).request.status).toBe('Converted to Vacancy');
  });

  it('GET is scoped (own + direct reports; admin all) and carries names', async () => {
    const own = await makeRequest(ids.mgr, 'Draft', { departmentId: ids.dept, gradeId: ids.grade, assignedEmployeeId: ids.emp });
    const reports = await makeRequest(ids.report);
    const foreign = await makeRequest(ids.stranger);
    const mine = await service.listRequests(ORG, as(ids.mgr) as never);
    const got = new Set(mine.map((r) => r.id));
    expect(got.has(own) && got.has(reports)).toBe(true);
    expect(got.has(foreign)).toBe(false);
    expect(mine.find((r) => r.id === own)).toMatchObject({
      title: expect.any(String), site: { name: expect.any(String) }, grade: { id: ids.grade, name: `Grade ${tag}` },
      department: { id: ids.dept, name: `Nursing ${tag}` }, requesterName: 'M1 mgr', requester: { id: ids.mgr, name: 'M1 mgr' }, owner: { id: ids.emp, name: 'M1 emp' }, ownerName: 'M1 emp',
    });
    expect((await service.listRequests(ORG, as(ids.report) as never)).some((r) => r.id === own)).toBe(false);
    const all = (await service.listRequests(ORG, as(ids.stranger, true) as never)).map((r) => r.id);
    expect(all).toEqual(expect.arrayContaining([own, reports, foreign]));
  });

  it('recruiters and HR: requested or assigned to, plus direct reports\' (same rule as managers); admin all', async () => {
    const assignedToEmp = await makeRequest(ids.stranger, 'Draft', { assignedEmployeeId: ids.emp });
    const assignedToReport = await makeRequest(ids.stranger, 'Draft', { assignedEmployeeId: ids.report });
    const requestedByEmp = await makeRequest(ids.emp);
    const unrelated = await makeRequest(ids.stranger);
    await prisma.user.update({ where: { id: ids.emp }, data: { managerId: ids.boss } });
    for (const roleCodes of [['RECRUITER'], ['HR']]) {
      const emp = new Set((await service.listRequests(ORG, { ...as(ids.emp), roleCodes } as never)).map((r) => r.id));
      expect(emp.has(assignedToEmp) && emp.has(requestedByEmp)).toBe(true);
      expect(emp.has(unrelated) || emp.has(assignedToReport)).toBe(false);
    }
    const mgr = new Set((await service.listRequests(ORG, { ...as(ids.mgr), roleCodes: ['RECRUITER'] } as never)).map((r) => r.id));
    expect(mgr.has(assignedToReport)).toBe(true); // assigned to a direct report
    expect(mgr.has(unrelated)).toBe(false);
    const boss = new Set((await service.listRequests(ORG, { ...as(ids.boss), roleCodes: ['HR'] } as never)).map((r) => r.id));
    expect(boss.has(assignedToEmp) && boss.has(requestedByEmp)).toBe(true); // emp now reports to boss
    const all = (await service.listRequests(ORG, as(ids.emp, true) as never)).map((r) => r.id);
    expect(all).toEqual(expect.arrayContaining([assignedToEmp, assignedToReport, requestedByEmp, unrelated]));
    await prisma.user.update({ where: { id: ids.emp }, data: { managerId: ids.mgr } }); // restore (B2R-5 fixtures)
  });

  it('PATCH target after activation: Manager only, reason required, history, never below joined', async () => {
    const id = await makeRequest(ids.mgr, 'Draft', { targetFillDate: new Date('2026-11-30'), assignedEmployeeId: ids.emp });
    await expect(service.updateRequisitionTarget(id, ORG, ids.mgr, { seats: 3, reason: 'more' })).rejects.toMatchObject({ response: { code: 'REQUISITION_NOT_ACTIVE' } });
    const { vacancy } = await service.activateRequest(id, ORG, ids.mgr, {});
    await expect(service.updateRequisitionTarget(id, ORG, ids.mgr, { seats: 3, reason: ' ' })).rejects.toMatchObject({ status: 400 });
    await expect(service.updateRequisitionTarget(id, ORG, ids.stranger, { seats: 3, reason: 'x' })).rejects.toMatchObject({ status: 403 });
    await prisma.vacancy.update({ where: { id: vacancy!.id }, data: { joinedHeadcount: 2 } });
    await expect(service.updateRequisitionTarget(id, ORG, ids.mgr, { seats: 1, reason: 'cut' })).rejects.toMatchObject({ status: 409, response: { code: 'SEATS_BELOW_JOINED' } });
    const res = await service.updateRequisitionTarget(id, ORG, ids.boss, { seats: 4, dueDate: '2026-12-31', reason: 'Ward expansion' });
    expect(res.request).toMatchObject({ requestedHeadcount: 4, dueDate: '2026-12-31' });
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id: vacancy!.id } })).approvedHeadcount).toBe(4);
    const h = await prisma.vacancyStatusHistory.findMany({ where: { vacancyId: vacancy!.id }, orderBy: { createdAt: 'asc' } });
    expect(h.at(-1)?.reason).toBe('Target changed: seats 2 -> 4; due date 2026-11-30 -> 2026-12-31. Reason: Ward expansion');
    expect(await prisma.auditLog.count({ where: { entityId: id, action: 'REQUISITION_TARGET_UPDATE' } })).toBe(1);
    expect((await service.updateRequisitionTarget(id, ORG, ids.mgr, { seats: 2, reason: 'back to plan' })).request.requestedHeadcount).toBe(2);
  });

  it('C2: INTERVIEW_PARTICIPATE and LICENSE_CHECK are named in the catalog; Administrator has them (wiring in B0b)', async () => {
    const perms = await prisma.permission.findMany({ where: { code: { in: ['INTERVIEW_PARTICIPATE', 'LICENSE_CHECK'] } }, select: { code: true, name: true } });
    expect(perms.map((p) => p.code).sort()).toEqual(['INTERVIEW_PARTICIPATE', 'LICENSE_CHECK']);
    expect(perms.every((p) => Boolean(p.name))).toBe(true);
    const admin = await prisma.rolePermission.count({ where: { role: { code: 'ADMINISTRATOR' }, permission: { code: { in: ['INTERVIEW_PARTICIPATE', 'LICENSE_CHECK'] } } } });
    expect(admin).toBe(2);
  });

  it('C3: hold/close/rejection/reassign reasons share one master-data base: seeded, listed, deactivate via PATCH {status}', async () => {
    const md = new MasterDataService(prisma);
    for (const category of REASON_CATEGORIES) {
      expect((await md.listCatalog(ORG, category)).length).toBeGreaterThan(3); // seeded
      const name = `Test ${category} ${tag}`;
      const v = await prisma.masterDataValue.create({ data: { organizationId: ORG, category, name, status: 'Active' } });
      expect(await resolveListReason(prisma, ORG, category, name)).toBe(name);
      expect(await md.setCatalogValueStatus(ORG, category, v.id, 'Inactive')).toMatchObject({ status: 'Inactive' });
      await expect(resolveListReason(prisma, ORG, category, name)).rejects.toMatchObject({ status: 400, response: { code: 'REASON_NOT_IN_LIST' } });
      await expect(md.deleteCatalogValue(ORG, category, v.id)).resolves.toMatchObject({ deactivated: true }); // DELETE never hard-deletes
      expect(await prisma.masterDataValue.count({ where: { id: v.id } })).toBe(1);
    }
    await expect(resolveListReason(prisma, ORG, 'reassign-reasons', 'Other')).rejects.toMatchObject({ response: { code: 'REASON_REQUIRED' } });
    expect(await resolveListReason(prisma, ORG, 'reassign-reasons', 'Other', 'Team merge')).toBe('Other: Team merge');
    const any = await prisma.masterDataValue.findFirstOrThrow({ where: { organizationId: ORG, category: 'hold-reasons' } });
    await expect(md.setCatalogValueStatus(ORG, 'hold-reasons', any.id, 'Deleted')).rejects.toMatchObject({ status: 400 });
  });

  it('B2-2/B2-16/B2-3: activate route open to requesters; assignable needs no permission; requisitions carry the primary recruiter; RECRUITER cannot create/list', async () => {
    const { VacancyRequestsController } = await import('../vacancy-requests.controller');
    const { UsersController } = await import('../../users/users.controller');
    const { ANY_PERMISSIONS_KEY, PERMISSIONS_KEY } = await import('../../common/decorators/require-permissions.decorator');
    const activate = VacancyRequestsController.prototype.activate;
    expect(Reflect.getMetadata(ANY_PERMISSIONS_KEY, activate)).toEqual(['VACANCY_MANAGE', 'VACANCY_REQUEST_CREATE']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, activate)).toBeUndefined();
    const assignable = UsersController.prototype.listAssignable;
    expect(Reflect.getMetadata(ANY_PERMISSIONS_KEY, assignable) ?? []).toEqual([]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, assignable) ?? []).toEqual([]);

    const draft = await makeRequest(ids.mgr, 'Draft', { targetFillDate: new Date('2026-11-30'), assignedEmployeeId: ids.emp });
    expect((await service.getRequest(ORG, draft)).primaryRecruiter).toEqual({ id: ids.emp, name: 'M1 emp' });
    await service.activateRequest(draft, ORG, ids.mgr, {});
    expect((await service.getRequest(ORG, draft)).primaryRecruiter).toEqual({ id: ids.emp, name: 'M1 emp' });
    expect((await service.listRequests(ORG, as(ids.mgr))).find((r) => r.id === draft)?.primaryRecruiter).toEqual({ id: ids.emp, name: 'M1 emp' });

    const grants = await prisma.rolePermission.findMany({ where: { role: { code: 'RECRUITER' }, permission: { code: { in: ['VACANCY_REQUEST_CREATE', 'VACANCY_REQUEST_VIEW'] } } } });
    expect(grants).toEqual([]);
  });

  it('B2R-5: the requisition employee must be in the requesting manager\'s tree (400 ASSIGNEE_NOT_IN_TEAM)', async () => {
    const draft = await makeRequest(ids.report, 'Draft', { targetFillDate: new Date('2026-11-30') });
    await expect(service.updateRequest(draft, ORG, { assignedEmployeeId: ids.emp })).rejects.toMatchObject({ status: 400, response: { code: 'ASSIGNEE_NOT_IN_TEAM', field: 'assignedEmployeeId' } });
    await expect(service.activateRequest(draft, ORG, ids.report, { assignedEmployeeId: ids.emp })).rejects.toMatchObject({ response: { code: 'ASSIGNEE_NOT_IN_TEAM' } });
    // boss -> mgr -> report: boss may pick report (two levels down)
    const bossDraft = await makeRequest(ids.boss, 'Draft', { targetFillDate: new Date('2026-11-30') });
    expect(await service.updateRequest(bossDraft, ORG, { assignedEmployeeId: ids.report })).toMatchObject({ assignedEmployeeId: ids.report });
  });
});
