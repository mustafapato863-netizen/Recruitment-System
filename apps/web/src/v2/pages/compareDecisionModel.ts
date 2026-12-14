import { parseLanguageRating } from '@recruitflow/validation';
import type {
  CompareCandidateInterviews,
  CompareCandidateScreening,
  CompareInfoCell,
  CompareResponse,
} from '../api/matching';
import type { RoleFitSummary } from '../api/cvImport';

export type PerspectiveKey = 'skills' | 'experience' | 'qualifications' | 'evaluation' | 'availability';

export type RatingTone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

export interface PerspectiveRating {
  key: PerspectiveKey;
  label: string;
  subtitle: string;
  /** 0–100 rounded percentage, or null when not applicable / not provided. */
  rating: number | null;
  /** Effective weight (0–100) applied in Overall Rating; 0 when excluded. */
  weight: number;
  /** True when the job requires this perspective even though candidate data is missing. */
  missingRequired: boolean;
  /** Plain-language summary explaining why this rating was given. */
  summary: string;
  tierLabel: string;
  tone: RatingTone;
  /** True when this candidate holds the highest rating in this perspective (and not tied by everyone). */
  isLeader: boolean;
}

export interface CompareCandidateInput {
  id: string;
  name: string;
  role: string | null;
  experienceYears: number | null;
  certifications: string[];
  education: string[];
  languages: string[];
  profileSkills: string[];
  matchedSkills: string[];
  listedSkills: string[];
  missingSkills: string[];
  totalSkills: number;
  matchPct: number | null;
  roleFit: RoleFitSummary | null;
  app: { id: string; stage: string } | null;
  screening: CompareCandidateScreening | null;
  interviews: CompareCandidateInterviews | null;
  infoByKey: Partial<
    Record<
      'notice-period' | 'fit-note' | 'nationality' | 'experience' | 'certifications' | 'preferred-skills',
      CompareInfoCell
    >
  >;
}

export interface CandidateDecisionEvaluation {
  candidateId: string;
  name: string;
  rank: number;
  overallRating: number | null;
  overallLabel: string;
  overallTone: RatingTone;
  hasRiskBlocker: boolean;
  riskReason: string | null;
  perspectives: Record<PerspectiveKey, PerspectiveRating>;
  perspectiveList: PerspectiveRating[];
  strengths: string[];
  gaps: string[];
  noticeDays: number | null;
  noticeDisplay: string | null;
}

export type DecisionVerdictKind =
  | 'recommended'
  | 'close_call'
  | 'partial_lead'
  | 'needs_more_candidates'
  | 'requirements_needed';

export interface CompareDecisionSummary {
  verdict: DecisionVerdictKind;
  badge: string;
  tone: RatingTone;
  headline: string;
  explanation: string;
  nextStepHint: string;
  recommendedCandidateId: string | null;
  runnerUpCandidateId: string | null;
  scoreGap: number | null;
  orderedIds: string[];
  byCandidateId: Record<string, CandidateDecisionEvaluation>;
  activeWeights: Array<{ key: PerspectiveKey; label: string; weight: number }>;
}

export const PERSPECTIVE_META: ReadonlyArray<{
  key: PerspectiveKey;
  label: string;
  shortLabel: string;
  subtitle: string;
}> = [
  { key: 'skills', label: 'Job Skills', shortLabel: 'Skills', subtitle: 'Required & bonus skills' },
  { key: 'experience', label: 'Experience', shortLabel: 'Experience', subtitle: 'Years of work' },
  { key: 'qualifications', label: 'Qualifications', shortLabel: 'Qualifications', subtitle: 'Certificates, degree & languages' },
  { key: 'evaluation', label: 'Screening & Interviews', shortLabel: 'Evaluation', subtitle: 'Recruiter & panel feedback' },
  { key: 'availability', label: 'Availability', shortLabel: 'Availability', subtitle: 'Notice period & status' },
];

export function ratingTier(rating: number | null, missingRequired = false): { label: string; tone: RatingTone } {
  if (rating === null) {
    return missingRequired
      ? { label: 'Needs check', tone: 'warning' }
      : { label: 'Not rated', tone: 'neutral' };
  }
  if (rating >= 80) return { label: 'Strong match', tone: 'success' };
  if (rating >= 60) return { label: 'Good match', tone: 'info' };
  if (rating >= 40) return { label: 'Partial match', tone: 'warning' };
  return { label: 'Low match', tone: 'danger' };
}

export function shortRatingTier(rating: number | null, missingRequired = false): { label: string; tone: RatingTone } {
  if (rating === null) {
    return missingRequired
      ? { label: 'Needs check', tone: 'warning' }
      : { label: 'Not set', tone: 'neutral' };
  }
  if (rating >= 80) return { label: 'Strong', tone: 'success' };
  if (rating >= 60) return { label: 'Good', tone: 'info' };
  if (rating >= 40) return { label: 'Partial', tone: 'warning' };
  return { label: 'Low', tone: 'danger' };
}

export function parseNoticeDays(value: number | string | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value);
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (/\b(immediat\w*|available now|asap|right away|0\s*days?)\b/i.test(text)) return 0;
  const weeks = text.match(/(\d+(?:\.\d+)?)\s*weeks?/i);
  if (weeks?.[1]) return Math.round(Number(weeks[1]) * 7);
  const months = text.match(/(\d+(?:\.\d+)?)\s*months?/i);
  if (months?.[1]) return Math.round(Number(months[1]) * 30);
  const days = text.match(/(\d+)\s*d(?:ays?)?\b/i);
  if (days?.[1]) return Number(days[1]);
  if (/^\d+$/.test(text)) return Number(text);
  return null;
}

function noticeDaysToRating(days: number): number {
  if (days <= 0) return 100;
  if (days <= 14) return 95;
  if (days <= 30) return 80;
  if (days <= 60) return 60;
  if (days <= 90) return 40;
  return 20;
}

function stageReadinessRating(stage: string | null | undefined): number {
  if (!stage) return 60;
  const normalized = stage.trim().toLowerCase();
  if (normalized === 'offer' || normalized === 'pre-hire' || normalized === 'hired' || normalized === 'joined') return 100;
  if (normalized === 'interview') return 90;
  if (normalized === 'screening') return 80;
  if (normalized === 'applied') return 70;
  if (normalized === 'rejected' || normalized === 'withdrawn') return 20;
  return 70;
}

function degreeRank(text: string): number {
  const s = text.toLowerCase();
  if (/phd|ph\.d|doctor|doctorate|md\b|m\.d\b/.test(s)) return 4;
  if (/master|msc|m\.sc|mba|m\.b\.a|ma\b|m\.a\b|meng/.test(s)) return 3;
  if (/bachelor|bsc|b\.sc|ba\b|b\.a\b|bs\b|b\.s\b|beng|b\.eng|degree|undergrad/.test(s)) return 2;
  if (/diploma|associate|higher national|certificate/.test(s)) return 1;
  return 0;
}

function proficiencyToTargetLevel(proficiency?: string): number {
  if (!proficiency) return 3;
  const s = proficiency.toLowerCase();
  if (/native|mother|bilingual|c2|5\/5/.test(s)) return 5;
  if (/fluent|advanced|full|c1|4\/5/.test(s)) return 4;
  if (/intermediate|conversational|working|b1|b2|3\/5/.test(s)) return 3;
  if (/basic|elementary|beginner|a1|a2|2\/5|1\/5/.test(s)) return 2;
  return 3;
}

function normalizeTextKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/gi, ' ').trim();
}

function screeningOutcomeRating(outcome: string | null | undefined, hasNote: boolean): { rating: number | null; failed: boolean; label: string } {
  const raw = outcome?.trim();
  if (!raw) {
    return hasNote
      ? { rating: 65, failed: false, label: 'Screening note added' }
      : { rating: null, failed: false, label: 'Not screened yet' };
  }
  const lower = raw.toLowerCase();
  if (/fail|reject|decline|unfit|not suitable|no\b/.test(lower)) {
    return { rating: 15, failed: true, label: `Screening: ${raw}` };
  }
  if (/hold|wait|pending|maybe|review/.test(lower)) {
    return { rating: 50, failed: false, label: `Screening: ${raw}` };
  }
  if (/pass|approve|shortlist|advance|proceed|recommend|fit/.test(lower)) {
    return { rating: hasNote ? 90 : 85, failed: false, label: `Screening: ${raw}` };
  }
  return { rating: 65, failed: false, label: `Screening: ${raw}` };
}

function recommendationLabelToRating(label: string): { rating: number; negative: boolean } | null {
  const lower = label.trim().toLowerCase();
  if (!lower) return null;
  if (lower === 'strong hire') return { rating: 100, negative: false };
  if (lower === 'select') return { rating: 95, negative: false };
  if (lower === 'recommend') return { rating: 90, negative: false };
  if (lower === 'hire') return { rating: 85, negative: false };
  if (lower === 'select with conditions' || lower === 'recommend with reservations') return { rating: 70, negative: false };
  if (lower === 'neutral') return { rating: 55, negative: false };
  if (lower === 'hold' || lower === 'on hold') return { rating: 45, negative: false };
  if (lower === 'no hire' || lower === 'do not recommend') return { rating: 25, negative: true };
  if (lower === 'reject') return { rating: 15, negative: true };
  if (lower === 'strong no hire') return { rating: 10, negative: true };
  return null;
}

function evaluateInterviews(interviews: CompareCandidateInterviews | null): {
  rating: number | null;
  rejected: boolean;
  summary: string | null;
} {
  if (!interviews || interviews.evaluationCount <= 0) {
    return { rating: null, rejected: false, summary: null };
  }
  const max = interviews.maxRating > 0 ? interviews.maxRating : 5;
  const ratingPct = interviews.averageRating !== null
    ? Math.max(0, Math.min(100, Math.round((interviews.averageRating / max) * 100)))
    : null;

  const recInputs = [
    ...interviews.finalDecisions,
    ...interviews.recommendations,
    ...interviews.hrRecommendations,
    ...interviews.technicalRecommendations,
  ];
  const parsedRecs = recInputs
    .map(recommendationLabelToRating)
    .filter((entry): entry is { rating: number; negative: boolean } => entry !== null);
  const recPct = parsedRecs.length > 0
    ? Math.round(parsedRecs.reduce((sum, entry) => sum + entry.rating, 0) / parsedRecs.length)
    : null;

  const rejected = interviews.finalDecisions.some((d) => /^reject$/i.test(d.trim()))
    || (parsedRecs.length > 0 && parsedRecs.every((entry) => entry.negative));

  const combined = ratingPct !== null && recPct !== null
    ? Math.round(ratingPct * 0.65 + recPct * 0.35)
    : ratingPct ?? recPct;

  const countWord = interviews.evaluationCount === 1 ? '1 interview' : `${interviews.evaluationCount} interviews`;
  const ratingLabel = interviews.averageRating !== null ? `${interviews.averageRating.toFixed(1)}/${max}` : null;
  const primaryDecision = interviews.finalDecisions[0] ?? interviews.recommendations[0] ?? null;
  const summary = [ratingLabel, primaryDecision, `(${countWord})`].filter(Boolean).join(' · ');

  return { rating: combined, rejected, summary };
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Pure multi-perspective decision and rating engine for Compare Candidates.
 * Uses only factual job requirements, verified skill evidence, experience, qualifications,
 * screening outcomes, submitted interview evaluations, and availability — never nationality or pay.
 */
export function buildCompareDecision(
  candidates: readonly CompareCandidateInput[],
  data: Pick<CompareResponse, 'vacancyRequirements' | 'rows' | 'unmappedRequiredSkills'>,
): CompareDecisionSummary {
  const reqs = data.vacancyRequirements;
  const minExpYears = reqs?.minExperienceYears
    ?? candidates.find((c) => typeof c.roleFit?.minExperienceYears === 'number')?.roleFit?.minExperienceYears
    ?? null;
  const requiredCerts = reqs?.requiredCertifications ?? [];
  const requiredEdu = reqs?.requiredEducation ?? [];
  const requiredLangs = reqs?.requiredLanguages ?? [];

  const peerYears = candidates
    .map((c) => c.experienceYears)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const maxPeerYears = peerYears.length > 0 ? Math.max(...peerYears) : null;
  const anyPeerHasCerts = candidates.some((c) => c.certifications.length > 0);
  const anyPeerHasEdu = candidates.some((c) => c.education.length > 0);
  const anyPeerHasLangs = candidates.some((c) => c.languages.length > 0);
  const anyPeerHasInterviews = candidates.some((c) => (c.interviews?.evaluationCount ?? 0) > 0);
  const anyPeerHasNotice = candidates.some((c) => {
    const days = parseNoticeDays(c.screening?.noticePeriodDays ?? c.infoByKey['notice-period']?.value);
    return days !== null;
  });

  const baseWeights: Record<PerspectiveKey, number> = {
    skills: 40,
    experience: 25,
    qualifications: 15,
    evaluation: anyPeerHasInterviews ? 25 : 10,
    availability: 10,
  };

  type RawCandidateEval = Omit<CandidateDecisionEvaluation, 'rank'>;

  const rawEvals: RawCandidateEval[] = candidates.map((cand) => {
    // 1. Job Skills
    const totalReq = cand.totalSkills;
    const evidencedReq = cand.matchedSkills.length;
    const listedReq = cand.listedSkills.length;
    const totalPref = cand.roleFit?.totalPreferredSkills ?? reqs?.preferredSkills.length ?? 0;
    const evidencedPref = cand.roleFit?.evidencedPreferredSkills ?? 0;

    let skillsRating: number | null = null;
    let skillsSummary = 'No skills set on this job';
    const skillsMissingRequired = false;
    if (totalReq > 0) {
      const reqPct = ((evidencedReq + listedReq * 0.25) / totalReq) * 100;
      const prefPct = totalPref > 0 ? (evidencedPref / totalPref) * 100 : null;
      skillsRating = clampPct(prefPct !== null ? reqPct * 0.85 + prefPct * 0.15 : reqPct);
      if (evidencedReq === totalReq) {
        skillsSummary = `All ${totalReq} required ${totalReq === 1 ? 'skill' : 'skills'} verified`;
      } else if (evidencedReq > 0) {
        skillsSummary = `${evidencedReq} of ${totalReq} required skills verified`;
      } else if (listedReq > 0) {
        skillsSummary = `${listedReq} of ${totalReq} listed (needs verification)`;
      } else {
        skillsSummary = `0 of ${totalReq} required skills matched`;
      }
    } else if (totalPref > 0) {
      skillsRating = clampPct((evidencedPref / totalPref) * 100);
      skillsSummary = `${evidencedPref} of ${totalPref} bonus skills matched`;
    }
    const skillsTier = shortRatingTier(skillsRating, skillsMissingRequired);

    // 2. Experience
    let expRating: number | null = null;
    let expMissingRequired = false;
    let expSummary = 'Not provided';
    if (minExpYears !== null && minExpYears > 0) {
      if (cand.experienceYears === null || !Number.isFinite(cand.experienceYears)) {
        expRating = null;
        expMissingRequired = true;
        expSummary = `Not provided (needs ${minExpYears}+ yrs)`;
      } else {
        expRating = clampPct(Math.min(100, (cand.experienceYears / minExpYears) * 100));
        const unit = cand.experienceYears === 1 ? 'yr' : 'yrs';
        expSummary = cand.experienceYears >= minExpYears
          ? `${cand.experienceYears} ${unit} (meets ${minExpYears}+ yrs)`
          : `${cand.experienceYears} ${unit} (needs ${minExpYears}+ yrs)`;
      }
    } else if (maxPeerYears !== null) {
      if (cand.experienceYears === null || !Number.isFinite(cand.experienceYears)) {
        expRating = null;
        expSummary = 'Not provided';
      } else {
        const baseline = Math.max(5, maxPeerYears);
        expRating = clampPct(Math.min(100, (cand.experienceYears / baseline) * 100));
        expSummary = `${cand.experienceYears} ${cand.experienceYears === 1 ? 'yr' : 'yrs'} recorded`;
      }
    }
    const expTier = shortRatingTier(expRating, expMissingRequired);

    // 3. Qualifications & Languages
    const qualChecks: number[] = [];
    const qualParts: string[] = [];

    if (requiredCerts.length > 0) {
      const certCriteria = cand.roleFit?.criteria.filter((item) => item.kind === 'certification') ?? [];
      let certPoints = 0;
      let certHitCount = 0;
      for (const reqCert of requiredCerts) {
        const reqKey = normalizeTextKey(reqCert);
        const criterion = certCriteria.find((item) => normalizeTextKey(item.label) === reqKey);
        if (criterion?.status === 'evidence_found') {
          certPoints += 1;
          certHitCount += 1;
        } else if (
          criterion?.status === 'confirmation_needed'
          || cand.certifications.some((c) => {
            const ck = normalizeTextKey(c);
            return ck.includes(reqKey) || reqKey.includes(ck);
          })
        ) {
          certPoints += 0.6;
          certHitCount += 1;
        }
      }
      qualChecks.push(clampPct((certPoints / requiredCerts.length) * 100));
      qualParts.push(`${certHitCount}/${requiredCerts.length} required certs`);
    } else if (anyPeerHasCerts) {
      const certPct = cand.certifications.length > 0 ? Math.min(100, 70 + cand.certifications.length * 15) : 0;
      qualChecks.push(certPct);
      if (cand.certifications.length > 0) {
        qualParts.push(`${cand.certifications.length} ${cand.certifications.length === 1 ? 'certificate' : 'certificates'}`);
      }
    }

    if (requiredEdu.length > 0) {
      const targetRank = Math.min(...requiredEdu.map(degreeRank).filter((r) => r > 0), 2);
      const candRank = cand.education.length > 0 ? Math.max(...cand.education.map(degreeRank)) : 0;
      const eduPct = candRank >= targetRank ? 100 : candRank > 0 ? 60 : 0;
      qualChecks.push(eduPct);
      qualParts.push(candRank >= targetRank ? 'Degree meets job' : candRank > 0 ? 'Degree listed' : 'Degree missing');
    } else if (anyPeerHasEdu) {
      qualChecks.push(cand.education.length > 0 ? 100 : 0);
      if (cand.education.length > 0) qualParts.push('Degree listed');
    }

    const parsedLangs = cand.languages
      .map((entry) => parseLanguageRating(entry))
      .filter((entry) => Boolean(entry.name));

    if (requiredLangs.length > 0) {
      let langTotal = 0;
      let langMatched = 0;
      for (const reqLang of requiredLangs) {
        const targetKey = normalizeTextKey(reqLang.language);
        const targetLevel = proficiencyToTargetLevel(reqLang.minProficiency);
        const match = parsedLangs.find((l) => {
          const lk = normalizeTextKey(l.name);
          return lk === targetKey || lk.includes(targetKey) || targetKey.includes(lk);
        });
        if (match) {
          langMatched += 1;
          langTotal += match.rating !== null ? Math.min(100, (match.rating / targetLevel) * 100) : 75;
        }
      }
      qualChecks.push(clampPct(langTotal / requiredLangs.length));
      qualParts.push(`${langMatched}/${requiredLangs.length} required languages`);
    } else if (anyPeerHasLangs) {
      if (parsedLangs.length === 0) {
        qualChecks.push(0);
      } else {
        const ratedEntries = parsedLangs.filter((l) => l.rating !== null);
        const avgPct = parsedLangs.reduce((sum, l) => sum + (l.rating !== null ? (l.rating / 5) * 100 : 60), 0) / parsedLangs.length;
        const breadthBonus = Math.min(12, Math.max(0, parsedLangs.length - 1) * 5);
        qualChecks.push(clampPct(avgPct + breadthBonus));
        if (ratedEntries.length > 0) {
          const avgOutOf5 = ratedEntries.reduce((sum, l) => sum + (l.rating ?? 0), 0) / ratedEntries.length;
          qualParts.push(`${parsedLangs.length} ${parsedLangs.length === 1 ? 'language' : 'languages'} (avg ${avgOutOf5.toFixed(1)}/5)`);
        } else {
          qualParts.push(`${parsedLangs.length} ${parsedLangs.length === 1 ? 'language' : 'languages'}`);
        }
      }
    }

    const qualRating = qualChecks.length > 0
      ? clampPct(qualChecks.reduce((sum, v) => sum + v, 0) / qualChecks.length)
      : null;
    const qualSummary = qualParts.length > 0 ? qualParts.join(' · ') : 'No details provided';
    const qualTier = shortRatingTier(qualRating, false);

    // 4. Screening & Interviews
    const fitNoteText = cand.screening?.note ?? (typeof cand.infoByKey['fit-note']?.value === 'string' ? cand.infoByKey['fit-note'].value : null);
    const hasNote = Boolean(fitNoteText?.trim());
    const screenResult = screeningOutcomeRating(cand.screening?.outcome, hasNote);
    const interviewResult = evaluateInterviews(cand.interviews);

    let evalRating: number | null = null;
    let evalSummary = 'Not screened yet';
    if (interviewResult.rating !== null && screenResult.rating !== null) {
      evalRating = clampPct(interviewResult.rating * 0.75 + screenResult.rating * 0.25);
      evalSummary = [interviewResult.summary, screenResult.label].filter(Boolean).join(' · ');
    } else if (interviewResult.rating !== null) {
      evalRating = interviewResult.rating;
      evalSummary = interviewResult.summary ?? 'Interview evaluated';
    } else if (screenResult.rating !== null) {
      evalRating = screenResult.rating;
      evalSummary = screenResult.label;
    }
    const evalTier = shortRatingTier(evalRating, false);

    // 5. Availability & Readiness
    const rawNotice = cand.screening?.noticePeriodDays ?? cand.infoByKey['notice-period']?.value ?? null;
    const noticeDays = parseNoticeDays(rawNotice);
    const noticeDisplay = noticeDays === 0
      ? 'Available now'
      : noticeDays !== null
        ? `${noticeDays} ${noticeDays === 1 ? 'day' : 'days'} notice`
        : typeof rawNotice === 'string' && rawNotice.trim()
          ? rawNotice.trim()
          : null;
    const stageScore = stageReadinessRating(cand.app?.stage);
    const isClosedStage = cand.app?.stage === 'Rejected' || cand.app?.stage === 'Withdrawn';

    let availRating: number | null = null;
    let availSummary = 'Notice not provided';
    if (noticeDays !== null) {
      availRating = clampPct(noticeDaysToRating(noticeDays) * 0.8 + stageScore * 0.2);
      availSummary = [noticeDisplay, cand.app?.stage].filter(Boolean).join(' · ');
    } else if (anyPeerHasNotice) {
      availRating = isClosedStage ? 20 : 35;
      availSummary = cand.app?.stage ? `Notice not provided · ${cand.app.stage}` : 'Notice not provided';
    } else if (cand.app?.stage) {
      availRating = stageScore;
      availSummary = `${cand.app.stage} · notice not provided`;
    }
    const availTier = shortRatingTier(availRating, false);

    const perspectives: Record<PerspectiveKey, PerspectiveRating> = {
      skills: {
        key: 'skills',
        label: 'Job Skills',
        subtitle: 'Required & bonus skills',
        rating: skillsRating,
        weight: 0,
        missingRequired: skillsMissingRequired,
        summary: skillsSummary,
        tierLabel: skillsTier.label,
        tone: skillsTier.tone,
        isLeader: false,
      },
      experience: {
        key: 'experience',
        label: 'Experience',
        subtitle: 'Years of work',
        rating: expRating,
        weight: 0,
        missingRequired: expMissingRequired,
        summary: expSummary,
        tierLabel: expTier.label,
        tone: expTier.tone,
        isLeader: false,
      },
      qualifications: {
        key: 'qualifications',
        label: 'Qualifications',
        subtitle: 'Certificates, degree & languages',
        rating: qualRating,
        weight: 0,
        missingRequired: false,
        summary: qualSummary,
        tierLabel: qualTier.label,
        tone: qualTier.tone,
        isLeader: false,
      },
      evaluation: {
        key: 'evaluation',
        label: 'Screening & Interviews',
        subtitle: 'Recruiter & panel feedback',
        rating: evalRating,
        weight: 0,
        missingRequired: false,
        summary: evalSummary,
        tierLabel: evalTier.label,
        tone: evalTier.tone,
        isLeader: false,
      },
      availability: {
        key: 'availability',
        label: 'Availability',
        subtitle: 'Notice period & status',
        rating: availRating,
        weight: 0,
        missingRequired: false,
        summary: availSummary,
        tierLabel: availTier.label,
        tone: availTier.tone,
        isLeader: false,
      },
    };

    const perspectiveList = PERSPECTIVE_META.map((meta) => perspectives[meta.key]);

    // Weighted overall calculation (missing required criteria stay in denominator at 0%)
    const activeEntries = perspectiveList.filter((item) => item.rating !== null || item.missingRequired);
    const rawWeightSum = activeEntries.reduce((sum, item) => sum + baseWeights[item.key], 0);
    let overallRating: number | null = null;
    if (rawWeightSum > 0) {
      let weightedTotal = 0;
      for (const item of activeEntries) {
        const normalizedWeight = Math.round((baseWeights[item.key] / rawWeightSum) * 100);
        item.weight = normalizedWeight;
        weightedTotal += (item.rating ?? 0) * (baseWeights[item.key] / rawWeightSum);
      }
      overallRating = clampPct(weightedTotal);
    }

    const hasRiskBlocker = isClosedStage || screenResult.failed || interviewResult.rejected;
    const riskReason = isClosedStage
      ? `Application is ${cand.app?.stage}`
      : interviewResult.rejected
        ? 'Interview panel did not recommend'
        : screenResult.failed
          ? `Screening marked ${cand.screening?.outcome}`
          : null;

    const overallMeta = hasRiskBlocker
      ? { label: 'Not recommended', tone: 'danger' as RatingTone }
      : ratingTier(overallRating, false);

    // Clear Strengths & Gaps
    const strengths: string[] = [];
    const gaps: string[] = [];

    if (totalReq > 0) {
      if (evidencedReq === totalReq) strengths.push(`Matches all ${totalReq} required skills`);
      else if (evidencedReq > 0) strengths.push(`${evidencedReq}/${totalReq} required skills verified`);
      if (cand.missingSkills.length > 0) {
        const preview = cand.missingSkills.slice(0, 2).join(', ');
        const more = cand.missingSkills.length > 2 ? ` +${cand.missingSkills.length - 2}` : '';
        gaps.push(`Missing ${preview}${more}`);
      }
    }
    if (minExpYears && minExpYears > 0) {
      if (cand.experienceYears === null) gaps.push(`Experience not provided (${minExpYears}+ yrs needed)`);
      else if (cand.experienceYears >= minExpYears) strengths.push(`${cand.experienceYears} yrs experience (meets ${minExpYears}+ yrs)`);
      else gaps.push(`${cand.experienceYears} yrs vs ${minExpYears}+ yrs required`);
    }
    if (interviewResult.rating !== null) {
      if (interviewResult.rating >= 75) strengths.push(`Strong interview feedback (${interviewResult.summary})`);
      else if (interviewResult.rating < 50) gaps.push(`Low interview rating (${interviewResult.summary})`);
    } else if (screenResult.failed) {
      gaps.push(screenResult.label);
    } else if (screenResult.rating !== null && screenResult.rating >= 85) {
      strengths.push('Passed recruiter screening');
    }
    if (qualRating !== null && qualRating >= 75 && qualParts.length > 0) {
      strengths.push(qualParts.join(' · '));
    }
    if (noticeDays !== null && noticeDays <= 14) {
      strengths.push(noticeDays === 0 ? 'Available immediately' : `Fast start (${noticeDays} days notice)`);
    } else if (noticeDays !== null && noticeDays > 60) {
      gaps.push(`Long notice period (${noticeDays} days)`);
    }
    if (riskReason && !gaps.includes(riskReason)) {
      gaps.unshift(riskReason);
    }

    return {
      candidateId: cand.id,
      name: cand.name,
      overallRating,
      overallLabel: overallMeta.label,
      overallTone: overallMeta.tone,
      hasRiskBlocker,
      riskReason,
      perspectives,
      perspectiveList,
      strengths: strengths.slice(0, 3),
      gaps: gaps.slice(0, 3),
      noticeDays,
      noticeDisplay,
    };
  });

  // Mark per-perspective leaders (strictly higher than at least one peer and > 0)
  for (const meta of PERSPECTIVE_META) {
    const scored = rawEvals
      .map((ev) => ev.perspectives[meta.key].rating)
      .filter((r): r is number => r !== null);
    if (scored.length < 2) continue;
    const max = Math.max(...scored);
    const min = Math.min(...scored);
    if (max > 0 && max > min) {
      for (const ev of rawEvals) {
        if (ev.perspectives[meta.key].rating === max) {
          ev.perspectives[meta.key].isLeader = true;
        }
      }
    }
  }

  // Rank candidates: non-blocked first, then Overall Rating desc, Job Skills desc, Experience desc, Evaluation desc
  const ranked = [...rawEvals].sort((a, b) => {
    if (a.hasRiskBlocker !== b.hasRiskBlocker) return a.hasRiskBlocker ? 1 : -1;
    const oa = a.overallRating ?? -1;
    const ob = b.overallRating ?? -1;
    if (oa !== ob) return ob - oa;
    const sa = a.perspectives.skills.rating ?? -1;
    const sb = b.perspectives.skills.rating ?? -1;
    if (sa !== sb) return sb - sa;
    const ea = a.perspectives.experience.rating ?? -1;
    const eb = b.perspectives.experience.rating ?? -1;
    if (ea !== eb) return eb - ea;
    return (b.perspectives.evaluation.rating ?? -1) - (a.perspectives.evaluation.rating ?? -1);
  });

  const byCandidateId: Record<string, CandidateDecisionEvaluation> = {};
  ranked.forEach((entry, idx) => {
    byCandidateId[entry.candidateId] = { ...entry, rank: idx + 1 };
  });

  const top = ranked[0] ? byCandidateId[ranked[0].candidateId]! : null;
  const second = ranked[1] ? byCandidateId[ranked[1].candidateId]! : null;
  const topScore = top?.overallRating ?? null;
  const secondScore = second?.overallRating ?? null;
  const scoreGap = topScore !== null && secondScore !== null ? topScore - secondScore : null;

  const leaderAreasFor = (ev: CandidateDecisionEvaluation | null) =>
    ev ? ev.perspectiveList.filter((p) => p.isLeader).map((p) => `${p.label} (${p.rating}%)`) : [];

  const activeWeights = top
    ? top.perspectiveList
        .filter((p) => p.weight > 0)
        .map((p) => ({ key: p.key, label: p.label, weight: p.weight }))
    : [];

  let verdict: DecisionVerdictKind = 'requirements_needed';
  let badge = 'Requirements needed';
  let tone: RatingTone = 'neutral';
  let headline = 'Add job requirements to calculate full ratings';
  let explanation = 'Set required skills or minimum experience on this job to compare candidates against clear targets.';
  let nextStepHint = 'Open the job to add required skills, then review this comparison.';
  let recommendedCandidateId: string | null = null;

  const hasRequiredSkillsSet = candidates.some((c) => c.totalSkills > 0);

  if (top && topScore !== null) {
    const topLeads = leaderAreasFor(top);
    const secondLeads = leaderAreasFor(second);

    if (top.hasRiskBlocker) {
      verdict = 'needs_more_candidates';
      badge = 'Review needed';
      tone = 'danger';
      headline = 'No candidate is ready to move forward yet';
      explanation = 'All compared candidates currently have a rejection or failed screening on this job.';
      nextStepHint = 'Source additional candidates from the Candidate Bank or review open applications.';
    } else if (!hasRequiredSkillsSet) {
      verdict = 'partial_lead';
      badge = `Profile lead · ${topScore}%`;
      tone = 'info';
      headline = `Leading on profile: ${top.name} (${topScore}%)`;
      recommendedCandidateId = top.candidateId;
      const gapText = scoreGap !== null && second && !second.hasRiskBlocker ? ` (+${scoreGap}% ahead of ${second.name})` : '';
      explanation = `Required job skills are not set yet — ratings reflect experience, qualifications, and availability only. ${top.name} leads${gapText}${topLeads.length > 0 ? ` in ${topLeads.slice(0, 2).join(', ')}` : ''}.`;
      nextStepHint = 'Add required skills on the job to include skill matching in the final recommendation.';
    } else if (topScore >= 70 && (second === null || second.hasRiskBlocker || (scoreGap !== null && scoreGap >= 5))) {
      verdict = 'recommended';
      badge = `Recommended · ${topScore}%`;
      tone = 'success';
      headline = `Recommended: ${top.name}`;
      recommendedCandidateId = top.candidateId;
      const gapText = scoreGap !== null && second && !second.hasRiskBlocker ? ` (+${scoreGap}% ahead of ${second.name})` : '';
      explanation = topLeads.length > 0
        ? `Highest overall rating at ${topScore}%${gapText}. Leads in ${topLeads.slice(0, 3).join(', ')}.`
        : `Highest overall rating at ${topScore}%${gapText} with strong requirement coverage.`;
      nextStepHint = secondLeads.length > 0 && second
        ? `Trade-off to note: ${second.name} leads in ${secondLeads.slice(0, 2).join(', ')}.`
        : `Ready for the next hiring step with ${top.name}.`;
    } else if (topScore >= 65 && second && !second.hasRiskBlocker && scoreGap !== null && scoreGap < 5) {
      verdict = 'close_call';
      badge = `Close match · ${topScore}% vs ${secondScore}%`;
      tone = 'info';
      headline = `Close call: ${top.name} vs ${second.name}`;
      recommendedCandidateId = top.candidateId;
      const aText = topLeads.length > 0 ? `${top.name} leads in ${topLeads.slice(0, 2).join(', ')}` : `${top.name} is at ${topScore}%`;
      const bText = secondLeads.length > 0 ? `${second.name} leads in ${secondLeads.slice(0, 2).join(', ')}` : `${second.name} is at ${secondScore}%`;
      explanation = `Both candidates score strongly within ${scoreGap}% of each other. ${aText}, while ${bText}.`;
      nextStepHint = 'Compare interview feedback and skill gaps below to pick your finalist.';
    } else if (topScore >= 45) {
      verdict = 'partial_lead';
      badge = `Closest match · ${topScore}%`;
      tone = 'warning';
      headline = `Closest match: ${top.name} (verify gaps)`;
      recommendedCandidateId = top.candidateId;
      const gapText = scoreGap !== null && second ? ` (+${scoreGap}% ahead of ${second.name})` : '';
      const mainGap = top.gaps[0] ? ` Main gap: ${top.gaps[0]}.` : '';
      explanation = topLeads.length > 0
        ? `${top.name} leads at ${topScore}%${gapText} on ${topLeads.slice(0, 2).join(', ')}.${mainGap}`
        : `${top.name} leads at ${topScore}%${gapText}, but still has gaps to verify.${mainGap}`;
      nextStepHint = secondLeads.length > 0 && second
        ? `${second.name} leads in ${secondLeads.slice(0, 2).join(', ')}. Verify missing criteria before advancing.`
        : 'Confirm missing skills or experience in screening or interview before moving forward.';
    } else {
      verdict = 'needs_more_candidates';
      badge = `Low match · Top ${topScore}%`;
      tone = 'warning';
      headline = `No strong match yet — ${top.name} is closest (${topScore}%)`;
      const missingCore = top.perspectives.skills.rating === 0 && (candidates[0]?.totalSkills ?? 0) > 0
        ? 'Neither candidate has verified evidence for the required job skills yet. '
        : '';
      const leadSummary = topLeads.length > 0
        ? `${top.name} rates higher on ${topLeads.slice(0, 2).join(', ')}`
        : `${top.name} ranks #1 at ${topScore}%`;
      const secondSummary = secondLeads.length > 0 && second
        ? `, while ${second.name} leads on ${secondLeads.slice(0, 2).join(', ')}.`
        : '.';
      explanation = `${missingCore}${leadSummary}${secondSummary}`;
      nextStepHint = 'Consider sourcing stronger matches or verifying missing skills before scheduling interviews.';
    }
  }

  return {
    verdict,
    badge,
    tone,
    headline,
    explanation,
    nextStepHint,
    recommendedCandidateId,
    runnerUpCandidateId: second?.candidateId ?? null,
    scoreGap,
    orderedIds: ranked.map((r) => r.candidateId),
    byCandidateId,
    activeWeights,
  };
}
