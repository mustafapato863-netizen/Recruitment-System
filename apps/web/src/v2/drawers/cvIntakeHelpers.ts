import type { JdCriteriaDefinition, Vacancy } from '@recruitflow/contracts';
import { calculateCandidateFitScore, type CriteriaBreakdown } from '@recruitflow/validation';
import type { ExtractedCv, IntakeWorkflowDecision, SkillGapAnalysis } from '../api/cvImport';

export const STEPS = ['Upload', 'Validate & Edit', 'Resolve & Match', 'Confirm'] as const;
export const DEFAULT_SOURCES = [
  'CV Intake Upload',
  'Direct Application',
  'LinkedIn',
  'Employee Referral',
  'Agency',
  'Career Portal',
];
export const RATING_VALUES = [1, 2, 3, 4, 5] as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type DecisionChoice = 'proceed_to_screening' | 'request_information' | 'stop_with_reason';

export interface ScoredOpenJob {
  vacancy: Vacancy;
  title: string;
  fit: CriteriaBreakdown;
}

export function vacancyTitle(v: Vacancy): string {
  return v.position?.title?.trim() || v.title?.trim() || 'Open Position';
}

export function scoreOpenVacancies(profile: ExtractedCv | null, vacancies: Vacancy[]): ScoredOpenJob[] {
  if (!profile || vacancies.length === 0) return [];
  const candTitleLower = `${profile.title ?? ''} ${profile.clinicalDomain ?? ''}`.toLowerCase();
  const scored: ScoredOpenJob[] = vacancies.map((v) => {
    const title = vacancyTitle(v);
    const criteria = ((v as Vacancy & { jdCriteria?: unknown }).jdCriteria as JdCriteriaDefinition | null) ?? null;
    const requiredSkills = criteria?.mustHaveSkills?.length
      ? criteria.mustHaveSkills.map((s) => s.name)
      : (v.requiredSkills ?? []);
    const niceToHaveSkills = criteria?.niceToHaveSkills?.map((s) => s.name) ?? [];
    const rawFit = calculateCandidateFitScore(
      {
        skills: profile.skills ?? [],
        experienceYears: profile.experienceYears ?? null,
        location: profile.location ?? null,
        certifications: profile.certifications ?? [],
        currentTitle: profile.title ?? null,
        summary: profile.summary ?? null,
        rawText: profile.rawText ?? null,
        responsibilities: profile.responsibilities ?? null,
        projects: profile.projects ?? null,
        workHistory: profile.workHistory ?? null,
        education: profile.education ?? null,
        educationHistory: profile.educationHistory ?? null,
        projectHistory: profile.projectHistory ?? null,
        evidenceChunks: profile.evidenceChunks ?? null,
      },
      {
        requiredSkills,
        niceToHaveSkills,
        minExperienceYears: criteria?.minExperienceYears ?? v.minExperienceYears ?? 0,
        location: v.location || v.branch?.name || '',
        qualifications: [title, v.qualifications].filter(Boolean).join(' '),
        department: v.department || '',
      },
    );
    const titleWords = title.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
    const titleOverlap = titleWords.some((w) => candTitleLower.includes(w));
    const hasConfiguredSkills = requiredSkills.length > 0;
    const matchedCount = rawFit.breakdown.skills.matched.length;
    let adjustedScore = rawFit.score;
    if (!hasConfiguredSkills && !titleOverlap) {
      adjustedScore = Math.min(adjustedScore, 48);
    } else if (titleOverlap && (matchedCount > 0 || !hasConfiguredSkills)) {
      adjustedScore = Math.min(100, adjustedScore + 12);
    }
    const rounded = Math.round(adjustedScore);
    const summaryText = !hasConfiguredSkills && !titleOverlap
      ? 'No required skills configured on this role yet; evaluated on experience and location.'
      : rawFit.summaryText.replace(/\(\d+%\)/, `(${rounded}%)`);
    const fit: CriteriaBreakdown = {
      ...rawFit,
      score: rounded,
      matchLevel: rounded >= 70 ? 'high' : rounded >= 45 ? 'moderate' : 'low',
      summaryText,
    };
    return { vacancy: v, title, fit };
  });
  scored.sort((a, b) => {
    if (b.fit.score !== a.fit.score) return b.fit.score - a.fit.score;
    return b.fit.breakdown.skills.matched.length - a.fit.breakdown.skills.matched.length;
  });
  return scored;
}

export function hasValidEmail(email?: string): boolean {
  return Boolean(email && EMAIL_RE.test(email.trim()));
}

export function hasValidPhone(phone?: string): boolean {
  return (phone?.replace(/\D/g, '').length ?? 0) >= 7;
}

export function resolveWorkflowLabel(action?: IntakeWorkflowDecision['action']): string {
  if (action === 'request_information') return 'Information requested';
  if (action === 'stop_with_reason') return 'Stopped with reason';
  if (action === 'bank_only') return 'Saved to CV Bank';
  return 'Ready for Screening';
}

export function gapVerdictLabel(
  verdict: SkillGapAnalysis['overallVerdict'],
): { label: string; tone: 'success' | 'info' | 'warning' | 'danger' } {
  if (verdict === 'strong_match') return { label: 'Strong match', tone: 'success' };
  if (verdict === 'trainable_gap') return { label: 'Trainable gap', tone: 'info' };
  if (verdict === 'partial_fit') return { label: 'Partial fit', tone: 'warning' };
  return { label: 'Significant gap', tone: 'danger' };
}

export function buildClientSkillGapFallback(job: ScoredOpenJob, profile: ExtractedCv): SkillGapAnalysis {
  const matched = job.fit.breakdown.skills.matched;
  const missing = job.fit.breakdown.skills.missing;
  const total = matched.length + missing.length;
  const overallVerdict: SkillGapAnalysis['overallVerdict'] = total === 0 || missing.length === 0
    ? 'strong_match'
    : matched.length >= missing.length
      ? 'trainable_gap'
      : matched.length > 0
        ? 'partial_fit'
        : 'significant_gap';

  return {
    engine: 'local',
    overallVerdict,
    summary: total === 0
      ? 'No required skills configured on this JD yet; evaluate experience and domain background.'
      : missing.length === 0
        ? `All ${matched.length} JD skills match the candidate profile (${profile.skills?.length ?? 0} total skills listed).`
        : `${matched.length} of ${total} JD skills matched; ${missing.length} skill gap${missing.length > 1 ? 's' : ''} identified (${missing.slice(0, 3).join(', ')}).`,
    directMatches: matched,
    transferableMatches: [],
    criticalGaps: missing.map((skill) => ({
      skill,
      severity: 'critical' as const,
      reason: `"${skill}" is requested on the JD but missing from the candidate profile.`,
      interviewProbe: `Ask about prior hands-on exposure or training related to ${skill}.`,
    })),
    languageGaps: [],
    recommendedNextStep: missing.length > 0
      ? `Validate missing JD skills (${missing.slice(0, 2).join(', ')}) during initial screening.`
      : 'Skills align cleanly with JD requirements; confirm practical depth in screening.',
  };
}
