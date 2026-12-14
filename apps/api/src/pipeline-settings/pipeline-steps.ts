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

const CANONICAL_STAGE_KEYS = new Set(['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire', 'Joined']);

/**
 * The stage values a stage filter should match. Files on a configured round store that
 * round's own name ("Technical Interview"), so a filter for "Interview" has to reach
 * every configured round in that group, and a filter for a round name has to reach its
 * group too. The pipeline order decides the groups: a stage belongs to the group of the
 * last canonical stage before it.
 */
export function stageFilterValues(steps: PipelineStep[], requested: string): string[] {
  const wanted = requested.trim();
  if (!wanted) return [];
  if (!steps.length) return [wanted];
  const groups = new Map<string, Set<string>>();
  let group = steps[0]?.stageKey ?? '';
  for (const step of steps) {
    if (CANONICAL_STAGE_KEYS.has(step.stageKey)) group = step.stageKey;
    const set = groups.get(group) ?? new Set<string>();
    set.add(step.name);
    set.add(step.stageKey);
    groups.set(group, set);
  }
  const direct = steps.find((step) => step.name === wanted || step.stageKey === wanted);
  const groupKey = direct
    ? (CANONICAL_STAGE_KEYS.has(direct.stageKey)
      ? direct.stageKey
      : [...groups.entries()].find(([, names]) => names.has(direct.name))?.[0] ?? wanted)
    : wanted;
  const values = groups.get(groupKey);
  return values ? [...values] : [wanted];
}
