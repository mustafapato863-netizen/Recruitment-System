/**
 * ATS Matching Engine & JD Extraction Contracts
 * Shared browser-safe contracts between web frontend and api backend.
 */

export interface JdKnockoutRule {
  id: string;
  field: 'experienceYears' | 'degree' | 'certification' | 'language' | 'workMode';
  operator: 'GTE' | 'EQUALS' | 'IN' | 'CONTAINS';
  value: string | number | string[];
  failureMessage?: string;
}

export interface ReviewedJobRequirements {
  requiredSkills: string[];
  requiredCertifications: string[];
  minExperienceYears: number | null;
  languages: string[];
}

export interface JdCriteriaDefinition {
  version: number;
  isLocked: boolean;
  lockedAt?: string | null;
  lockedById?: string | null;
  lockedByName?: string | null;
  minExperienceYears?: number | null;
  educationLevels?: string[]; // e.g. ["BACHELORS", "MASTERS", "DIPLOMA"]
  languages?: Array<{ language: string; minProficiency?: string }>;
  workMode?: 'On-site' | 'Hybrid' | 'Remote';
  mustHaveSkills: Array<{ id: string; name: string; masterSkillId?: string | null }>;
  niceToHaveSkills: Array<{ id: string; name: string; masterSkillId?: string | null }>;
  requiredCertifications?: string[];
  reviewedOnRequisition?: boolean;
  parserSource?: 'nvidia' | 'local';
  knockoutRules: JdKnockoutRule[];
  weights: {
    skills: number; // default 50
    experience: number; // default 30
    education: number; // default 10
    languages: number; // default 10
  };
}

export interface ParsedJdPreview {
  title: string;
  department: string;
  location: string;
  minExperienceYears: number | null;
  requiredSkills: string[];
  niceToHaveSkills?: string[];
  requiredCertifications: string[];
  qualifications: string;
  responsibilities: string;
  jobSummary: string;
  languages: string[];
  workMode?: 'On-site' | 'Hybrid' | 'Remote';
  educationLevels?: string[];
  rawText: string;
  parserSource?: 'nvidia' | 'local';
}

export interface VacancyDocumentItem {
  id: string;
  vacancyId?: string | null;
  vacancyRequestId?: string | null;
  documentType: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  parserStatus: string;
  extractionText?: string | null;
  uploadedByName?: string | null;
  createdAt: string;
}

export interface AtsSkillMatchItem {
  skillName: string;
  isMustHave: boolean;
  matched: boolean;
  profileOnly?: boolean;
  evidenceSnippet?: string | null;
  sourceType?: string | null;
}

export interface AtsMatchBreakdown {
  overallScore: number; // 0-100
  knockoutsPassed: boolean;
  knockoutFailures: string[];
  /** Requirements without verified data need human review, not automatic approval or rejection. */
  manualReviewRequired?: string[];
  mustHaveSkillsPassed: boolean;
  mustHaveMatchedCount: number;
  mustHaveTotalCount: number;
  niceToHaveMatchedCount: number;
  niceToHaveTotalCount: number;
  semanticSkillMatchPct: number;
  skillBreakdown: AtsSkillMatchItem[];
  missingKeywords: string[];
  experienceMatch: {
    actualYears: number | null;
    requiredYears: number;
    passed: boolean | null;
  };
  educationMatch: {
    actual: string[];
    required: string[];
    passed: boolean | null;
  };
  languagesMatch: {
    actual: string[];
    required: string[];
    passed: boolean | null;
  };
  /**
   * Meeting notes 2026-11-25 (item 2): nationality preference is a soft, visible
   * signal only — it never changes the score and never excludes a candidate.
   */
  nationalityPreference?: {
    preferred: string[];
    candidateNationality: string | null;
    /** null when the job has no preference or the candidate has none recorded. */
    matchesPreference: boolean | null;
  };
  calculatedAt: string;
}

export interface AtsEvaluationResult {
  applicationId: string;
  candidateId: string;
  vacancyId: string;
  atsScore: number;
  atsKnockoutPass: boolean;
  breakdown: AtsMatchBreakdown;
}

export interface CandidateJobKeywordEvidence {
  keyword: string;
  source: 'verified-skill' | 'cv-text';
  snippet?: string | null;
}

export interface CandidateJobRecommendation {
  vacancyId: string;
  vacancyCode: string;
  title: string;
  department: string | null;
  branchName: string | null;
  atsScore: number;
  mustHaveMatched: boolean;
  matchedSkillsCount: number;
  totalRequiredSkillsCount: number;
  alreadyApplied: boolean;
  existingApplicationId?: string | null;
  requiredExperienceYears?: number | null;
  matchedKeywords?: string[];
  missingKeywords?: string[];
  keywordEvidence?: CandidateJobKeywordEvidence[];
  fitReasons?: string[];
}

export interface InterviewScorecardCriterionRating {
  criterionKey: string;
  criterionName: string;
  category?: 'SKILL' | 'COMPETENCY' | 'REQUIREMENT' | 'HR' | 'TECHNICAL';
  rating: number | null; // 1-5, or null when notObserved
  notObserved?: boolean;
  comment?: string | null;
}
