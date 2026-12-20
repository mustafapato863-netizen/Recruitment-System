import { WORKFLOW_BEHAVIOR_CODES, type WorkflowBehaviorCode } from '@recruitflow/contracts';

export { WORKFLOW_BEHAVIOR_CODES, type WorkflowBehaviorCode };

export const MANDATORY_WORKFLOW_BEHAVIORS = ['Offer', 'Pre-Hire', 'Joined'] as const;
export const EXIT_WORKFLOW_BEHAVIORS = ['Rejected', 'Withdrawn'] as const;

export const SCREENING_OUTCOME_BEHAVIORS = [
  'PASSED',
  'FAILED',
  'INFO_REQUESTED',
  'HOLD',
] as const;

export type ScreeningOutcomeBehavior = (typeof SCREENING_OUTCOME_BEHAVIORS)[number];

export interface PipelineStageConfigInput {
  id?: string | undefined;
  name: string;
  stageType?: string | null | undefined;
  behaviorCode?: string | null | undefined;
  sortOrder?: number | undefined;
  slaDays?: number | null | undefined;
  isHiredStage?: boolean | undefined;
  status?: string | undefined;
}

export interface PipelineValidationResult {
  valid: boolean;
  code?: 'INVALID_STAGE_CONFIG' | 'MANDATORY_STAGE_REQUIRED' | 'DUPLICATE_STAGE_NAME';
  message: string | null;
  fieldErrors: Record<string, string[]>;
}

const BEHAVIOR_CANONICAL_MAP = new Map<string, WorkflowBehaviorCode>(
  WORKFLOW_BEHAVIOR_CODES.map((code) => [code.toLowerCase(), code]),
);

export function isValidBehaviorCode(value: unknown): value is WorkflowBehaviorCode {
  return typeof value === 'string' && (WORKFLOW_BEHAVIOR_CODES as readonly string[]).includes(value);
}

export function normalizeBehaviorCodeInput(value: string | null | undefined): WorkflowBehaviorCode | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const direct = BEHAVIOR_CANONICAL_MAP.get(trimmed.toLowerCase());
  if (direct) return direct;
  const normalized = trimmed.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (normalized === 'pre hire' || normalized === 'prehire') return 'Pre-Hire';
  if (normalized === 'hired' || normalized === 'joined') return 'Joined';
  return null;
}

/**
 * Resolve a stage's semantic workflow behavior, preferring explicit `behaviorCode`
 * and falling back cleanly to `isHiredStage`, `stageType`, and normalized `name`.
 */
export function inferStageBehaviorCode(stage: {
  name: string;
  stageType?: string | null | undefined;
  behaviorCode?: string | null | undefined;
  isHiredStage?: boolean | undefined;
}): WorkflowBehaviorCode {
  const explicit = normalizeBehaviorCodeInput(stage.behaviorCode);
  if (explicit) return explicit;

  if (stage.isHiredStage) return 'Joined';

  const nameNorm = stage.name.trim().toLowerCase();
  const typeNorm = (stage.stageType ?? '').trim().toLowerCase();

  if (nameNorm === 'rejected' || typeNorm === 'rejected') return 'Rejected';
  if (nameNorm === 'withdrawn' || nameNorm === 'declined' || typeNorm === 'withdrawn' || typeNorm === 'declined') {
    return 'Withdrawn';
  }
  if (typeNorm === 'exit') return 'Rejected';

  // Exact canonical names take precedence over shifted legacy stageTypes
  if (nameNorm === 'applied') return 'Applied';
  if (nameNorm === 'screening') return 'Screening';
  if (nameNorm === 'interview') return 'Interview';
  if (nameNorm === 'assessment') return 'Assessment';
  if (nameNorm === 'offer') return 'Offer';
  if (/^pre[ _-]?hire$/i.test(nameNorm)) return 'Pre-Hire';
  if (nameNorm === 'joined' || nameNorm === 'hired') return 'Joined';

  // Descriptive round names take precedence over shifted stageTypes
  if (/(?:assessment|skills?\s*test)/i.test(nameNorm)) return 'Assessment';
  if (/\b(?:interview|panel)\b/i.test(nameNorm)) return 'Interview';
  if (/^screen(?:ing)?\b/i.test(nameNorm)) return 'Screening';

  // Fallback to stageType for fully custom display names
  if (typeNorm === 'joined' || typeNorm === 'hired') return 'Joined';
  if (/^pre[ _-]?hire$/i.test(typeNorm)) return 'Pre-Hire';
  if (typeNorm === 'offer') return 'Offer';
  if (typeNorm === 'assessment') return 'Assessment';
  if (typeNorm === 'interview') return 'Interview';
  if (typeNorm === 'screening') return 'Screening';
  if (typeNorm === 'applied') return 'Applied';

  return 'Custom';
}

export function validateSlaDays(slaDays: unknown): string | null {
  if (slaDays === undefined || slaDays === null) return null;
  if (typeof slaDays !== 'number' || !Number.isInteger(slaDays) || slaDays < 1 || slaDays > 365) {
    return 'SLA days must be a whole number between 1 and 365.';
  }
  return null;
}

export function validatePipelineStagesConfiguration(
  stages: readonly PipelineStageConfigInput[],
  options: { requireMandatoryStages?: boolean } = {},
): PipelineValidationResult {
  const requireMandatory = options.requireMandatoryStages ?? true;
  const fieldErrors: Record<string, string[]> = {};
  const addError = (field: string, msg: string) => {
    fieldErrors[field] = [...(fieldErrors[field] ?? []), msg];
  };

  const active = [...stages]
    .filter((s) => s.status !== 'Archived' && s.status !== 'Inactive')
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const seenNames = new Map<string, number>();
  const resolved = active.map((stage, index) => {
    const trimmedName = (stage.name ?? '').trim();
    if (!trimmedName) {
      addError(`stages.${index}.name`, 'Stage name is required.');
    } else {
      const key = trimmedName.toLowerCase();
      if (seenNames.has(key)) {
        addError(`stages.${index}.name`, `Duplicate stage name "${trimmedName}".`);
      } else {
        seenNames.set(key, index);
      }
    }

    if (stage.behaviorCode !== undefined && stage.behaviorCode !== null && stage.behaviorCode !== '') {
      const normalized = normalizeBehaviorCodeInput(stage.behaviorCode);
      if (!normalized) {
        addError(
          `stages.${index}.behaviorCode`,
          `Unsupported behaviorCode "${stage.behaviorCode}". Allowed values: ${WORKFLOW_BEHAVIOR_CODES.join(', ')}.`,
        );
      }
    }

    const slaError = validateSlaDays(stage.slaDays);
    if (slaError) {
      addError(`stages.${index}.slaDays`, slaError);
    }

    return {
      index,
      stage,
      behavior: inferStageBehaviorCode(stage),
    };
  });

  const joinedStages = resolved.filter((r) => r.behavior === 'Joined' || r.stage.isHiredStage === true);
  if (joinedStages.length > 1) {
    for (const dup of joinedStages.slice(1)) {
      addError(
        `stages.${dup.index}.behaviorCode`,
        'Only one terminal Joined stage is allowed in a pipeline.',
      );
    }
  }

  const offerIndices = resolved.filter((r) => r.behavior === 'Offer').map((r) => r.index);
  const preHireIndices = resolved.filter((r) => r.behavior === 'Pre-Hire').map((r) => r.index);
  const joinedIndices = joinedStages.map((r) => r.index);

  if (requireMandatory && active.length > 0) {
    for (const mandatory of MANDATORY_WORKFLOW_BEHAVIORS) {
      const present = resolved.some((r) => r.behavior === mandatory);
      if (!present) {
        addError('stages', `Pipeline must retain an active "${mandatory}" control stage.`);
      }
    }
  }

  const firstOffer = offerIndices[0];
  const firstPreHire = preHireIndices[0];
  const firstJoined = joinedIndices[0];

  if (firstOffer !== undefined && firstPreHire !== undefined && firstPreHire < firstOffer) {
    addError(
      `stages.${firstPreHire}.sortOrder`,
      'Pre-Hire cannot precede Offer; mandatory Offer approval controls cannot be bypassed.',
    );
  }
  if (firstPreHire !== undefined && firstJoined !== undefined && firstJoined < firstPreHire) {
    addError(
      `stages.${firstJoined}.sortOrder`,
      'Joined cannot precede Pre-Hire; mandatory compliance and final approval controls cannot be bypassed.',
    );
  }
  if (firstOffer !== undefined && firstJoined !== undefined && firstJoined < firstOffer) {
    addError(
      `stages.${firstJoined}.sortOrder`,
      'Joined cannot precede Offer; mandatory Offer controls cannot be bypassed.',
    );
  }

  const firstNonExitLastIdx = resolved.reduce(
    (last, r) => (r.behavior === 'Rejected' || r.behavior === 'Withdrawn' ? last : Math.max(last, r.index)),
    -1,
  );
  for (const r of resolved) {
    if ((r.behavior === 'Rejected' || r.behavior === 'Withdrawn') && r.index < firstNonExitLastIdx) {
      addError(
        `stages.${r.index}.sortOrder`,
        `Exit stage "${r.stage.name}" must appear after active recruitment stages.`,
      );
    }
  }

  const hasErrors = Object.keys(fieldErrors).length > 0;
  if (!hasErrors) {
    return { valid: true, message: null, fieldErrors: {} };
  }

  const firstError = Object.values(fieldErrors)[0]?.[0] ?? 'Invalid pipeline stage configuration.';
  const code = fieldErrors.stages?.some((m) => m.includes('must retain an active'))
    ? 'MANDATORY_STAGE_REQUIRED'
    : Object.values(fieldErrors).flat().some((m) => m.startsWith('Duplicate stage name'))
      ? 'DUPLICATE_STAGE_NAME'
      : 'INVALID_STAGE_CONFIG';

  return {
    valid: false,
    code,
    message: firstError,
    fieldErrors,
  };
}

export function resolveScreeningOutcomeBehavior(
  input: string | { code?: string | null; name?: string | null; metadata?: unknown } | null | undefined,
): ScreeningOutcomeBehavior | null {
  if (!input) return null;
  if (typeof input === 'string') {
    return matchOutcomeToken(input);
  }
  const meta =
    input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
      ? (input.metadata as Record<string, unknown>)
      : null;
  if (typeof meta?.behaviorCode === 'string') {
    const fromMeta = matchOutcomeToken(meta.behaviorCode);
    if (fromMeta) return fromMeta;
  }
  if (input.code) {
    const fromCode = matchOutcomeToken(input.code);
    if (fromCode) return fromCode;
  }
  if (input.name) {
    const fromName = matchOutcomeToken(input.name);
    if (fromName) return fromName;
  }
  return null;
}

function matchOutcomeToken(raw: string): ScreeningOutcomeBehavior | null {
  const norm = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!norm) return null;
  if (norm === 'PASSED' || norm === 'PASS' || norm === 'SHORTLISTED' || norm === 'PROCEED') return 'PASSED';
  if (norm === 'FAILED' || norm === 'FAIL' || norm === 'REJECTED' || norm === 'DO_NOT_PROCEED') return 'FAILED';
  if (norm === 'INFO_REQUESTED' || norm === 'INFORMATION_REQUESTED' || norm === 'REQUEST_INFO' || norm === 'REQUEST_INFORMATION') {
    return 'INFO_REQUESTED';
  }
  if (norm === 'HOLD' || norm === 'ON_HOLD' || norm === 'KEEP_IN_SCREENING') return 'HOLD';
  return null;
}

export function isScreeningOutcomeReadyForInterview(behavior: ScreeningOutcomeBehavior | null): boolean {
  return behavior === 'PASSED';
}
