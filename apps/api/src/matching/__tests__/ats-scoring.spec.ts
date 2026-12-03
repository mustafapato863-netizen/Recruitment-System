import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JdCriteriaDefinition } from '@recruitflow/contracts';
import { AtsScoringService } from '../ats-scoring.service';

describe('AtsScoringService', () => {
  let service: AtsScoringService;
  type Spy = ReturnType<typeof vi.fn>;
  let mockPrisma: {
    application: { findFirst: Spy; update: Spy };
    candidate: { findFirst: Spy };
    vacancy: { findMany: Spy };
  };
  let mockPermissions: { canViewSalary: Spy };

  beforeEach(() => {
    mockPrisma = {
      application: {
        findFirst: vi.fn(),
        update: vi.fn(),
      },
      candidate: {
        findFirst: vi.fn(),
      },
      vacancy: {
        findMany: vi.fn(),
      },
    };

    mockPermissions = {
      canViewSalary: vi.fn().mockResolvedValue(false),
    };

    service = new AtsScoringService(mockPrisma as never, mockPermissions as never);
  });

  describe('Anti-Bias & Pay Safety Sanitization', () => {
    it('strips protected personal attributes and salary/compensation from candidate inputs', () => {
      const sensitiveCandidate = {
        id: 'cand-123',
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        phone: '+966500000000',
        currentCompany: 'Confidential Hospital',
        salary: { expected: 25000, currency: 'SAR' },
        compensation: { bonus: 5000 },
        experienceYears: 6,
        skills: ['Patient Care', 'ICU', 'Triage'],
      };

      const sanitized = service.sanitizeForAtsScoring(sensitiveCandidate);

      const safe = sanitized as Record<string, unknown>;
      expect(safe.firstName).toBeUndefined();
      expect(safe.lastName).toBeUndefined();
      expect(safe.email).toBeUndefined();
      expect(safe.phone).toBeUndefined();
      expect(safe.salary).toBeUndefined();
      expect(safe.compensation).toBeUndefined();

      // Preserves legitimate qualifications
      expect(sanitized.id).toBe('cand-123');
      expect(sanitized.experienceYears).toBe(6);
      expect(sanitized.skills).toEqual(['Patient Care', 'ICU', 'Triage']);
    });
  });

  describe('evaluateApplicationAts', () => {
    it('throws NotFoundException when application does not exist', async () => {
      mockPrisma.application.findFirst.mockResolvedValue(null);

      await expect(
        service.evaluateApplicationAts('org-1', 'app-404'),
      ).rejects.toThrow(NotFoundException);
    });

    it('computes 0-100 score, must-have pass, missing keywords, and evidence snippets', async () => {
      const mockCriteria: JdCriteriaDefinition = {
        version: 1,
        isLocked: true,
        minExperienceYears: 4,
        educationLevels: ['BACHELORS'],
        languages: [{ language: 'English' }],
        workMode: 'On-site',
        mustHaveSkills: [
          { id: 'm1', name: 'TypeScript' },
          { id: 'm2', name: 'PostgreSQL' },
        ],
        niceToHaveSkills: [
          { id: 'n1', name: 'Docker' },
          { id: 'n2', name: 'Kubernetes' },
        ],
        knockoutRules: [
          { id: 'ko-1', field: 'experienceYears', operator: 'GTE', value: 4 },
        ],
        weights: { skills: 50, experience: 30, education: 10, languages: 10 },
      };

      const mockApp = {
        id: 'app-1',
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        candidate: {
          id: 'cand-1',
          experienceYears: 5,
          skills: ['TypeScript'], // has TypeScript, lacks PostgreSQL & Kubernetes
          skillLinks: [
            {
              skill: { id: 's1', name: 'TypeScript' },
              evidence: [
                { id: 'ev1', snippet: 'Lead developer building web APIs in TypeScript.', sourceType: 'CV_TEXT' },
              ],
            },
          ],
          documents: [
            {
              id: 'doc-1',
              fileName: 'resume.pdf',
              extractionText: '5 years of full stack development. Built microservices with Docker containers.',
            },
          ],
        },
        vacancy: {
          id: 'vac-1',
          vacancyCode: 'JOB-2026-001',
          requiredSkills: ['TypeScript', 'PostgreSQL'],
          minExperienceYears: 4,
          jdCriteria: mockCriteria,
        },
      };

      mockPrisma.application.findFirst.mockResolvedValue(mockApp);
      mockPrisma.application.update.mockResolvedValue(mockApp);

      const result = await service.evaluateApplicationAts('org-1', 'app-1');

      expect(result.applicationId).toBe('app-1');
      expect(result.atsKnockoutPass).toBe(true);
      expect(result.atsScore).toBeGreaterThan(0);
      expect(result.atsScore).toBeLessThanOrEqual(100);

      // Must have check: candidate has TypeScript, but lacks PostgreSQL
      expect(result.breakdown.mustHaveSkillsPassed).toBe(false);
      expect(result.breakdown.mustHaveMatchedCount).toBe(1);
      expect(result.breakdown.mustHaveTotalCount).toBe(2);
      expect(result.breakdown.missingKeywords).toContain('PostgreSQL');

      // Nice to have check: candidate has Docker in CV text snippet, lacks Kubernetes
      expect(result.breakdown.niceToHaveMatchedCount).toBe(1);
      expect(result.breakdown.niceToHaveTotalCount).toBe(2);
      expect(result.breakdown.missingKeywords).toContain('Kubernetes');

      // Evidence snippets attached
      const tsSkill = result.breakdown.skillBreakdown.find((s) => s.skillName === 'TypeScript');
      expect(tsSkill?.matched).toBe(true);
      expect(tsSkill?.evidenceSnippet).toContain('TypeScript');

      const dockerSkill = result.breakdown.skillBreakdown.find((s) => s.skillName === 'Docker');
      expect(dockerSkill?.matched).toBe(true);
      expect(dockerSkill?.evidenceSnippet).toContain('Docker');

      // Verified persistence call to Prisma
      expect(mockPrisma.application.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'app-1' },
          data: expect.objectContaining({
            atsScore: result.atsScore,
            atsKnockoutPass: true,
            atsVersion: 'v2-ats-1.2',
          }),
        }),
      );
    });

    it('enforces knockouts without auto-rejection: caps score at 49 and flags failure', async () => {
      const mockCriteria: JdCriteriaDefinition = {
        version: 1,
        isLocked: true,
        minExperienceYears: 7,
        educationLevels: [],
        languages: [],
        mustHaveSkills: [{ id: 'm1', name: 'Clinical Documentation' }],
        niceToHaveSkills: [],
        knockoutRules: [
          {
            id: 'ko-exp',
            field: 'experienceYears',
            operator: 'GTE',
            value: 7,
            failureMessage: 'Requires minimum 7 years clinical experience.',
          },
        ],
        weights: { skills: 50, experience: 30, education: 10, languages: 10 },
      };

      const mockApp = {
        id: 'app-2',
        candidateId: 'cand-2',
        vacancyId: 'vac-2',
        candidate: {
          id: 'cand-2',
          experienceYears: 2, // Less than 7 years required
          skills: ['Clinical Documentation'],
          skillLinks: [],
          documents: [{ id: 'd1', extractionText: '2 years as nurse doing Clinical Documentation' }],
        },
        vacancy: {
          id: 'vac-2',
          vacancyCode: 'JOB-2026-002',
          requiredSkills: ['Clinical Documentation'],
          minExperienceYears: 7,
          jdCriteria: mockCriteria,
        },
      };

      mockPrisma.application.findFirst.mockResolvedValue(mockApp);
      mockPrisma.application.update.mockResolvedValue(mockApp);

      const result = await service.evaluateApplicationAts('org-1', 'app-2');

      // Knockout failed
      expect(result.atsKnockoutPass).toBe(false);
      expect(result.breakdown.knockoutsPassed).toBe(false);
      expect(result.breakdown.knockoutFailures).toContain('Requires minimum 7 years clinical experience.');

      // Score is capped at 49.0 so recruiter sees the blocker clearly, but application is NOT deleted or auto-rejected
      expect(result.atsScore).toBeLessThanOrEqual(49.0);
    });
  });

    it('does not award unverified qualification points or count a self-reported skill as evidence', async () => {
      const criteria: JdCriteriaDefinition = {
        version: 1, isLocked: true, minExperienceYears: 5,
        educationLevels: ['BACHELORS'], languages: [{ language: 'English' }],
        mustHaveSkills: [{ id: 's1', name: 'ICU' }], niceToHaveSkills: [],
        knockoutRules: [{ id: 'd1', field: 'degree', operator: 'IN', value: ['BACHELORS'] }],
        weights: { skills: 50, experience: 30, education: 10, languages: 10 },
      };
      mockPrisma.application.findFirst.mockResolvedValue({
        id: 'app-review',
        candidate: {
          id: 'candidate-review', experienceYears: null, skills: ['ICU'],
          skillLinks: [{ skill: { id: 'icu-id', name: 'ICU' }, evidence: [] }],
          documents: [{ extractionText: 'Clinical work history available upon request.' }],
        },
        vacancy: {
          id: 'vac-review', vacancyCode: 'VAC-REV', requiredSkills: ['ICU'],
          minExperienceYears: 5, jdCriteria: criteria,
        },
      });
      mockPrisma.application.update.mockResolvedValue({});
      const result = await service.evaluateApplicationAts('org-1', 'app-review');

      expect(result.atsScore).toBe(0);
      expect(result.breakdown.mustHaveMatchedCount).toBe(0);
      expect(result.breakdown.manualReviewRequired).toEqual(expect.arrayContaining([
        expect.stringContaining('Education'),
        expect.stringContaining('Language'),
        expect.stringContaining('experience'),
      ]));
      expect(result.breakdown.experienceMatch.actualYears).toBeNull();
      expect(result.breakdown.educationMatch.passed).toBeNull();
      expect(result.breakdown.languagesMatch.passed).toBeNull();
      expect(result.atsKnockoutPass).toBe(true); // Unverified is not automatic rejection.
      expect(mockPrisma.application.update).toHaveBeenCalledTimes(1);
    });

  describe('getJobRecommendationsForCandidate', () => {
    it('preserves recruiter-verified screening evidence when the CV lacks the skill', async () => {
      mockPrisma.candidate.findFirst.mockResolvedValue({
        id: 'cand-evidence', experienceYears: 2, skills: ['ICU'],
        applications: [],
        skillLinks: [{ skill: { name: 'ICU' }, evidence: [{ sourceType: 'SCREENING_NOTE' }] }],
        documents: [{ extractionText: 'Registered nurse with clinical experience.' }],
      });
      mockPrisma.vacancy.findMany.mockResolvedValue([{
        id: 'vac-icu', vacancyCode: 'VAC-ICU', department: 'Nursing',
        position: { title: 'ICU Nurse' }, branch: { name: 'Giza' },
        minExperienceYears: 2, requiredSkills: ['ICU'], jdCriteria: null, createdAt: new Date(),
      }]);
      const suggestions = await service.getJobRecommendationsForCandidate('org-1', 'cand-evidence');
      expect(suggestions[0].matchedSkillsCount).toBe(1);
      expect(suggestions[0].atsScore).toBe(100);
    });

    it('ranks open jobs with highest score first and unapplied above applied', async () => {
      const mockCandidate = {
        id: 'cand-1',
        experienceYears: 5,
        skills: ['React', 'TypeScript', 'Node.js'],
        skillLinks: [],
        applications: [
          { id: 'app-applied', vacancyId: 'vac-applied', stage: 'Application' },
        ],
        documents: [{ extractionText: 'Expert in React, TypeScript and Node.js with 5 years experience.' }],
      };

      const mockVacancies = [
        {
          id: 'vac-applied',
          vacancyCode: 'VAC-001',
          department: 'Engineering',
          position: { title: 'Senior Frontend Engineer' },
          branch: { name: 'Riyadh' },
          minExperienceYears: 4,
          requiredSkills: ['React', 'TypeScript'],
          jdCriteria: null,
          createdAt: new Date(),
        },
        {
          id: 'vac-unapplied-high',
          vacancyCode: 'VAC-002',
          department: 'Engineering',
          position: { title: 'Lead Fullstack Developer' },
          branch: { name: 'Jeddah' },
          minExperienceYears: 5,
          requiredSkills: ['React', 'TypeScript', 'Node.js'],
          jdCriteria: null,
          createdAt: new Date(),
        },
        {
          id: 'vac-unapplied-low',
          vacancyCode: 'VAC-003',
          department: 'Data',
          position: { title: 'Data Scientist' },
          branch: { name: 'Dammam' },
          minExperienceYears: 8,
          requiredSkills: ['Python', 'Machine Learning', 'TensorFlow'],
          jdCriteria: null,
          createdAt: new Date(),
        },
      ];

      mockPrisma.candidate.findFirst.mockResolvedValue(mockCandidate);
      mockPrisma.vacancy.findMany.mockResolvedValue(mockVacancies);

      const recs = await service.getJobRecommendationsForCandidate('org-1', 'cand-1');

      expect(recs.length).toBe(3);

      // Top recommendation should be the unapplied high-match job
      expect(recs[0].vacancyId).toBe('vac-unapplied-high');
      expect(recs[0].alreadyApplied).toBe(false);
      expect(recs[0].atsScore).toBeGreaterThan(80);

      // Applied job should be ranked lower even if score is high
      const appliedRec = recs.find((r) => r.vacancyId === 'vac-applied');
      expect(appliedRec?.alreadyApplied).toBe(true);
      expect(appliedRec?.existingApplicationId).toBe('app-applied');

      // Low match job has lower score
      const lowRec = recs.find((r) => r.vacancyId === 'vac-unapplied-low');
      expect(lowRec?.atsScore).toBeLessThan(recs[0].atsScore);

      // Keyword & reason explainability
      expect(recs[0].matchedKeywords).toEqual(['React', 'TypeScript', 'Node.js']);
      expect(recs[0].missingKeywords).toEqual([]);
      expect(recs[0].fitReasons?.some((r) => r.includes('Matched main keywords'))).toBe(true);
      expect(recs[0].keywordEvidence?.length).toBe(3);
      expect(lowRec?.missingKeywords).toEqual(['Python', 'Machine Learning', 'TensorFlow']);
    });

    it('does not award points for profile claims or treat C++ and .NET as evidence of C#', async () => {
      mockPrisma.candidate.findFirst.mockResolvedValue({
        id: 'candidate', skills: ['C#'], experienceYears: null, applications: [], skillLinks: [],
        documents: [{ extractionText: 'Built applications using C++ and .NET.' }],
      });
      mockPrisma.vacancy.findMany.mockResolvedValue([
        { id: 'job', vacancyCode: 'ENG-1', requiredSkills: ['C#', 'C Sharp', 'C'], minExperienceYears: null },
        { id: 'no-requirements', vacancyCode: 'ENG-2', requiredSkills: [] },
      ]);
      const result = await service.getJobRecommendationsForCandidate('org-1', 'candidate');
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ matchedSkillsCount: 0, totalRequiredSkillsCount: 2, atsScore: 0, mustHaveMatched: false });
      expect(result[0]?.missingKeywords).toEqual(['C#', 'C']);
    });

    it('matches clinical aliases in CV text immediately after upload without waiting for background evidence', async () => {
      mockPrisma.candidate.findFirst.mockResolvedValue({
        id: 'cand-fresh',
        experienceYears: 6,
        currentTitle: 'Intensive Care Nurse',
        summary: '6 years managing ventilated ICU patients.',
        skills: ['Intensive Care', 'ACLS', 'Ventilator Management'],
        certifications: ['ACLS'],
        location: 'Dubai',
        skillLinks: [], // Async deriveEvidenceInBackground has not completed yet
        applications: [],
        documents: [{ extractionText: 'Worked in the intensive care unit. Advanced cardiac life support (ACLS).' }],
      });
      mockPrisma.vacancy.findMany.mockResolvedValue([
        {
          id: 'vac-icu',
          vacancyCode: 'VAC-ICU-9',
          department: 'Critical Care',
          position: { title: 'Senior ICU Nurse' },
          branch: { name: 'SGH Dubai' },
          minExperienceYears: 4,
          requiredSkills: ['ICU', 'ACLS'],
          jdCriteria: null,
          createdAt: new Date(),
        },
        {
          id: 'vac-fin',
          vacancyCode: 'VAC-FIN-2',
          department: 'Finance',
          position: { title: 'Senior Accountant' },
          branch: { name: 'SGH Dubai' },
          minExperienceYears: 4,
          requiredSkills: ['IFRS', 'Auditing'],
          jdCriteria: null,
          createdAt: new Date(),
        },
      ]);

      const recs = await service.getJobRecommendationsForCandidate('org-1', 'cand-fresh');

      expect(recs[0].vacancyId).toBe('vac-icu');
      expect(recs[0].matchedSkillsCount).toBe(2);
      expect(recs[0].matchedKeywords).toEqual(['ICU', 'ACLS']);
      expect(recs[0].atsScore).toBe(100);
      expect(recs[1].vacancyId).toBe('vac-fin');
      expect(recs[1].matchedSkillsCount).toBe(0);
      expect(recs[1].atsScore).toBeLessThan(recs[0].atsScore);
    });

    it('matches descriptive JD skill phrases in evaluateApplicationAts and getJobRecommendationsForCandidate', async () => {
      const candidate = {
        id: 'cand-omar',
        candidateCode: 'CND-2026-011',
        experienceYears: 5,
        currentTitle: 'IT Application Developer',
        summary: '5 years building C#/.NET, SQL Server, REST API, HL7 v2, and FHIR R4 hospital systems.',
        skills: ['C#', 'ASP.NET Core', 'SQL Server', 'HTML', 'CSS', 'JavaScript', 'Angular', 'REST API', 'HL7 v2', 'FHIR R4', 'Agile', 'SDLC', 'OWASP'],
        skillLinks: [],
        applications: [{ id: 'app-omar', vacancyId: 'vac-web', stage: 'Applied' }],
        documents: [
          {
            extractionText:
              'IT Application Developer. Skills: C#, ASP.NET Core, .NET, Angular, TypeScript, HTML, CSS, JavaScript, SQL Server, Stored Procedures, Query Tuning, REST API, SOAP, HL7 v2, FHIR R4, Agile, SDLC, OWASP, RBAC.',
          },
        ],
      };
      const webSkills = [
        "Strong programming skills in the Group's standard technology stack",
        'web development fundamentals (HTML',
        'CSS',
        'JavaScript and a modern framework)',
        'database design and management',
        'understanding of SDLC and Agile methodologies',
        'API development and system integration',
        'awareness of healthcare interoperability standards (HL7/FHIR)',
        'secure-coding awareness',
      ];
      mockPrisma.application.findFirst.mockResolvedValue({
        id: 'app-omar',
        candidateId: 'cand-omar',
        vacancyId: 'vac-web',
        candidate,
        vacancy: {
          id: 'vac-web',
          vacancyCode: 'VAC-2026-002',
          requiredSkills: webSkills,
          minExperienceYears: 3,
          jdCriteria: null,
        },
      });
      mockPrisma.application.update.mockResolvedValue({});

      const ats = await service.evaluateApplicationAts('org-1', 'app-omar');
      expect(ats.breakdown.mustHaveTotalCount).toBe(webSkills.length);
      expect(ats.breakdown.mustHaveMatchedCount).toBe(webSkills.length);
      expect(ats.atsScore).toBe(100);
      expect(ats.breakdown.missingKeywords).toEqual([]);

      mockPrisma.candidate.findFirst.mockResolvedValue(candidate);
      mockPrisma.vacancy.findMany.mockResolvedValue([
        {
          id: 'vac-web',
          vacancyCode: 'VAC-2026-002',
          department: 'IT',
          position: { title: 'Web Developer' },
          branch: { name: 'Headquarters' },
          minExperienceYears: 3,
          requiredSkills: webSkills,
          jdCriteria: null,
          createdAt: new Date(),
        },
      ]);

      const recs = await service.getJobRecommendationsForCandidate('org-1', 'cand-omar');
      expect(recs[0]?.matchedSkillsCount).toBe(webSkills.length);
      expect(recs[0]?.atsScore).toBe(100);
    });

    it('uses NVIDIA semantic matching for subtle remaining requirements when configured', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  matches: [
                    {
                      candidateCode: 'CND-AI',
                      requirement: 'executive stakeholder alignment',
                      matchedTerms: ['quarterly roadmaps', 'department heads'],
                      rationale: 'CV demonstrates alignment with leadership through quarterly roadmap presentations.',
                    },
                  ],
                }),
              },
            },
          ],
        }),
      });
      vi.stubGlobal('fetch', fetchMock);
      try {
        const mockConfig = {
          get: (key: string) => (key === 'NVIDIA_API_KEY' ? 'nvapi-test-key' : undefined),
        };
        const aiService = new AtsScoringService(mockPrisma as never, mockPermissions as never, mockConfig as never);
        mockPrisma.application.findFirst.mockResolvedValue({
          id: 'app-ai',
          candidateId: 'cand-ai',
          vacancyId: 'vac-ai',
          candidate: {
            id: 'cand-ai',
            candidateCode: 'CND-AI',
            experienceYears: 4,
            currentTitle: 'Software Engineer',
            summary: 'Leads leadership syncs.',
            skills: ['C#', 'REST API'],
            skillLinks: [],
            documents: [{ extractionText: 'Presented quarterly roadmaps and architecture trade-offs to department heads.' }],
          },
          vacancy: {
            id: 'vac-ai',
            vacancyCode: 'VAC-AI-1',
            requiredSkills: ['executive stakeholder alignment'],
            minExperienceYears: 3,
            jdCriteria: null,
          },
        });
        mockPrisma.application.update.mockResolvedValue({});

        const ats = await aiService.evaluateApplicationAts('org-1', 'app-ai');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(ats.breakdown.mustHaveMatchedCount).toBe(1);
        expect(ats.atsScore).toBe(100);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});
