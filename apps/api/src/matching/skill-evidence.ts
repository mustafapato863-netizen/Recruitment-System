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

const DESCRIPTIVE_CONCEPT_RULES: ReadonlyArray<{ requirementPattern: RegExp; candidateTerms: readonly string[] }> = [
  {
    requirementPattern: /\b(?:database|rdbms|data\s+model(?:ing)?|sql\s+design)\b/i,
    candidateTerms: ['SQL Server', 'PostgreSQL', 'Postgres', 'MySQL', 'SQL', 'Oracle', 'MongoDB', 'Stored Procedures', 'Query Tuning', 'Database', 'T-SQL', 'PL/SQL'],
  },
  {
    requirementPattern: /\b(?:programming|software\s+(?:development|engineering)|technology\s+stack|standard\s+tech(?:nology)?)\b/i,
    candidateTerms: ['C#', 'ASP.NET Core', '.NET', 'Entity Framework Core', 'Entity Framework', 'Java', 'Python', 'TypeScript', 'JavaScript', 'PHP', 'Node.js', 'Go', 'Angular', 'React'],
  },
  {
    requirementPattern: /\b(?:api|system\s+integration|web\s+services|microservices)\b/i,
    candidateTerms: ['REST API', 'REST', 'SOAP', 'GraphQL', 'Postman', 'Swagger', 'OpenAPI', 'API', 'Webhooks', 'HL7 v2', 'FHIR R4'],
  },
  {
    requirementPattern: /\b(?:interoperability|hl7|fhir|healthcare\s+(?:standards|systems)|hospital\s+(?:systems|applications))\b/i,
    candidateTerms: ['HL7 v2', 'HL7', 'FHIR R4', 'FHIR', 'HIS', 'EMR/EHR', 'EMR', 'EHR', 'LIS', 'RIS', 'DICOM', 'PACS'],
  },
  {
    requirementPattern: /\b(?:sdlc|agile|scrum|software\s+lifecycle)\b/i,
    candidateTerms: ['SDLC', 'Agile', 'Scrum', 'Azure DevOps', 'Jira', 'Git', 'CI/CD', 'Kanban'],
  },
  {
    requirementPattern: /\b(?:secure[-\s]*coding|application\s+security|cybersecurity|owasp)\b/i,
    candidateTerms: ['OWASP', 'RBAC', 'Audit Logging', 'OAuth', 'JWT', 'SSO', 'Security', 'Encryption', 'HTTPS'],
  },
  {
    requirementPattern: /\b(?:technical\s+documentation|documentation|diagrams?|specs?)\b/i,
    candidateTerms: ['Swagger', 'OpenAPI', 'Documentation', 'Confluence', 'Postman', 'Technical Writing', 'SRS', 'UAT'],
  },
  {
    requirementPattern: /\b(?:web\s+development|frontend|front-end|modern\s+framework|markup)\b/i,
    candidateTerms: ['HTML', 'HTML5', 'CSS', 'JavaScript', 'TypeScript', 'Angular', 'React', 'Vue', 'Bootstrap', 'Tailwind', 'Next.js'],
  },
  {
    requirementPattern: /\b(?:testing|quality\s+assurance|automated\s+tests?)\b/i,
    candidateTerms: ['xUnit', 'Jest', 'Vitest', 'Playwright', 'Selenium', 'UAT', 'Unit Testing', 'Manual Browser Testing'],
  },
  {
    requirementPattern: /\b(?:clinical|patient|hospital|icu|critical\s+care|nursing)\b/i,
    candidateTerms: ['ICU', 'Critical Care', 'ACLS', 'BLS', 'Patient Registration', 'Patient Care', 'Triage', 'EMR/EHR', 'Clinical'],
  },
];

const REQUIREMENT_STOPWORDS = new Set([
  'strong', 'skills', 'skill', 'ability', 'produce', 'clear', 'understanding', 'awareness', 'standards',
  'standard', 'group', 'groups', 'methodologies', 'methodology', 'fundamentals', 'fundamental', 'modern',
  'framework', 'frameworks', 'design', 'management', 'development', 'system', 'systems', 'healthcare',
  'with', 'and', 'the', 'for', 'into', 'from', 'experience', 'knowledge', 'basic', 'good', 'excellent',
]);

export function isDescriptiveSkillPhrase(requirement: string): boolean {
  const clean = requirement.normalize('NFKC').trim();
  if (!clean) return false;
  if (/[()/]/.test(clean)) return true;
  return clean.split(/[\s-]+/u).length >= 3;
}

/**
 * Extract concrete searchable candidate keywords/terms represented by a JD requirement,
 * including sub-terms inside broken parentheses (e.g. "web development fundamentals (HTML")
 * and mapped technology/clinical domain concepts.
 */
export function expandRequirementMatchTerms(requirement: string): string[] {
  const clean = requirement.normalize('NFKC').trim();
  if (!clean) return [];
  const terms: string[] = [];
  const seen = new Set<string>();
  const pushTerm = (term: string) => {
    const trimmed = term.replace(/^[([{'"`]+|[)\]}'"`.,;:]+$/gu, '').trim();
    if (!trimmed || trimmed.length < 2) return;
    const key = evidenceSkillKey(trimmed);
    if (!key || seen.has(key)) return;
    seen.add(key);
    terms.push(trimmed);
  };

  pushTerm(clean);

  if (isDescriptiveSkillPhrase(clean)) {
    const parts = clean
      .replace(/[()[\]]/gu, ' ')
      .split(/[/,;]+|\s+(?:and|or)\s+/iu)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const part of parts) {
      pushTerm(part);
      for (const word of part.split(/\s+/u)) {
        const lower = word.toLowerCase().replace(/[^a-z0-9+#.]/gu, '');
        if (lower.length >= 2 && !REQUIREMENT_STOPWORDS.has(lower)) {
          pushTerm(word);
        }
      }
    }

    for (const rule of DESCRIPTIVE_CONCEPT_RULES) {
      if (rule.requirementPattern.test(clean)) {
        for (const candidateTerm of rule.candidateTerms) pushTerm(candidateTerm);
      }
    }
  }

  return terms;
}

/**
 * Match a descriptive/composite JD requirement against candidate CV text and profile skills.
 * Returns { snippet, matchedTerm } if a positive match is found. Preserves exact matching for short skills.
 */
export function findDescriptiveSkillMatch(
  jdRequirement: string,
  texts: ReadonlyArray<string | null | undefined>,
  profileSkills: readonly string[] = [],
): { snippet: string | null; matchedTerm: string } | null {
  if (!isDescriptiveSkillPhrase(jdRequirement)) return null;
  const candidateTerms = expandRequirementMatchTerms(jdRequirement).slice(1); // skip raw phrase (checked earlier)
  if (!candidateTerms.length) return null;

  const profileKeys = new Map(profileSkills.map((s) => [evidenceSkillKey(s), s]));

  // First prefer a term present in CV documents/text so we get a real contextual snippet
  for (const term of candidateTerms) {
    for (const text of texts) {
      if (!text) continue;
      const snippet = findSkillEvidenceSnippet(text, term);
      if (snippet) return { snippet, matchedTerm: term };
    }
  }

  // Fallback to matching any concrete skill already listed on candidate.skills
  for (const term of candidateTerms) {
    const profileHit = profileKeys.get(evidenceSkillKey(term));
    if (profileHit) {
      return { snippet: null, matchedTerm: profileHit };
    }
  }

  return null;
}

/** Use only CVs still eligible for review. Applies to direct reads and background evidence derivation. */
/**
 * Newest-CV-only rule (approved 2026-12-14): when a candidate has more than one CV
 * on file, only the newest eligible CV counts as CV text for matching, ATS and skill
 * evidence. Superseded CVs stay stored and downloadable in the file history.
 */
export const CV_TEXT_DOCUMENT_LIMIT = 1;

/**
 * Evidence rows that may still count: everything except CV text tied to a
 * superseded CV. `currentCvIds` is the newest eligible CV per candidate
 * (CV_TEXT_DOCUMENT_LIMIT). Two cases stay permissive: a CV_TEXT row with no
 * document reference, and a candidate with no eligible CV to compare against
 * (for example a newest CV whose text could not be extracted). The rule only
 * drops CV text it can prove came from an older CV, and it never deletes rows.
 */
export function currentCvEvidence<T extends { sourceType: string; sourceRef?: string | null }>(
  evidence: readonly T[],
  currentCvIds: ReadonlySet<string>,
): T[] {
  if (currentCvIds.size === 0) return [...evidence];
  return evidence.filter((row) => row.sourceType !== 'CV_TEXT'
    || typeof row.sourceRef !== 'string'
    || currentCvIds.has(row.sourceRef));
}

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
