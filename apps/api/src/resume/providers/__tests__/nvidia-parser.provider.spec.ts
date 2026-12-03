import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { AffindaResumeParser, type UploadedResumeFile } from '../../affinda-resume-parser';
import { ResumeParsingService } from '../../resume-parsing.service';
import { RecruitFlowCandidateMapper } from '../../recruitflow-candidate-mapper';
import { SghEnrichmentService } from '../../sgh-enrichment.service';
import { ResumeSourceFactory } from '../../source/resume-source.factory';
import { CompositeDocumentExtractor } from '../../extraction/composite-document-extractor';
import { PdfDocumentExtractor } from '../../extraction/pdf-document-extractor';
import { DocxDocumentExtractor } from '../../extraction/docx-document-extractor';
import { AffindaParserProvider } from '../affinda-parser.provider';
import { LegacyParserProvider } from '../legacy-parser.provider';
import { NvidiaParserProvider } from '../nvidia-parser.provider';
import { AffindaCanonicalMapper } from '../affinda-canonical.mapper';
import { CanonicalToExtractedAdapter } from '../canonical-to-extracted.adapter';
import { normalizeError } from '../../../common/errors/error-normalizer';

const SAMPLE_TEXT = [
  'Nadia Mansour',
  'Email: nadia.mansour@example.org',
  'Phone: +971 50 555 0148',
  'Senior ICU Nurse with 7 years of critical care nursing experience at Cairo Medical Center.',
  'Skills: ICU, ACLS, Ventilator Management',
].join('\n');

function pdf(text = SAMPLE_TEXT): UploadedResumeFile {
  const lines = text.split('\n').map((line) => line.replace(/[\\()]/g, '\\$&'));
  const stream = `BT /F1 12 Tf 72 712 Td ${lines.map((line) => `(${line}) Tj 0 -20 Td`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >> stream\n${stream}\nendstream`,
  ];
  let content = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(content));
    content += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(content);
  content += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const buffer = Buffer.from(content);
  return { buffer, originalname: 'candidate.pdf', mimetype: 'application/pdf', size: buffer.length };
}

function makeService(env: Record<string, string | undefined>) {
  const config = { get: (key: string) => env[key] } as unknown as ConfigService;
  const affinda = new AffindaResumeParser(config);
  const factory = new ResumeSourceFactory(
    new CompositeDocumentExtractor(new PdfDocumentExtractor(), new DocxDocumentExtractor()),
    config,
  );
  return new ResumeParsingService(
    affinda,
    new RecruitFlowCandidateMapper(),
    new SghEnrichmentService(),
    new AffindaParserProvider(affinda),
    new LegacyParserProvider(),
    new AffindaCanonicalMapper(),
    new CanonicalToExtractedAdapter(),
    factory,
    config,
    new NvidiaParserProvider(config),
  );
}

describe('NvidiaParserProvider and ResumeParsingService routing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('routes to NVIDIA NIM in auto mode even when Affinda key is also set, and maps canonical candidate fields', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('RESUME_PARSER_PROVIDER', '');

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  firstName: 'Nadia',
                  lastName: 'Mansour',
                  fullName: 'Nadia Mansour',
                  email: 'nadia.mansour@example.org',
                  phone: '+971 50 555 0148',
                  location: 'Dubai, UAE',
                  title: 'Senior ICU Nurse',
                  currentCompany: 'Cairo Medical Center',
                  experienceYears: 7,
                  summary: 'Senior ICU Nurse with seven years of critical care nursing and ventilator management.',
                  skills: ['ICU', 'ACLS', 'Ventilator Management'],
                  certifications: ['ACLS', 'BLS'],
                  languages: ['Arabic', 'English'],
                  education: [{ degree: 'BSN', major: 'Nursing', organization: 'Cairo University', startDate: '2012', endDate: '2016' }],
                  workHistory: [{
                    jobTitle: 'Senior ICU Nurse',
                    company: 'Cairo Medical Center',
                    startDate: '2019-01',
                    endDate: null,
                    isCurrent: true,
                    description: 'Lead critical care bedside nursing.',
                  }],
                  projects: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const svc = makeService({
      RESUME_PARSER_PROVIDER: 'auto',
      NVIDIA_API_KEY: 'nvapi-synthetic-test-token',
      AFFINDA_API_KEY: 'affinda-exhausted-token',
      NVIDIA_BASE_URL: 'https://nim.test.local/v1',
      NVIDIA_RESUME_MODEL: 'meta/llama-3.3-70b-instruct',
    });

    const parsed = await svc.parseResume(pdf());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://nim.test.local/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer nvapi-synthetic-test-token');
    expect(parsed.parserSource).toBe('nvidia');
    expect(parsed.firstName).toBe('Nadia');
    expect(parsed.lastName).toBe('Mansour');
    expect(parsed.title).toBe('Senior ICU Nurse');
    expect(parsed.currentCompany).toBe('Cairo Medical Center');
    expect(parsed.experienceYears).toBe(7);
    expect(parsed.skills).toEqual(expect.arrayContaining(['ICU', 'ACLS', 'Ventilator Management']));
    expect(parsed.certifications).toEqual(['ACLS', 'BLS']);
    expect(parsed.languages).toEqual(['Arabic', 'English']);
    expect(parsed.workHistory).toHaveLength(1);
    expect(parsed.educationHistory).toHaveLength(1);
  });

  it('enriches missing contact fields from legacy extractor when NVIDIA output omits email/phone', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    firstName: 'Nadia',
                    lastName: 'Mansour',
                    fullName: 'Nadia Mansour',
                    email: null,
                    phone: null,
                    title: 'Senior ICU Nurse',
                    skills: ['ICU'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const svc = makeService({
      RESUME_PARSER_PROVIDER: 'nvidia',
      NVIDIA_API_KEY: 'nvapi-synthetic-test-token',
    });

    const parsed = await svc.parseResume(pdf());
    expect(parsed.parserSource).toBe('nvidia');
    expect(parsed.email).toBe('nadia.mansour@example.org');
    expect(parsed.phone).toBe('+971 50 555 0148');
  });

  it('falls back gracefully to legacy local parser when NVIDIA returns HTTP 402 or times out', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('payment required', { status: 402 })));

    const svc = makeService({
      RESUME_PARSER_PROVIDER: 'auto',
      NVIDIA_API_KEY: 'nvapi-synthetic-test-token',
      AFFINDA_API_KEY: 'affinda-exhausted-token',
    });

    const fallbackParsed = await svc.parseResume(pdf());
    expect(fallbackParsed.parserSource).toBe('legacy');
    expect(fallbackParsed.email).toBe('nadia.mansour@example.org');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    const timeoutFallback = await svc.parseResume(pdf());
    expect(timeoutFallback.parserSource).toBe('legacy');
  });

  it('preserves 400 FILE_INVALID for corrupt PDFs and 503 for legacy .doc files', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    const svc = makeService({ RESUME_PARSER_PROVIDER: 'nvidia', NVIDIA_API_KEY: 'nvapi-synthetic-test-token' });

    const corrupt = Buffer.from('not-a-pdf');
    await expect(
      svc.parseResume({ buffer: corrupt, originalname: 'bad.pdf', mimetype: 'application/pdf', size: corrupt.length }),
    ).rejects.toSatisfy((err: unknown) => normalizeError(err).code === 'FILE_INVALID');

    const legacyDoc = Buffer.from('legacy-doc');
    await expect(
      svc.parseResume({ buffer: legacyDoc, originalname: 'old.doc', mimetype: 'application/msword', size: legacyDoc.length }),
    ).rejects.toSatisfy((err: unknown) => {
      const normalized = normalizeError(err);
      return normalized.statusCode === 503 && normalized.code === 'INTEGRATION_UNAVAILABLE';
    });
  });

  it('respects RESUME_PARSER_PROVIDER=local without calling external providers and routes affinda when selected', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { emails: ['affinda@example.org'], skill: [{ name: 'Triaging' }] } }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const localSvc = makeService({
      RESUME_PARSER_PROVIDER: 'local',
      NVIDIA_API_KEY: 'nvapi-synthetic-test-token',
      AFFINDA_API_KEY: 'affinda-token',
    });
    const localResult = await localSvc.parseResume(pdf());
    expect(localResult.parserSource).toBe('legacy');
    expect(fetchMock).not.toHaveBeenCalled();

    const affindaSvc = makeService({
      RESUME_PARSER_PROVIDER: 'affinda',
      NVIDIA_API_KEY: 'nvapi-synthetic-test-token',
      AFFINDA_API_KEY: 'affinda-token',
    });
    const affindaResult = await affindaSvc.parseResume(pdf());
    expect(affindaResult.parserSource).toBe('affinda');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as [string])[0])).toContain('affinda.com');
  });

  it('preserves clean NVIDIA AI skills and filters junk without re-splitting wrapped text lines', async () => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    firstName: 'Omar',
                    lastName: 'Hassan',
                    title: 'IT Developer',
                    experienceYears: 5,
                    skills: [
                      'C#',
                      'ASP.NET Core',
                      'SQL Server',
                      'HL7 v2',
                      'FHIR R4',
                      'Audit Logging',
                      'Change Control',
                      'Development',
                      'Change',
                      'Control',
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const omarText = [
      'Omar Hassan',
      'IT Developer | Healthcare Applications',
      'TECHNICAL SKILLS',
      'Delivery and security: Git, Azure DevOps, Agile, SDLC, xUnit, OWASP, RBAC, audit logging, UAT, change',
      'control, VMware',
    ].join('\n');

    const svc = makeService({ RESUME_PARSER_PROVIDER: 'nvidia', NVIDIA_API_KEY: 'nvapi-synthetic-test-token' });
    const parsed = await svc.parseResume(pdf(omarText));

    expect(parsed.parserSource).toBe('nvidia');
    expect(parsed.skills).toEqual(['C#', 'ASP.NET Core', 'SQL Server', 'HL7 v2', 'FHIR R4', 'Audit Logging', 'Change Control']);
    expect(parsed.skills).not.toContain('Change');
    expect(parsed.skills).not.toContain('Control');
    expect(parsed.skills).not.toContain('Development');
    expect(parsed.skills).not.toContain('Git');
  });
});
