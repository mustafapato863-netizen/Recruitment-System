import { Injectable, Logger, Optional } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { ConfigService } from '@nestjs/config';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type {
  CanonicalCertificationItem,
  CanonicalEducationItem,
  CanonicalLanguageItem,
  CanonicalProjectItem,
  CanonicalResumeParseResult,
  CanonicalWorkExperienceItem,
  DerivedField,
  ExtractedField,
  FieldProvenance,
  ProviderParseResult,
  ProviderParseSuccess,
} from '@recruitflow/contracts';
import * as crypto from 'node:crypto';
import type { ResumeParserProvider } from './resume-parser-provider.interface';
import type { ResumeSource } from '../source/resume-source.interface';
import { DocumentExtractionError } from '../extraction/document-extractor.interface';

interface NvidiaWorkItem {
  jobTitle?: unknown;
  company?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  isCurrent?: unknown;
  description?: unknown;
}

interface NvidiaEducationItem {
  degree?: unknown;
  major?: unknown;
  organization?: unknown;
  startDate?: unknown;
  endDate?: unknown;
}

interface NvidiaResumePayload {
  firstName?: unknown;
  lastName?: unknown;
  fullName?: unknown;
  email?: unknown;
  phone?: unknown;
  location?: unknown;
  title?: unknown;
  currentCompany?: unknown;
  experienceYears?: unknown;
  summary?: unknown;
  skills?: unknown;
  certifications?: unknown;
  languages?: unknown;
  education?: unknown;
  workHistory?: unknown;
  projects?: unknown;
}

const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_NVIDIA_MODEL = 'meta/llama-3.3-70b-instruct';
const DEFAULT_NVIDIA_TIMEOUT_MS = 25_000;
const MAX_RESUME_CHARS = 18_000;

const SYSTEM_PROMPT = `You are a strict, evidence-only CV/resume parser for a healthcare and enterprise recruitment system.
Extract ONLY facts explicitly written in the resume text below and return a single valid JSON object.
Never invent, guess, or infer unstated companies, titles, certifications, years of experience, or contact info. Use null or [] when absent.
JSON keys:
{
  "firstName": string | null,
  "lastName": string | null,
  "fullName": string | null,
  "email": string | null,
  "phone": string | null,
  "location": string | null,
  "title": string | null,
  "currentCompany": string | null,
  "experienceYears": number | null,
  "summary": string | null,
  "skills": string[],
  "certifications": string[],
  "languages": string[],
  "education": [{ "degree": string | null, "major": string | null, "organization": string | null, "startDate": string | null, "endDate": string | null }],
  "workHistory": [{ "jobTitle": string | null, "company": string | null, "startDate": string | null, "endDate": string | null, "isCurrent": boolean, "description": string | null }],
  "projects": [{ "title": string | null, "description": string | null }]
}
Order workHistory chronologically or most-recent first; ensure "title" and "currentCompany" match the most recent position.`;

function cleanStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanStrList(val: unknown, maxItems = 60): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of val) {
    const str = cleanStr(item);
    if (!str) continue;
    const key = str.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(str);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseJsonResponse(content: string): NvidiaResumePayload {
  const stripped = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(stripped) as NvidiaResumePayload;
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1)) as NvidiaResumePayload;
    }
    throw new Error('NVIDIA resume response was not valid JSON.');
  }
}

@Injectable()
export class NvidiaParserProvider implements ResumeParserProvider<CanonicalResumeParseResult> {
  public readonly id = 'nvidia-nim-v1';
  public readonly displayName = 'NVIDIA NIM AI Resume Engine';
  public readonly version = '1.0';
  public readonly isExternal = true;
  public readonly inputCapability = 'normalized-document';

  private readonly logger = new Logger(NvidiaParserProvider.name);
  private readonly provenance: FieldProvenance = {
    sourceProvider: this.id,
    extractionMethod: 'structured-llm',
  };

  constructor(@Optional() private readonly configService?: ConfigService) {}

  private readEnv(key: string): string | undefined {
    const fromConfig = this.configService?.get<string>(key);
    const val = fromConfig ?? process.env[key];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
  }

  isConfigured(): boolean {
    return Boolean(this.readEnv('NVIDIA_API_KEY'));
  }

  private resolveTimeoutMs(): number {
    const raw = this.readEnv('NVIDIA_RESUME_TIMEOUT_MS');
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) && parsed >= 1000 ? parsed : DEFAULT_NVIDIA_TIMEOUT_MS;
  }

  async parse(source: ResumeSource): Promise<ProviderParseResult<CanonicalResumeParseResult>> {
    const startedAt = new Date().toISOString();
    const startTimeMs = Date.now();

    const apiKey = this.readEnv('NVIDIA_API_KEY');
    if (!apiKey) {
      return this.failed(source, startedAt, startTimeMs, 'PROVIDER_NOT_CONFIGURED', 'NVIDIA_API_KEY is not configured.');
    }

    let rawText: string;
    try {
      const doc = await source.getNormalizedDocument();
      rawText = doc.rawText || '';
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      const code = error instanceof DocumentExtractionError ? error.code : 'INTERNAL_ERROR';
      return this.failed(source, startedAt, startTimeMs, code, msg);
    }

    if (!rawText.trim()) {
      return this.failed(source, startedAt, startTimeMs, 'EMPTY_TEXT', 'No readable text was found in this CV.');
    }

    const baseUrl = (this.readEnv('NVIDIA_BASE_URL') || DEFAULT_NVIDIA_BASE_URL).replace(/\/+$/, '');
    const model = this.readEnv('NVIDIA_RESUME_MODEL') || DEFAULT_NVIDIA_MODEL;
    const truncatedText = rawText.length > MAX_RESUME_CHARS ? rawText.slice(0, MAX_RESUME_CHARS) : rawText;

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 2048,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `Filename: ${source.fileName}\n\nResume Text:\n${truncatedText}` },
          ],
        }),
        signal: AbortSignal.timeout(this.resolveTimeoutMs()),
      });

      if (!response.ok) {
        this.logger.warn(`NVIDIA NIM resume API returned HTTP ${response.status}`);
        return this.failed(
          source,
          startedAt,
          startTimeMs,
          response.status === 429 ? 'RATE_LIMITED' : 'EXTERNAL_API_ERROR',
          `NVIDIA NIM API failed with status ${response.status}`,
          response.status === 429 || response.status >= 500,
        );
      }

      const body = (await response.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = body.choices?.[0]?.message?.content;
      if (!content || !content.trim()) {
        return this.failed(source, startedAt, startTimeMs, 'EMPTY_RESPONSE', 'NVIDIA NIM API returned an empty response.', true);
      }

      const payload = parseJsonResponse(content);
      const canonical = this.toCanonical(payload);
      const completedAt = new Date().toISOString();

      return {
        status: 'SUCCESS',
        providerId: this.id,
        providerVersion: this.version,
        engineType: 'external-api',
        canonicalSchemaVersion: '1.0.0',
        binaryChecksum: source.binaryChecksum,
        textChecksum: source.textChecksum,
        startedAt,
        completedAt,
        durationMs: Date.now() - startTimeMs,
        rawOutput: canonical,
      } as ProviderParseSuccess<CanonicalResumeParseResult>;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      this.logger.warn(`NvidiaParserProvider parse failed: ${msg}`);
      return this.failed(
        source,
        startedAt,
        startTimeMs,
        isTimeout ? 'TIMEOUT' : 'INTERNAL_ERROR',
        msg || 'NVIDIA NIM resume parse failed',
        true,
      );
    }
  }

  async healthCheck(): Promise<{ isHealthy: boolean; details?: string }> {
    return this.isConfigured()
      ? { isHealthy: true }
      : { isHealthy: false, details: 'NVIDIA_API_KEY is not configured' };
  }

  private field<T>(value: T): ExtractedField<T> {
    return { kind: 'EXTRACTED', rawValue: value, provenance: this.provenance };
  }

  private derived<T>(value: T): DerivedField<T> {
    return {
      kind: 'DERIVED',
      derivedValue: value,
      derivationRule: 'nvidia-nim-extraction',
      provenance: { ...this.provenance, confidenceSource: 'derived' },
    };
  }

  private toCanonical(data: NvidiaResumePayload): CanonicalResumeParseResult {
    let firstName = cleanStr(data.firstName);
    let lastName = cleanStr(data.lastName);
    const fullName = cleanStr(data.fullName);

    if ((!firstName || !lastName) && fullName) {
      const parts = fullName.split(/\s+/).filter(Boolean);
      if (!firstName && parts[0]) firstName = parts[0];
      if (!lastName && parts.length > 1) lastName = parts.slice(1).join(' ');
    }

    const email = cleanStr(data.email);
    const phone = cleanStr(data.phone);
    const location = cleanStr(data.location);

    const rawExp = typeof data.experienceYears === 'number'
      ? data.experienceYears
      : typeof data.experienceYears === 'string'
        ? Number(data.experienceYears)
        : NaN;
    const expYears = Number.isFinite(rawExp) && rawExp >= 0 && rawExp <= 60
      ? Math.round(rawExp * 10) / 10
      : undefined;

    const workHistory: CanonicalWorkExperienceItem[] = Array.isArray(data.workHistory)
      ? (data.workHistory as NvidiaWorkItem[])
          .map((item): CanonicalWorkExperienceItem | null => {
            const jobTitle = cleanStr(item?.jobTitle);
            const company = cleanStr(item?.company);
            const desc = cleanStr(item?.description);
            const startDate = cleanStr(item?.startDate);
            const endDate = cleanStr(item?.endDate);
            if (!jobTitle && !company && !desc) return null;
            return {
              id: crypto.randomUUID(),
              extractedTitle: jobTitle ? this.field(jobTitle) : undefined,
              extractedCompany: company ? this.field(company) : undefined,
              startDate: startDate ? this.field(startDate) : undefined,
              endDate: endDate ? this.field(endDate) : undefined,
              isCurrent: this.field(Boolean(item?.isCurrent) || /^present|current$/i.test(endDate ?? '')),
              description: desc ? this.field(desc) : undefined,
            };
          })
          .filter((item): item is CanonicalWorkExperienceItem => item !== null)
      : [];

    const title = cleanStr(data.title) || workHistory[0]?.extractedTitle?.rawValue;
    const currentCompany = cleanStr(data.currentCompany) || workHistory[0]?.extractedCompany?.rawValue;

    const educationHistory: CanonicalEducationItem[] = Array.isArray(data.education)
      ? (data.education as NvidiaEducationItem[])
          .map((item): CanonicalEducationItem | null => {
            const degree = cleanStr(item?.degree);
            const major = cleanStr(item?.major);
            const organization = cleanStr(item?.organization);
            const startDate = cleanStr(item?.startDate);
            const endDate = cleanStr(item?.endDate);
            if (!degree && !major && !organization) return null;
            return {
              id: crypto.randomUUID(),
              extractedDegree: degree ? this.field(degree) : undefined,
              extractedMajor: major ? this.field(major) : undefined,
              extractedOrganization: organization ? this.field(organization) : undefined,
              startDate: startDate ? this.field(startDate) : undefined,
              endDate: endDate ? this.field(endDate) : undefined,
            };
          })
          .filter((item): item is CanonicalEducationItem => item !== null)
      : [];

    const skills = cleanStrList(data.skills, 60).map((s) => this.field(s));
    const certifications: CanonicalCertificationItem[] = cleanStrList(data.certifications, 40).map((c) => ({
      id: crypto.randomUUID(),
      name: this.field(c),
    }));
    const rawLanguages = Array.isArray(data.languages)
      ? data.languages.map((item) => {
          if (typeof item === 'string') return item;
          if (item && typeof item === 'object') {
            const obj = item as { language?: unknown; name?: unknown };
            return cleanStr(obj.language) ?? cleanStr(obj.name);
          }
          return undefined;
        })
      : [];
    const languages: CanonicalLanguageItem[] = cleanStrList(rawLanguages, 20).map((l) => ({
      id: crypto.randomUUID(),
      language: this.field(l),
    }));
    const projects: CanonicalProjectItem[] = Array.isArray(data.projects)
      ? (data.projects as Array<{ title?: unknown; description?: unknown }>)
          .map((p): CanonicalProjectItem | null => {
            const pTitle = cleanStr(p?.title);
            const pDesc = cleanStr(p?.description);
            const effectiveTitle = pTitle ?? pDesc;
            if (!effectiveTitle) return null;
            return {
              id: crypto.randomUUID(),
              title: this.field(effectiveTitle),
              description: pTitle && pDesc ? this.field(pDesc) : undefined,
            };
          })
          .filter((p): p is CanonicalProjectItem => p !== null)
      : [];

    const summary = cleanStr(data.summary);

    return {
      identity: {
        firstName: firstName ? this.field(firstName) : undefined,
        lastName: lastName ? this.field(lastName) : undefined,
        fullName: fullName ? this.field(fullName) : undefined,
      },
      contact: {
        email: email ? this.field(email) : undefined,
        phone: phone ? this.field(phone) : undefined,
        location: location ? { rawLocation: this.field(location) } : undefined,
      },
      professional: {
        currentJobTitle: title ? this.field(title) : undefined,
        currentCompany: currentCompany ? this.field(currentCompany) : undefined,
        professionalHeadline: title ? this.field(title) : undefined,
        statedExperienceMonths: expYears !== undefined ? this.field(Math.round(expYears * 12)) : undefined,
        derivedExperienceYears: expYears !== undefined ? this.derived(expYears) : undefined,
      },
      workHistory: workHistory.length > 0 ? workHistory : undefined,
      educationHistory: educationHistory.length > 0 ? educationHistory : undefined,
      capabilities: {
        extractedSkills: skills,
        certifications,
        languages,
        projects,
      },
      summary: summary ? this.field(summary) : undefined,
    };
  }

  private failed(
    source: ResumeSource,
    startedAt: string,
    startTimeMs: number,
    code: string,
    message: string,
    retryable = false,
  ): ProviderParseResult<CanonicalResumeParseResult> {
    return {
      status: 'FAILED',
      providerId: this.id,
      providerVersion: this.version,
      engineType: 'external-api',
      canonicalSchemaVersion: '1.0.0',
      binaryChecksum: source.binaryChecksum,
      textChecksum: source.textChecksum,
      startedAt,
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startTimeMs,
      error: { code, message, retryable },
    };
  }
}
