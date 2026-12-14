import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import { MatchingService } from '../matching.service';

// Meeting notes 2026-11-25 (item 2): Compare shows each candidate's nationality
// against the job's nationality preference — a soft signal, never a score or filter.
const owner: AuthUser = { userId: 'owner', organizationId: 'org', tokenVersion: 1, roleCodes: [] };

function candidate(id: string, firstName: string, nationality: string | null) {
  return {
    id,
    candidateCode: `CAN-${id}`,
    firstName,
    lastName: 'Test',
    currentTitle: 'Analyst',
    location: 'Cairo',
    nationality,
    updatedAt: new Date('2026-02-01T00:00:00Z'),
    skills: ['SQL'],
    applications: [],
    skillLinks: [{
      skillId: 'sk-sql',
      evidence: [{
        id: 'ev1', sourceType: 'CV_TEXT', sourceRef: 'doc-1', snippet: 'Built SQL reports',
        createdAt: new Date('2026-01-01T00:00:00Z'), addedBy: { id: 'u1', displayName: 'Recruiter' },
      }],
    }],
  };
}

function serviceFor() {
  const prisma = {
    vacancy: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'vac', requiredSkills: ['SQL'], status: 'Open', primaryRecruiterId: 'owner',
        nationalityPreference: ['Egyptian'], assignments: [],
      }),
    },
    masterDataValue: { findMany: vi.fn().mockResolvedValue([{ id: 'sk-sql', name: 'SQL' }]) },
    candidate: {
      findMany: vi.fn()
        .mockResolvedValueOnce([candidate('c1', 'Sara', 'Egyptian'), candidate('c2', 'John', null)])
        .mockResolvedValue([
          { id: 'c1', availability: null, nationality: 'Egyptian' },
          { id: 'c2', availability: null, nationality: null },
        ]),
    },
    screeningLog: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const permissions = { hasPermission: vi.fn().mockResolvedValue(false) };
  return { prisma, svc: new MatchingService(prisma as never, permissions as never) };
}

describe('meeting notes item 2 — nationality on Compare', () => {
  it('returns the job preference and each candidate nationality as an info row', async () => {
    const { svc } = serviceFor();
    const res = await svc.compare(owner, 'vac', ['c1', 'c2']);
    expect(res.nationalityPreference).toEqual(['Egyptian']);
    expect(res.candidates).toMatchObject([
      { id: 'c1', nationality: 'Egyptian' },
      { id: 'c2', nationality: null },
    ]);
    const row = res.infoRows.find((r) => r.key === 'nationality');
    expect(row?.label).toBe('Nationality');
    expect(row?.cells).toEqual([
      { candidateId: 'c1', value: 'Egyptian', source: 'profile' },
      { candidateId: 'c2', value: null, source: null },
    ]);
    expect(JSON.stringify(res)).not.toMatch(/score|percent/i);
  });

  it('compares an unlisted library skill from the CV and preserves profile-only evidence separately', async () => {
    const { prisma, svc } = serviceFor();
    prisma.vacancy.findFirst.mockResolvedValue({ id: 'vac', status: 'Open', primaryRecruiterId: 'owner', requiredSkills: ['C#', 'C Sharp'], assignments: [] });
    const createdAt = new Date('2026-01-01T00:00:00Z');
    prisma.candidate.findMany.mockReset().mockResolvedValue([
      { ...candidate('c2', 'John', null), skills: ['C#'], documents: [{ id: 'alt', extractionText: 'Used C++ and .NET.', createdAt }] },
      { ...candidate('c1', 'Sara', null), languages: ['English'], applications: [{ id: 'app-1', stage: 'Interview' }], documents: [{ id: 'cv-1', extractionText: 'Built a desktop app in C Sharp.', createdAt }] },
    ]);
    const result = await svc.compare(owner, 'vac', ['c1', 'c2']);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.cells).toMatchObject([
      { candidateId: 'c1', status: 'evidence', evidence: [{ sourceType: 'CV_TEXT', sourceRef: 'cv-1' }] },
      { candidateId: 'c2', status: 'no-evidence', evidence: [] },
    ]);
    expect(result.candidates[0]).toMatchObject({ id: 'c1', languages: ['English'], application: { id: 'app-1', stage: 'Interview' } });
    expect(prisma.candidate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: 'org', anonymizedAt: null }),
    }));
  });

  it('carries nationality on suggestions without changing the ordering', async () => {
    const { svc } = serviceFor();
    const res = await svc.suggestions(owner, 'vac');
    expect(res.suggestions).toHaveLength(2);
    expect(res.suggestions[0]?.candidate).toMatchObject({ id: 'c1', nationality: 'Egyptian' });
    expect(res.suggestions[1]?.candidate).toMatchObject({ id: 'c2', nationality: null });
  });

  it('returns vacancy requirements, screening outcomes, and latest submitted interview evaluations without pay or score keys', async () => {
    const { prisma, svc } = serviceFor();
    prisma.vacancy.findFirst.mockResolvedValue({
      id: 'vac',
      status: 'Open',
      primaryRecruiterId: 'owner',
      requiredSkills: ['SQL'],
      minExperienceYears: 5,
      nationalityPreference: [],
      jdCriteria: {
        minExperienceYears: 5,
        mustHaveSkills: [{ id: 's1', name: 'SQL' }],
        niceToHaveSkills: [{ id: 's2', name: 'Power BI' }],
        requiredCertifications: ['AWS'],
        educationLevels: ['Bachelors'],
        languages: [{ language: 'English', minProficiency: 'Fluent' }],
      },
      assignments: [],
    });
    prisma.screeningLog.findMany.mockResolvedValue([
      {
        outcome: 'Passed',
        method: 'Phone',
        notes: 'Strong analytical communication',
        noticePeriodDays: 15,
        screenedAt: new Date('2026-04-01T10:00:00Z'),
        application: { candidateId: 'c1' },
        screener: { id: 'u1', displayName: 'Mariam Farag' },
      },
    ]);
    (prisma as Record<string, unknown>).interviewScorecard = {
      findMany: vi.fn().mockResolvedValue([
        // Older revision for same (interviewId, interviewerId) — must be ignored
        {
          id: 'sc-old',
          interviewId: 'iv-1',
          interviewerId: 'u-int-1',
          revision: 1,
          submittedAt: new Date('2026-04-02T09:00:00Z'),
          overallRating: 2,
          recommendation: 'No Hire',
          hrRecommendation: 'Hold',
          technicalRecommendation: 'Hold',
          finalDecision: 'On hold',
          strengths: 'Old draft text',
          concerns: 'Old concern',
          notes: null,
          interview: { application: { candidateId: 'c1' } },
        },
        // Latest revision for same (interviewId, interviewerId) — must be used
        {
          id: 'sc-new',
          interviewId: 'iv-1',
          interviewerId: 'u-int-1',
          revision: 2,
          submittedAt: new Date('2026-04-03T09:00:00Z'),
          overallRating: 5,
          recommendation: 'Strong Hire',
          hrRecommendation: 'Recommend',
          technicalRecommendation: 'Recommend',
          finalDecision: 'Select',
          strengths: 'Deep SQL design',
          concerns: null,
          notes: null,
          interview: { application: { candidateId: 'c1' } },
        },
        // Second interviewer
        {
          id: 'sc-2',
          interviewId: 'iv-1',
          interviewerId: 'u-int-2',
          revision: 1,
          submittedAt: new Date('2026-04-03T11:00:00Z'),
          overallRating: 4,
          recommendation: 'Hire',
          hrRecommendation: null,
          technicalRecommendation: 'Recommend',
          finalDecision: 'Select',
          strengths: 'Clear architecture',
          concerns: 'Needs BI onboarding',
          notes: null,
          interview: { application: { candidateId: 'c1' } },
        },
      ]),
    };

    const res = await svc.compare(owner, 'vac', ['c1', 'c2']);
    expect(res.vacancyRequirements).toEqual({
      minExperienceYears: 5,
      requiredCertifications: ['AWS'],
      requiredEducation: ['Bachelors'],
      requiredLanguages: [{ language: 'English', minProficiency: 'Fluent' }],
      preferredSkills: ['Power BI'],
    });
    expect(res.candidates[0]?.screening).toEqual({
      outcome: 'Passed',
      method: 'Phone',
      note: 'Strong analytical communication',
      noticePeriodDays: 15,
      screenedAt: '2026-04-01T10:00:00.000Z',
      by: { id: 'u1', name: 'Mariam Farag' },
    });
    expect(res.candidates[0]?.interviews).toEqual({
      evaluationCount: 2,
      averageRating: 4.5,
      maxRating: 5,
      recommendations: ['Strong Hire', 'Hire'],
      hrRecommendations: ['Recommend'],
      technicalRecommendations: ['Recommend'],
      finalDecisions: ['Select'],
      strengths: ['Deep SQL design', 'Clear architecture'],
      concerns: ['Needs BI onboarding'],
    });
    expect(res.candidates[1]?.screening).toBeNull();
    expect(res.candidates[1]?.interviews).toBeNull();
    expect(JSON.stringify(res)).not.toMatch(/score|percent|salary|compensation/i);
  });
});
