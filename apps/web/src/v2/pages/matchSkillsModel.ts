import type { Candidate } from '@recruitflow/contracts';
import { evidencedSkillPercentage } from '../api/matching';

export interface ScoredBenchCandidate {
  candidate: Candidate;
  profileOnlySkills: string[];
  matchedSkills: string[];
  missingSkills: string[];
  displayScore: number;
  availability: 'available' | 'notice' | 'unspecified';
  evidenceSnippets: Array<{ skill: string; snippets: string[] }>;
  alreadyOnJob: boolean;
  applicationId: string | null;
  stage: string | null;
  /** null until a server suggestion names this person. */
  addable: boolean | null;
  /** Set when vacancy requirements are missing or server match could not be loaded, so local/0% scores are never counted in rating tiers. */
  scoreState?: 'unavailable' | 'needs-requirements' | 'not-evaluated';
}

export interface ServerMatchedSkill {
  name: string;
  hasEvidence: boolean;
  snippets: string[];
}

export interface ServerCandidateMatch {
  matchedSkills: ServerMatchedSkill[];
  missingSkills: string[];
  alreadyOnJob: boolean;
  applicationId: string | null;
  stage: string | null;
  addable: boolean | null;
}

export interface ServerJobMatch {
  vacancyId: string;
  requiredSkills: string[];
  unmappedRequiredSkills: string[];
  byCandidateId: Record<string, ServerCandidateMatch>;
}

/** Job row on Match Skills. Redacted jobs stay read-only and are never filled in. */
export interface MatchSkillsVacancy {
  id: string;
  title?: string | null;
  position?: { id?: string; title?: string; code?: string } | null;
  positionId?: string;
  vacancyCode?: string;
  status?: string;
  department?: string | null;
  location?: string | null;
  openings?: number | null;
  requiredSkills?: string[] | null;
  minExperienceYears?: number | null;
  qualifications?: string | null;
  jobSummary?: string | null;
  openedAt?: string | null;
  redacted?: boolean;
  siteName?: string | null;
  targetSeats?: number | null;
}

export type MatchTier = 'all' | 'best' | 'good' | 'potential' | 'low';
export type RingMode = 'score' | 'no-evidence' | 'needs-requirements' | 'no-job' | 'unavailable' | 'not-evaluated';

export interface LocalPipelineMembership {
  applicationId: string | null;
  stage: string;
}

export const AVATAR_TONES = ['blue', 'green', 'rose', 'amber'] as const;

export const EMPTY_SERVER_FIELDS = {
  evidenceSnippets: [] as Array<{ skill: string; snippets: string[] }>,
  alreadyOnJob: false,
  applicationId: null as string | null,
  stage: null as string | null,
  addable: null as boolean | null,
};

export const ACCEPTING_APPLICATION_STATUSES = new Set(['Open', 'Partially Filled']);
export const MATCH_TIERS: readonly MatchTier[] = ['all', 'best', 'good', 'potential', 'low'];
export const PAGE_SIZE = 15;
export const CANDIDATE_FETCH_PAGE_SIZE = 100;
export const SUGGESTIONS_CACHE_TTL_MS = 2 * 60 * 1000;

export function classifyAvailability(candidate: Candidate): 'available' | 'notice' | 'unspecified' {
  const metadata = candidate.metadata as Record<string, unknown> | undefined;
  const raw = candidate.availability ?? metadata?.availability;
  const rawAvail = typeof raw === 'string' ? raw : '';
  if (/immediate|available/i.test(rawAvail)) return 'available';
  if (/notice|days|weeks|month/i.test(rawAvail)) return 'notice';
  return 'unspecified';
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function readStatusCode(err: unknown): number | null {
  if (!isRecord(err)) return null;
  if (typeof err.statusCode === 'number') return err.statusCode;
  if (typeof err.status === 'number') return err.status;
  return null;
}

export function parseTier(value: string | null): MatchTier {
  return MATCH_TIERS.includes(value as MatchTier) ? (value as MatchTier) : 'all';
}

export function parseSort(value: string | null): 'best' | 'exp' | 'name' {
  return value === 'exp' || value === 'name' ? value : 'best';
}

export function parsePage(value: string | null): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

export function buildPageWindow(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages = new Set<number>([1, total, current - 1, current, current + 1]);
  const sorted = Array.from(pages).filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: Array<number | 'ellipsis'> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push('ellipsis');
    out.push(sorted[i]);
  }
  return out;
}

export function sameQuery(left: URLSearchParams, right: URLSearchParams): boolean {
  const keys = new Set([...left.keys(), ...right.keys()]);
  for (const key of keys) {
    if (left.get(key) !== right.get(key)) return false;
  }
  return true;
}

export function isApplicationExists(err: unknown): boolean {
  if (!isRecord(err)) return false;
  if (err.code === 'APPLICATION_EXISTS') return true;
  return isRecord(err.details) && err.details.code === 'APPLICATION_EXISTS';
}

export function applyLocalPipeline(
  row: ScoredBenchCandidate,
  membership: Record<string, LocalPipelineMembership>,
  vacancyId: string,
): ScoredBenchCandidate {
  const local = membership[`${vacancyId}:${row.candidate.id}`];
  if (!local) return row;
  return {
    ...row,
    alreadyOnJob: true,
    applicationId: local.applicationId ?? row.applicationId,
    stage: local.stage,
    addable: false,
  };
}

function skillNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== 'string') return [];
    const name = item.name.trim();
    return name ? [name] : [];
  });
}

function matchedFromServer(value: unknown): ServerMatchedSkill[] {
  if (!Array.isArray(value)) return [];
  const skills: ServerMatchedSkill[] = [];
  for (const item of value) {
    if (!isRecord(item) || !isRecord(item.skill) || typeof item.skill.name !== 'string') continue;
    const name = item.skill.name.trim();
    if (!name) continue;
    const snippets = Array.isArray(item.evidence)
      ? item.evidence.flatMap((entry) => {
          if (!isRecord(entry) || typeof entry.snippet !== 'string') return [];
          const snippet = entry.snippet.trim();
          return snippet ? [snippet] : [];
        })
      : [];
    skills.push({ name, hasEvidence: item.hasEvidence === true, snippets });
  }
  return skills;
}

/** Accept only a suggestions payload for the job that was requested. Candidate lists and other jobs are ignored. */
export function parseSuggestions(raw: unknown, vacancyId: string): ServerJobMatch | null {
  if (!isRecord(raw) || raw.vacancyId !== vacancyId || !Array.isArray(raw.suggestions) || !Array.isArray(raw.requiredSkills)) return null;
  const unmappedRequiredSkills = Array.isArray(raw.unmappedRequiredSkills)
    ? raw.unmappedRequiredSkills.flatMap((item) => (typeof item === 'string' && item.trim() ? [item.trim()] : []))
    : [];
  const byCandidateId: Record<string, ServerCandidateMatch> = {};
  for (const item of raw.suggestions) {
    if (!isRecord(item) || !isRecord(item.candidate) || typeof item.candidate.id !== 'string') continue;
    const alreadyOnJob = item.alreadyOnJob === true;
    byCandidateId[item.candidate.id] = {
      matchedSkills: matchedFromServer(item.matchedSkills),
      missingSkills: skillNames(item.missingSkills),
      alreadyOnJob,
      applicationId: typeof item.applicationId === 'string' && item.applicationId.trim() ? item.applicationId : null,
      stage: typeof item.stage === 'string' && item.stage.trim() ? item.stage : null,
      addable: typeof item.addable === 'boolean' ? item.addable : (alreadyOnJob ? false : null),
    };
  }
  return { vacancyId, requiredSkills: skillNames(raw.requiredSkills), unmappedRequiredSkills, byCandidateId };
}

export function applyServerMatch(
  row: ScoredBenchCandidate,
  server: ServerJobMatch | null,
  vacancyId: string,
  activeRequiredSkills: string[],
): ScoredBenchCandidate {
  if (!server || server.vacancyId !== vacancyId) return row;
  const totalRequiredCount = activeRequiredSkills.length;
  const match = server.byCandidateId[row.candidate.id];
  if (!match) {
    return {
      ...row,
      matchedSkills: [],
      missingSkills: [],
      displayScore: 0,
      evidenceSnippets: [],
      scoreState: totalRequiredCount ? 'not-evaluated' : 'needs-requirements',
    };
  }
  const evidenced = match.matchedSkills.filter((skill) => skill.hasEvidence);
  const matchedSkills = evidenced.map((skill) => skill.name);
  const profileOnlySkills = match.matchedSkills.filter((skill) => !skill.hasEvidence).map((skill) => skill.name);
  const recorded = new Set([...matchedSkills, ...profileOnlySkills].map((skill) => skill.toLowerCase()));
  const missingSkills = [...new Set([...match.missingSkills, ...server.unmappedRequiredSkills])]
    .filter((skill) => !recorded.has(skill.toLowerCase()));
  return {
    ...row,
    matchedSkills,
    profileOnlySkills,
    missingSkills,
    scoreState: totalRequiredCount ? undefined : 'needs-requirements',
    displayScore: evidencedSkillPercentage(evidenced.length, totalRequiredCount) ?? 0,
    evidenceSnippets: evidenced.map((skill) => ({ skill: skill.name, snippets: skill.snippets })),
    alreadyOnJob: match.alreadyOnJob,
    applicationId: match.applicationId,
    stage: match.stage,
    addable: match.addable,
  };
}

export function availabilityLabel(availability: 'available' | 'notice' | 'unspecified'): string {
  if (availability === 'available') return '• Available';
  if (availability === 'notice') return 'Notice period';
  return 'Availability not specified';
}

export function getGaugeMeta(score: number): { label: string; tone: 'excellent' | 'strong' | 'good' | 'potential' | 'low'; color: string } {
  if (score >= 90) return { label: 'Excellent match', tone: 'excellent', color: 'var(--rf2-success)' };
  if (score >= 85) return { label: 'Strong match', tone: 'strong', color: 'var(--rf2-success)' };
  if (score >= 75) return { label: 'Good match', tone: 'good', color: 'var(--rf2-info)' };
  if (score >= 60) return { label: 'Potential match', tone: 'potential', color: 'var(--rf2-warning)' };
  return { label: 'Low match', tone: 'low', color: 'var(--rf2-danger)' };
}
