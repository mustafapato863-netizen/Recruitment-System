import type { ConfigService } from '@nestjs/config';
import type { AuthUser } from '@recruitflow/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatchingService } from '../matching.service';

describe('NVIDIA AI wise duplicate check & JD skills gap analysis', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const actor: AuthUser = {
    userId: 'u-1',
    organizationId: 'org-1',
    tokenVersion: 0,
    roleCodes: ['RECRUITER'],
  };

  it('detects fuzzy identity duplicate via NVIDIA NIM when email domain and phone changed', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('RESUME_PARSER_PROVIDER', '');
    vi.stubEnv('MATCHING_AI_PROVIDER', '');

    const suspect = {
      id: 'cand-existing-1',
      candidateCode: 'CND-2026-042',
      firstName: 'Mohamed',
      lastName: 'Hassan',
      status: 'Active',
      emailNormalized: 'm.hassan@oldmail.test',
      phoneNormalized: '+966501119999',
      currentTitle: 'Senior .NET Developer',
      currentCompany: 'Saudi German Health',
      location: 'Riyadh',
      experienceYears: 5,
      skills: ['C#', 'ASP.NET Core', 'SQL Server', 'HL7 v2'],
    };

    const prisma = {
      candidate: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([]) // exact contact lookup misses
          .mockResolvedValueOnce([suspect]), // suspect discovery matches name/company tokens
      },
      application: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Likely the same applicant based on name transliteration and identical company/tech stack.',
                  recommendedAction: 'link_existing',
                  assessments: [
                    {
                      candidateCode: 'CND-2026-042',
                      verdict: 'likely_duplicate',
                      confidence: 'high',
                      signals: ['Transliterated name (Mohammed/Mohamed Hassan)', 'Same employer (Saudi German Health)', '4 matching clinical dev skills'],
                      reason: 'Same career history at Saudi German Health and identical core .NET/HL7 skills despite updated contact details.',
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const config = {
      get: (key: string) => ({
        NVIDIA_API_KEY: 'nvapi-synthetic-matching-key',
        NVIDIA_BASE_URL: 'https://nim.test.local/v1',
      }[key]),
    } as unknown as ConfigService;

    const svc = new MatchingService(prisma as never, {} as never, config);
    const result = await svc.duplicateCheck('org-1', {
      email: 'mohammed.hassan@newmail.test',
      phone: '+966559998888',
      firstName: 'Mohammed',
      lastName: 'Hassan',
      currentTitle: 'Senior .NET Developer',
      currentCompany: 'Saudi German Health',
      skills: ['C#', 'ASP.NET Core', 'SQL Server', 'HL7 v2'],
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0]!;
    const sentBody = String((init as RequestInit).body);
    // Ensure raw DB email/phone of the existing candidate never leak into the prompt or response
    expect(sentBody).not.toContain('m.hassan@oldmail.test');
    expect(sentBody).not.toContain('+966501119999');

    expect(result.isDuplicate).toBe(true);
    expect(result.identityConflict).toBe(false);
    expect(result.aiInsight).toEqual({
      engine: 'nvidia',
      summary: 'Likely the same applicant based on name transliteration and identical company/tech stack.',
      recommendedAction: 'link_existing',
    });
    expect(result.matches[0]).toMatchObject({
      candidateId: 'cand-existing-1',
      candidateCode: 'CND-2026-042',
      matchKind: 'ai_suspect',
      matchedBy: [],
      aiAnalysis: {
        engine: 'nvidia',
        verdict: 'likely_duplicate',
        confidence: 'high',
      },
    });
  });

  it('analyzes identity conflict across two bank profiles with NVIDIA guidance and graceful local fallback', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    const emailRow = {
      id: 'cand-a',
      candidateCode: 'CND-001',
      firstName: 'Sara',
      lastName: 'Ali',
      status: 'Active',
      emailNormalized: 'sara@example.com',
      phoneNormalized: '+966500000001',
      currentTitle: 'ICU Nurse',
      currentCompany: 'Hospital A',
      location: 'Jeddah',
      experienceYears: 6,
      skills: ['ICU', 'ACLS'],
    };
    const phoneRow = {
      id: 'cand-b',
      candidateCode: 'CND-002',
      firstName: 'Khaled',
      lastName: 'Noor',
      status: 'Active',
      emailNormalized: 'khaled@other.com',
      phoneNormalized: '+966509998888',
      currentTitle: 'Accountant',
      currentCompany: 'Corp B',
      location: 'Dammam',
      experienceYears: 8,
      skills: ['IFRS', 'Excel'],
    };

    const prisma = {
      candidate: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([emailRow, phoneRow])
          .mockResolvedValueOnce([]),
      },
      application: { findMany: vi.fn().mockResolvedValue([]) },
    };

    // Simulate NVIDIA outage to verify local fallback keeps identityConflict safe
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('unavailable', { status: 503 }));
    const config = { get: (k: string) => (k === 'NVIDIA_API_KEY' ? 'nvapi-synthetic' : undefined) } as unknown as ConfigService;

    const svc = new MatchingService(prisma as never, {} as never, config);
    const result = await svc.duplicateCheck('org-1', {
      email: 'sara@example.com',
      phone: '+966509998888',
      firstName: 'Sara',
      lastName: 'Ali',
      currentTitle: 'ICU Nurse',
      skills: ['ICU', 'ACLS'],
    });

    expect(result.identityConflict).toBe(true);
    expect(result.aiInsight?.engine).toBe('local');
    expect(result.aiInsight?.recommendedAction).toBe('review_manually');
    expect(result.matches.find((m) => m.candidateId === 'cand-a')?.aiAnalysis?.confidence).toBe('high');
  });

  it('produces NVIDIA AI transferable skills, critical JD gaps with probes, and language gaps in evaluateFitDraft', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');

    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-eng',
          organizationId: 'org-1',
          primaryRecruiterId: 'u-1',
          department: 'Health Informatics',
          requiredSkills: ['C#', 'React', 'FHIR R4'],
          minExperienceYears: 4,
          jobSummary: 'Build clinical integration services and modern frontend portals.',
          responsibilities: 'Maintain APIs and hospital HL7/FHIR pipelines.',
          qualifications: 'BSc Computer Science',
          jdCriteria: {
            version: 1,
            isLocked: true,
            minExperienceYears: 4,
            mustHaveSkills: [
              { name: 'C#', weight: 1 },
              { name: 'React', weight: 1 },
              { name: 'FHIR R4', weight: 1 },
            ],
            niceToHaveSkills: [{ name: 'Docker', weight: 0.5 }],
            requiredCertifications: [],
            languages: [
              { language: 'Arabic', minProficiency: 'Fluent' },
              { language: 'English', minProficiency: 'Fluent' },
            ],
          },
          position: { title: 'Health Informatics Developer' },
          assignments: [],
        }),
      },
      masterDataValue: { findMany: vi.fn().mockResolvedValue([]) },
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  overallVerdict: 'trainable_gap',
                  summary: 'Strong clinical .NET and FHIR backend fit; frontend uses Angular rather than React.',
                  directMatches: ['C#', 'FHIR R4'],
                  transferableMatches: [
                    {
                      jdSkill: 'React',
                      candidateSkill: 'Angular + TypeScript',
                      rationale: 'Strong SPA architecture in Angular & TypeScript transfers quickly to React.',
                    },
                  ],
                  criticalGaps: [
                    {
                      skill: 'React',
                      severity: 'moderate',
                      reason: 'No commercial React project history listed; has Angular instead.',
                      interviewProbe: 'Walk through how you manage state and component lifecycle in SPAs.',
                    },
                    {
                      skill: 'Docker',
                      severity: 'minor',
                      reason: 'Containerization not mentioned in CV; VMware listed instead.',
                      interviewProbe: 'Have you packaged .NET services into containers for deployment?',
                    },
                  ],
                  languageGaps: [
                    { language: 'Arabic', status: 'met', note: 'Arabic rated 5/5 (Native), meets Fluent.' },
                    { language: 'English', status: 'below_level', note: 'English rated 3/5 (Intermediate); JD asks Fluent.' },
                  ],
                  recommendedNextStep: 'Shortlist for technical screen focusing on React ramp-up and Docker.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const config = {
      get: (key: string) => ({ NVIDIA_API_KEY: 'nvapi-synthetic-gap-key' }[key]),
    } as unknown as ConfigService;

    const svc = new MatchingService(prisma as never, { hasPermission: vi.fn().mockResolvedValue(false) } as never, config);
    const result = await svc.evaluateFitDraft(actor, 'vac-eng', {
      title: 'Hospital Software Developer',
      skills: ['C#', 'FHIR R4', 'Angular', 'TypeScript'],
      languages: ['Arabic (5/5 · Native)', 'English (3/5 · Intermediate)'],
      experienceYears: 5,
      rawText: 'Hospital software developer building C# APIs, FHIR R4 feeds, and Angular TypeScript UI.',
    });

    expect(result.aiGapAnalysis).toEqual({
      engine: 'nvidia',
      overallVerdict: 'trainable_gap',
      summary: 'Strong clinical .NET and FHIR backend fit; frontend uses Angular rather than React.',
      directMatches: ['C#', 'FHIR R4'],
      transferableMatches: [
        {
          jdSkill: 'React',
          candidateSkill: 'Angular + TypeScript',
          rationale: 'Strong SPA architecture in Angular & TypeScript transfers quickly to React.',
        },
      ],
      criticalGaps: [
        {
          skill: 'React',
          severity: 'moderate',
          reason: 'No commercial React project history listed; has Angular instead.',
          interviewProbe: 'Walk through how you manage state and component lifecycle in SPAs.',
        },
        {
          skill: 'Docker',
          severity: 'minor',
          reason: 'Containerization not mentioned in CV; VMware listed instead.',
          interviewProbe: 'Have you packaged .NET services into containers for deployment?',
        },
      ],
      languageGaps: [
        { language: 'Arabic', status: 'met', note: 'Arabic rated 5/5 (Native), meets Fluent.' },
        { language: 'English', status: 'below_level', note: 'English rated 3/5 (Intermediate); JD asks Fluent.' },
      ],
      recommendedNextStep: 'Shortlist for technical screen focusing on React ramp-up and Docker.',
    });
  });

  it('evaluates JD skill gaps and language proficiency rating gaps locally when NVIDIA is unavailable', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');

    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-icu',
          organizationId: 'org-1',
          primaryRecruiterId: 'u-1',
          requiredSkills: ['ICU', 'ACLS'],
          minExperienceYears: 3,
          jdCriteria: {
            version: 1,
            isLocked: true,
            mustHaveSkills: [{ name: 'ICU', weight: 1 }, { name: 'ACLS', weight: 1 }],
            languages: [{ language: 'English', minProficiency: 'Fluent' }],
          },
          position: { title: 'ICU Nurse' },
          assignments: [],
        }),
      },
      masterDataValue: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const svc = new MatchingService(prisma as never, { hasPermission: vi.fn().mockResolvedValue(false) } as never);
    const result = await svc.evaluateFitDraft(actor, 'vac-icu', {
      skills: ['ICU'],
      languages: ['English (2/5 · Elementary)'],
      experienceYears: 4,
      rawText: 'ICU nursing practice for 4 years',
    });

    expect(result.aiGapAnalysis?.engine).toBe('local');
    expect(result.aiGapAnalysis?.directMatches).toContain('ICU');
    expect(result.aiGapAnalysis?.criticalGaps[0]?.skill).toBe('ACLS');
    expect(result.aiGapAnalysis?.languageGaps[0]?.status).toBe('below_level');
  });

  it('matches descriptive JD phrases and CV document snippets in suggestions() and compare() instead of returning 0%', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');

    const omar = {
      id: 'cand-omar',
      candidateCode: 'CND-2026-011',
      firstName: 'Omar',
      lastName: 'Hassan',
      currentTitle: 'IT Application Developer',
      currentCompany: 'Crescent Valley Medical Network',
      location: 'Cairo, Egypt',
      nationality: null,
      experienceYears: 5,
      certifications: [],
      languages: ['English', 'Arabic'],
      availability: null,
      metadata: null,
      updatedAt: new Date('2026-12-03T10:00:00Z'),
      skills: ['C#', 'ASP.NET Core', '.NET', 'SQL Server', 'REST API', 'HL7 v2', 'FHIR R4', 'HTML', 'CSS', 'JavaScript', 'Angular', 'SDLC', 'Agile', 'OWASP', 'RBAC'],
      skillLinks: [],
      documents: [
        {
          id: 'doc-omar',
          createdAt: new Date('2026-12-03T09:00:00Z'),
          extractionText: 'TECHNICAL SKILLS: C#, ASP.NET Core, .NET, HTML, CSS, JavaScript, Angular, SQL Server, Stored Procedures, REST API, HL7 v2, FHIR R4, SDLC, Agile, OWASP, RBAC.',
        },
      ],
      applications: [],
    };
    const youssef = {
      ...omar,
      id: 'cand-youssef',
      candidateCode: 'CND-2026-012',
      firstName: 'Youssef',
      lastName: 'Adel',
      currentTitle: 'Junior Web Developer',
      experienceYears: 1,
      skills: ['HTML', 'CSS', 'JavaScript'],
      documents: [{ id: 'doc-youssef', createdAt: new Date('2026-12-03T09:00:00Z'), extractionText: 'HTML, CSS, JavaScript' }],
    };

    const jdSkills = [
      'Strong programming skills in the Group’s standard technology stack',
      'database design and management',
      'understanding of SDLC and Agile methodologies',
      'API development and system integration',
      'awareness of healthcare interoperability standards (HL7/FHIR)',
      'secure coding awareness',
      'web development fundamentals (HTML',
      'CSS',
      'JavaScript and a modern framework)',
    ];

    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-web',
          status: 'Open',
          primaryRecruiterId: 'u-1',
          requiredSkills: jdSkills,
          minExperienceYears: 3,
          jdCriteria: null,
          nationalityPreference: [],
          assignments: [],
        }),
      },
      masterDataValue: { findMany: vi.fn().mockResolvedValue([]) },
      candidate: {
        findMany: vi.fn().mockResolvedValue([omar, youssef]),
      },
      screeningLog: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const svc = new MatchingService(prisma as never, { hasPermission: vi.fn().mockResolvedValue(false) } as never);
    const sug = await svc.suggestions(actor, 'vac-web');
    expect(sug.suggestions[0]?.candidate.id).toBe('cand-omar');
    const evidencedInSuggestions = sug.suggestions[0]!.matchedSkills.filter((m) => m.hasEvidence);
    expect(evidencedInSuggestions.length).toBeGreaterThanOrEqual(8);

    const cmp = await svc.compare(actor, 'vac-web', ['cand-omar', 'cand-youssef']);
    const omarEvidenced = cmp.roleFits?.['cand-omar']?.evidencedRequiredSkills ?? 0;
    const youssefEvidenced = cmp.roleFits?.['cand-youssef']?.evidencedRequiredSkills ?? 0;
    expect(omarEvidenced).toBeGreaterThanOrEqual(8);
    expect(youssefEvidenced).toBeGreaterThanOrEqual(3);
    expect(omarEvidenced).toBeGreaterThan(youssefEvidenced);
  });
});
