import { describe, expect, it, vi } from 'vitest';
import { ReportsService } from '../reports.service';

const user = { userId: 'recruiter-1', organizationId: 'org-1', roleCodes: ['RECRUITER'], tokenVersion: 0 };

describe('department hiring report', () => {
  it('groups multiple positions by the department and separates dated hires from open headcount', async () => {
    const department = { departmentId: 'department-1', department: { name: 'Clinical Services' } };
    const common = { approvedHeadcount: 3, joinedHeadcount: 1, status: 'Open', branch: { name: 'Dubai' }, vacancyRequest: department, department: null };
    const vacancy = { findMany: vi.fn().mockResolvedValue([
      { ...common, id: 'job-1', vacancyCode: 'VAC-001', position: { title: 'Nurse' }, applications: [
        { createdAt: new Date('2026-10-10T10:00:00Z'), hiringCase: null },
        { createdAt: new Date('2026-09-10T10:00:00Z'), hiringCase: { status: 'Joined', actualJoiningDate: new Date('2026-10-20T10:00:00Z') } },
        { createdAt: new Date('2026-10-12T10:00:00Z'), hiringCase: { status: 'Joined', actualJoiningDate: new Date('2026-11-02T10:00:00Z') } },
      ] },
      { ...common, id: 'job-2', vacancyCode: 'VAC-002', status: 'Filled', position: { title: 'Care Assistant' }, applications: [
        { createdAt: new Date('2026-10-12T10:00:00Z'), hiringCase: { status: 'Joined', actualJoiningDate: null } },
      ] },
      { ...common, id: 'job-3', vacancyCode: 'VAC-003', department: 'clinical services', position: { title: 'Physiotherapist' },
        vacancyRequest: { departmentId: null, department: null }, applications: [] },
    ]) };
    const service = new ReportsService({ vacancy } as never);
    const rows = await service.getHiringByDepartment(user.organizationId, undefined, { month: '2026-10' });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'department-1', department: 'Clinical Services', openJobs: 2, remainingSeats: 4, applications: 3, joined: 1 });
    expect(rows[0]?.jobs).toEqual([
      expect.objectContaining({ id: 'job-1', remainingSeats: 2, applications: 2, joined: 1 }),
      expect.objectContaining({ id: 'job-3', remainingSeats: 2, applications: 0, joined: 0 }),
      expect.objectContaining({ id: 'job-2', remainingSeats: 0, applications: 1, joined: 0 }),
    ]);
  });

  it('intersects the organization and role scopes with the selected department, branch, owner and job', async () => {
    const vacancy = { findMany: vi.fn().mockResolvedValue([]) };
    const jobScope = { id: { in: ['job-2'] } };
    const applicationScope = { primaryRecruiterId: user.userId };
    const access = {
      getVacancyVisibilityWhere: vi.fn().mockResolvedValue(jobScope),
      getApplicationVisibilityWhere: vi.fn().mockResolvedValue(applicationScope),
    };
    const service = new ReportsService({ vacancy } as never, access as never);
    await service.getHiringByDepartment(user.organizationId, user, {
      month: '2026-10', ownerId: 'selected-owner', departmentId: 'dep-a', branchId: 'branch-a', vacancyId: 'another-job',
    });

    expect(access.getVacancyVisibilityWhere).toHaveBeenCalledWith(user);
    expect(access.getApplicationVisibilityWhere).toHaveBeenCalledWith(user);
    expect(vacancy.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: 'org-1', AND: [jobScope], id: 'another-job', primaryRecruiterId: 'selected-owner', branchId: 'branch-a', vacancyRequest: { departmentId: 'dep-a' } }),
      select: expect.objectContaining({ applications: expect.objectContaining({ where: expect.objectContaining({ AND: [applicationScope, { organizationId: 'org-1' }] }) }) }),
    }));
  });
});
