import { describe, expect, it } from 'vitest';
import { stageInfo, stageKind, type PipelineStage } from '../configApi';

const stage = (id: string, name: string, stageType: string, sortOrder: number, extra: Partial<PipelineStage> = {}): PipelineStage => ({
  id, name, stageType, sortOrder, status: 'Active', ...extra,
});

/** The seeded order, typed the way the seed types it. */
const standard = [
  stage('s1', 'Applied', 'Applied', 0),
  stage('s2', 'Screening', 'Screening', 1),
  stage('s3', 'Interview', 'Interview', 2),
  stage('s4', 'Offer', 'Offer', 3),
  stage('s5', 'Pre-hire', 'Pre-Hire', 4),
  stage('s6', 'Hired', 'Joined', 5, { isHiredStage: true }),
];

/**
 * The SGH template as it is configured in production: the stages were renamed in place and each
 * kept the type of the stage it replaced, so every type sits one step behind its stage.
 */
const shifted = [
  stage('p1', 'Screening', 'Applied', 0),
  stage('p2', 'HR Interview', 'Screening', 1),
  stage('p3', 'Technical Interview', 'Interview', 2),
  stage('p4', 'Final Interview', 'Offer', 3),
  stage('p5', 'Assessment', 'Pre-Hire', 4),
  stage('p6', 'Offer', 'Joined', 5),
  stage('p7', 'Pre-hire', 'Pre-Hire', 6),
  stage('p8', 'Hired', 'Joined', 7, { isHiredStage: true }),
];

const info = (stages: PipelineStage[], name: string) => {
  const row = stages.find((s) => s.name === name);
  if (!row) throw new Error(`no stage ${name}`);
  return stageInfo(stages, row);
};

describe('pipeline stage copy', () => {
  it('keeps the standard template reading exactly as before', () => {
    expect(info(standard, 'Applied')).toMatchObject({ drawer: 'Import CVs (single or bulk)', actions: 'Shortlist to Screening · Reject' });
    expect(info(standard, 'Screening')).toMatchObject({
      actions: 'Move to Interview · Reject',
      gate: 'Gate: screen note saved before Interview',
    });
    expect(info(standard, 'Interview')).toMatchObject({
      actions: 'Scorecard by the interviewer · Move to Offer',
      gate: 'Gate: scorecard submitted before Offer',
    });
    expect(info(standard, 'Offer')?.gate).toBe('Gate: Manager approval before Send offer');
    expect(info(standard, 'Pre-hire')?.gate).toBe("Gate: this job's required checks, then final approval");
    expect(info(standard, 'Hired')?.actions).toBe('Counts toward the job target; closes the application');
  });

  it('describes each interview round as an interview and names the round that follows it', () => {
    expect(stageKind(shifted[1]!)).toBe('interview');
    expect(stageKind(shifted[2]!)).toBe('interview');
    expect(stageKind(shifted[3]!)).toBe('interview');

    expect(info(shifted, 'HR Interview')).toMatchObject({
      drawer: 'Schedule interview: user-picker interviewer, room link',
      actions: 'Scorecard by the interviewer · Move to Technical Interview',
    });
    expect(info(shifted, 'Technical Interview')?.actions).toBe('Scorecard by the interviewer · Move to Final Interview');
    expect(info(shifted, 'Final Interview')?.actions).toBe('Scorecard by the interviewer · Move to Assessment');
  });

  it('keeps each stage type with the stage it describes, not with the stage it was copied from', () => {
    expect(info(shifted, 'Screening')).toMatchObject({
      drawer: 'Log screening: outcome, notice period, written fit note',
      actions: 'Move to HR Interview · Reject',
    });
    expect(info(shifted, 'Assessment')?.drawer).toBe('Assessment');
    expect(info(shifted, 'Offer')?.drawer).toBe('Offer draft (no pay) → Manager decision → Send offer → Record answer');
  });

  it('puts the screen-note gate on the step before the first interview round and the scorecard gate on the step before Offer', () => {
    expect(info(shifted, 'Screening')?.gate).toBe('Gate: screen note saved before HR Interview');
    expect(info(shifted, 'HR Interview')?.gate).toBeUndefined();
    expect(info(shifted, 'Technical Interview')?.gate).toBeUndefined();
    expect(info(shifted, 'Final Interview')?.gate).toBeUndefined();
    expect(info(shifted, 'Assessment')?.gate).toBe('Gate: scorecard submitted before Offer');
    expect(info(shifted, 'Offer')?.gate).toBe('Gate: Manager approval before Send offer');
    expect(info(shifted, 'Pre-hire')?.gate).toBe("Gate: this job's required checks, then final approval");
  });

  it('recognises a round by its name and never names a stage that is not next', () => {
    const renamed = [
      stage('r1', 'Screening', 'Screening', 0),
      stage('r2', 'Panel Interview', 'Custom', 1),
      stage('r3', 'Offer', 'Offer', 2),
    ];
    expect(info(renamed, 'Panel Interview')).toMatchObject({
      actions: 'Scorecard by the interviewer · Move to Offer',
      gate: 'Gate: scorecard submitted before Offer',
    });
    // The last stage has no following step, so the clause naming one is dropped instead of leaking "{next}".
    expect(info(renamed, 'Offer')?.actions).toBe('Approve / Request changes (Manager) · Withdraw');
    expect(info(renamed, 'Screening')?.actions).toBe('Move to Panel Interview · Reject');
  });

  it('keeps the exit copy on Rejected and Withdrawn, which sit outside the active stages', () => {
    const withExits = [...standard, stage('e1', 'Rejected', 'exit', 6), stage('e2', 'Withdrawn', 'exit', 7)];
    expect(stageInfo(withExits, withExits[6]!)).toMatchObject({ drawer: 'Reject drawer · reason required · the person stays in the Candidates bank' });
    expect(stageInfo(withExits, withExits[7]!)?.drawer).toBe('Candidate pulled out or declined the offer · reason required · stays in the bank');
  });

  it('falls back to the stage type for a stage it cannot name, and shows nothing for an unknown one', () => {
    const custom = [stage('c1', 'Skills test', 'Assessment', 0), stage('c2', 'Mystery', 'Something else', 1)];
    expect(stageKind(custom[0]!)).toBe('assessment');
    expect(stageInfo(custom, custom[0]!)).toMatchObject({ drawer: 'Assessment' });
    expect(stageKind(custom[1]!)).toBeNull();
    expect(stageInfo(custom, custom[1]!)).toBeNull();
  });
});
