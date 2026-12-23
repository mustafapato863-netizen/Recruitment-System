/**
 * A3 (Admin seat): the single pipeline template, message templates, master data.
 * - B9 #21: GET /pipeline-templates lists only the one template; POST /pipeline-templates and POST /:id/duplicate → 409
 *   SINGLE_PIPELINE_TEMPLATE. v2 never offers New / Duplicate / Delete; it edits stage names in place
 *   (PATCH /pipeline-templates/:id/stages/:stageId {name}). Create is offered only when the list is empty.
 * - Templates: /email-templates and /whatsapp-templates (GET, POST, PATCH; DELETE soft-archives → status Archived, B2-21/B2F-8). Admin seat only.
 * - Master data: GET /master-data/catalog/:category, POST /master-data/catalog/:category/batch {rows:[{name}]} to add.
 *   Deactivate / reactivate = PATCH /master-data/catalog/:category/:id {status:'Inactive'|'Active'} (CoS Oct 10; B3 C3).
 *   Skills (#21 B2-21) deactivate as Archived through DELETE (archive, never a hard delete). Grade bands: B7 /master-data/grade-bands (POST/PATCH).
 */
import { getApi, patchApi, postApi, deleteApi } from '../../api/client';
import { domainError } from '../api/gates';

const list = <T,>(r: T[] | { data: T[] } | null | undefined): T[] => (Array.isArray(r) ? r : r?.data ?? []);
const enc = encodeURIComponent;

// ── Pipeline template ──
export interface PipelineTemplate { id: string; name: string; isDefault: boolean; status: string; stageCount?: number }
export interface PipelineStage {
  id: string;
  name: string;
  stageType: string;
  behaviorCode?: string | null;
  sortOrder: number;
  status: string;
  entryGate?: string | null;
  exitGate?: string | null;
  isHiredStage?: boolean;
  required?: boolean;
}
export async function fetchPipeline(): Promise<{ template: PipelineTemplate; stages: PipelineStage[] } | null> {
  const t = list(await getApi<PipelineTemplate[] | { data: PipelineTemplate[] }>('/pipeline-templates'))[0];
  if (!t) return null;
  const full = await getApi<PipelineTemplate & { stages?: PipelineStage[] }>(`/pipeline-templates/${enc(t.id)}`);
  return { template: t, stages: [...(full.stages ?? [])].filter((s) => s.status !== 'Archived').sort((a, b) => a.sortOrder - b.sortOrder) };
}
export const renameStage = (tid: string, sid: string, name: string) => patchApi(`/pipeline-templates/${enc(tid)}/stages/${enc(sid)}`, { name });
export const createStage = (
  tid: string,
  body: { name: string; stageType: string; behaviorCode?: string | null; sortOrder?: number; isHiredStage?: boolean; required?: boolean },
) => postApi<PipelineStage>(`/pipeline-templates/${enc(tid)}/stages`, body);
export const updateStage = (
  tid: string,
  sid: string,
  body: { name?: string; stageType?: string; behaviorCode?: string | null; sortOrder?: number; isHiredStage?: boolean; required?: boolean },
) => patchApi<PipelineStage>(`/pipeline-templates/${enc(tid)}/stages/${enc(sid)}`, body);
export const reorderStages = (tid: string, stageIds: string[]) =>
  patchApi(`/pipeline-templates/${enc(tid)}/stages/reorder`, { stageIds });

export interface WorkflowPosition {
  id: string;
  code: string;
  title: string;
  profile: 'technical' | 'clinical' | null;
  vacancies: Array<{ code: string; status: string }>;
}
export interface WorkflowImpact {
  positionId: string;
  positionTitle: string;
  currentProfile: string | null;
  proposedProfile: 'technical' | 'clinical';
  applyAllowed: boolean;
  protectedVacancyCodes: string[];
  preservedSnapshots: number;
  openCasesAdoptingProfile: Array<{ code: string; vacancyCode: string; stage: string }>;
  vacancies: Array<{ code: string; status: string; approvedHeadcount: number; joinedHeadcount: number; protected: boolean }>;
  message: string;
}
export const fetchWorkflowRules = () => getApi<{ positions: WorkflowPosition[] }>('/workflow-rules');
export const previewWorkflowRule = (positionId: string, profile: 'technical' | 'clinical') =>
  postApi<WorkflowImpact>('/workflow-rules/preview', { positionId, profile });
/** Same bound as ApplyWorkflowRuleDto.reason. Preview stays reason-free. */
export const WORKFLOW_RULE_REASON_MAX = 500;
export const applyWorkflowRule = (positionId: string, profile: 'technical' | 'clinical', reason: string) =>
  postApi<WorkflowImpact>('/workflow-rules/apply', { positionId, profile, reason: reason.trim() });
export const createPipeline = () => postApi<PipelineTemplate>('/pipeline-templates', { name: 'Default pipeline', isDefault: true });
export const isSingleTemplate = (e: unknown) => domainError(e)?.code === 'SINGLE_PIPELINE_TEMPLATE';
const EXIT_TYPES = new Set(['rejected', 'withdrawn', 'declined', 'exit']);
export const isExit = (s: PipelineStage) => EXIT_TYPES.has(s.stageType.trim().toLowerCase()) || EXIT_TYPES.has(s.name.trim().toLowerCase());

export const STAGE_TYPE_OPTIONS: Array<{ value: string; label: string; isHiredStage?: boolean }> = [
  { value: 'Applied', label: 'Intake (Applied)' },
  { value: 'Screening', label: 'Screening' },
  { value: 'Interview', label: 'Interview' },
  { value: 'Assessment', label: 'Assessment' },
  { value: 'Custom', label: 'Stage review' },
  { value: 'Offer', label: 'Offer' },
  { value: 'Pre-Hire', label: 'Pre-hire (Checklist & approval)' },
  { value: 'Joined', label: 'Hired / Joined (Target closure)', isHiredStage: true },
  { value: 'exit', label: 'Exit (Rejected / Withdrawn)' },
];

export const STAGE_PRESETS: ReadonlyArray<{ name: string; stageType: string; isHiredStage?: boolean }> = [
  { name: 'Pre-hire', stageType: 'Pre-Hire', isHiredStage: false },
  { name: 'Hired', stageType: 'Joined', isHiredStage: true },
  { name: 'Applied', stageType: 'Applied', isHiredStage: false },
  { name: 'Screening', stageType: 'Screening', isHiredStage: false },
  { name: 'Interview', stageType: 'Interview', isHiredStage: false },
  { name: 'Offer', stageType: 'Offer', isHiredStage: false },
];

export const normStageKey = (value: string) =>
  value.trim().toLowerCase().replace(/[\s_]+/g, '-').replace('prehire', 'pre-hire');

export function canonicalStageTypeValue(stageType: string, isHiredStage?: boolean): string {
  const key = normStageKey(stageType);
  if (isHiredStage || key === 'joined' || key === 'hired') return 'Joined';
  if (key === 'applied') return 'Applied';
  if (key === 'screening') return 'Screening';
  if (key === 'interview') return 'Interview';
  if (key === 'offer') return 'Offer';
  if (key === 'pre-hire') return 'Pre-Hire';
  if (EXIT_TYPES.has(key)) return 'exit';
  return stageType;
}

/**
 * What each v2 stage does (Roadmap §7–§8), keyed by stage kind; unknown names show "—".
 * `{next}` stands for the stage that actually follows this one in the template, so a renamed
 * or re-ordered stage never advertises a step that is not there.
 */
export const STAGE_INFO: Record<string, { drawer: string; actions: string; gate?: string }> = {
  applied: { drawer: 'Import CVs (single or bulk)', actions: 'Shortlist to {next} · Reject' },
  screening: { drawer: 'Log screening: outcome, notice period, written fit note', actions: 'Move to {next} · Reject' },
  interview: { drawer: 'Schedule interview: user-picker interviewer, room link', actions: 'Scorecard by the interviewer · Move to {next}' },
  assessment: { drawer: 'Assessment', actions: 'Schedule assessment · Review scorecard · Record decision' },
  custom: { drawer: 'Stage review', actions: 'Review requirements · Record decision · Move to next stage' },
  offer: { drawer: 'Offer draft (no pay) → Manager decision → Send offer → Record answer', actions: 'Approve / Request changes (Manager) · Withdraw', gate: 'Gate: Manager approval before Send offer' },
  'pre-hire': { drawer: 'Pre-hire checklist', actions: 'Submit for final approval · Record actual joining', gate: 'Gate: this job\'s required checks, then final approval' },
  joined: { drawer: '—', actions: 'Counts toward the job target; closes the application' },
  hired: { drawer: '—', actions: 'Counts toward the job target; closes the application' },
  rejected: { drawer: 'Reject drawer · reason required · the person stays in the Candidates bank', actions: '' },
  withdrawn: { drawer: 'Candidate pulled out or declined the offer · reason required · stays in the bank', actions: '' },
};
/** A stage keeps its own name as the kind when the name is a canonical stage. */
const CANONICAL_NAME_KIND: Record<string, string> = {
  applied: 'applied',
  screening: 'screening',
  interview: 'interview',
  assessment: 'assessment',
  offer: 'offer',
  'pre-hire': 'pre-hire',
  joined: 'joined',
  hired: 'joined',
  rejected: 'rejected',
  withdrawn: 'withdrawn',
};

/** An interview round by name: "Interview", "HR Interview", "Technical Interview", "Final Interview"… */
const INTERVIEW_ROUND = /^(?:(?:hr|technical|tech|panel|final|first|second|third)[ _-]+)?interview$/i;

/**
 * What a stage is, from its own name first: a template whose stage types drifted away from the
 * stage names (an "HR Interview" still typed Screening) would otherwise describe the wrong step.
 * Falls back to the stage type, then to the hired flag.
 */
export function stageKind(s: Pick<PipelineStage, 'name' | 'stageType' | 'behaviorCode' | 'isHiredStage'>): string | null {
  if (s.behaviorCode) {
    const behKey = normStageKey(s.behaviorCode);
    if (STAGE_INFO[behKey]) return behKey;
  }
  const nameKey = normStageKey(s.name);
  const byName = CANONICAL_NAME_KIND[nameKey];
  if (byName) return byName;
  if (INTERVIEW_ROUND.test(nameKey)) return 'interview';
  if (s.isHiredStage) return 'joined';
  const typeKey = normStageKey(s.stageType);
  return STAGE_INFO[typeKey] ? typeKey : null;
}

/** Fills the following stage into a behavior line, or drops the clause that names it. */
export const withNextStage = (text: string, nextName?: string) => (nextName
  ? text.replace('{next}', nextName)
  : text.split(' · ').filter((part) => !part.includes('{next}')).join(' · '));

/**
 * The gate that a move out of this stage hits. A stage's own gate (offer approval, the joining
 * checks) stays on it; the boundary gates belong to the step after: the screen note guards entry
 * into the interview rounds, the scorecards guard the move to Offer.
 */
function stageGate(kind: string, next: PipelineStage | undefined, nextKind: string | null, own?: string): string | undefined {
  if (own) return own;
  if (!next) return undefined;
  if (nextKind === 'interview' && kind !== 'interview') return `Gate: screen note saved before ${next.name}`;
  if (nextKind === 'offer') return `Gate: scorecard submitted before ${next.name}`;
  return undefined;
}

/** What one configured stage does, and the step that actually follows it in this template. */
export function stageInfo(stages: PipelineStage[], s: PipelineStage): { drawer: string; actions: string; gate?: string } | null {
  const kind = stageKind(s);
  const behavior = kind ? STAGE_INFO[kind] : undefined;
  if (!behavior) return null;
  const index = stages.findIndex((row) => row.id === s.id);
  const next = index >= 0 ? stages[index + 1] : undefined;
  const gate = stageGate(kind as string, next, next ? stageKind(next) : null, behavior.gate);
  return {
    drawer: behavior.drawer,
    actions: withNextStage(behavior.actions, next?.name),
    ...(gate ? { gate } : {}),
  };
}

// ── Templates ──
export type Channel = 'email' | 'whatsapp';
export interface MessageTemplate { id: string; name: string; category: string; subject?: string; bodyTemplate: string; isDefault: boolean; status: string; interviewType?: string }
const TPL_PATH: Record<Channel, string> = { email: '/email-templates', whatsapp: '/whatsapp-templates' };
export const CATEGORIES: Record<Channel, Array<[string, string]>> = {
  email: [['stage_auto', 'Stage email (sent on a move)'], ['notification', 'Notification'], ['misc', 'Other']],
  whatsapp: [['ack', 'Acknowledgement'], ['interview_invite', 'Schedule interview drawer'], ['offer_next_step', 'Send offer drawer'], ['rejection', 'Reject drawer'], ['misc', 'Other']],
};
/** Server interpolation keys (email + WhatsApp services). Missing ones stay as {{key}}. */
export const VARIABLES = ['candidateName', 'positionTitle', 'stageName', 'organizationName'] as const;
export const SAMPLE: Record<string, string> = { candidateName: 'Ahmed Embaby', positionTitle: 'HRIS Developer', stageName: 'Interview', organizationName: 'RecruitFlow' };
export const render = (t: string) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => SAMPLE[k] ?? m);
export const unknownVars = (t: string) => [...new Set([...t.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))].filter((k) => !(VARIABLES as readonly string[]).includes(k));
export async function fetchTemplates(ch: Channel): Promise<MessageTemplate[]> {
  return list(await getApi<MessageTemplate[] | { data: MessageTemplate[] }>(TPL_PATH[ch])).filter((t) => t.status !== 'Archived' && t.status !== 'Inactive').sort((a, b) => a.name.localeCompare(b.name));
}
export type TemplateInput = Pick<MessageTemplate, 'name' | 'category' | 'bodyTemplate'> & {
  subject?: string;
  interviewType?: string;
};
export const saveTemplate = (ch: Channel, id: string | null, body: TemplateInput) =>
  (id ? patchApi<MessageTemplate>(`${TPL_PATH[ch]}/${enc(id)}`, body) : postApi<MessageTemplate>(TPL_PATH[ch], body));
/** B2F-8: DELETE soft-archives (status Archived); nothing is hard-deleted. Archived templates drop out of the list. */
export const archiveTemplate = (ch: Channel, id: string) => deleteApi<unknown>(`${TPL_PATH[ch]}/${enc(id)}`);

// ── Master data ──
export interface CatalogValue { id: string; name: string; code?: string | null; status: string; version?: number; timezone?: string | null; metadata?: Record<string, unknown> | null }
export interface CatalogDef { category: string; title: string; hint: string }
export const CATALOGS: CatalogDef[] = [
  { category: 'skills', title: 'Skills', hint: 'Skill library for matching and Compare' },
  { category: 'departments', title: 'Departments', hint: 'Owning department on a requisition' },
  { category: 'job-titles', title: 'Positions', hint: 'Standard positions available on requisitions' },
  { category: 'branches', title: 'Branches & Sites', hint: 'Hospital branches and clinic locations' },
  { category: 'grades', title: 'Grades', hint: 'Pay grades referenced by requisitions and grade bands' },
  { category: 'interview-types', title: 'Interview types', hint: 'Interview rounds offered when scheduling interviews and templates' },
  { category: 'candidate-sources', title: 'Candidate sources', hint: 'Sourcing channels offered during CV intake and candidate creation' },
  { category: 'nationalities', title: 'Nationalities', hint: 'Optional soft preference on requisitions and bank profiles' },
  { category: 'opening-reasons', title: 'Opening reasons', hint: 'Structured reasons for opening a requisition' },
  { category: 'screening-methods', title: 'Screening methods', hint: 'Agreed screening contact methods (Phone, Video, In person, WhatsApp)' },
  { category: 'screening-outcomes', title: 'Screening outcomes', hint: 'Configured outcomes separated from salary comparison' },
  { category: 'screening-next-actions', title: 'Screening next actions', hint: 'Recruiter next steps recorded at the end of screening' },
  { category: 'rejection-reasons', title: 'Rejection reasons', hint: 'Required on Reject and Withdrawn' },
  { category: 'hold-reasons', title: 'Hold reasons', hint: 'Required to put a job on hold' },
  { category: 'close-reasons', title: 'Close reasons', hint: 'Required to close a job' },
  { category: 'reassign-reasons', title: 'Reassign reasons', hint: 'Shown in the Manager’s Reassign drawer' },
];
/** null = category not on this server (404/400). */
export async function fetchCatalog(category: string): Promise<CatalogValue[] | null> {
  try { return list(await getApi<CatalogValue[] | { data: CatalogValue[] }>(`/master-data/catalog/${enc(category)}`)); }
  catch (e) { const s = (e as { statusCode?: number })?.statusCode; if (s === 404 || s === 400) return null; throw e; }
}
export const normalizeCatalogText = (value: string) =>
  value.replace(/[\u00a0\u2007\u202f]/g, ' ').trim().replace(/\s+/g, ' ');
export const catalogKey = (value: string) => normalizeCatalogText(value).toLowerCase();

export const addValue = (
  category: string,
  name: string,
  extra?: { timezone?: string; defaultDuration?: number | null; code?: string | null; metadata?: Record<string, unknown> | null },
) => {
  const cleanName = normalizeCatalogText(name);
  const metadata = extra?.metadata
    ? extra.metadata
    : category === 'interview-types' && typeof extra?.defaultDuration === 'number' && Number.isFinite(extra.defaultDuration)
      ? { defaultDuration: Math.round(extra.defaultDuration) }
      : undefined;
  return postApi(`/master-data/catalog/${enc(category)}/batch`, {
    rows: [
      {
        name: cleanName,
        ...(extra?.code ? { code: extra.code } : {}),
        ...(extra?.timezone?.trim() ? { timezone: extra.timezone.trim() } : {}),
        ...(metadata ? { metadata } : {}),
      },
    ],
  });
};
export const updateCatalogValue = (
  category: string,
  v: CatalogValue,
  updates: { name: string; timezone?: string | null; defaultDuration?: number | null; code?: string | null; metadata?: Record<string, unknown> | null },
) => {
  let nextMetadata = updates.metadata !== undefined ? updates.metadata : v.metadata;
  if (category === 'interview-types' && updates.defaultDuration !== undefined) {
    const merged: Record<string, unknown> = { ...(v.metadata ?? {}) };
    if (updates.defaultDuration === null) {
      delete merged.defaultDuration;
    } else {
      merged.defaultDuration = Math.round(updates.defaultDuration);
    }
    nextMetadata = Object.keys(merged).length > 0 ? merged : null;
  }
  const nextCode = updates.code !== undefined ? updates.code : v.code;
  return postApi(`/master-data/catalog/${enc(category)}/batch`, {
    rows: [
      {
        id: v.id,
        name: normalizeCatalogText(updates.name),
        status: v.status,
        ...(category === 'branches'
          ? { timezone: updates.timezone?.trim() ?? '' }
          : category === 'job-titles'
            ? { ...(nextCode ? { code: nextCode } : {}) }
            : {
                ...(nextCode !== undefined ? { code: nextCode } : {}),
                ...(nextMetadata !== undefined ? { metadata: nextMetadata } : {}),
              }),
        ...(typeof v.version === 'number' ? { expectedVersion: v.version } : {}),
      },
    ],
  });
};
export const updateBranchTimezone = (v: CatalogValue, timezone: string | null) =>
  postApi('/master-data/catalog/branches/batch', {
    rows: [{ id: v.id, name: v.name, timezone: timezone?.trim() ?? '', ...(typeof v.version === 'number' ? { expectedVersion: v.version } : {}) }],
  });
/**
 * #21/#23 (B2-21, B2R-7): a deactivated catalog value is `Archived`, sent as DELETE /master-data/catalog/:category/:id
 * (→ {status:'Archived'}, nothing is deleted). PATCH only accepts 'Active'|'Inactive', so it never sends 'Inactive' for these.
 * Exception per master-data.service DEACTIVATE_ONLY: the reason lists (hold/close/rejection/reassign) are deactivate-only;
 * their DELETE and PATCH both store 'Inactive', so they keep PATCH {status:'Inactive'}. Reactivating is PATCH {status:'Active'}
 * (or batch save for branches).
 */
export const REASON_LISTS: ReadonlySet<string> = new Set([
  'opening-reasons',
  'rejection-reasons',
  'hold-reasons',
  'close-reasons',
  'reassign-reasons',
]);
export const ARCHIVED_ON_DEACTIVATE = { has: (category: string) => !REASON_LISTS.has(category) } as const;
export const deactivatedStatus = (category: string): 'Archived' | 'Inactive' => (ARCHIVED_ON_DEACTIVATE.has(category) ? 'Archived' : 'Inactive');
export const setValueStatus = (category: string, v: CatalogValue, status: 'Active' | 'Inactive') => {
  if (status === 'Inactive' && ARCHIVED_ON_DEACTIVATE.has(category)) {
    return deleteApi<{ id: string; deactivated: true; status: 'Archived' }>(`/master-data/catalog/${enc(category)}/${enc(v.id)}`);
  }
  if ((category === 'branches' || category === 'job-titles') && status === 'Active') {
    return postApi(`/master-data/catalog/${enc(category)}/batch`, {
      rows: [
        {
          id: v.id,
          name: v.name,
          status: 'Active',
          ...(category === 'job-titles' && v.code ? { code: v.code } : {}),
          ...(typeof v.version === 'number' ? { expectedVersion: v.version } : {}),
        },
      ],
    });
  }
  return patchApi(`/master-data/catalog/${enc(category)}/${enc(v.id)}`, { status });
};

export interface Band { id: string; grade?: { id: string; name: string } | null; site?: { id: string; name: string } | null; currency: string; status: string; minMonthlyBase?: number | null; maxMonthlyBase?: number | null }
/** CoS: Admins see band amounts when they hold MASTER_DATA_MANAGE (they maintain the bands); the server decides what it returns. */
export const canSeeBandAmounts = (permissions: readonly string[] | undefined, isAdministrator = false) =>
  isAdministrator || (permissions ?? []).includes('MASTER_DATA_MANAGE') || (permissions ?? []).includes('OFFER_PAY_VIEW');
export async function fetchBands(): Promise<Band[] | null> {
  try { return list(await getApi<Band[] | { data: Band[] }>('/master-data/grade-bands')); }
  catch (e) { if ((e as { statusCode?: number })?.statusCode === 404) return null; throw e; }
}
export interface BandInput { gradeId: string; branchId: string; currency: string; minMonthlyBase: number; maxMonthlyBase: number }
export const createBand = (b: BandInput) => postApi<Band>('/master-data/grade-bands', b);
export const updateBand = (id: string, b: Partial<BandInput> & { status?: 'Active' | 'Inactive' }) => patchApi<Band>(`/master-data/grade-bands/${enc(id)}`, b);
export const fetchOptions = async (category: 'grades' | 'branches') => ((await fetchCatalog(category)) ?? []).filter((v) => v.status === 'Active');
