import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AuthUser, JdCriteriaDefinition } from '@recruitflow/contracts';
import type { Prisma } from '@recruitflow/database';
// Runtime service imports must remain value imports for Nest DI metadata reflection.
import { PrismaService } from '../database/prisma.service';
import { UserPermissionsService } from '../common/user-permissions.service';
import { catalogKey } from '../master-data/catalog-normalization';
import { normalizeEmailKey, normalizePhoneKey } from '../candidates/contact-keys';
import { EVIDENCE_SOURCE_TYPES, findSkillSnippet, type EvidenceSourceType } from './skill-evidence';
import { isSkillLinkActive } from './skill-links';

export interface EvidenceItem {
  id: string;
  sourceType: string;
  sourceRef: string | null;
  snippet: string | null;
  addedBy: { id: string; name: string } | null;
  addedAt: string;
}
export interface SkillRef { id: string | null; name: string }
export interface MatchedSkill { skill: SkillRef; hasEvidence: boolean; evidence: EvidenceItem[] }
export type FitRequirementStatus = 'evidence_found' | 'confirmation_needed' | 'missing';
export interface RoleFitCriterion {
  key: string;
  label: string;
  kind: 'required_skill' | 'preferred_skill' | 'experience' | 'certification';
  status: FitRequirementStatus;
  detail: string;
  evidence: EvidenceItem[];
}
export interface RoleFitSummary {
  requirementsStatus: 'ready' | 'requirements_needed';
  fitBand: 'Strong fit' | 'Good fit' | 'Partial fit' | 'Low fit' | 'Requirements needed';
  evidencedRequiredSkills: number;
  totalRequiredSkills: number;
  evidencedPreferredSkills: number;
  totalPreferredSkills: number;
  experienceYears: number | null;
  minExperienceYears: number | null;
  experienceStatus: FitRequirementStatus | 'not_required';
  evidencedCertifications: number;
  totalRequiredCertifications: number;
  evidenceFoundCount: number;
  confirmationNeededCount: number;
  missingCount: number;
  criteria: RoleFitCriterion[];
}
export interface Suggestion {
  /** Meeting notes 2026-11-25 (item 2): candidate nationality (soft signal; never scored). */
  candidate: { id: string; code: string; name: string; currentTitle: string | null; location: string | null; nationality: string | null; experienceYears?: number | null };
  matchedSkills: MatchedSkill[];
  missingSkills: SkillRef[];
  roleFit?: RoleFitSummary | undefined;
  /** File already open on this job, when one exists. */
  applicationId?: string | null;
  /** Already has a file on this job (any stage): shown with its stage, cannot be added again. */
  alreadyOnJob?: boolean;
  stage?: string | null;
  /** False when the person is already on the job, or the job is not Open / Partially Filled. */
  addable?: boolean;
}
export interface SuggestionsResponse {
  vacancyId: string;
  requiredSkills: SkillRef[];
  preferredSkills?: SkillRef[];
  requiredCertifications?: string[];
  minExperienceYears?: number | null;
  /** Required skills on the job that are not in the skill library (cannot be evidenced). */
  unmappedRequiredSkills: string[];
  orderedBy: string[];
  suggestions: Suggestion[];
}
export type CompareCell = { candidateId: string; status: 'evidence' | 'no-evidence' | 'missing'; evidence: EvidenceItem[] };
export interface CompareResponse {
  unmappedRequiredSkills: string[];
  vacancyId: string;
  /** Meeting notes 2026-11-25 (item 2): the job's nationality preference (soft signal; never a filter). */
  nationalityPreference: string[];
  candidates: Suggestion['candidate'][];
  roleFits?: Record<string, RoleFitSummary>;
  rows: Array<{ skill: SkillRef; cells: CompareCell[] }>;
  /** Non-skill rows: notice period and the fit note from this job's screening. No score. */
  infoRows: Array<{ key: 'notice-period' | 'fit-note' | 'nationality' | 'experience' | 'certifications' | 'preferred-skills'; label: string; cells: CompareInfoCell[] }>;
}
export interface CompareInfoCell {
  candidateId: string;
  /** notice-period: days (number) or the profile availability text; fit-note: the screening note. null = not recorded. */
  value: number | string | null;
  source: 'screening' | 'profile' | null;
  by?: { id: string; name: string } | null;
  at?: string | null;
}

type SubmittedScorecard = {
  id: string;
  notes: string | null;
  strengths: string | null;
  interviewId: string;
  interviewerId: string;
  revision: number;
  submittedAt: Date | null;
};

/** Latest Submitted revision per interviewer on each interview. Higher revision wins; submittedAt breaks ties. */
function latestSubmittedScorecards<T extends SubmittedScorecard>(cards: readonly T[]): T[] {
  const sorted = [...cards].sort((a, b) => {
    if (a.revision !== b.revision) return b.revision - a.revision;
    const aTime = a.submittedAt ? new Date(a.submittedAt).getTime() : 0;
    const bTime = b.submittedAt ? new Date(b.submittedAt).getTime() : 0;
    return bTime - aTime;
  });
  const seen = new Set<string>();
  const latest: T[] = [];
  for (const card of sorted) {
    const key = `${card.interviewId}\0${card.interviewerId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    latest.push(card);
  }
  return latest;
}

/** Documented ordering (no score is computed or returned). */
export const SUGGESTION_ORDER = [
  'required skills with at least one piece of evidence (more first)',
  'required skills held, with or without evidence (more first)',
  'most recent evidence (newer first)',
  'candidate last updated (newer first)',
  'candidate code (A-Z)',
];

const ACTIVE_CANDIDATE = 'Active';
const SUGGESTION_LIMIT = 50;

type CandidateWithSkills = {
  id: string; candidateCode: string; firstName: string; lastName: string; currentTitle: string | null; location: string | null; nationality: string | null; updatedAt: Date;
  experienceYears?: number | null;
  certifications?: string[] | null;
  skills?: string[] | null;
  skillLinks: Array<{ skillId: string; evidence: Array<{ id: string; sourceType: string; sourceRef: string | null; snippet: string | null; createdAt: Date; addedBy: { id: string; displayName: string } | null }> }>;
};

interface VacancyRequirements {
  requiredSkills: Array<{ id: string; name: string }>;
  unmappedRequiredSkills: string[];
  preferredSkills: Array<{ id: string | null; name: string }>;
  minExperienceYears: number | null;
  requiredCertifications: string[];
}

@Injectable()
export class MatchingService {
  private readonly logger = new Logger(MatchingService.name);
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(UserPermissionsService) private readonly permissions: UserPermissionsService,
  ) {}

  /**
   * The job's owner (active PRIMARY assignment), that owner's manager, the
   * vacancy's primary recruiter, ADMINISTRATOR, or VACANCY_MANAGE.
   */
  async assertJobAccess(user: AuthUser, vacancyId: string) {
    const vacancy = await this.prisma.vacancy.findFirst({
      where: { id: vacancyId, organizationId: user.organizationId },
      select: {
        id: true,
        status: true,
        primaryRecruiterId: true,
        requiredSkills: true,
        minExperienceYears: true,
        qualifications: true,
        jdCriteria: true,
        nationalityPreference: true,
        assignments: { where: { isActive: true, assignmentKind: 'PRIMARY' }, select: { userId: true, user: { select: { managerId: true } } } },
      },
    });
    if (!vacancy) throw new NotFoundException('Job not found.');
    if (user.roleCodes.includes('ADMINISTRATOR')) return vacancy;
    if (vacancy.primaryRecruiterId === user.userId || vacancy.assignments.some((a) => a.userId === user.userId || a.user.managerId === user.userId)) return vacancy;
    if (await this.permissions.hasPermission(user.userId, user.organizationId, 'VACANCY_MANAGE')) return vacancy;
    throw new ForbiddenException({ code: 'NOT_JOB_OWNER', message: 'Only the job owner, their manager or a full-access user can suggest or compare for this job.' });
  }

  private async resolveVacancyRequirements(
    organizationId: string,
    vacancy: {
      requiredSkills?: string[];
      minExperienceYears?: number | null;
      jdCriteria?: unknown;
    },
  ): Promise<VacancyRequirements> {
    const criteria = (vacancy.jdCriteria as JdCriteriaDefinition | null | undefined) ?? null;
    const rawRequired = criteria?.mustHaveSkills?.length
      ? criteria.mustHaveSkills.map((s) => s.name).filter(Boolean)
      : (vacancy.requiredSkills ?? []).filter(Boolean);
    const rawPreferred = criteria?.niceToHaveSkills?.map((s) => s.name).filter(Boolean) ?? [];
    const requiredCertifications = [...new Set((criteria?.requiredCertifications ?? []).map((c) => c.trim()).filter(Boolean))];
    const minExperienceYears = criteria?.minExperienceYears ?? vacancy.minExperienceYears ?? null;

    // Only ACTIVE library skills count; a deactivated skill comes back under unmappedRequiredSkills.
    const library = await this.prisma.masterDataValue.findMany({
      where: { organizationId, category: 'skills', status: 'Active' },
      select: { id: true, name: true },
      orderBy: [{ createdAt: 'asc' }],
    });
    const byKey = new Map<string, { id: string; name: string }>();
    for (const v of library) {
      if (!byKey.has(catalogKey(v.name))) byKey.set(catalogKey(v.name), v);
    }
    const requiredSkills: Array<{ id: string; name: string }> = [];
    const unmappedRequiredSkills: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawRequired) {
      const key = catalogKey(raw);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const hit = byKey.get(key);
      if (hit) requiredSkills.push({ id: hit.id, name: hit.name });
      else unmappedRequiredSkills.push(raw.trim());
    }
    const preferredSkills: Array<{ id: string | null; name: string }> = [];
    const seenPref = new Set<string>();
    for (const raw of rawPreferred) {
      const key = catalogKey(raw);
      if (!key || seenPref.has(key) || seen.has(key)) continue;
      seenPref.add(key);
      const hit = byKey.get(key);
      preferredSkills.push({ id: hit?.id ?? null, name: hit?.name ?? raw.trim() });
    }
    return { requiredSkills, unmappedRequiredSkills, preferredSkills, minExperienceYears, requiredCertifications };
  }

  private candidateSelect(skillIds: string[]) {
    return {
      id: true, candidateCode: true, firstName: true, lastName: true, currentTitle: true, location: true, nationality: true, experienceYears: true, certifications: true, updatedAt: true, skills: true,
      skillLinks: {
        where: { skillId: { in: skillIds } },
        select: {
          skillId: true,
          evidence: {
            orderBy: [{ createdAt: 'desc' as const }, { id: 'asc' as const }],
            select: { id: true, sourceType: true, sourceRef: true, snippet: true, createdAt: true, addedBy: { select: { id: true, displayName: true } } },
          },
        },
      },
    } satisfies Prisma.CandidateSelect;
  }

  private buildRoleFitSummary(
    req: VacancyRequirements,
    candidate: {
      skills?: readonly string[] | null;
      certifications?: readonly string[] | null;
      experienceYears?: number | null;
      rawText?: string | null;
      skillLinks?: CandidateWithSkills['skillLinks'];
    },
  ): RoleFitSummary {
    const linksBySkillId = new Map((candidate.skillLinks ?? []).map((l) => [l.skillId, l]));
    const profileSkillKeys = new Set((candidate.skills ?? []).map((s) => catalogKey(s)).filter(Boolean));
    const profileCertKeys = new Set((candidate.certifications ?? []).map((c) => catalogKey(c)).filter(Boolean));
    const rawText = candidate.rawText ?? '';

    const criteria: RoleFitCriterion[] = [];
    let evidencedRequiredSkills = 0;
    let evidencedPreferredSkills = 0;
    let evidencedCertifications = 0;

    const evaluateSkill = (skill: { id: string | null; name: string }, kind: 'required_skill' | 'preferred_skill') => {
      const link = skill.id ? linksBySkillId.get(skill.id) : undefined;
      const activeLink = link && isSkillLinkActive(candidate.skills ?? undefined, skill.name, link.evidence) ? link : undefined;
      const storedEvidence: EvidenceItem[] = (activeLink?.evidence ?? []).map((e) => ({
        id: e.id,
        sourceType: e.sourceType,
        sourceRef: e.sourceRef,
        snippet: e.snippet,
        addedBy: e.addedBy ? { id: e.addedBy.id, name: e.addedBy.displayName } : null,
        addedAt: e.createdAt.toISOString(),
      }));
      const rawSnippet = storedEvidence.length === 0 && rawText ? findSkillSnippet(rawText, skill.name) : null;
      const evidence: EvidenceItem[] = rawSnippet
        ? [{ id: `cv-${catalogKey(skill.name)}`, sourceType: 'CV_TEXT', sourceRef: 'parsed-cv', snippet: rawSnippet, addedBy: null, addedAt: new Date().toISOString() }]
        : storedEvidence;

      const onProfile = profileSkillKeys.has(catalogKey(skill.name));
      const status: FitRequirementStatus = evidence.length > 0
        ? 'evidence_found'
        : onProfile
          ? 'confirmation_needed'
          : 'missing';

      if (status === 'evidence_found') {
        if (kind === 'required_skill') evidencedRequiredSkills += 1;
        else evidencedPreferredSkills += 1;
      }
      const detail = status === 'evidence_found'
        ? (evidence[0]?.snippet || `Confirmed via ${evidence[0]?.sourceType ?? 'evidence'}`)
        : status === 'confirmation_needed'
          ? 'Listed on profile without supporting snippet — confirmation needed'
          : 'Missing from candidate evidence';
      criteria.push({ key: `${kind}:${skill.name}`, label: skill.name, kind, status, detail, evidence });
    };

    for (const s of req.requiredSkills) evaluateSkill(s, 'required_skill');
    for (const u of req.unmappedRequiredSkills) {
      const snippet = rawText ? findSkillSnippet(rawText, u) : null;
      const onProfile = profileSkillKeys.has(catalogKey(u));
      const status: FitRequirementStatus = snippet ? 'evidence_found' : onProfile ? 'confirmation_needed' : 'missing';
      if (status === 'evidence_found') evidencedRequiredSkills += 1;
      criteria.push({
        key: `required_skill:${u}`,
        label: u,
        kind: 'required_skill',
        status,
        detail: status === 'evidence_found' ? snippet! : status === 'confirmation_needed' ? 'Unmapped library skill — confirmation needed' : 'Missing from candidate evidence',
        evidence: snippet ? [{ id: `cv-${catalogKey(u)}`, sourceType: 'CV_TEXT', sourceRef: 'parsed-cv', snippet, addedBy: null, addedAt: new Date().toISOString() }] : [],
      });
    }
    for (const p of req.preferredSkills) evaluateSkill(p, 'preferred_skill');

    const minExp = req.minExperienceYears ?? null;
    const expVal = candidate.experienceYears ?? null;
    let experienceStatus: RoleFitSummary['experienceStatus'] = 'not_required';
    if (minExp !== null && minExp > 0) {
      if (expVal === null || !Number.isFinite(expVal)) {
        experienceStatus = 'confirmation_needed';
        criteria.push({
          key: 'experience',
          label: `Experience (${minExp}+ yrs)`,
          kind: 'experience',
          status: 'confirmation_needed',
          detail: `Not recorded (target ${minExp}+ yrs) — confirmation needed`,
          evidence: [],
        });
      } else if (expVal >= minExp) {
        experienceStatus = 'evidence_found';
        criteria.push({
          key: 'experience',
          label: `Experience (${minExp}+ yrs)`,
          kind: 'experience',
          status: 'evidence_found',
          detail: `${expVal} yrs recorded vs ${minExp}+ yrs required`,
          evidence: [],
        });
      } else {
        experienceStatus = 'missing';
        criteria.push({
          key: 'experience',
          label: `Experience (${minExp}+ yrs)`,
          kind: 'experience',
          status: 'missing',
          detail: `${expVal} yrs recorded vs ${minExp}+ yrs required`,
          evidence: [],
        });
      }
    }

    for (const cert of req.requiredCertifications) {
      const certKey = catalogKey(cert);
      const inList = profileCertKeys.has(certKey) || (candidate.certifications ?? []).some((c) => catalogKey(c).includes(certKey) || certKey.includes(catalogKey(c)));
      const snippet = rawText ? findSkillSnippet(rawText, cert) : null;
      const status: FitRequirementStatus = snippet
        ? 'evidence_found'
        : inList
          ? 'confirmation_needed'
          : 'missing';
      if (status === 'evidence_found') evidencedCertifications += 1;
      criteria.push({
        key: `certification:${cert}`,
        label: cert,
        kind: 'certification',
        status,
        detail: status === 'evidence_found'
          ? snippet!
          : status === 'confirmation_needed'
            ? 'Listed on profile — verify certificate/licence validity'
            : 'Required certification not found',
        evidence: snippet ? [{ id: `cert-${certKey}`, sourceType: 'CV_TEXT', sourceRef: 'parsed-cv', snippet, addedBy: null, addedAt: new Date().toISOString() }] : [],
      });
    }

    const totalRequiredSkills = req.requiredSkills.length + req.unmappedRequiredSkills.length;
    const totalPreferredSkills = req.preferredSkills.length;
    const totalRequiredCertifications = req.requiredCertifications.length;
    const hasAnyRequirement = totalRequiredSkills > 0 || totalPreferredSkills > 0 || (minExp !== null && minExp > 0) || totalRequiredCertifications > 0;

    const evidenceFoundCount = criteria.filter((c) => c.status === 'evidence_found').length;
    const confirmationNeededCount = criteria.filter((c) => c.status === 'confirmation_needed').length;
    const missingCount = criteria.filter((c) => c.status === 'missing').length;

    let fitBand: RoleFitSummary['fitBand'] = 'Requirements needed';
    if (hasAnyRequirement) {
      const reqItems = criteria.filter((c) => c.kind !== 'preferred_skill');
      const denom = reqItems.length || criteria.length;
      const covered = reqItems.filter((c) => c.status === 'evidence_found').length;
      const ratio = denom > 0 ? covered / denom : 0;
      if (ratio >= 0.8 && missingCount === 0) fitBand = 'Strong fit';
      else if (ratio >= 0.5) fitBand = 'Good fit';
      else if (evidenceFoundCount > 0 || confirmationNeededCount > 0) fitBand = 'Partial fit';
      else fitBand = 'Low fit';
    }

    return {
      requirementsStatus: hasAnyRequirement ? 'ready' : 'requirements_needed',
      fitBand,
      evidencedRequiredSkills,
      totalRequiredSkills,
      evidencedPreferredSkills,
      totalPreferredSkills,
      experienceYears: expVal,
      minExperienceYears: minExp,
      experienceStatus,
      evidencedCertifications,
      totalRequiredCertifications,
      evidenceFoundCount,
      confirmationNeededCount,
      missingCount,
      criteria,
    };
  }

  private shape(c: CandidateWithSkills, required: Array<{ id: string; name: string }>, reqSummary?: VacancyRequirements): Suggestion & { _evidenced: number; _held: number; _latest: number } {
    const links = new Map(c.skillLinks.map((l) => [l.skillId, l]));
    const matchedSkills: MatchedSkill[] = [];
    const missingSkills: SkillRef[] = [];
    let latest = 0;
    for (const skill of required) {
      const link = links.get(skill.id);
      if (!link || !isSkillLinkActive(c.skills ?? undefined, skill.name, link.evidence)) {
        missingSkills.push(skill);
        continue;
      }
      const evidence = link.evidence.map((e) => {
        latest = Math.max(latest, e.createdAt.getTime());
        return { id: e.id, sourceType: e.sourceType, sourceRef: e.sourceRef, snippet: e.snippet, addedBy: e.addedBy ? { id: e.addedBy.id, name: e.addedBy.displayName } : null, addedAt: e.createdAt.toISOString() };
      });
      matchedSkills.push({ skill, hasEvidence: evidence.length > 0, evidence });
    }
    const roleFit = reqSummary ? this.buildRoleFitSummary(reqSummary, {
      skills: c.skills ?? [],
      certifications: c.certifications ?? [],
      experienceYears: c.experienceYears ?? null,
      skillLinks: c.skillLinks,
    }) : undefined;
    return {
      candidate: { id: c.id, code: c.candidateCode, name: `${c.firstName} ${c.lastName}`.trim(), currentTitle: c.currentTitle, location: c.location, nationality: c.nationality ?? null, experienceYears: c.experienceYears ?? null },
      matchedSkills, missingSkills,
      ...(roleFit ? { roleFit } : {}),
      _evidenced: matchedSkills.filter((m) => m.hasEvidence).length, _held: matchedSkills.length, _latest: latest,
    };
  }

  async evaluateFitDraft(
    user: AuthUser,
    vacancyId: string,
    input: { candidateId?: string; skills?: string[]; certifications?: string[]; experienceYears?: number | null; rawText?: string },
  ): Promise<RoleFitSummary> {
    const vacancy = await this.assertJobAccess(user, vacancyId);
    const req = await this.resolveVacancyRequirements(user.organizationId, vacancy);
    const allSkillIds = [
      ...req.requiredSkills.map((r) => r.id),
      ...req.preferredSkills.map((p) => p.id).filter((id): id is string => Boolean(id)),
    ];
    let candidateRecord: CandidateWithSkills | null = null;
    if (input.candidateId) {
      candidateRecord = await this.prisma.candidate.findFirst({
        where: { id: input.candidateId, organizationId: user.organizationId },
        select: this.candidateSelect(allSkillIds),
      }) as CandidateWithSkills | null;
    }
    return this.buildRoleFitSummary(req, {
      skills: input.skills ?? candidateRecord?.skills ?? [],
      certifications: input.certifications ?? candidateRecord?.certifications ?? [],
      experienceYears: input.experienceYears !== undefined ? input.experienceYears : (candidateRecord?.experienceYears ?? null),
      rawText: input.rawText ?? null,
      skillLinks: candidateRecord?.skillLinks ?? [],
    });
  }

  async suggestions(user: AuthUser, vacancyId: string): Promise<SuggestionsResponse> {
    const vacancy = await this.assertJobAccess(user, vacancyId);
    const req = await this.resolveVacancyRequirements(user.organizationId, vacancy);
    const { requiredSkills: required, unmappedRequiredSkills: unmapped, preferredSkills, requiredCertifications, minExperienceYears } = req;
    const base = { vacancyId, requiredSkills: required, preferredSkills, requiredCertifications, minExperienceYears, unmappedRequiredSkills: unmapped, orderedBy: SUGGESTION_ORDER };
    if (required.length === 0) return { ...base, suggestions: [] };
    const skillIds = [...new Set([...required.map((r) => r.id), ...preferredSkills.map((p) => p.id).filter((id): id is string => Boolean(id))])];
    const candidates = await this.prisma.candidate.findMany({
      where: {
        organizationId: user.organizationId,
        // Excludes Archived / Blacklisted. TODO(B2): also exclude anonymizedAt IS NOT NULL once #6 merges.
        status: ACTIVE_CANDIDATE,
        skillLinks: { some: { skillId: { in: required.map((r) => r.id) } } },
      },
      select: { ...this.candidateSelect(skillIds), applications: { where: { vacancyId }, select: { id: true, stage: true }, take: 1 } },
      take: 1000,
    });
    // Older callers omit status. Treat that as Open so a person not already on the job stays addable.
    const jobStatus: string | undefined = vacancy.status;
    const accepting = jobStatus === undefined || jobStatus === 'Open' || jobStatus === 'Partially Filled';
    const shaped = candidates.map((c) => {
      const onJob = c.applications[0];
      return {
        ...this.shape(c, required, req),
        updatedAt: c.updatedAt.getTime(),
        applicationId: onJob?.id ?? null,
        alreadyOnJob: Boolean(onJob),
        stage: onJob?.stage ?? null,
        addable: !onJob && accepting,
      };
    }).filter((s) => s._held > 0);
    shaped.sort((a, b) =>
      b._evidenced - a._evidenced || b._held - a._held || b._latest - a._latest || b.updatedAt - a.updatedAt || a.candidate.code.localeCompare(b.candidate.code));
    return {
      ...base,
      suggestions: shaped.slice(0, SUGGESTION_LIMIT).map(({ candidate, matchedSkills, missingSkills, roleFit, applicationId, alreadyOnJob, stage, addable }) => ({
        candidate, matchedSkills, missingSkills, ...(roleFit ? { roleFit } : {}), applicationId, alreadyOnJob, stage, addable,
      })),
    };
  }

  async compare(user: AuthUser, vacancyId: string, candidateIds: string[]): Promise<CompareResponse> {
    const ids = [...new Set(candidateIds.map((id) => id.trim()).filter(Boolean))];
    if (ids.length < 2 || ids.length > 4) throw new BadRequestException({ code: 'COMPARE_COUNT', message: 'Compare 2 to 4 candidates.' });
    const vacancy = await this.assertJobAccess(user, vacancyId);
    const req = await this.resolveVacancyRequirements(user.organizationId, vacancy);
    const { requiredSkills: required, unmappedRequiredSkills: unmapped, preferredSkills } = req;
    const allSkillIds = [...new Set([...required.map((r) => r.id), ...preferredSkills.map((p) => p.id).filter((id): id is string => Boolean(id))])];
    const found = await this.prisma.candidate.findMany({
      where: { id: { in: ids }, organizationId: user.organizationId, status: ACTIVE_CANDIDATE },
      select: this.candidateSelect(allSkillIds),
    });
    if (found.length !== ids.length) throw new NotFoundException({ code: 'COMPARE_CANDIDATE_NOT_FOUND', message: 'One or more candidates were not found or are not active.' });
    const shaped = ids.map((id) => this.shape(found.find((c) => c.id === id)!, required, req));
    // Info rows come from this job's files only (the caller has access to this job); never from other files.
    // TODO(B1): also use files on other jobs the caller owns once #4 merges.
    const logs = await this.prisma.screeningLog.findMany({
      where: { organizationId: user.organizationId, application: { vacancyId, candidateId: { in: ids } } },
      orderBy: { screenedAt: 'desc' },
      select: { notes: true, noticePeriodDays: true, screenedAt: true, application: { select: { candidateId: true } }, screener: { select: { id: true, displayName: true } } },
    });
    const profiles = await this.prisma.candidate.findMany({ where: { id: { in: ids } }, select: { id: true, availability: true, nationality: true, experienceYears: true, certifications: true } });
    const nationality = (id: string): CompareInfoCell => {
      // Meeting notes 2026-11-25 (item 2): shown for information only — never a filter.
      const value = profiles.find((p) => p.id === id)?.nationality?.trim() || null;
      return { candidateId: id, value, source: value ? 'profile' : null };
    };
    const experience = (id: string): CompareInfoCell => {
      const years = profiles.find((p) => p.id === id)?.experienceYears ?? null;
      const reqExp = req.minExperienceYears;
      const label = years === null ? null : reqExp ? `${years} yrs (req ${reqExp}+)` : `${years} yrs`;
      return { candidateId: id, value: label, source: years !== null ? 'profile' : null };
    };
    const certifications = (id: string): CompareInfoCell => {
      const certs = profiles.find((p) => p.id === id)?.certifications ?? [];
      return { candidateId: id, value: certs.length ? certs.join(', ') : null, source: certs.length ? 'profile' : null };
    };
    const preferredCell = (id: string): CompareInfoCell => {
      const rf = shaped.find((s) => s.candidate.id === id)?.roleFit;
      if (!rf || rf.totalPreferredSkills === 0) return { candidateId: id, value: null, source: null };
      return { candidateId: id, value: `${rf.evidencedPreferredSkills} of ${rf.totalPreferredSkills} evidenced`, source: 'profile' };
    };
    const notice = (id: string): CompareInfoCell => {
      const log = logs.find((l) => l.application.candidateId === id && l.noticePeriodDays !== null);
      if (log) return { candidateId: id, value: log.noticePeriodDays, source: 'screening', at: log.screenedAt.toISOString() };
      const avail = profiles.find((p) => p.id === id)?.availability?.trim();
      return { candidateId: id, value: avail || null, source: avail ? 'profile' : null };
    };
    const fit = (id: string): CompareInfoCell => {
      const log = logs.find((l) => l.application.candidateId === id && l.notes?.trim());
      return log
        ? { candidateId: id, value: log.notes!.trim().slice(0, 500), source: 'screening', by: { id: log.screener.id, name: log.screener.displayName }, at: log.screenedAt.toISOString() }
        : { candidateId: id, value: null, source: null, by: null, at: null };
    };
    const roleFits: Record<string, RoleFitSummary> = {};
    for (const s of shaped) {
      if (s.roleFit) roleFits[s.candidate.id] = s.roleFit;
    }
    return {
      vacancyId,
      unmappedRequiredSkills: unmapped,
      nationalityPreference: vacancy.nationalityPreference ?? [],
      candidates: shaped.map((s) => s.candidate),
      roleFits,
      rows: required.map((skill) => ({
        skill,
        cells: shaped.map((s) => {
          const m = s.matchedSkills.find((x) => x.skill.id === skill.id);
          return { candidateId: s.candidate.id, status: !m ? 'missing' : m.hasEvidence ? 'evidence' : 'no-evidence', evidence: m?.evidence ?? [] } as CompareCell;
        }),
      })),
      infoRows: [
        { key: 'experience', label: 'Experience', cells: ids.map(experience) },
        { key: 'certifications', label: 'Certifications', cells: ids.map(certifications) },
        { key: 'preferred-skills', label: 'Preferred skills', cells: ids.map(preferredCell) },
        { key: 'nationality', label: 'Nationality', cells: ids.map(nationality) },
        { key: 'notice-period', label: 'Notice period', cells: ids.map(notice) },
        { key: 'fit-note', label: 'Fit note', cells: ids.map(fit) },
      ],
    };
  }

  // ─── Candidate skills and evidence ────────────────────────────

  private async candidateOrThrow(organizationId: string, candidateId: string) {
    const c = await this.prisma.candidate.findFirst({ where: { id: candidateId, organizationId }, select: { id: true, organizationId: true, skills: true } });
    if (!c) throw new NotFoundException('Candidate not found.');
    return c;
  }

  async listCandidateSkills(organizationId: string, candidateId: string) {
    const candidate = await this.candidateOrThrow(organizationId, candidateId);
    const links = await this.prisma.candidateSkill.findMany({
      where: { candidateId },
      orderBy: { createdAt: 'asc' },
      select: { skill: { select: { id: true, name: true, status: true, metadata: true } }, evidence: { orderBy: { createdAt: 'desc' }, select: { id: true, sourceType: true, sourceRef: true, snippet: true, createdAt: true, addedBy: { select: { id: true, displayName: true } } } } },
    });
    return links.filter((l) => isSkillLinkActive(candidate.skills ?? undefined, l.skill.name, l.evidence)).map((l) => ({
      skill: { id: l.skill.id, name: l.skill.name, active: l.skill.status === 'Active', category: (l.skill.metadata as { category?: string } | null)?.category ?? null },
      hasEvidence: l.evidence.length > 0,
      evidence: l.evidence.map((e) => ({ id: e.id, sourceType: e.sourceType, sourceRef: e.sourceRef, snippet: e.snippet, addedBy: e.addedBy ? { id: e.addedBy.id, name: e.addedBy.displayName } : null, addedAt: e.createdAt.toISOString() })),
    }));
  }

  /** Links a library skill to the candidate and records one piece of evidence (idempotent per source). */
  async addEvidence(
    organizationId: string,
    candidateId: string,
    input: { skillId: string; sourceType?: EvidenceSourceType; sourceRef?: string | null; snippet?: string | null },
    addedById: string | null,
  ) {
    await this.candidateOrThrow(organizationId, candidateId);
    const sourceType = input.sourceType ?? 'MANUAL';
    if (!EVIDENCE_SOURCE_TYPES.includes(sourceType)) throw new BadRequestException({ code: 'EVIDENCE_SOURCE_INVALID', message: `sourceType must be one of ${EVIDENCE_SOURCE_TYPES.join(', ')}.` });
    if (sourceType === 'MANUAL' && !input.snippet?.trim()) throw new BadRequestException({ code: 'EVIDENCE_SNIPPET_REQUIRED', message: 'Manual evidence needs a snippet or quote.' });
    const skill = await this.prisma.masterDataValue.findFirst({ where: { id: input.skillId, organizationId, category: 'skills' }, select: { id: true, status: true } });
    if (!skill) throw new BadRequestException({ code: 'SKILL_NOT_IN_LIBRARY', message: 'The skill is not in the skill library.' });
    if (skill.status !== 'Active') throw new BadRequestException({ code: 'SKILL_INACTIVE', message: 'The skill is deactivated in the library.' });
    return this.prisma.$transaction((tx) => this.recordEvidence(tx, organizationId, candidateId, skill.id, sourceType, input.sourceRef ?? null, input.snippet?.trim().slice(0, 1000) ?? null, addedById));
  }

  async recordEvidence(
    tx: Pick<Prisma.TransactionClient, 'candidateSkill' | 'candidateSkillEvidence'>,
    organizationId: string, candidateId: string, skillId: string,
    sourceType: EvidenceSourceType, sourceRef: string | null, snippet: string | null, addedById: string | null,
  ) {
    // Concurrency-safe (two background derives can race): insert-if-absent, then read.
    await tx.candidateSkill.createMany({ data: [{ organizationId, candidateId, skillId }], skipDuplicates: true });
    const link = await tx.candidateSkill.findUniqueOrThrow({ where: { candidateId_skillId: { candidateId, skillId } } });
    // NULL sourceRef never conflicts in a unique index, so dedupe manual-without-ref by snippet.
    const find = () => tx.candidateSkillEvidence.findFirst({ where: { candidateSkillId: link.id, sourceType, sourceRef, ...(sourceRef ? {} : { snippet }) } });
    const existing = await find();
    if (existing) return existing;
    if (sourceRef) {
      await tx.candidateSkillEvidence.createMany({ data: [{ candidateSkillId: link.id, sourceType, sourceRef, snippet, addedById }], skipDuplicates: true });
      return (await find())!;
    }
    return tx.candidateSkillEvidence.create({ data: { candidateSkillId: link.id, sourceType, sourceRef, snippet, addedById } });
  }

  /**
   * Scans active CV text, screening notes, and the latest Submitted scorecard
   * per interviewer for ACTIVE library skills and records evidence (idempotent).
   * Draft and superseded scorecards are ignored. Profile skill text is not evidence.
   */
  async deriveEvidence(organizationId: string, candidateId: string, actorUserId: string | null) {
    await this.candidateOrThrow(organizationId, candidateId);
    const [skills, docs, screens, cards] = await Promise.all([
      this.prisma.masterDataValue.findMany({ where: { organizationId, category: 'skills', status: 'Active' }, select: { id: true, name: true } }),
      this.prisma.candidateDocument.findMany({ where: { organizationId, candidateId, deletedAt: null, extractionText: { not: null } }, select: { id: true, extractionText: true } }),
      this.prisma.screeningLog.findMany({ where: { organizationId, application: { candidateId } }, select: { id: true, notes: true } }),
      this.prisma.interviewScorecard.findMany({
        where: { status: 'Submitted', interview: { organizationId, application: { candidateId } } },
        select: { id: true, notes: true, strengths: true, interviewId: true, interviewerId: true, revision: true, submittedAt: true },
        orderBy: [{ revision: 'desc' }, { submittedAt: 'desc' }],
      }),
    ]);
    const sources: Array<{ type: EvidenceSourceType; ref: string; text: string | null }> = [
      ...docs.map((d) => ({ type: 'CV_TEXT' as const, ref: d.id, text: d.extractionText })),
      ...screens.map((s) => ({ type: 'SCREENING_NOTE' as const, ref: s.id, text: s.notes })),
      ...latestSubmittedScorecards(cards).map((c) => ({ type: 'SCORECARD' as const, ref: c.id, text: [c.strengths, c.notes].filter(Boolean).join('\n') })),
    ];
    const found: Array<{ skillId: string; skill: string; sourceType: EvidenceSourceType; sourceRef: string }> = [];
    await this.prisma.$transaction(async (tx) => {
      for (const src of sources) {
        for (const skill of skills) {
          const snippet = findSkillSnippet(src.text, skill.name);
          if (!snippet) continue;
          await this.recordEvidence(tx, organizationId, candidateId, skill.id, src.type, src.ref, snippet, actorUserId);
          found.push({ skillId: skill.id, skill: skill.name, sourceType: src.type, sourceRef: src.ref });
        }
      }
    });
    return { candidateId, found };
  }

  /**
   * Non-blocking auto-derive, called AFTER the caller's write has committed
   * (CV text stored, scorecard submitted). Idempotent; failures are logged, never thrown.
   * Returns the background promise so tests can await it.
   */
  deriveEvidenceInBackground(organizationId: string, target: { candidateId?: string; interviewId?: string }, actorUserId: string | null, trigger: string): Promise<void> {
    return new Promise<void>((resolve) => setImmediate(resolve))
      .then(async () => {
        let candidateId = target.candidateId;
        if (!candidateId && target.interviewId) {
          const iv = await this.prisma.interview.findFirst({ where: { id: target.interviewId, organizationId }, select: { application: { select: { candidateId: true } } } });
          candidateId = iv?.application.candidateId;
        }
        if (candidateId) await this.deriveEvidence(organizationId, candidateId, actorUserId);
      })
      .catch((error: unknown) => {
        this.logger.warn(`Skill evidence auto-derive after ${trigger} failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  // ─── Duplicate check ──────────────────────────────────────────

  async duplicateCheck(organizationId: string, input: { email?: string | null; phone?: string | null; vacancyId?: string | null }) {
    const email = normalizeEmailKey(input.email);
    const phone = normalizePhoneKey(input.phone);
    if (!email && !phone) throw new BadRequestException({ code: 'CONTACT_REQUIRED', message: 'Provide an email or a phone.' });
    const rows = await this.prisma.candidate.findMany({
      where: { organizationId, OR: [...(email ? [{ emailNormalized: email }] : []), ...(phone ? [{ phoneNormalized: phone }] : [])] },
      select: { id: true, candidateCode: true, firstName: true, lastName: true, status: true, emailNormalized: true, phoneNormalized: true },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    const appByCandidate = new Map<string, { id: string; applicationCode: string; stage: string }>();
    if (input.vacancyId && rows.length > 0 && typeof this.prisma.application?.findMany === 'function') {
      const existingApps = await this.prisma.application.findMany({
        where: { organizationId, vacancyId: input.vacancyId, candidateId: { in: rows.map((r) => r.id) } },
        select: { id: true, candidateId: true, applicationCode: true, stage: true },
      });
      for (const app of existingApps) {
        appByCandidate.set(app.candidateId, { id: app.id, applicationCode: app.applicationCode, stage: app.stage });
      }
    }
    const matches = rows.map((r) => ({
      candidateId: r.id, candidateCode: r.candidateCode, name: `${r.firstName} ${r.lastName}`.trim(), status: r.status,
      matchedBy: [...(email && r.emailNormalized === email ? ['email'] : []), ...(phone && r.phoneNormalized === phone ? ['phone'] : [])],
      existingApplication: appByCandidate.get(r.id) ?? null,
    }));
    const emailIds = new Set(matches.filter((m) => m.matchedBy.includes('email')).map((m) => m.candidateId));
    const phoneIds = new Set(matches.filter((m) => m.matchedBy.includes('phone')).map((m) => m.candidateId));
    // Ticket 09: email matching person A and phone matching person B requires manual review.
    const identityConflict = emailIds.size > 0 && phoneIds.size > 0 && ![...emailIds].some((id) => phoneIds.has(id));
    return {
      normalized: { email, phone },
      isDuplicate: rows.length > 0,
      identityConflict,
      matches,
    };
  }
}
