import { describe, expect, it } from 'vitest';
import { pipelineSteps } from '../pipeline-steps';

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
