import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import { AssistantService } from '../assistant.service';
import { RecruitmentReportingAssistant } from '../recruitment-reporting-assistant.service';

const user: AuthUser = {
  userId: '10000000-0000-4000-8000-000000000002', organizationId: 'org',
  roleCodes: ['HIRING_MANAGER'], permissions: ['APPLICATION_VIEW'], email: 'manager@example.test', displayName: 'Manager',
};

function fixture() {
  const source = vi.fn().mockResolvedValue({
    range: { from: '2026-07-31T21:00:00Z', to: '2026-09-30T21:00:00Z' },
    vacancyTracker: { summary: { plannedSeats: 20, filledSeats: 10, stillNeededSeats: 7, onHoldSeats: 3, offersInProgress: 4 }, rows: [], byBranch: [] },
    candidateActivity: { totals: { actualJoins: 1, offersAccepted: 2 }, byRecruiter: [] },
    joiningForecast: { summary: { thisMonthCount: 1, nextMonthCount: 2 }, byBranch: [] },
    talentAcquisition: {
      joinsByRecruiterAndEntity: [{ entity: 'Dubai', recruiter: 'Mariam', joins: 1 }],
      joinsByPosition: [{ entity: 'Dubai', country: 'ARE', department: 'Nursing', position: 'Nurse', joins: 1 }],
      pipeline: { active: 4, unknownStage: 1, historical: true, byEntity: [] },
      recruiterFunnels: [],
    },
  });
  const visibility = { organizationId: user.organizationId, primaryRecruiterId: user.userId };
  const findRecruiters = vi.fn().mockResolvedValue([{ id: user.userId }]);
  const access = { getApplicationVisibilityWhere: vi.fn().mockResolvedValue(visibility) };
  const report = new RecruitmentReportingAssistant({ getMonthlyManagerReport: source } as never, { user: { findMany: findRecruiters } } as never, access as never);
  return { report, source, findRecruiters, visibility };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-29T11:00:00Z')); });
afterEach(() => vi.useRealTimers());

describe('RecruitFlow live report answers', () => {
  it('shows an exact UAE period and opens the same country and dates in the source report', async () => {
    const { source, report } = fixture();
    const result = await report.answer(user, 'manager', true, 'Which roles were filled in the UAE August–September 2026?');
    expect(source).toHaveBeenCalledWith(user.organizationId, { from: '2026-08-01', to: '2026-09-30', country: 'ARE' }, user);
    expect(result?.answer).toContain('Dubai · Nursing · Nurse · 1');
    expect(result?.answer).toContain('2026-08-01 through 2026-09-30');
    expect(result?.suggestedActions[0]?.route).toContain('country=ARE&from=2026-08-01&to=2026-09-30');
  });

  it('enforces permission before lookup and passes the caller to the existing report scope', async () => {
    const { source, report, findRecruiters, visibility } = fixture();
    const question = 'Show Mariam’s funnel for September 2026';
    expect((await report.answer(user, 'employee', false, question))?.answer).toMatch(/permissions/);
    expect(findRecruiters).not.toHaveBeenCalled();
    expect(source).not.toHaveBeenCalled();

    await report.answer(user, 'manager', true, question);
    expect(findRecruiters).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        organizationId: user.organizationId,
        AND: expect.arrayContaining([{ OR: [{ id: user.userId }, { primaryApplications: { some: visibility } }] }]),
      }),
    }));
    expect(source).toHaveBeenCalledWith(user.organizationId, { month: '2026-09', ownerId: user.userId }, user);
  });

  it('keeps historical gaps distinct from recorded zeros and leaves guide questions alone', async () => {
    const { source, report } = fixture();
    expect((await report.answer(user, 'manager', true, 'What hiring blockers were recorded in September 2026?'))?.answer).toContain('Historical blocker decisions are unavailable');
    expect((await report.answer(user, 'manager', true, 'How many seats were still needed in September 2026?'))?.answer).toContain('Historical vacancy seat balances are unavailable');
    expect((await report.answer(user, 'manager', true, 'Where can I see the recruiter funnel?'))).toBeNull();
    expect(source).not.toHaveBeenCalled();
    const pipeline = await report.answer(user, 'manager', true, 'How many candidates were in process at the end of September 2026?');
    expect(pipeline?.answer).toContain('4 applications in process');
    expect(pipeline?.answer).toContain('1 had insufficient stage evidence');
  });

  it('answers through the authenticated assistant service without calling the language provider', async () => {
    const { report } = fixture();
    const synthesize = vi.fn();
    const service = new AssistantService({} as never, { synthesize } as never, undefined, {
      getPermissionSet: vi.fn().mockResolvedValue(new Set(['APPLICATION_VIEW'])),
    } as never, report);
    const result = await service.ask(user, { question: 'How many seats are filled this month?' });
    expect(result.mode).toBe('live-report');
    expect(result.answer).toContain('10 of 20 planned seats filled (50%)');
    expect(result.followUpQuestions.length).toBeGreaterThan(0);
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('answers Arabic live reporting queries with localized follow-up suggestions', async () => {
    const { source, report } = fixture();
    const res = await report.answer(user, 'manager', true, 'كام شخص اتعين الشهر ده في الإمارات؟');
    expect(source).toHaveBeenCalledWith(user.organizationId, { month: '2026-11', country: 'ARE' }, user);
    expect(res?.mode).toBe('live-report');
    expect(res?.answer).toContain('1 actual starts');
    expect(res?.suggestedActions[0]?.label).toBe('افتح التقرير المصدر');
    expect(res?.followUpQuestions.length).toBeGreaterThanOrEqual(2);
    expect(res?.followUpQuestions.every((q) => /[\u0600-\u06FF]/.test(q))).toBe(true);

    const howTo = await report.answer(user, 'manager', true, 'إزاي أضيف نوع مقابلة جديد في الماستر داتا؟');
    expect(howTo).toBeNull();
  });
});
