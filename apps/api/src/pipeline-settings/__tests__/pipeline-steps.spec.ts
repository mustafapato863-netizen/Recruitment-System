import { describe, expect, it } from 'vitest';
import { pipelineSteps, stageFilterValues } from '../pipeline-steps';

describe('pipeline display and transition keys', () => {
  const step = (name: string, stageType = name) => ({ id: name, name, stageType });
  it('keeps additional rounds in order and removes exit columns', () => {
    const steps = pipelineSteps([
      step('Screening'), step('HR Interview', 'Screening'), step('Skills test', 'Assessment'),
      step('Panel', 'Interview'), step('Offer'), step('Pre-hire'), step('Hired'), step('Rejected'), step('Other exit', 'exit'),
    ]);
    expect(steps.map(s => s.stageKey)).toEqual(['Screening', 'Interview', 'Skills test', 'Panel', 'Offer', 'Pre-Hire', 'Joined']);
    expect(steps[1].name).toBe('HR Interview');
  });

  it('does not collapse a separate interview round into the canonical stage', () => {
    expect(pipelineSteps([step('Screening'), step('Phone', 'Interview'), step('Interview')])
      .map(s => s.stageKey)).toEqual(['Screening', 'Phone', 'Interview']);
  });
});

describe('stage filter values', () => {
  const step = (name: string, stageType = name) => ({ id: name, name, stageType });
  const steps = pipelineSteps([
    step('Screening', 'Applied'), step('HR Interview', 'Screening'), step('Technical Interview', 'Interview'),
    step('Final Interview', 'Offer'), step('Assessment', 'Pre-Hire'), step('Offer', 'Joined'),
    step('Pre-hire', 'Pre-Hire'), step('Hired', 'Joined'),
  ]);

  it('reaches every configured interview round from the canonical Interview filter', () => {
    expect(stageFilterValues(steps, 'Interview').sort()).toEqual(
      ['Assessment', 'Final Interview', 'HR Interview', 'Interview', 'Technical Interview'].sort(),
    );
  });

  it('reaches the same group from a round name', () => {
    expect(stageFilterValues(steps, 'Technical Interview').sort()).toEqual(stageFilterValues(steps, 'Interview').sort());
  });

  it('matches a stage that no configured stage is named after', () => {
    expect(stageFilterValues(steps, 'Applied')).toEqual(['Applied']);
  });

  it('keeps later groups apart', () => {
    expect(stageFilterValues(steps, 'Pre-Hire').sort()).toEqual(['Pre-Hire', 'Pre-hire'].sort());
  });
});
