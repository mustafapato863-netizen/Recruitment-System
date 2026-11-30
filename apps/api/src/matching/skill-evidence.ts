/**
 * B6 evidence rules (v2 §7 "Suggest shows evidence or No evidence"; what counts
 * as evidence is open in v2, these are the defaults):
 *
 *  sourceType      | sourceRef               | counts as evidence when
 *  CV_TEXT         | candidate_documents.id  | the skill name appears as a whole phrase in the CV's extracted text
 *  SCREENING_NOTE  | screening_logs.id       | ... in a screening note
 *  SCORECARD       | interview_scorecards.id | ... in a scorecard's notes / strengths
 *  IMPORT          | candidate_import_rows.id| the skill was listed on an imported row
 *  MANUAL          | free (optional)         | a user adds it with a snippet (who + when recorded)
 *
 * A skill typed on the candidate profile (candidates.skills) is NOT evidence:
 * it shows as the skill with "No evidence" until one of the sources above exists.
 * Snippets are at most 200 characters around the match.
 */
export const EVIDENCE_SOURCE_TYPES = ['CV_TEXT', 'SCREENING_NOTE', 'SCORECARD', 'IMPORT', 'MANUAL'] as const;
export type EvidenceSourceType = (typeof EVIDENCE_SOURCE_TYPES)[number];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Clause-level cues. "ni" / "neither" cover the same guard as the validation helper plus those two forms. */
const NEGATION_CUE = /\b(?:no|not|never|without|lack|lacks|lacking|none|zero|ni|neither)\b/iu;

/** Text immediately before a match, staying inside the clause and within 40 characters. */
function clauseBefore(text: string, matchIndex: number): string {
  const windowStart = Math.max(0, matchIndex - 40);
  let start = windowStart;
  for (let i = matchIndex - 1; i >= windowStart; i -= 1) {
    const ch = text.charAt(i);
    if (ch === '.' || ch === ';' || ch === '\n' || ch === '!' || ch === '?') {
      start = i + 1;
      break;
    }
  }
  const slice = text.slice(start, matchIndex);
  const contrast = /\b(?:but|however)\b/giu;
  let cut = 0;
  for (const mark of slice.matchAll(contrast)) {
    cut = (mark.index ?? 0) + mark[0].length;
  }
  return slice.slice(cut);
}

function isNegatedAt(text: string, matchIndex: number): boolean {
  return NEGATION_CUE.test(clauseBefore(text, matchIndex));
}

/** Whole-phrase, case-insensitive, whitespace-tolerant match; returns a snippet or null. Negated mentions are skipped. */
export function findSkillSnippet(text: string | null | undefined, skillName: string, radius = 80): string | null {
  if (!text || !skillName.trim()) return null;
  const pattern = skillName.trim().split(/\s+/).map(escape).join('\\s+');
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_+#])(${pattern})(?=$|[^\\p{L}\\p{N}_+#])`, 'giu');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const prefix = match[1] ?? '';
    const body = match[2];
    if (!body) {
      if (re.lastIndex === match.index) re.lastIndex += 1;
      continue;
    }
    const start = match.index + prefix.length;
    const end = start + body.length;
    if (isNegatedAt(text, start)) {
      if (re.lastIndex === match.index) re.lastIndex += 1;
      continue;
    }
    const from = Math.max(0, start - radius);
    const to = Math.min(text.length, end + radius);
    const snippet = `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`;
    return snippet.slice(0, 200);
  }
  return null;
}

// Evidence needs an exact term or an explicit spelling/abbreviation. Related
// technologies in the broader discovery taxonomy are not interchangeable here.
const EVIDENCE_ALIASES = [
  ['ICU', 'intensive care unit', 'intensive care'],
  ['PICU', 'pediatric intensive care unit'],
  ['NICU', 'neonatal intensive care unit'],
  ['ACLS', 'advanced cardiac life support', 'advanced cardiovascular life support'],
  ['BLS', 'basic life support'],
  ['EHR', 'electronic health record', 'electronic health records'],
  ['EMR', 'electronic medical record', 'electronic medical records'],
  ['HRIS', 'human resources information system'],
  ['SQL', 'structured query language'],
  ['SQL Server', 'Microsoft SQL Server', 'MS SQL Server', 'MSSQL'],
  ['PostgreSQL', 'Postgres'],
  ['JavaScript', 'ECMAScript'],
  ['React', 'React.js', 'ReactJS'],
  ['Node.js', 'NodeJS', 'Node JS'],
  ['C#', 'CSharp', 'C Sharp'],
  ['.NET', 'dotnet'],
  ['ASP.NET Core', 'ASP NET Core'],
  ['Kubernetes', 'K8s'],
  ['AWS', 'Amazon Web Services'],
  ['Power BI', 'PowerBI', 'Microsoft Power BI'],
];

const normalizedSkill = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const aliasesByKey = new Map(EVIDENCE_ALIASES.flatMap((group) => group.map((alias) => [normalizedSkill(alias), group] as const)));

export function evidenceSkillKey(skill: string): string {
  const normalized = normalizedSkill(skill);
  const aliases = aliasesByKey.get(normalized);
  return aliases ? normalizedSkill(aliases[0]!) : normalized;
}

export function uniqueEvidenceSkills(skills: readonly string[]): string[] {
  const unique = new Map<string, string>();
  for (const skill of skills) {
    const key = evidenceSkillKey(skill);
    if (key && !unique.has(key)) unique.set(key, skill.trim());
  }
  return [...unique.values()];
}

export function findSkillEvidenceSnippet(text: string | null | undefined, skill: string): string | null {
  for (const term of [skill, ...(aliasesByKey.get(normalizedSkill(skill)) ?? [])]) {
    const snippet = findSkillSnippet(text, term);
    if (snippet) return snippet;
  }
  return null;
}

/** Use only CVs still eligible for review. Applies to direct reads and background evidence derivation. */
export function eligibleCvText(now = new Date()) {
  return {
    documentType: { equals: 'CV', mode: 'insensitive' as const },
    deletedAt: null,
    anonymizedAt: null,
    extractionText: { not: null },
    scanStatus: 'Clean',
    consentStatus: { notIn: ['Withdrawn', 'Expired'] },
    OR: [{ retentionExpiresAt: null }, { retentionExpiresAt: { gt: now } }],
  };
}

/** Extract only the profile's recorded qualifications for review. */
export function recordedEducation(metadata: unknown): string[] {
  if (!metadata || typeof metadata !== 'object' || !('educationHistory' in metadata) || !Array.isArray(metadata.educationHistory)) return [];
  const entries: string[] = [];
  for (const item of metadata.educationHistory as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const degree = typeof entry.degree === 'string' ? entry.degree.trim().slice(0, 120) : '';
    const major = typeof entry.major === 'string' ? entry.major.trim().slice(0, 120) : '';
    if (degree || major) entries.push([degree, major].filter(Boolean).join(' · '));
  }
  return [...new Set(entries)].slice(0, 10);
}
