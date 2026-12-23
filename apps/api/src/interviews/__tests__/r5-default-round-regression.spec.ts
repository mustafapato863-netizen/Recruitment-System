import { describe, expect, it } from 'vitest';
import { evaluateInterviewReadiness } from '../interview-rules';

describe('R5 Default "Interview" Stage + Added Round Regression', () => {
  it('marks readiness readyForOffer=true when seeded "Interview" stage + added "Technical Interview" both have completed interviews with submitted scorecards', () => {
    const readiness = evaluateInterviewReadiness({
      stages: [
        { id: 's1', name: 'Applied', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 1, status: 'Active' },
        { id: 's2', name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 2, status: 'Active' },
        { id: 's3', name: 'Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 3, status: 'Active' },
        { id: 's4', name: 'Technical Interview', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 4, status: 'Active' },
        { id: 's5', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 5, status: 'Active' },
      ],
      interviews: [
        {
          id: 'iv-1',
          title: 'First Panel',
          interviewType: 'Behavioral', // seeded interview-type in MasterDataValue
          stageContext: 'Interview',
          status: 'Completed',
          scheduledStart: new Date('2026-12-18T09:00:00Z'),
          scheduledEnd: new Date('2026-12-18T10:00:00Z'),
          attendees: [{ userId: 'u1', user: { displayName: 'Int 1' } }],
          scorecards: [{ interviewerId: 'u1', status: 'Submitted' }],
        },
        {
          id: 'iv-2',
          title: 'Technical Panel',
          interviewType: 'Technical',
          stageContext: 'Interview',
          status: 'Completed',
          scheduledStart: new Date('2026-12-19T09:00:00Z'),
          scheduledEnd: new Date('2026-12-19T10:00:00Z'),
          attendees: [{ userId: 'u2', user: { displayName: 'Int 2' } }],
          scorecards: [{ interviewerId: 'u2', status: 'Submitted' }],
        },
      ],
    });

    expect(readiness.missingRounds).toEqual([]);
    expect(readiness.readyForOffer).toBe(true);
  });
});
