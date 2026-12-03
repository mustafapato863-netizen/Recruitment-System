import type { ConfigService } from '@nestjs/config';
import type { JdCriteriaDefinition } from '@recruitflow/contracts';
import { parseLanguageRating } from '@recruitflow/validation';
import { callNvidiaChatJson, cleanStr, cleanStrList, readNvidiaEnv } from '../resume/providers/nvidia-nim.client';
import { evidenceSkillKey } from './skill-evidence';

export type DuplicateVerdict = 'exact_contact' | 'likely_duplicate' | 'possible_duplicate' | 'unlikely_same_person';
export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface DuplicateMatchAiAnalysis {
  engine: 'nvidia' | 'local';
  verdict: DuplicateVerdict;
  confidence: ConfidenceLevel;
  signals: string[];
  reason: string;
}

export interface DuplicateAiInsight {
  engine: 'nvidia' | 'local';
  summary: string;
  recommendedAction: 'link_existing' | 'review_manually' | 'create_new';
}

export interface DuplicateEvaluationCandidate {
  candidateId: string;
  candidateCode: string;
  name: string;
  status: string;
  currentTitle: string | null;
  currentCompany: string | null;
  location: string | null;
  experienceYears: number | null;
  skills: string[];
  matchedBy: Array<'email' | 'phone'>;
  emailHandleMatch: boolean;
  phoneTailMatch: boolean;
}

export interface IncomingDuplicateProfile {
  firstName?: string | null;
  lastName?: string | null;
  emailHandle?: string | null;
  phoneTail?: string | null;
  currentTitle?: string | null;
  currentCompany?: string | null;
  location?: string | null;
  experienceYears?: number | null;
  skills?: string[];
  summary?: string | null;
}

export interface SkillGapTransferableMatch {
  jdSkill: string;
  candidateSkill: string;
  rationale: string;
}

export interface SkillGapMissingItem {
  skill: string;
  severity: 'critical' | 'moderate' | 'minor';
  reason: string;
  interviewProbe: string;
}

export interface LanguageGapItem {
  language: string;
  status: 'met' | 'below_level' | 'missing' | 'unrated';
  note: string;
}

export interface SkillGapAnalysis {
  engine: 'nvidia' | 'local';
  overallVerdict: 'strong_match' | 'trainable_gap' | 'partial_fit' | 'significant_gap';
  summary: string;
  directMatches: string[];
  transferableMatches: SkillGapTransferableMatch[];
  criticalGaps: SkillGapMissingItem[];
  languageGaps: LanguageGapItem[];
  recommendedNextStep: string;
}

export interface SkillGapVacancyContext {
  title: string;
  department: string | null;
  requiredSkills: string[];
  preferredSkills: string[];
  requiredCertifications: string[];
  minExperienceYears: number | null;
  jdCriteria?: JdCriteriaDefinition | null;
  jdSummary?: string | null;
  responsibilities?: string | null;
  qualifications?: string | null;
}

export interface SkillGapCandidateInput {
  title?: string | null;
  summary?: string | null;
  skills: string[];
  certifications: string[];
  languages: string[];
  experienceYears: number | null;
  rawText?: string | null;
}

interface NvidiaDuplicateResponse {
  summary?: unknown;
  recommendedAction?: unknown;
  assessments?: unknown;
}

interface NvidiaSkillGapResponse {
  overallVerdict?: unknown;
  summary?: unknown;
  directMatches?: unknown;
  transferableMatches?: unknown;
  criticalGaps?: unknown;
  languageGaps?: unknown;
  recommendedNextStep?: unknown;
}

const DUPLICATE_NVIDIA_PROMPT = `You are a cautious, insightful Recruitment Identity & Duplicate Verification Analyst.
Compare an incoming CV applicant profile against shortlisted existing candidate profiles in the organization's ATS database.

Think wisely beyond naive exact-string matching:
1. Recognize Arabic/English transliteration variants (e.g. Mohamed/Mohammed/Muhammad, Youssef/Yousef/Yusuf, Tariq/Tarek, Omar/Umar, Nour/Noor, Abdelrahman/Abdulrahman), middle names, or swapped First/Last order.
2. Notice strong corroborating signals when email/phone changed: same email local-part on a new domain (emailHandleMatch), matching phone suffix under a different dialing prefix (phoneTailMatch), same current/recent company, matching job title, location, experience years, and overlapping specialized skills.
3. Guard against false positives: if names look similar or two contacts collide (identityConflict), inspect specialization, company history, and skills. A pediatric nurse and a backend C# engineer with a similar name or shared phone/typo are unlikely to be the same person — call that out clearly so the recruiter reviews before linking.
4. NEVER output numeric duplicate probabilities or percentages. Only qualitative confidence ("high" | "medium" | "low").

Return ONLY strict JSON matching this schema:
{
  "summary": "1 concise sentence summarizing the identity verification result.",
  "recommendedAction": "link_existing | review_manually | create_new",
  "assessments": [
    {
      "candidateCode": "CAN-...",
      "verdict": "exact_contact | likely_duplicate | possible_duplicate | unlikely_same_person",
      "confidence": "high | medium | low",
      "signals": ["short concrete signal phrase", "..."],
      "reason": "1 concise sentence explaining why this candidate does or does not appear to be the same person."
    }
  ]
}`;

const SKILL_GAP_NVIDIA_PROMPT = `You are a senior Recruitment Technical & Clinical Hiring Advisor performing a skills gap analysis between a candidate profile and a Job Description (JD).

Guidelines:
1. Do NOT be brittle on exact phrasing:
   - Identify directMatches where the JD skill matches the candidate's listed skills/CV evidence cleanly.
   - Identify transferableMatches where the candidate lacks the exact JD keyword but demonstrates a closely related, foundational, or synonymous capability (e.g. JD requires "React" and CV has "Angular + TypeScript"; JD requires "EMR Integration" and CV has "HL7 v2 / FHIR R4 / HIS"; JD requires "Relational Databases" and CV has "SQL Server & Query Tuning"). Briefly explain the transferability and ramp-up needed.
   - Identify criticalGaps ONLY for genuinely missing or under-evidenced JD requirements (distinguishing must-have "critical" vs "moderate" vs nice-to-have "minor" gaps) and provide one crisp, practical screening interviewProbe per gap.
   - Evaluate languageGaps if the JD lists required languages; inspect candidate language proficiency strings such as "Arabic (5/5 · Native)" or "English (3/5 · Intermediate)".
   - Only reference facts present in the JD or candidate input; never fabricate CV claims.
2. Keep every explanation concise, recruiter-ready, and specific.

Return ONLY strict JSON matching this schema:
{
  "overallVerdict": "strong_match | trainable_gap | partial_fit | significant_gap",
  "summary": "1-2 concise sentences summarizing candidate readiness and main JD gaps.",
  "directMatches": ["string"],
  "transferableMatches": [
    { "jdSkill": "string", "candidateSkill": "string", "rationale": "short 1-sentence rationale" }
  ],
  "criticalGaps": [
    { "skill": "string", "severity": "critical | moderate | minor", "reason": "why it matters for this JD", "interviewProbe": "concise question to verify or assess ramp-up" }
  ],
  "languageGaps": [
    { "language": "string", "status": "met | below_level | missing | unrated", "note": "concise status note" }
  ],
  "recommendedNextStep": "1 concise recommendation for screening"
}`;

export function isNvidiaMatchingEnabled(configService?: ConfigService): boolean {
  const mode = (readNvidiaEnv(configService, 'MATCHING_AI_PROVIDER')
    ?? readNvidiaEnv(configService, 'RESUME_PARSER_PROVIDER')
    ?? '').toLowerCase();
  if (mode === 'local') return false;
  return Boolean(readNvidiaEnv(configService, 'NVIDIA_API_KEY'));
}

function normalizeNameTokens(name: string | null | undefined): string[] {
  return (name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff\s]/gi, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function canonicalPhoneticToken(token: string): string {
  return token
    .replace(/ph/g, 'f')
    .replace(/[uo]+/g, 'o')
    .replace(/[aei]+/g, 'a')
    .replace(/(.)\1+/g, '$1');
}

function nameOverlapRatio(a: string, b: string): number {
  const tokensA = normalizeNameTokens(a).map(canonicalPhoneticToken);
  const tokensB = normalizeNameTokens(b).map(canonicalPhoneticToken);
  if (!tokensA.length || !tokensB.length) return 0;
  let hits = 0;
  for (const t of tokensA) {
    if (tokensB.some((bt) => bt === t || (t.length >= 3 && (bt.startsWith(t.slice(0, 3)) || t.startsWith(bt.slice(0, 3)))))) {
      hits += 1;
    }
  }
  return hits / Math.max(tokensA.length, tokensB.length);
}

function sharedSkillNames(a: string[], b: string[]): string[] {
  const keysB = new Map(b.map((s) => [evidenceSkillKey(s), s]));
  const matches: string[] = [];
  for (const s of a) {
    const hit = keysB.get(evidenceSkillKey(s));
    if (hit) matches.push(s);
  }
  return matches;
}

export function analyzeDuplicateCandidatesLocally(
  incoming: IncomingDuplicateProfile,
  candidates: DuplicateEvaluationCandidate[],
  identityConflict: boolean,
): { insight: DuplicateAiInsight; byCandidateId: Map<string, DuplicateMatchAiAnalysis> } {
  const byCandidateId = new Map<string, DuplicateMatchAiAnalysis>();
  const incomingName = `${incoming.firstName ?? ''} ${incoming.lastName ?? ''}`.trim();
  const incomingSkills = incoming.skills ?? [];

  for (const cand of candidates) {
    const signals: string[] = [];
    if (cand.matchedBy.includes('email')) signals.push('Exact normalized email match');
    if (cand.matchedBy.includes('phone')) signals.push('Exact normalized phone match');
    if (!cand.matchedBy.includes('email') && cand.emailHandleMatch) signals.push('Matching email username across domain');
    if (!cand.matchedBy.includes('phone') && cand.phoneTailMatch) signals.push('Matching phone number suffix');

    const nameRatio = incomingName ? nameOverlapRatio(incomingName, cand.name) : 0;
    if (nameRatio >= 0.7) signals.push('Strong name similarity');
    else if (nameRatio >= 0.4) signals.push('Partial name similarity');

    if (
      incoming.currentCompany
      && cand.currentCompany
      && incoming.currentCompany.trim().toLowerCase() === cand.currentCompany.trim().toLowerCase()
    ) {
      signals.push(`Same company (${cand.currentCompany})`);
    }
    if (
      incoming.currentTitle
      && cand.currentTitle
      && incoming.currentTitle.trim().toLowerCase() === cand.currentTitle.trim().toLowerCase()
    ) {
      signals.push(`Same title (${cand.currentTitle})`);
    }
    const skillOverlap = sharedSkillNames(incomingSkills, cand.skills);
    if (skillOverlap.length > 0) {
      signals.push(`${skillOverlap.length} shared skill${skillOverlap.length > 1 ? 's' : ''} (${skillOverlap.slice(0, 3).join(', ')})`);
    }

    const hasExactContact = cand.matchedBy.length > 0;
    let verdict: DuplicateVerdict;
    let confidence: ConfidenceLevel;

    if (hasExactContact && !identityConflict) {
      verdict = 'exact_contact';
      confidence = 'high';
    } else if (hasExactContact && identityConflict) {
      verdict = nameRatio >= 0.5 || skillOverlap.length >= 2 ? 'likely_duplicate' : 'possible_duplicate';
      confidence = nameRatio >= 0.5 ? 'high' : 'low';
    } else if (
      (cand.emailHandleMatch && nameRatio >= 0.5)
      || (cand.phoneTailMatch && nameRatio >= 0.5)
      || (nameRatio >= 0.7 && (skillOverlap.length >= 2 || signals.some((s) => s.startsWith('Same company') || s.startsWith('Same title'))))
    ) {
      verdict = 'likely_duplicate';
      confidence = 'high';
    } else if (nameRatio >= 0.5 || cand.emailHandleMatch || cand.phoneTailMatch || skillOverlap.length >= 3) {
      verdict = 'possible_duplicate';
      confidence = 'medium';
    } else {
      verdict = 'unlikely_same_person';
      confidence = 'low';
    }

    const reason = identityConflict && hasExactContact
      ? `${cand.matchedBy.join(' & ')} matched while another contact points to a different profile; career signals show ${signals.slice(2).join(', ') || 'limited overlap'}.`
      : signals.length > 0
        ? `Matched on ${signals.slice(0, 3).join('; ')}.`
        : 'Limited profile overlap with incoming CV.';

    byCandidateId.set(cand.candidateId, {
      engine: 'local',
      verdict,
      confidence,
      signals: signals.slice(0, 5),
      reason,
    });
  }

  const analyses = [...byCandidateId.values()];
  const hasLikelyOrExact = analyses.some((a) => a.verdict === 'exact_contact' || a.verdict === 'likely_duplicate');
  const hasPossible = analyses.some((a) => a.verdict === 'possible_duplicate');

  const recommendedAction: DuplicateAiInsight['recommendedAction'] = identityConflict
    ? 'review_manually'
    : hasLikelyOrExact
      ? 'link_existing'
      : hasPossible
        ? 'review_manually'
        : 'create_new';

  const summary = candidates.length === 0
    ? 'No matching contact or similar identity profiles were found in the candidate bank.'
    : identityConflict
      ? 'Incoming email and phone matched separate bank records; review role and skill signals before linking.'
      : hasLikelyOrExact
        ? 'Strong identity overlap found with an existing candidate profile.'
        : hasPossible
          ? 'Potential identity match detected across name, contact handle, or career history; review before creating a duplicate.'
          : 'Shortlisted profiles appear distinct from this applicant.';

  return {
    insight: { engine: 'local', summary, recommendedAction },
    byCandidateId,
  };
}

export async function analyzeDuplicateCandidatesWithNvidia(
  configService: ConfigService | undefined,
  incoming: IncomingDuplicateProfile,
  candidates: DuplicateEvaluationCandidate[],
  identityConflict: boolean,
): Promise<{ insight: DuplicateAiInsight; byCandidateId: Map<string, DuplicateMatchAiAnalysis> }> {
  const local = analyzeDuplicateCandidatesLocally(incoming, candidates, identityConflict);
  if (candidates.length === 0 || !isNvidiaMatchingEnabled(configService)) {
    return local;
  }

  const payload = {
    identityConflictDetectedByContactKeys: identityConflict,
    incomingCandidate: {
      name: `${incoming.firstName ?? ''} ${incoming.lastName ?? ''}`.trim() || undefined,
      emailHandle: incoming.emailHandle ?? undefined,
      phoneTail: incoming.phoneTail ?? undefined,
      currentTitle: incoming.currentTitle ?? undefined,
      currentCompany: incoming.currentCompany ?? undefined,
      location: incoming.location ?? undefined,
      experienceYears: incoming.experienceYears ?? undefined,
      skills: (incoming.skills ?? []).slice(0, 25),
      summary: incoming.summary ? incoming.summary.slice(0, 500) : undefined,
    },
    existingCandidates: candidates.slice(0, 12).map((c) => ({
      candidateCode: c.candidateCode,
      name: c.name,
      status: c.status,
      exactContactMatchedBy: c.matchedBy,
      emailHandleMatch: c.emailHandleMatch,
      phoneTailMatch: c.phoneTailMatch,
      currentTitle: c.currentTitle,
      currentCompany: c.currentCompany,
      location: c.location,
      experienceYears: c.experienceYears,
      skills: c.skills.slice(0, 25),
    })),
  };

  const res = await callNvidiaChatJson<NvidiaDuplicateResponse>({
    configService,
    systemPrompt: DUPLICATE_NVIDIA_PROMPT,
    userPrompt: `Compare the incoming candidate with the shortlisted existing profiles:\n${JSON.stringify(payload, null, 2)}`,
    modelEnvKey: 'NVIDIA_MATCHING_MODEL',
    maxTokens: 1200,
  });

  if (!res.ok) return local;

  const byCode = new Map<string, DuplicateEvaluationCandidate>(
    candidates.map((c) => [c.candidateCode.toLowerCase(), c]),
  );
  const byCandidateId = new Map(local.byCandidateId);
  const rawAssessments = Array.isArray(res.data.assessments) ? res.data.assessments : [];

  for (const rawItem of rawAssessments) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    const code = cleanStr(item.candidateCode)?.toLowerCase();
    const target = code ? byCode.get(code) : undefined;
    if (!target) continue;

    const rawVerdict = cleanStr(item.verdict);
    const verdict: DuplicateVerdict =
      rawVerdict === 'exact_contact' || rawVerdict === 'likely_duplicate' || rawVerdict === 'possible_duplicate' || rawVerdict === 'unlikely_same_person'
        ? rawVerdict
        : (byCandidateId.get(target.candidateId)?.verdict ?? 'possible_duplicate');

    const rawConf = cleanStr(item.confidence);
    const confidence: ConfidenceLevel =
      rawConf === 'high' || rawConf === 'medium' || rawConf === 'low'
        ? rawConf
        : (byCandidateId.get(target.candidateId)?.confidence ?? 'medium');

    const signals = cleanStrList(item.signals, 5);
    const reason = cleanStr(item.reason) ?? byCandidateId.get(target.candidateId)?.reason ?? 'Reviewed against existing profile.';

    byCandidateId.set(target.candidateId, {
      engine: 'nvidia',
      verdict,
      confidence,
      signals: signals.length ? signals : (byCandidateId.get(target.candidateId)?.signals ?? []),
      reason,
    });
  }

  const rawAction = cleanStr(res.data.recommendedAction);
  const recommendedAction: DuplicateAiInsight['recommendedAction'] =
    rawAction === 'link_existing' || rawAction === 'review_manually' || rawAction === 'create_new'
      ? rawAction
      : local.insight.recommendedAction;

  return {
    insight: {
      engine: 'nvidia',
      summary: cleanStr(res.data.summary) ?? local.insight.summary,
      recommendedAction,
    },
    byCandidateId,
  };
}

function cefrOrLabelToMinStars(minLevel?: string | null): number {
  const s = (minLevel ?? '').trim().toLowerCase();
  if (!s) return 0;
  if (s.includes('native') || s.includes('c2') || s === '5') return 5;
  if (s.includes('fluent') || s.includes('c1') || s === '4') return 4;
  if (s.includes('intermediate') || s.includes('b1') || s.includes('b2') || s === '3') return 3;
  if (s.includes('elementary') || s.includes('a2') || s === '2') return 2;
  if (s.includes('basic') || s.includes('a1') || s === '1') return 1;
  return 0;
}

function evaluateLanguageGaps(jd: SkillGapVacancyContext, candidateLanguages: string[]): LanguageGapItem[] {
  const reqLanguages = jd.jdCriteria?.languages ?? [];
  if (!reqLanguages.length) return [];

  const parsedCand = candidateLanguages.map(parseLanguageRating).filter((l) => l.name);
  return reqLanguages.map((req) => {
    const match = parsedCand.find((c) => c.name.toLowerCase() === req.language.trim().toLowerCase()
      || c.name.toLowerCase().includes(req.language.trim().toLowerCase()));
    if (!match) {
      return {
        language: req.language,
        status: 'missing',
        note: `${req.language}${req.minProficiency ? ` (${req.minProficiency})` : ''} is required by JD but not listed on CV.`,
      };
    }
    const minStars = cefrOrLabelToMinStars(req.minProficiency);
    if (match.rating === null) {
      return {
        language: req.language,
        status: 'unrated',
        note: req.minProficiency
          ? `${match.name} is listed without a star level (JD expects ${req.minProficiency}).`
          : `${match.name} is listed (proficiency rating not specified).`,
      };
    }
    if (minStars > 0 && match.rating < minStars) {
      return {
        language: req.language,
        status: 'below_level',
        note: `Candidate rated ${match.rating}/5 (${match.name}); JD asks for ${req.minProficiency}.`,
      };
    }
    return {
      language: req.language,
      status: 'met',
      note: `${match.name} rated ${match.rating}/5${req.minProficiency ? ` (meets ${req.minProficiency})` : ''}.`,
    };
  });
}

function findRelatedCandidateSkill(jdSkill: string, candidateSkills: string[]): string | null {
  const targetTokens = normalizeNameTokens(jdSkill);
  if (!targetTokens.length) return null;
  for (const cs of candidateSkills) {
    const candKey = evidenceSkillKey(cs);
    const jdKey = evidenceSkillKey(jdSkill);
    if (!candKey || candKey === jdKey) continue;
    if (candKey.includes(jdKey) || jdKey.includes(candKey)) return cs;
    const candTokens = normalizeNameTokens(cs);
    if (targetTokens.some((t) => t.length >= 3 && candTokens.includes(t))) {
      return cs;
    }
  }
  return null;
}

export function analyzeSkillGapLocally(
  jd: SkillGapVacancyContext,
  candidate: SkillGapCandidateInput,
): SkillGapAnalysis {
  const candSkillKeys = new Set(candidate.skills.map(evidenceSkillKey).filter(Boolean));
  const cvLower = (candidate.rawText ?? '').toLowerCase();

  const directMatches: string[] = [];
  const transferableMatches: SkillGapTransferableMatch[] = [];
  const criticalGaps: SkillGapMissingItem[] = [];

  for (const reqSkill of jd.requiredSkills) {
    const key = evidenceSkillKey(reqSkill);
    if (candSkillKeys.has(key) || (key && cvLower.includes(reqSkill.toLowerCase()))) {
      directMatches.push(reqSkill);
      continue;
    }
    const related = findRelatedCandidateSkill(reqSkill, candidate.skills);
    if (related) {
      transferableMatches.push({
        jdSkill: reqSkill,
        candidateSkill: related,
        rationale: `Candidate lists related capability "${related}"; verify direct depth with "${reqSkill}".`,
      });
    } else {
      criticalGaps.push({
        skill: reqSkill,
        severity: 'critical',
        reason: `Must-have JD skill "${reqSkill}" was not detected on the CV or skill list.`,
        interviewProbe: `Ask about hands-on project or clinical exposure to ${reqSkill}.`,
      });
    }
  }

  for (const prefSkill of jd.preferredSkills) {
    const key = evidenceSkillKey(prefSkill);
    if (candSkillKeys.has(key) || (key && cvLower.includes(prefSkill.toLowerCase()))) {
      if (!directMatches.includes(prefSkill)) directMatches.push(prefSkill);
      continue;
    }
    const related = findRelatedCandidateSkill(prefSkill, candidate.skills);
    if (related) {
      transferableMatches.push({
        jdSkill: prefSkill,
        candidateSkill: related,
        rationale: `Adjacent experience with "${related}" partially covers preferred skill "${prefSkill}".`,
      });
    } else {
      criticalGaps.push({
        skill: prefSkill,
        severity: 'minor',
        reason: `Nice-to-have JD skill "${prefSkill}" is absent from the CV.`,
        interviewProbe: `Check willingness or prior exposure to ${prefSkill}.`,
      });
    }
  }

  const languageGaps = evaluateLanguageGaps(jd, candidate.languages);
  const totalReq = jd.requiredSkills.length;
  const matchedMust = jd.requiredSkills.filter((s) => directMatches.includes(s)).length;
  const transferCount = transferableMatches.filter((t) => jd.requiredSkills.includes(t.jdSkill)).length;
  const coverage = totalReq ? (matchedMust + transferCount * 0.5) / totalReq : 1;

  const overallVerdict: SkillGapAnalysis['overallVerdict'] =
    criticalGaps.filter((g) => g.severity === 'critical').length === 0 && totalReq > 0
      ? 'strong_match'
      : coverage >= 0.65
        ? 'trainable_gap'
        : coverage >= 0.35
          ? 'partial_fit'
          : 'significant_gap';

  const criticalOnly = criticalGaps.filter((g) => g.severity === 'critical');
  const summary = totalReq === 0
    ? 'Vacancy has no required skills configured yet; evaluate experience and language alignment manually.'
    : criticalOnly.length === 0
      ? `Covers all ${totalReq} required JD skills (${transferableMatches.length} via closely related experience).`
      : `${matchedMust} of ${totalReq} required skills directly matched${transferableMatches.length ? `, ${transferableMatches.length} transferable` : ''}, with ${criticalOnly.length} core gap${criticalOnly.length > 1 ? 's' : ''} (${criticalOnly.slice(0, 3).map((g) => g.skill).join(', ')}).`;

  const recommendedNextStep = overallVerdict === 'strong_match'
    ? 'Strong JD skill coverage; proceed to screening and confirm proficiency depth.'
    : criticalOnly.length > 0
      ? `Probe missing core skills (${criticalOnly.slice(0, 2).map((g) => g.skill).join(', ')}) during initial screening.`
      : 'Verify transferable capabilities and language levels against JD expectations.';

  return {
    engine: 'local',
    overallVerdict,
    summary,
    directMatches,
    transferableMatches,
    criticalGaps,
    languageGaps,
    recommendedNextStep,
  };
}

export async function analyzeSkillGapWithNvidia(
  configService: ConfigService | undefined,
  jd: SkillGapVacancyContext,
  candidate: SkillGapCandidateInput,
): Promise<SkillGapAnalysis> {
  const local = analyzeSkillGapLocally(jd, candidate);
  const hasJdCriteria = jd.requiredSkills.length > 0 || jd.preferredSkills.length > 0 || Boolean(jd.jdCriteria?.languages?.length);
  if (!hasJdCriteria || !isNvidiaMatchingEnabled(configService)) {
    return local;
  }

  const promptPayload = {
    jobDescription: {
      title: jd.title,
      department: jd.department,
      minExperienceYears: jd.minExperienceYears,
      mustHaveSkills: jd.requiredSkills,
      niceToHaveSkills: jd.preferredSkills,
      requiredCertifications: jd.requiredCertifications,
      requiredLanguages: jd.jdCriteria?.languages ?? [],
      summary: jd.jdSummary ? jd.jdSummary.slice(0, 800) : undefined,
      responsibilities: jd.responsibilities ? jd.responsibilities.slice(0, 1000) : undefined,
      qualifications: jd.qualifications ? jd.qualifications.slice(0, 600) : undefined,
    },
    candidateProfile: {
      title: candidate.title ?? undefined,
      experienceYears: candidate.experienceYears,
      skills: candidate.skills.slice(0, 60),
      certifications: candidate.certifications.slice(0, 25),
      languages: candidate.languages.slice(0, 15),
      summary: candidate.summary ? candidate.summary.slice(0, 800) : undefined,
      cvExcerpt: candidate.rawText ? candidate.rawText.slice(0, 3500) : undefined,
    },
  };

  const res = await callNvidiaChatJson<NvidiaSkillGapResponse>({
    configService,
    systemPrompt: SKILL_GAP_NVIDIA_PROMPT,
    userPrompt: `Analyze skills fit, transferable capabilities, language readiness, and critical JD gaps for this candidate vs JD:\n${JSON.stringify(promptPayload, null, 2)}`,
    modelEnvKey: 'NVIDIA_MATCHING_MODEL',
    maxTokens: 1600,
  });

  if (!res.ok) return local;

  const rawVerdict = cleanStr(res.data.overallVerdict);
  const overallVerdict: SkillGapAnalysis['overallVerdict'] =
    rawVerdict === 'strong_match' || rawVerdict === 'trainable_gap' || rawVerdict === 'partial_fit' || rawVerdict === 'significant_gap'
      ? rawVerdict
      : local.overallVerdict;

  const directMatches = cleanStrList(res.data.directMatches, 40);
  const transferableMatches: SkillGapTransferableMatch[] = Array.isArray(res.data.transferableMatches)
    ? res.data.transferableMatches
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          jdSkill: cleanStr(x.jdSkill) ?? '',
          candidateSkill: cleanStr(x.candidateSkill) ?? '',
          rationale: cleanStr(x.rationale) ?? '',
        }))
        .filter((x) => x.jdSkill && x.candidateSkill)
        .slice(0, 20)
    : local.transferableMatches;

  const criticalGaps: SkillGapMissingItem[] = Array.isArray(res.data.criticalGaps)
    ? res.data.criticalGaps
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => {
          const sev = cleanStr(x.severity);
          const severity: SkillGapMissingItem['severity'] =
            sev === 'critical' || sev === 'moderate' || sev === 'minor' ? sev : 'moderate';
          return {
            skill: cleanStr(x.skill) ?? '',
            severity,
            reason: cleanStr(x.reason) ?? '',
            interviewProbe: cleanStr(x.interviewProbe) ?? `Ask candidate about practical experience with ${cleanStr(x.skill) ?? 'this requirement'}.`,
          };
        })
        .filter((x) => x.skill)
        .slice(0, 25)
    : local.criticalGaps;

  const languageGaps: LanguageGapItem[] = Array.isArray(res.data.languageGaps)
    ? res.data.languageGaps
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => {
          const st = cleanStr(x.status);
          const status: LanguageGapItem['status'] =
            st === 'met' || st === 'below_level' || st === 'missing' || st === 'unrated' ? st : 'unrated';
          return {
            language: cleanStr(x.language) ?? '',
            status,
            note: cleanStr(x.note) ?? '',
          };
        })
        .filter((x) => x.language)
        .slice(0, 10)
    : local.languageGaps;

  return {
    engine: 'nvidia',
    overallVerdict,
    summary: cleanStr(res.data.summary) ?? local.summary,
    directMatches: directMatches.length ? directMatches : local.directMatches,
    transferableMatches,
    criticalGaps,
    languageGaps: languageGaps.length ? languageGaps : local.languageGaps,
    recommendedNextStep: cleanStr(res.data.recommendedNextStep) ?? local.recommendedNextStep,
  };
}

export interface BatchSemanticMatchInputCandidate {
  candidateCode: string;
  currentTitle: string | null;
  skills: string[];
  cvExcerpt: string | null;
}

export interface BatchSemanticRequirementMatch {
  candidateCode: string;
  requirement: string;
  matchedTerms: string[];
  rationale: string;
}

interface NvidiaBatchSemanticResponse {
  matches?: unknown;
}

const BATCH_SEMANTIC_PROMPT = `You are a precision ATS semantic skill matcher.
Given a list of Job Description requirements (which may be full descriptive sentences or partial parenthetical phrases like "web development fundamentals (HTML" or "database design and management") and a small list of candidates (with their skills and CV excerpts), identify ONLY genuine, evidence-backed matches where the candidate clearly possesses the required skill or direct functional equivalent.

Rules:
- Match "database design and management" when CV/skills evidence SQL Server, PostgreSQL, MySQL, Stored Procedures, Query Tuning, or relational schema design.
- Match "API development and system integration" when CV/skills evidence REST API, SOAP, GraphQL, Postman, Swagger, webhooks, or system integrations.
- Match "awareness of healthcare interoperability standards (HL7/FHIR)" when CV/skills evidence HL7, FHIR, HIS, EMR/EHR, LIS, RIS, or DICOM.
- Match "secure coding awareness" when CV/skills evidence OWASP, RBAC, Audit Logging, OAuth, JWT, or secure development practices.
- Match broken fragments like "web development fundamentals (HTML" or "JavaScript and a modern framework)" when HTML/HTML5 or JavaScript/Angular/React/Vue is evidenced.
- NEVER fabricate or stretch unrelated skills (e.g., do NOT match a junior PHP/HTML developer to enterprise C#/HL7/FHIR unless evidenced).
- Keep matchedTerms grounded in exact terms found in the candidate's CV or skill list.

Return STRICT JSON:
{
  "matches": [
    {
      "candidateCode": "CND-...",
      "requirement": "exact string from jdRequirements",
      "matchedTerms": ["term1", "term2"],
      "rationale": "short <= 100 char explanation"
    }
  ]
}`;

export async function evaluateBatchSemanticRequirementsWithNvidia(
  configService: ConfigService | undefined,
  jdRequirements: readonly string[],
  candidates: readonly BatchSemanticMatchInputCandidate[],
): Promise<BatchSemanticRequirementMatch[]> {
  if (!jdRequirements.length || !candidates.length || !isNvidiaMatchingEnabled(configService)) {
    return [];
  }

  const res = await callNvidiaChatJson<NvidiaBatchSemanticResponse>({
    configService,
    systemPrompt: BATCH_SEMANTIC_PROMPT,
    userPrompt: `Evaluate which JD requirements are genuinely evidenced by each candidate:\n${JSON.stringify({
      jdRequirements: jdRequirements.slice(0, 25),
      candidates: candidates.slice(0, 8).map((c) => ({
        candidateCode: c.candidateCode,
        currentTitle: c.currentTitle ?? undefined,
        skills: c.skills.slice(0, 45),
        cvExcerpt: c.cvExcerpt ? c.cvExcerpt.slice(0, 1400) : undefined,
      })),
    }, null, 2)}`,
    modelEnvKey: 'NVIDIA_MATCHING_MODEL',
    maxTokens: 1400,
  });

  if (!res.ok || !Array.isArray(res.data.matches)) {
    return [];
  }

  const reqByKey = new Map(jdRequirements.map((r) => [evidenceSkillKey(r), r]));
  const out: BatchSemanticRequirementMatch[] = [];
  for (const raw of res.data.matches) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const candidateCode = cleanStr(item.candidateCode);
    const reqRaw = cleanStr(item.requirement);
    const requirement = reqRaw ? (reqByKey.get(evidenceSkillKey(reqRaw)) ?? reqRaw) : undefined;
    const matchedTerms = cleanStrList(item.matchedTerms, 5);
    const rationale = cleanStr(item.rationale) ?? matchedTerms.join(', ');
    if (candidateCode && requirement && matchedTerms.length > 0) {
      out.push({ candidateCode, requirement, matchedTerms, rationale: rationale.slice(0, 140) });
    }
  }
  return out;
}
