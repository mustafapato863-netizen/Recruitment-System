import { describe, expect, it } from 'vitest';
import type { ApplicationFile } from '../../api/applicationFile';
import { drawerForStage } from '../ApplicationFileV2';

type StageSeed = { id: string; name: string; stageKey: string };

const ROUNDS: StageSeed[] = [
  { id: 's1', name: 'Screening', stageKey: 'Screening' },
  { id: 's2', name: 'HR Interview', stageKey: 'Interview' },
  { id: 's3', name: 'Technical Interview', stageKey: 'Technical Interview' },
  { id: 's4', name: 'Final Interview', stageKey: 'Final Interview' },
  { id: 's5', name: 'Assessment', stageKey: 'Assessment' },
  { id: 's6', name: 'Offer', stageKey: 'Offer' },
  { id: 's7', name: 'Pre-hire', stageKey: 'Pre-Hire' },
  { id: 's8', name: 'Hired', stageKey: 'Joined' },
];

/** A brand-new application: its stage ("Applied") is not one of the configured stages. */
function fileAt(stage: string, options: { screenNote?: boolean } = {}): ApplicationFile {
  return {
    workspace: {
      application: { id: 'a1', applicationCode: 'APP-1', stage, version: 1, allowedTransitions: [] },
      stages: ROUNDS.map((seed, index) => ({
        ...seed,
        isCurrent: false,
        isCompleted: index === 0,
        isNext: index === 1,
        requirements: [],
      })),
      nextStage: 'Screening',
      nextStageRequirements: [],
      canAdvance: true,
    },
    screening: options.screenNote
      ? [{ id: 'sc1', outcome: 'Pass', notes: 'Eight years of network work', screenedAt: '2026-12-14T10:00:00.000Z' }]
      : [],
    interviews: [],
    scorecards: {},
    offer: null,
    joiningChecks: [],
    history: [],
    notes: [],
  } as unknown as ApplicationFile;
}

describe('drawerForStage on a stage that is not in the configured pipeline', () => {
  it('opens the current next action instead of the offer drawer', () => {
    expect(drawerForStage(fileAt('Applied'), 'Offer')).toBe('screen');
  });

  it('never opens the pre-hire drawer', () => {
    expect(drawerForStage(fileAt('Applied'), 'Pre-Hire')).toBe('screen');
  });

  it('opens the review-only stage drawer once the current next action is clear', () => {
    expect(drawerForStage(fileAt('Applied', { screenNote: true }), 'Offer')).toBe('stage');
    expect(drawerForStage(fileAt('Applied', { screenNote: true }), 'Pre-Hire')).toBe('stage');
  });

  it('still opens the drawer of the stage the file is heading to', () => {
    expect(drawerForStage(fileAt('Applied'), 'Screening')).toBe('screen');
  });

  it('keeps a later stage on a file that is in the pipeline on the current next action', () => {
    // The scorecard gate is still open, so the next action is scheduling, never the offer drawer.
    expect(drawerForStage(fileAt('Interview'), 'Final Interview')).toBe('schedule');
    expect(drawerForStage(fileAt('Interview'), 'Offer')).toBe('schedule');
  });
});
