import { describe, expect, it } from 'vitest';
import { buildTalentAcquisitionMetrics } from '../talent-acquisition-metrics';

const date = (day: string) => new Date(day);
const period = { from: date('2026-09-01'), to: date('2026-10-01') };
const now = date('2026-11-29');
type App = Parameters<typeof buildTalentAcquisitionMetrics>[0][number];
const mariam = { id: 'r1', displayName: 'Mariam' };

function application(overrides: Partial<App> = {}): App {
  return {
    candidateId: 'c1', vacancyId: 'v1', stage: 'Joined', appliedAt: date('2026-09-03'),
    vacancy: {
      branch: { name: 'SGH Mental Health', country: 'ARE' },
      position: { title: 'Nurse' },
      department: 'Nursing',
      vacancyRequest: null,
    },
    primaryRecruiter: mariam,
    statusHistory: [{ fromStage: 'Pre-Hire', toStage: 'Joined', createdAt: date('2026-09-20') }],
    screeningLogs: [{ screenedAt: date('2026-09-04') }],
    interviews: [{ interviewType: 'Technical', stageContext: 'Interview', status: 'Completed', scheduledStart: date('2026-09-07') }],
    offers: [{ versions: [{ sentAt: date('2026-09-10'), sendDates: [] }] }],
    hiringCase: { status: 'Joined', actualJoiningDate: date('2026-09-20') },
    ...overrides,
  };
}

describe('talent acquisition evidence', () => {
  it('deduplicates invitations and counts only chronological stage evidence before the cutoff', () => {
    const invite = { candidateId: 'c1', vacancyId: 'v1', invitedById: mariam.id, invitedBy: mariam, invitedAt: date('2026-09-02') };
    const report = buildTalentAcquisitionMetrics([
      application(),
      application({ candidateId: 'c2', stage: 'Offer', hiringCase: null, interviews: [
        { interviewType: 'Technical', stageContext: 'Interview', status: 'Completed', scheduledStart: date('2026-09-01') },
        { interviewType: 'Technical', stageContext: 'Interview', status: 'No-show', scheduledStart: date('2026-09-07') },
        { interviewType: 'Technical', stageContext: 'Interview', status: 'Completed', scheduledStart: date('2026-10-03') },
      ] }),
    ], [invite, { ...invite, invitedAt: date('2026-09-03') }, { ...invite, candidateId: 'c2' }, { ...invite, candidateId: 'unlinked' }], period, now);
    expect(report.recruiterFunnels[0]).toMatchObject({
      recruiter: 'Mariam', basis: 'outreach',
      stages: [
        { count: 3, fromPreviousPct: null },
        { count: 2, fromPreviousPct: 67 },
        { count: 1, fromPreviousPct: 50 },
        { count: 1, fromPreviousPct: 100 },
        { count: 1, fromPreviousPct: 100 },
      ],
    });
    expect(report.joinsByPosition).toEqual([{ country: 'ARE', entity: 'Dubai', department: 'Nursing', position: 'Nurse', joins: 1 }]);
  });

  it('uses historical stages, excludes unknown stages, and shows zero with no denominator', () => {
    const snapshot = buildTalentAcquisitionMetrics([
      application({ candidateId: 'known', statusHistory: [
        { toStage: 'Interview', createdAt: date('2026-09-30') },
        { fromStage: 'Interview', toStage: 'Joined', createdAt: date('2026-10-01') },
      ], screeningLogs: [], offers: [], interviews: [], hiringCase: { status: 'Joined', actualJoiningDate: date('2026-10-01') } }),
      application({ candidateId: 'unknown', stage: 'Interview', statusHistory: [], screeningLogs: [], interviews: [], offers: [], hiringCase: null }),
      application({ candidateId: 'closed' }),
      application({ candidateId: 'future', appliedAt: date('2026-10-02') }),
    ], [], period, now);
    expect(snapshot.pipeline).toEqual({ historical: true, asOf: period.to.toISOString(), active: 1, unknownStage: 1, byEntity: [{ entity: 'Dubai', recruiter: 'Mariam', active: 1 }] });
    const cohort = snapshot.recruiterFunnels[0]!;
    expect(cohort.basis).toBe('applications');
    expect(cohort.stages[0]!.count).toBe(3);
    expect(cohort.stages[1]!).toMatchObject({ count: 1, fromPreviousPct: 33 });
  });
});
