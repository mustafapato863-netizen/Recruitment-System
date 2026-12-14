import type { PipelineStep } from '@recruitflow/contracts';

type Stage = Pick<PipelineStep, 'id' | 'name' | 'stageType'> & { isHiredStage?: boolean };
const exits = /^(exit|rejected|withdrawn|declined)$/i;
const canonical = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire', 'Joined'];

/** Preserve distinct rounds. Exact names take precedence over renamed steps. */
export function pipelineSteps(stages: Stage[]): PipelineStep[] {
  const active = stages.filter(s => !exits.test(s.stageType) && !exits.test(s.name));
  const reserved = new Set(active.map(s => s.name));
  return active.map(({ id, name, stageType, isHiredStage }, index) => {
    let stageKey = name;
    if (!canonical.includes(name)) {
      const previous = active[index - 1];
      const firstRound = previous?.name === 'Screening' && (
        /^interview$/i.test(stageType) ||
        (/^(screening|custom)$/i.test(stageType) && /^(?:(hr|technical|panel|final)[ _-]+)?interview$/i.test(name.trim()))
      );
      const alias = firstRound ? 'Interview'
        : isHiredStage || /^(hired|joined)$/i.test(name) ? 'Joined'
        : /^pre[ _-]?hire$/i.test(name) ? 'Pre-Hire'
        : canonical.find(key => key.toLowerCase() === name.toLowerCase());
      if (alias && !reserved.has(alias)) {
        stageKey = alias;
        reserved.add(alias);
      }
    }
    return { id, name, stageType, stageKey };
  });
}
