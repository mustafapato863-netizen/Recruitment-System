import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AtsEvaluationResult,
  AtsMatchBreakdown,
  AtsSkillMatchItem,
  AuthUser,
  CandidateJobKeywordEvidence,
  CandidateJobRecommendation,
  JdCriteriaDefinition,
} from '@recruitflow/contracts';
import { PrismaService } from '../database/prisma.service';
import { AccessControlService } from '../access-control/access-control.service';
import {
  CV_TEXT_DOCUMENT_LIMIT,
  currentCvEvidence,
  eligibleCvText,
  evidenceSkillKey,
  findDescriptiveSkillMatch,
  findSkillEvidenceSnippet,
  recordedEducation,
  uniqueEvidenceSkills,
} from './skill-evidence';
import { evaluateBatchSemanticRequirementsWithNvidia, isNvidiaMatchingEnabled } from './nvidia-matching.helper';
import { isSkillLinkActive } from './skill-links';

const ATS_VERSION = 'v2-ats-1.2';
const DEFAULT_WEIGHTS = { skills: 50, experience: 30, education: 10, languages: 10 };

function collectCandidateEvidenceTexts(candidate: {
  currentTitle?: string | null;
  summary?: string | null;
  metadata?: unknown;
  documents: Array<{ extractionText: string | null }>;
}): string[] {
  const texts: string[] = [];
  for (const doc of candidate.documents) {
    if (doc.extractionText?.trim()) texts.push(doc.extractionText.trim());
  }
  const meta = candidate.metadata && typeof candidate.metadata === 'object' && !Array.isArray(candidate.metadata)
    ? (candidate.metadata as Record<string, unknown>)
    : null;
  if (meta) {
    if (typeof meta.rawText === 'string' && meta.rawText.trim()) {
      texts.push(meta.rawText.trim());
    }
    if (Array.isArray(meta.workHistory)) {
      const work = meta.workHistory
        .map((w) => {
          if (!w || typeof w !== 'object') return '';
          const rec = w as Record<string, unknown>;
          const highlights = Array.isArray(rec.highlights) ? rec.highlights.filter((x) => typeof x === 'string').join('. ') : '';
          return [rec.jobTitle, rec.organization, rec.summary, highlights].filter((x) => typeof x === 'string' && x.trim()).join(' — ');
        })
        .filter(Boolean)
        .join('\n');
      if (work) texts.push(work);
    }
  }
  if (candidate.summary?.trim()) texts.push(candidate.summary.trim());
  if (candidate.currentTitle?.trim()) texts.push(candidate.currentTitle.trim());
  return texts;
}

function jobSkills(legacySkills: string[], criteria?: JdCriteriaDefinition | null) {
  const required = uniqueEvidenceSkills(criteria?.mustHaveSkills?.length
    ? criteria.mustHaveSkills.map((skill) => skill.name) : legacySkills);
  const requiredKeys = new Set(required.map(evidenceSkillKey));
  const preferred = uniqueEvidenceSkills(criteria?.niceToHaveSkills?.map((skill) => skill.name) ?? [])
    .filter((skill) => !requiredKeys.has(evidenceSkillKey(skill)));
  return { required, preferred };
}

function buildSkillMatcher(candidate: {
  skills?: string[];
  currentTitle?: string | null;
  summary?: string | null;
  metadata?: unknown;
  skillLinks: Array<{ skill: { name: string }; evidence: Array<{ sourceType: string; sourceRef?: string | null; snippet?: string | null }> }>;
  documents: Array<{ id?: string; extractionText: string | null }>;
}) {
  const linkedEvidence = new Map<string, { sourceType: string; snippet?: string | null; name: string }>();
  // Newest-CV-only: CV text evidence from a superseded CV no longer counts.
  const currentCvIds = new Set((candidate.documents ?? []).map((doc) => doc.id).filter((id): id is string => typeof id === 'string'));
  for (const link of candidate.skillLinks) {
    const evidence = currentCvEvidence(link.evidence, currentCvIds);
    if (!evidence.length || !isSkillLinkActive(candidate.skills, link.skill.name, evidence)) continue;
    const key = evidenceSkillKey(link.skill.name);
    const entry = evidence.find((item) => item.snippet?.trim()) ?? evidence[0]!;
    if (!linkedEvidence.has(key) || entry.snippet?.trim()) {
      linkedEvidence.set(key, { ...entry, name: link.skill.name });
    }
  }
  const texts = collectCandidateEvidenceTexts(candidate);
  const verifiedSkillNames = [...linkedEvidence.values()].map((item) => item.name);

  const matchSkill = (skill: string): { sourceType: string; snippet: string | null; fromLink: boolean } | null => {
    const stored = linkedEvidence.get(evidenceSkillKey(skill));
    if (stored) return { sourceType: stored.sourceType, snippet: stored.snippet ?? null, fromLink: true };
    for (const text of texts) {
      const snippet = findSkillEvidenceSnippet(text, skill);
      if (snippet) return { sourceType: 'CV_TEXT', snippet, fromLink: false };
    }
    const descriptive = findDescriptiveSkillMatch(skill, texts, verifiedSkillNames);
    if (descriptive) {
      return {
        sourceType: 'CV_TEXT',
        snippet: descriptive.snippet ?? `Matched requirement term "${descriptive.matchedTerm}" from verified evidence.`,
        fromLink: false,
      };
    }
    return null;
  };

  return { matchSkill, texts };
}

function scoreCriteria(requiredCount: number, requiredMatched: number, preferredCount: number, preferredMatched: number,
  minimumExperience: number, experience: number | null, weights = DEFAULT_WEIGHTS) {
  const requiredCoverage = requiredCount ? requiredMatched / requiredCount : 0;
  const preferredCoverage = preferredCount ? preferredMatched / preferredCount : 0;
  const skillsScore = 100 * (requiredCount && preferredCount
    ? requiredCoverage * 0.8 + preferredCoverage * 0.2 : requiredCoverage + preferredCoverage);
  const skillsWeight = requiredCount + preferredCount ? Math.max(0, weights.skills) : 0;
  // A missing candidate field cannot remove the job's experience requirement from the denominator.
  const experienceWeight = minimumExperience > 0 ? Math.max(0, weights.experience) : 0;
  const experienceScore = minimumExperience > 0 && experience !== null
    ? Math.max(0, Math.min(experience / minimumExperience, 1)) * 100 : 0;
  const total = skillsWeight + experienceWeight;
  return { skillsScore, overall: total ? (skillsScore * skillsWeight + experienceScore * experienceWeight) / total : 0 };
}
@Injectable()
export class AtsScoringService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccessControlService) private readonly access: AccessControlService,
    @Optional() @Inject(ConfigService) private readonly configService?: ConfigService,
  ) {}

  private async resolveNvidiaSemanticEvidence(
    missingRequirements: string[],
    candidate: {
      id: string;
      candidateCode?: string;
      currentTitle?: string | null;
      summary?: string | null;
      skills?: string[];
    },
    texts: string[],
  ): Promise<Map<string, string>> {
    const hits = new Map<string, string>();
    const uniqueMissing = uniqueEvidenceSkills(missingRequirements);
    const hasDocumentEvidenceText = texts.length > 0;
    if (!uniqueMissing.length || !hasDocumentEvidenceText || !this.configService || !isNvidiaMatchingEnabled(this.configService)) {
      return hits;
    }
    try {
      const cvExcerpt = texts.join('\n').trim();
      const semantic = await evaluateBatchSemanticRequirementsWithNvidia(
        this.configService,
        uniqueMissing,
        [
          {
            candidateCode: candidate.candidateCode ?? candidate.id,
            currentTitle: candidate.currentTitle ?? null,
            skills: Array.isArray(candidate.skills) ? candidate.skills : [],
            cvExcerpt: cvExcerpt ? cvExcerpt.slice(0, 6000) : null,
          },
        ],
      );
      for (const item of semantic) {
        const key = evidenceSkillKey(item.requirement);
        if (!key || hits.has(key)) continue;
        let snippet: string | null = null;
        for (const term of item.matchedTerms) {
          for (const text of texts) {
            snippet = findSkillEvidenceSnippet(text, term);
            if (snippet) break;
          }
          if (snippet) break;
        }
        hits.set(
          key,
          snippet
            ?? (item.matchedTerms.length > 0
              ? `${item.rationale} (Matched in CV: ${item.matchedTerms.join(', ')})`
              : item.rationale),
        );
      }
    } catch {
      // Graceful fallback to deterministic evidence matching
    }
    return hits;
  }

  /**
   * Anti-bias and pay-safety sanitizer.
   * Strips protected demographic attributes and compensation before ATS scoring.
   */
  sanitizeForAtsScoring<T extends {
    firstName?: string;
    lastName?: string;
    email?: string | null;
    phone?: string | null;
    currentCompany?: string | null;
    salary?: unknown;
    compensation?: unknown;
  }>(candidate: T): Omit<T, 'firstName' | 'lastName' | 'email' | 'phone' | 'salary' | 'compensation'> {
    const { firstName, lastName, email, phone, salary, compensation, ...safe } = candidate;
    return safe;
  }

  /**
   * Evaluate ATS job-fit score and breakdown for an application.
   */
  async evaluateApplicationAts(
    organizationId: string,
    applicationId: string,
    user?: AuthUser,
  ): Promise<AtsEvaluationResult> {
    // Authorization must be enforced at the route and scoped query boundary.
    void user;
    const app = await this.prisma.application.findFirst({
      where: { id: applicationId, organizationId },
      include: {
        candidate: {
          include: {
            skillLinks: {
              include: {
                skill: { select: { id: true, name: true } },
                evidence: {
                  orderBy: { createdAt: 'desc' },
                  take: 3,
                  select: { id: true, snippet: true, sourceType: true },
                },
              },
            },
            documents: {
              where: { organizationId, ...eligibleCvText() },
              select: { id: true, extractionText: true },
              orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
              take: CV_TEXT_DOCUMENT_LIMIT,
            },
          },
        },
        vacancy: {
          select: {
            id: true,
            vacancyCode: true,
            requiredSkills: true,
            minExperienceYears: true,
            jdCriteria: true,
            // Meeting notes 2026-11-25 (item 2): soft preference signal, never scored.
            nationalityPreference: true,
          },
        },
      },
    });

    if (!app) throw new NotFoundException('Application not found.');

    const candidate = app.candidate;
    const vacancy = app.vacancy;

    // Resolve Criteria (from locked/draft jdCriteria or fallback to requiredSkills)
    const criteria: JdCriteriaDefinition =
      (vacancy.jdCriteria as unknown as JdCriteriaDefinition) || {
        version: 1,
        isLocked: false,
        minExperienceYears: vacancy.minExperienceYears ?? null,
        educationLevels: [],
        languages: [],
        workMode: 'On-site',
        mustHaveSkills: vacancy.requiredSkills.map((s, i) => ({ id: `must-${i}`, name: s })),
        niceToHaveSkills: [],
        knockoutRules: [
          ...(vacancy.minExperienceYears
            ? [{ id: 'ko-exp', field: 'experienceYears' as const, operator: 'GTE' as const, value: vacancy.minExperienceYears, failureMessage: `Requires at least ${vacancy.minExperienceYears} years experience.` }]
            : []),
        ],
        weights: { skills: 50, experience: 30, education: 10, languages: 10 },
      };

    const candidateExpYears = candidate.experienceYears ?? null;
    const { matchSkill, texts } = buildSkillMatcher(candidate);
    const { required, preferred } = jobSkills(vacancy.requiredSkills, criteria);
    const profileSkills = new Set((candidate.skills ?? []).map(evidenceSkillKey));

    // 1. Evaluate Knockout Rules
    const knockoutFailures: string[] = [];
    const manualReviewRequired = new Set<string>();
    for (const rule of criteria.knockoutRules || []) {
      if (rule.field === 'experienceYears' && rule.operator === 'GTE') {
        const required = Number(rule.value);
        if (!Number.isFinite(required) || candidateExpYears === null) {
          manualReviewRequired.add('Experience requirement is not verified; recruiter review is needed.');
        } else if (candidateExpYears < required) {
          knockoutFailures.push(rule.failureMessage || `Requires minimum ${required} years experience (Candidate has ${candidateExpYears}).`);
        }
      } else {
        manualReviewRequired.add(`${rule.field} knockout must be verified by a reviewer; not evaluated automatically.`);
      }
    }
    if (criteria.educationLevels?.length) manualReviewRequired.add('Education credentials require verification.');
    if (criteria.languages?.length) manualReviewRequired.add('Language proficiency requires verification.');
    if (criteria.requiredCertifications?.length) manualReviewRequired.add('Required certifications need recruiter verification.');
    if ((criteria.minExperienceYears ?? vacancy.minExperienceYears ?? 0) > 0 && candidateExpYears === null) {
      manualReviewRequired.add('Candidate experience is not recorded; human review is required.');
    }
    const knockoutsPassed = knockoutFailures.length === 0;

    const allSkills = [
      ...required.map((name) => ({ name, isMustHave: true })),
      ...preferred.map((name) => ({ name, isMustHave: false })),
    ];
    const initialMatches = allSkills.map(({ name, isMustHave }) => ({
      name,
      isMustHave,
      evidence: matchSkill(name),
    }));
    const missingForAi = initialMatches.filter((m) => !m.evidence).map((m) => m.name);
    const aiHits = await this.resolveNvidiaSemanticEvidence(missingForAi, candidate, texts);

    const skillBreakdown: AtsSkillMatchItem[] = initialMatches.map(({ name, isMustHave, evidence: localEvidence }) => {
      const aiSnippet = !localEvidence ? aiHits.get(evidenceSkillKey(name)) : undefined;
      const evidence = localEvidence ?? (aiSnippet ? { sourceType: 'CV_TEXT', snippet: aiSnippet, fromLink: false } : null);
      const profileOnly = !evidence && profileSkills.has(evidenceSkillKey(name));
      if (isMustHave && profileOnly) manualReviewRequired.add(`${name} is listed on the profile and needs supporting evidence.`);
      return {
        skillName: name,
        isMustHave,
        matched: Boolean(evidence),
        evidenceSnippet: evidence?.snippet ?? null,
        sourceType: evidence?.sourceType ?? null,
        ...(profileOnly ? { profileOnly: true } : {}),
      };
    });
    const missingKeywords = skillBreakdown.filter((skill) => !skill.matched).map((skill) => skill.skillName);
    const mustHaveTotalCount = required.length;
    const niceToHaveTotalCount = preferred.length;
    const mustHaveMatchedCount = skillBreakdown.filter((skill) => skill.isMustHave && skill.matched).length;
    const niceToHaveMatchedCount = skillBreakdown.filter((skill) => !skill.isMustHave && skill.matched).length;
    const reqExp = criteria.minExperienceYears ?? vacancy.minExperienceYears ?? 0;
    const expKnown = candidateExpYears !== null && Number.isFinite(candidateExpYears);
    const scores = scoreCriteria(required.length, mustHaveMatchedCount, preferred.length, niceToHaveMatchedCount,
      reqExp, expKnown ? candidateExpYears : null, criteria.weights);
    let computedOverall = scores.overall;

    // If knockouts failed, cap score at 49 to highlight blocker, but never auto-reject
    if (!knockoutsPassed) {
      computedOverall = Math.min(computedOverall, 49.0);
    }

    const overallScore = Math.round(computedOverall * 10) / 10;
    const mustHaveSkillsPassed = mustHaveMatchedCount === mustHaveTotalCount;

    // Meeting notes 2026-11-25 (item 2): nationality preference is a soft, visible
    // signal only. It is computed here for display and never enters the score
    // (the ATS scorer strips protected attributes before scoring).
    const preferredNationalities = (vacancy.nationalityPreference ?? []).filter(Boolean);
    const candidateNationality = candidate.nationality ?? null;
    const nationalityPreference = {
      preferred: preferredNationalities,
      candidateNationality,
      matchesPreference:
        preferredNationalities.length > 0 && candidateNationality
          ? preferredNationalities.some((n) => n.toLowerCase() === candidateNationality.toLowerCase())
          : null,
    };

    const breakdown: AtsMatchBreakdown = {
      overallScore,
      knockoutsPassed,
      knockoutFailures,
      manualReviewRequired: [...manualReviewRequired],
      mustHaveSkillsPassed,
      mustHaveMatchedCount,
      mustHaveTotalCount,
      niceToHaveMatchedCount,
      niceToHaveTotalCount,
      semanticSkillMatchPct: Math.round(scores.skillsScore),
      skillBreakdown,
      missingKeywords,
      nationalityPreference,
      experienceMatch: {
        actualYears: candidateExpYears,
        requiredYears: reqExp,
        passed: reqExp > 0 && expKnown ? candidateExpYears >= reqExp : null,
      },
      educationMatch: {
        actual: recordedEducation(candidate.metadata),
        required: criteria.educationLevels || [],
        passed: null,
      },
      languagesMatch: {
        actual: candidate.languages ?? [],
        required: (criteria.languages || []).map((l) => l.language),
        passed: null,
      },
      calculatedAt: new Date().toISOString(),
    };

    // Cache to Application
    await this.prisma.application.update({
      where: { id: applicationId },
      data: {
        atsScore: overallScore,
        atsBreakdown: breakdown as unknown as object,
        atsKnockoutPass: knockoutsPassed,
        atsScoredAt: new Date(),
        atsVersion: ATS_VERSION,
      },
    });

    return {
      applicationId,
      candidateId: candidate.id,
      vacancyId: vacancy.id,
      atsScore: overallScore,
      atsKnockoutPass: knockoutsPassed,
      breakdown,
    };
  }

  /**
   * Recommend open jobs for a candidate based on ATS score (Inverted suggestion).
   */
  async getJobRecommendationsForCandidate(
    organizationId: string,
    candidateId: string,
    user?: AuthUser,
  ): Promise<CandidateJobRecommendation[]> {
    const candidate = await this.prisma.candidate.findFirst({
      where: { id: candidateId, organizationId },
      include: {
        applications: { select: { id: true, vacancyId: true, stage: true } },
        skillLinks: { include: { skill: { select: { name: true } }, evidence: { select: { sourceType: true, snippet: true }, take: 2 } } },
        documents: {
          where: { organizationId, ...eligibleCvText() },
          select: { id: true, extractionText: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: CV_TEXT_DOCUMENT_LIMIT,
        },
      },
    });

    if (!candidate) throw new NotFoundException('Candidate not found.');

    const appliedVacancyMap = new Map(
      candidate.applications.map((a) => [a.vacancyId, a.id]),
    );

    const vacancyScope = user ? await this.access.getVacancyVisibilityWhere(user) : {};
    const openVacancies = await this.prisma.vacancy.findMany({
      where: {
        AND: [vacancyScope, { organizationId, status: { in: ['Open', 'Partially Filled'] } }],
      },
      include: {
        position: { select: { title: true } },
        branch: { select: { name: true } },
      },
      take: 50,
      orderBy: { createdAt: 'desc' },
    });

    const candidateExp = candidate.experienceYears ?? null;
    const { matchSkill, texts } = buildSkillMatcher(candidate);

    const evaluatedVacancies = openVacancies
      .map((vac) => {
        const criteria = (vac.jdCriteria as unknown as JdCriteriaDefinition) || null;
        const { required, preferred } = jobSkills(vac.requiredSkills ?? [], criteria);
        if (!required.length && !preferred.length) return null;
        const localMap = new Map<string, { sourceType: string; snippet: string | null; fromLink: boolean } | null>();
        const missingLocal: string[] = [];
        for (const skill of [...required, ...preferred]) {
          const hit = matchSkill(skill);
          localMap.set(skill, hit);
          if (!hit) missingLocal.push(skill);
        }
        return { vac, criteria, required, preferred, localMap, missingLocal };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const allMissingAcrossVacancies = uniqueEvidenceSkills(
      evaluatedVacancies.flatMap((entry) => entry.missingLocal),
    ).slice(0, 30);
    const aiHits = await this.resolveNvidiaSemanticEvidence(allMissingAcrossVacancies, candidate, texts);

    const recommendations: CandidateJobRecommendation[] = [];

    for (const { vac, criteria, required, preferred, localMap } of evaluatedVacancies) {
      const matchedKeywords: string[] = [];
      const missingKeywords: string[] = [];
      const keywordEvidence: CandidateJobKeywordEvidence[] = [];
      let matchedCount = 0;
      let preferredMatched = 0;
      for (const skill of [...required, ...preferred]) {
        const localEvidence = localMap.get(skill) ?? null;
        const aiSnippet = !localEvidence ? aiHits.get(evidenceSkillKey(skill)) : undefined;
        const evidence = localEvidence ?? (aiSnippet ? { sourceType: 'CV_TEXT', snippet: aiSnippet, fromLink: false } : null);
        const isRequired = required.includes(skill);
        if (!evidence) {
          if (isRequired) missingKeywords.push(skill);
          continue;
        }
        if (isRequired) matchedCount += 1;
        else preferredMatched += 1;
        matchedKeywords.push(skill);
        keywordEvidence.push({ keyword: skill, source: evidence.fromLink ? 'verified-skill' : 'cv-text', snippet: evidence.snippet });
      }
      const totalSkills = required.length;
      const reqExp = criteria?.minExperienceYears ?? vac.minExperienceYears ?? 0;
      const scores = scoreCriteria(totalSkills, matchedCount, preferred.length, preferredMatched, reqExp, candidateExp, criteria?.weights);
      const computedScore = matchedCount + preferredMatched > 0 ? Math.round(scores.overall * 10) / 10 : 0;
      const existingAppId = appliedVacancyMap.get(vac.id);

      const fitReasons: string[] = [];
      if (matchedKeywords.length > 0) {
        fitReasons.push(
          `Matched main keywords: ${matchedKeywords.slice(0, 5).join(', ')}${matchedKeywords.length > 5 ? ` (+${matchedKeywords.length - 5} more)` : ''}`,
        );
      } else if (totalSkills > 0) {
        fitReasons.push(`No verified keyword matches yet across ${totalSkills} required skills`);
      }
      if (reqExp > 0) {
        fitReasons.push(
          candidateExp === null
            ? `Experience not recorded (${reqExp}+ yrs required)`
            : `Experience: ${candidateExp} yrs vs ${reqExp}+ yrs required`,
        );
      }
      if (missingKeywords.length > 0) {
        fitReasons.push(`Missing keywords: ${missingKeywords.slice(0, 3).join(', ')}${missingKeywords.length > 3 ? ` (+${missingKeywords.length - 3} more)` : ''}`);
      }
      // Meeting notes 2026-11-25 (item 2): soft preference signal — visible only, never scored.
      const preferredNationalities = (vac.nationalityPreference ?? []).filter(Boolean);
      if (preferredNationalities.length > 0 && candidate.nationality) {
        fitReasons.push(
          preferredNationalities.some((n) => n.toLowerCase() === candidate.nationality!.toLowerCase())
            ? `Nationality preference match: ${candidate.nationality} is among the preferred nationalities`
            : `Nationality preference: this role prefers ${preferredNationalities.join(', ')}`,
        );
      }

      recommendations.push({
        vacancyId: vac.id,
        vacancyCode: vac.vacancyCode,
        title: vac.position?.title || 'Open Position',
        department: vac.department || null,
        branchName: vac.branch?.name || null,
        atsScore: computedScore,
        mustHaveMatched: totalSkills > 0 && matchedCount === totalSkills,
        matchedSkillsCount: matchedCount,
        totalRequiredSkillsCount: totalSkills,
        alreadyApplied: Boolean(existingAppId),
        existingApplicationId: existingAppId ?? null,
        requiredExperienceYears: reqExp,
        matchedKeywords,
        missingKeywords,
        keywordEvidence,
        fitReasons,
      });
    }

    // Sort: unapplied jobs with highest ATS score first
    recommendations.sort((a, b) => {
      if (a.alreadyApplied !== b.alreadyApplied) {
        return a.alreadyApplied ? 1 : -1;
      }
      return b.atsScore - a.atsScore || a.vacancyCode.localeCompare(b.vacancyCode);
    });

    return recommendations.slice(0, 20);
  }
}
