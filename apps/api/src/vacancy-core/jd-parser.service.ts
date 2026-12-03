import { Injectable, Logger, Optional } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { ConfigService } from '@nestjs/config';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { JdCriteriaDefinition, JdKnockoutRule, ParsedJdPreview } from '@recruitflow/contracts';
import { cleanAiExtractedSkills } from '../../../../packages/validation/src/resume-parser';
import {
  callNvidiaChatJson,
  cleanStr,
  cleanStrList,
  readNvidiaEnv,
} from '../resume/providers/nvidia-nim.client';

const COMMON_SKILL_PATTERNS = [
  // Healthcare / Clinical
  'Patient Care', 'Clinical Documentation', 'ICD-10', 'Medical Coding', 'Healthcare Quality',
  'JCI Accreditation', 'Infection Control', 'BLS', 'ACLS', 'EHR', 'Critical Thinking',
  'Triage', 'Emergency Medicine', 'Pediatrics', 'Cardiology', 'Surgery', 'Pharmacology',
  'Nursing Administration', 'ICU', 'Radiology', 'Laboratory', 'Oncology',
  // Technology / Software
  'TypeScript', 'JavaScript', 'React', 'Node.js', 'NestJS', 'PostgreSQL', 'Prisma', 'Docker',
  'Kubernetes', 'Python', 'AWS', 'Azure', 'Git', 'CI/CD', 'REST API', 'GraphQL',
  // General Management
  'Project Management', 'Agile', 'Scrum', 'Leadership', 'Stakeholder Management', 'Recruitment',
  'Budget Management', 'Compliance', 'Risk Assessment',
];

const DEGREE_PATTERNS = [
  { level: 'DOCTORATE', pattern: /\b(ph\.?d|doctorate|md|mbbs|fellowship)\b/i },
  { level: 'MASTERS', pattern: /\b(master'?s|msc|ms|mba|m\.tech)\b/i },
  { level: 'BACHELORS', pattern: /\b(bachelor'?s|bsc|ba|bs|b\.tech|b\.eng)\b/i },
  { level: 'DIPLOMA', pattern: /\b(diploma|associate'?s|certification)\b/i },
];

const LANGUAGE_PATTERNS = [
  { name: 'English', pattern: /\b(english)\b/i },
  { name: 'Arabic', pattern: /\b(arabic)\b/i },
  { name: 'French', pattern: /\b(french)\b/i },
  { name: 'German', pattern: /\b(german)\b/i },
];

const JD_NVIDIA_PROMPT = `You are a strict, evidence-only Job Description (JD) parser for a healthcare and enterprise recruitment system.
Extract ONLY requirements explicitly stated in the JD text below and return a single valid JSON object.
Never invent requirements, degrees, or years of experience that are not written in the text. Use null or [] when absent.
JSON keys:
{
  "title": string | null,
  "department": string | null,
  "location": string | null,
  "minExperienceYears": number | null,
  "workMode": "On-site" | "Hybrid" | "Remote",
  "educationLevels": ("BACHELORS" | "MASTERS" | "DOCTORATE" | "DIPLOMA")[],
  "languages": string[],
  "mustHaveSkills": string[],
  "niceToHaveSkills": string[],
  "requiredCertifications": string[],
  "jobSummary": string | null,
  "responsibilities": string | null,
  "qualifications": string | null
}
Rules:
- "mustHaveSkills" & "niceToHaveSkills": concrete technical, clinical, software, tool, or domain skills only. Never emit category headers ("Development", "Healthcare", "Qualifications", "Requirements"), split wrapped fragments ("Change" / "Control"), or vague single nouns ("support", "workflows", "modules").
- "requiredCertifications": professional licenses, registrations, or certificates (e.g. "BLS", "ACLS", "SCFHS", "PMP", "AWS Certified").
- Return concise plain-text summaries for "jobSummary" (max 500 chars), "responsibilities", and "qualifications".`;

const MAX_JD_CHARS = 18_000;
const ALLOWED_EDU = new Set(['BACHELORS', 'MASTERS', 'DOCTORATE', 'DIPLOMA']);

interface NvidiaJdPayload {
  title?: unknown;
  department?: unknown;
  location?: unknown;
  minExperienceYears?: unknown;
  workMode?: unknown;
  educationLevels?: unknown;
  languages?: unknown;
  mustHaveSkills?: unknown;
  niceToHaveSkills?: unknown;
  requiredCertifications?: unknown;
  jobSummary?: unknown;
  responsibilities?: unknown;
  qualifications?: unknown;
}

@Injectable()
export class JdParserService {
  private readonly logger = new Logger(JdParserService.name);

  constructor(@Optional() private readonly configService?: ConfigService) {}

  private isNvidiaEnabled(): boolean {
    const mode = (readNvidiaEnv(this.configService, 'JD_PARSER_PROVIDER')
      ?? readNvidiaEnv(this.configService, 'RESUME_PARSER_PROVIDER')
      ?? '').toLowerCase();
    if (mode === 'local') return false;
    return Boolean(readNvidiaEnv(this.configService, 'NVIDIA_API_KEY'));
  }

  private buildKnockoutRules(minExperienceYears: number | null, educationLevels: string[]): JdKnockoutRule[] {
    const knockoutRules: JdKnockoutRule[] = [];
    if (minExperienceYears != null && minExperienceYears > 0) {
      knockoutRules.push({
        id: 'ko-exp',
        field: 'experienceYears',
        operator: 'GTE',
        value: minExperienceYears,
        failureMessage: `Requires at least ${minExperienceYears} years of experience.`,
      });
    }
    if (educationLevels.length > 0) {
      knockoutRules.push({
        id: 'ko-edu',
        field: 'degree',
        operator: 'IN',
        value: educationLevels,
        failureMessage: `Requires degree level: ${educationLevels.join(' or ')}.`,
      });
    }
    return knockoutRules;
  }

  private async extractWithNvidia(rawText: string, fileName?: string): Promise<NvidiaJdPayload | null> {
    if (!rawText.trim() || !this.isNvidiaEnabled()) return null;
    const truncated = rawText.length > MAX_JD_CHARS ? rawText.slice(0, MAX_JD_CHARS) : rawText;
    const res = await callNvidiaChatJson<NvidiaJdPayload>({
      configService: this.configService,
      systemPrompt: JD_NVIDIA_PROMPT,
      userPrompt: `${fileName ? `Filename: ${fileName}\n\n` : ''}Job Description:\n${truncated}`,
      modelEnvKey: 'NVIDIA_JD_MODEL',
      maxTokens: 2048,
    });
    if (!res.ok) {
      this.logger.warn(`NVIDIA NIM JD extraction unavailable (${res.code}): ${res.message}. Falling back to local JD extractor.`);
      return null;
    }
    return res.data;
  }

  async parseJdTextSmart(rawText: string, existingSkills: string[] = []): Promise<JdCriteriaDefinition> {
    const local = this.parseJdText(rawText, existingSkills);
    const ai = await this.extractWithNvidia(rawText);
    if (!ai) return local;
    return this.buildCriteriaFromNvidiaPayload(existingSkills, local, ai);
  }

  async parseJdPreview(rawText: string, fileName?: string): Promise<ParsedJdPreview> {
    const local = this.parseJdText(rawText, []);
    const ai = await this.extractWithNvidia(rawText, fileName);
    if (!ai) {
      const fallbackTitle = cleanStr(fileName?.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')) || '';
      return {
        title: fallbackTitle,
        department: '',
        location: '',
        minExperienceYears: local.minExperienceYears ?? null,
        requiredSkills: local.mustHaveSkills.map((s) => s.name),
        niceToHaveSkills: local.niceToHaveSkills.map((s) => s.name),
        requiredCertifications: local.requiredCertifications ?? [],
        qualifications: '',
        responsibilities: '',
        jobSummary: '',
        languages: (local.languages ?? []).map((l) => l.language),
        workMode: local.workMode ?? 'On-site',
        educationLevels: local.educationLevels ?? [],
        rawText,
        parserSource: 'local',
      };
    }

    const criteria = await this.buildCriteriaFromNvidiaPayload([], local, ai);
    return {
      title: cleanStr(ai.title) || cleanStr(fileName?.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')) || '',
      department: cleanStr(ai.department) || '',
      location: cleanStr(ai.location) || '',
      minExperienceYears: criteria.minExperienceYears ?? null,
      requiredSkills: criteria.mustHaveSkills.map((s) => s.name),
      niceToHaveSkills: criteria.niceToHaveSkills.map((s) => s.name),
      requiredCertifications: criteria.requiredCertifications ?? [],
      qualifications: cleanStr(ai.qualifications) || '',
      responsibilities: cleanStr(ai.responsibilities) || '',
      jobSummary: (cleanStr(ai.jobSummary) || '').slice(0, 500),
      languages: (criteria.languages ?? []).map((l) => l.language),
      workMode: criteria.workMode ?? 'On-site',
      educationLevels: criteria.educationLevels ?? [],
      rawText,
      parserSource: 'nvidia',
    };
  }

  private async buildCriteriaFromNvidiaPayload(
    existingSkills: string[],
    local: JdCriteriaDefinition,
    ai: NvidiaJdPayload,
  ): Promise<JdCriteriaDefinition> {
    const rawExp = typeof ai.minExperienceYears === 'number'
      ? ai.minExperienceYears
      : typeof ai.minExperienceYears === 'string'
        ? Number(ai.minExperienceYears)
        : NaN;
    const minExperienceYears = Number.isFinite(rawExp) && rawExp >= 0 && rawExp <= 35
      ? Math.round(rawExp)
      : local.minExperienceYears ?? null;
    const educationLevels = cleanStrList(ai.educationLevels, 4)
      .map((item) => item.toUpperCase())
      .filter((item) => ALLOWED_EDU.has(item));
    const effectiveEdu = educationLevels.length > 0 ? educationLevels : (local.educationLevels ?? []);
    const mustRaw = cleanAiExtractedSkills([...existingSkills, ...cleanStrList(ai.mustHaveSkills, 50)], 50);
    const niceRaw = cleanAiExtractedSkills(cleanStrList(ai.niceToHaveSkills, 30), 30)
      .filter((skill) => !mustRaw.some((m) => m.toLowerCase() === skill.toLowerCase()));
    const requiredCertifications = cleanStrList(ai.requiredCertifications, 30);
    const aiLangs = cleanStrList(ai.languages, 10).map((language) => ({ language, minProficiency: 'Professional' }));
    const languages = aiLangs.length > 0 ? aiLangs : (local.languages ?? []);
    const wm = cleanStr(ai.workMode);
    const workMode: 'On-site' | 'Hybrid' | 'Remote' =
      wm === 'Remote' || wm === 'Hybrid' || wm === 'On-site' ? wm : (local.workMode ?? 'On-site');

    return {
      ...local,
      minExperienceYears,
      educationLevels: effectiveEdu,
      languages,
      workMode,
      mustHaveSkills: mustRaw.length > 0
        ? mustRaw.map((name, i) => ({ id: `must-${i + 1}`, name }))
        : local.mustHaveSkills,
      niceToHaveSkills: niceRaw.length > 0
        ? niceRaw.map((name, i) => ({ id: `nice-${i + 1}`, name }))
        : local.niceToHaveSkills,
      ...(requiredCertifications.length > 0 ? { requiredCertifications } : {}),
      knockoutRules: this.buildKnockoutRules(minExperienceYears, effectiveEdu),
      parserSource: 'nvidia',
    };
  }

  /**
   * Parse extracted job description text into structured criteria.
   */
  parseJdText(rawText: string, existingSkills: string[] = []): JdCriteriaDefinition {
    const text = rawText || '';
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    // 1. Extract Experience Years
    const minExperienceYears = this.extractExperienceYears(text);

    // 2. Extract Skills (Must-Have vs Nice-to-Have)
    const { mustHaveSkills, niceToHaveSkills } = this.extractSkills(text, lines, existingSkills);

    // 3. Extract Education Levels
    const educationLevels = this.extractEducation(text);

    // 4. Extract Languages
    const languages = this.extractLanguages(text);

    // 5. Extract Work Mode
    const workMode = this.extractWorkMode(text);

    // 6. Build Knockout Rules
    const knockoutRules = this.buildKnockoutRules(minExperienceYears, educationLevels);

    return {
      version: 1,
      isLocked: false,
      lockedAt: null,
      lockedById: null,
      lockedByName: null,
      minExperienceYears,
      educationLevels,
      languages,
      workMode,
      mustHaveSkills,
      niceToHaveSkills,
      knockoutRules,
      parserSource: 'local',
      weights: {
        skills: 50,
        experience: 30,
        education: 10,
        languages: 10,
      },
    };
  }

  private extractExperienceYears(text: string): number | null {
    if (/\b(?:no|zero)\s+(?:prior\s+)?(?:work\s+)?experience\s+required\b/i.test(text)) return 0;
    const expRegexes = [
      /(?:minimum|at least|req(?:uired)?)\s*(\d+)\+?\s*(?:to\s*\d+)?\s*years?(?:\s+of)?\s+experience/i,
      /(\d+)\+?\s*(?:to\s*\d+)?\s*years?(?:\s+of)?\s+(?:relevant\s+)?experience/i,
      /experience\s*:\s*(\d+)\+?\s*years?/i,
    ];

    for (const regex of expRegexes) {
      const match = text.match(regex);
      if (match && match[1]) {
        const val = parseInt(match[1], 10);
        if (!isNaN(val) && val >= 0 && val <= 35) {
          return val;
        }
      }
    }
    // Missing requirements are unknown, never an invented three-year hiring gate.
    return null;
  }

  private extractSkills(text: string, lines: string[], existingSkills: string[]) {
    const mustHaveSet = new Set<string>();
    const niceToHaveSet = new Set<string>();

    // Seed with existing skills on the job
    for (const s of existingSkills) {
      if (s.trim()) mustHaveSet.add(s.trim());
    }

    // Identify sections in text
    let currentSection: 'must' | 'nice' | 'general' = 'general';
    for (const line of lines) {
      const lower = line.toLowerCase();
      if (/must have|minimum requirements?|required (skills|qualifications)|qualifications/i.test(lower)) {
        currentSection = 'must';
        continue;
      } else if (/nice to have|preferred (skills|qualifications)|bonus|plus/i.test(lower)) {
        currentSection = 'nice';
        continue;
      } else if (/responsibilities|duties|about (the role|us)|benefits/i.test(lower)) {
        currentSection = 'general';
        continue;
      }

      // Check for skill keywords in line
      for (const skill of COMMON_SKILL_PATTERNS) {
        const pattern = new RegExp(`\\b${skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (pattern.test(line)) {
          if (currentSection === 'nice') {
            if (!mustHaveSet.has(skill)) niceToHaveSet.add(skill);
          } else {
            mustHaveSet.add(skill);
            niceToHaveSet.delete(skill);
          }
        }
      }
    }

    // Also scan entire text if very few skills found
    if (mustHaveSet.size < 3) {
      for (const skill of COMMON_SKILL_PATTERNS) {
        const pattern = new RegExp(`\\b${skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (pattern.test(text)) {
          mustHaveSet.add(skill);
        }
      }
    }

    const mustHaveSkills = Array.from(mustHaveSet).map((name, i) => ({ id: `must-${i + 1}`, name }));
    const niceToHaveSkills = Array.from(niceToHaveSet).map((name, i) => ({ id: `nice-${i + 1}`, name }));

    return { mustHaveSkills, niceToHaveSkills };
  }

  private extractEducation(text: string): string[] {
    const found = new Set<string>();
    for (const deg of DEGREE_PATTERNS) {
      if (deg.pattern.test(text)) {
        found.add(deg.level);
      }
    }
    return Array.from(found);
  }

  private extractLanguages(text: string): Array<{ language: string; minProficiency?: string }> {
    const list: Array<{ language: string; minProficiency?: string }> = [];
    for (const lang of LANGUAGE_PATTERNS) {
      if (lang.pattern.test(text)) {
        list.push({ language: lang.name, minProficiency: 'Professional' });
      }
    }
    return list;
  }

  private extractWorkMode(text: string): 'On-site' | 'Hybrid' | 'Remote' {
    if (/\bremote\b/i.test(text) && !/\bnon-remote\b/i.test(text)) {
      return /\bhybrid\b/i.test(text) ? 'Hybrid' : 'Remote';
    }
    if (/\bhybrid\b/i.test(text)) return 'Hybrid';
    return 'On-site';
  }
}
