import { describe, expect, it } from 'vitest';
import {
  buildCompareDecision,
  parseNoticeDays,
  type CompareCandidateInput,
} from '../compareDecisionModel';

function makeCandidate(overrides: Partial<CompareCandidateInput> & { id: string; name: string }): CompareCandidateInput {
  return {
    role: 'Engineer',
    experienceYears: null,
    certifications: [],
    education: [],
    languages: [],
    profileSkills: [],
    matchedSkills: [],
    listedSkills: [],
    missingSkills: [],
    totalSkills: 0,
    matchPct: null,
    roleFit: null,
    app: { id: `app-${overrides.id}`, stage: 'Screening' },
    screening: null,
    interviews: null,
    infoByKey: {},
    ...overrides,
  };
}

describe('compareDecisionModel', () => {
  it('parses numeric and natural-language notice periods accurately', () => {
    expect(parseNoticeDays(0)).toBe(0);
    expect(parseNoticeDays(14)).toBe(14);
    expect(parseNoticeDays('Immediately')).toBe(0);
    expect(parseNoticeDays('Available now')).toBe(0);
    expect(parseNoticeDays('2 weeks')).toBe(14);
    expect(parseNoticeDays('1 month')).toBe(30);
    expect(parseNoticeDays('45 days')).toBe(45);
    expect(parseNoticeDays(null)).toBeNull();
  });

  it('recommends a clear leader with per-perspective ratings and leader badges', () => {
    const a = makeCandidate({
      id: 'a',
      name: 'Heba Salem',
      experienceYears: 7,
      certifications: ['CCNA', 'CISSP'],
      languages: ['Arabic (5/5 - Native)', 'English (4/5 - Fluent)'],
      matchedSkills: ['Networking', 'Firewall'],
      totalSkills: 2,
      matchPct: 100,
      app: { id: 'app-a', stage: 'Interview' },
      screening: { outcome: 'Passed', method: 'Phone', note: 'Strong fit', noticePeriodDays: 15, screenedAt: '2026-12-10T00:00:00Z', by: null },
      interviews: {
        evaluationCount: 2,
        averageRating: 4.5,
        maxRating: 5,
        recommendations: ['Strong Hire', 'Hire'],
        hrRecommendations: ['Recommend'],
        technicalRecommendations: ['Recommend'],
        finalDecisions: ['Select'],
        strengths: ['Deep security architecture'],
        concerns: [],
      },
      infoByKey: { 'notice-period': { candidateId: 'a', value: 15, source: 'screening' } },
    });
    const b = makeCandidate({
      id: 'b',
      name: 'Tariq Mansour',
      experienceYears: 3,
      certifications: [],
      languages: ['Arabic'],
      matchedSkills: ['Networking'],
      missingSkills: ['Firewall'],
      totalSkills: 2,
      matchPct: 50,
      app: { id: 'app-b', stage: 'Screening' },
      screening: { outcome: 'On Hold', method: 'Phone', note: 'Needs firewall depth', noticePeriodDays: 45, screenedAt: '2026-12-10T00:00:00Z', by: null },
      infoByKey: { 'notice-period': { candidateId: 'b', value: 45, source: 'screening' } },
    });

    const decision = buildCompareDecision([b, a], {
      vacancyRequirements: {
        minExperienceYears: 5,
        requiredCertifications: [],
        requiredEducation: [],
        requiredLanguages: [],
        preferredSkills: [],
      },
      rows: [],
    });

    expect(decision.verdict).toBe('recommended');
    expect(decision.recommendedCandidateId).toBe('a');
    expect(decision.orderedIds).toEqual(['a', 'b']);
    expect(decision.byCandidateId.a.rank).toBe(1);
    expect(decision.byCandidateId.a.overallRating).toBeGreaterThanOrEqual(85);
    expect(decision.byCandidateId.a.perspectives.skills.rating).toBe(100);
    expect(decision.byCandidateId.a.perspectives.skills.isLeader).toBe(true);
    expect(decision.byCandidateId.a.perspectives.experience.rating).toBe(100);
    expect(decision.byCandidateId.a.perspectives.experience.isLeader).toBe(true);
    expect(decision.byCandidateId.a.perspectives.evaluation.rating).toBeGreaterThanOrEqual(90);
    expect(decision.byCandidateId.b.perspectives.experience.rating).toBe(60);
    expect(decision.byCandidateId.b.perspectives.experience.isLeader).toBe(false);
    expect(decision.headline).toContain('Recommended: Heba Salem');
  });

  it('gives an honest low-match verdict when neither candidate matches core skills, while still showing perspective leaders', () => {
    const ahlam = makeCandidate({
      id: 'ahlam',
      name: 'Ahlam Bendoual',
      role: 'Guest Relations Executive',
      experienceYears: 3,
      languages: ['Arabic (5/5 - Native)', 'English (4/5 - Fluent)', 'French (3/5 - Intermediate)'],
      matchedSkills: [],
      missingSkills: ['EHR', 'Leadership'],
      totalSkills: 2,
      matchPct: 0,
      infoByKey: {
        'notice-period': { candidateId: 'ahlam', value: 30, source: 'screening' },
        'fit-note': { candidateId: 'ahlam', value: 'not before 30D', source: 'screening' },
      },
    });
    const youssef = makeCandidate({
      id: 'youssef',
      name: 'Youssef Adel',
      role: 'Junior Web Developer',
      experienceYears: 1,
      languages: ['English', 'Arabic'],
      matchedSkills: [],
      missingSkills: ['EHR', 'Leadership'],
      totalSkills: 2,
      matchPct: 0,
      infoByKey: {
        'notice-period': { candidateId: 'youssef', value: 10, source: 'screening' },
        'fit-note': { candidateId: 'youssef', value: 'junior dev', source: 'screening' },
      },
    });

    const decision = buildCompareDecision([ahlam, youssef], {
      vacancyRequirements: {
        minExperienceYears: 5,
        requiredCertifications: [],
        requiredEducation: [],
        requiredLanguages: [],
        preferredSkills: [],
      },
      rows: [],
    });

    expect(decision.verdict).toBe('needs_more_candidates');
    expect(decision.recommendedCandidateId).toBeNull();
    expect(decision.orderedIds).toEqual(['ahlam', 'youssef']);
    expect(decision.headline).toContain('No strong match yet');
    expect(decision.headline).toContain('Ahlam Bendoual');
    expect(decision.byCandidateId.ahlam.perspectives.skills.rating).toBe(0);
    expect(decision.byCandidateId.ahlam.perspectives.skills.isLeader).toBe(false);
    expect(decision.byCandidateId.ahlam.perspectives.experience.rating).toBe(60);
    expect(decision.byCandidateId.ahlam.perspectives.experience.isLeader).toBe(true);
    expect(decision.byCandidateId.ahlam.perspectives.qualifications.isLeader).toBe(true);
    expect(decision.byCandidateId.youssef.perspectives.availability.isLeader).toBe(true);
    expect(decision.byCandidateId.youssef.perspectives.availability.rating).toBeGreaterThan(
      decision.byCandidateId.ahlam.perspectives.availability.rating!,
    );
  });

  it('keeps missing required experience in the denominator so missing data cannot beat a recorded candidate', () => {
    const withExp = makeCandidate({
      id: 'with-exp',
      name: 'Omar Hassan',
      experienceYears: 3,
      matchedSkills: ['SQL'],
      totalSkills: 1,
      matchPct: 100,
    });
    const missingExp = makeCandidate({
      id: 'missing-exp',
      name: 'No Experience Recorded',
      experienceYears: null,
      matchedSkills: ['SQL'],
      totalSkills: 1,
      matchPct: 100,
    });

    const decision = buildCompareDecision([missingExp, withExp], {
      vacancyRequirements: {
        minExperienceYears: 5,
        requiredCertifications: [],
        requiredEducation: [],
        requiredLanguages: [],
        preferredSkills: [],
      },
      rows: [],
    });

    expect(decision.orderedIds[0]).toBe('with-exp');
    expect(decision.byCandidateId['missing-exp'].perspectives.experience.missingRequired).toBe(true);
    expect(decision.byCandidateId['with-exp'].overallRating!).toBeGreaterThan(
      decision.byCandidateId['missing-exp'].overallRating!,
    );
  });

  it('never recommends a rejected or failed-screening candidate over a viable candidate and never scores nationality', () => {
    const rejected = makeCandidate({
      id: 'rej',
      name: 'Rejected Star',
      experienceYears: 8,
      matchedSkills: ['SQL'],
      totalSkills: 1,
      matchPct: 100,
      app: { id: 'app-rej', stage: 'Rejected' },
      infoByKey: { nationality: { candidateId: 'rej', value: 'Saudi', source: 'profile' } },
    });
    const viableA = makeCandidate({
      id: 'v1',
      name: 'Viable Candidate',
      experienceYears: 5,
      matchedSkills: ['SQL'],
      totalSkills: 1,
      matchPct: 100,
      infoByKey: { nationality: { candidateId: 'v1', value: 'Egyptian', source: 'profile' } },
    });
    const viableB = makeCandidate({
      ...viableA,
      id: 'v2',
      name: 'Viable Candidate Other Nat',
      infoByKey: { nationality: { candidateId: 'v2', value: null, source: null } },
    });

    const d1 = buildCompareDecision([rejected, viableA], { rows: [] });
    expect(d1.orderedIds[0]).toBe('v1');
    expect(d1.byCandidateId.rej.hasRiskBlocker).toBe(true);
    expect(d1.recommendedCandidateId).toBe('v1');

    const d2 = buildCompareDecision([viableA, viableB], { rows: [] });
    expect(d2.byCandidateId.v1.overallRating).toBe(d2.byCandidateId.v2.overallRating);
    expect(d2.verdict).toBe('close_call');
  });

  it('never issues a full recommended verdict when the job has no required skills configured', () => {
    const a = makeCandidate({
      id: 'a',
      name: 'Heba Salem',
      experienceYears: 7,
      certifications: ['BLS', 'ACLS'],
      languages: ['Arabic (5/5 - Native)', 'English (4/5 - Fluent)'],
      totalSkills: 0,
      matchPct: null,
    });
    const b = makeCandidate({
      id: 'b',
      name: 'Tariq Mansour',
      experienceYears: null,
      totalSkills: 0,
      matchPct: null,
    });

    const decision = buildCompareDecision([a, b], { rows: [] });
    expect(decision.verdict).toBe('partial_lead');
    expect(decision.headline).toContain('Leading on profile: Heba Salem');
    expect(decision.explanation).toContain('Required job skills are not set yet');
  });
});
