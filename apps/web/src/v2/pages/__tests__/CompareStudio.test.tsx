import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import { CompareV2 } from '../CompareV2';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn(), postFormDataApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'me', displayName: 'Mariam Farag' } }),
}));
const shell = vi.hoisted(() => ({ value: null as null | { seat: string } }));
vi.mock('../../../components/v2/shell/AppShellV2', () => ({ useV2Shell: () => shell.value }));

function Loc() {
  const l = useLocation();
  return <output data-testid="loc" hidden>{l.pathname + l.search}</output>;
}

function renderCompare(path = '/candidates/compare?job=job-live-1&ids=cand-a,cand-b') {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/candidates/compare" element={<><CompareV2 /><Loc /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

const JOB_ID = 'job-live-1';
const CAND_A = 'cand-a';
const CAND_B = 'cand-b';

const liveWorkQueue = {
  data: [
    {
      id: JOB_ID,
      code: 'VAC-2026-010',
      title: 'ICU Nurse',
      status: 'Open',
      branch: { id: 'b1', name: 'SGH Riyadh' },
      department: 'Critical Care',
      owner: { id: 'me', displayName: 'Mariam Farag' },
      headcount: { approved: 3, joined: 0, remaining: 3 },
      pipelineCounts: { Applied: 1 },
      needsActionCount: 1,
      dueDate: '2026-12-01',
    },
  ],
  total: 1,
};

const liveCandidates = {
  data: [
    {
      id: CAND_A,
      candidateCode: 'CND-101',
      firstName: 'Heba',
      lastName: 'Salem',
      currentTitle: 'Senior ICU Nurse',
      location: 'Riyadh',
      experienceYears: 7,
      certifications: ['BLS', 'ACLS'],
      languages: ['Arabic', 'English'],
      status: 'Active',
    },
    {
      id: CAND_B,
      candidateCode: 'CND-102',
      firstName: 'Tariq',
      lastName: 'Mansour',
      currentTitle: null,
      location: null,
      experienceYears: null,
      certifications: [],
      languages: [],
      status: 'Active',
    },
  ],
  total: 2,
};

const liveCompareResponse = {
  vacancyId: JOB_ID,
  nationalityPreference: [],
  candidates: [
    { id: CAND_A, code: 'CND-101', name: 'Heba Salem', currentTitle: 'Senior ICU Nurse', location: 'Riyadh', nationality: 'Egyptian' },
    { id: CAND_B, code: 'CND-102', name: 'Tariq Mansour', currentTitle: null, location: null, nationality: null },
  ],
  rows: [
    {
      skill: { id: 'sk-1', name: 'ICU Care' },
      cells: [
        { candidateId: CAND_A, status: 'evidence', evidence: [{ id: 'ev-1', sourceType: 'CV_TEXT', sourceRef: null, snippet: '7 years ICU Care', addedBy: null, addedAt: '2026-11-01T10:00:00Z' }] },
        { candidateId: CAND_B, status: 'missing', evidence: [] },
      ],
    },
  ],
  infoRows: [
    {
      key: 'notice-period',
      label: 'Notice period',
      cells: [
        { candidateId: CAND_A, value: 30, source: 'screening' },
        { candidateId: CAND_B, value: null, source: null },
      ],
    },
  ],
};

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.postApi.mockResolvedValue({ id: 'app-new' });
  api.getApi.mockImplementation(async (path: string) => {
    if (path.startsWith('/vacancies/work-queue')) return structuredClone(liveWorkQueue);
    if (path.startsWith('/candidates?')) return structuredClone(liveCandidates);
    if (path.startsWith(`/vacancies/${JOB_ID}/compare`)) return structuredClone(liveCompareResponse);
    if (path.startsWith('/applications?')) return { data: [], total: 0 };
    throw new ApiError(404, 'not found');
  });
});

describe('Ticket 15 — Compare candidates uses only real backend data', () => {
  it('renders decision summary, overall and per-perspective % ratings, clear labels, and marks missing fields as Not provided', async () => {
    const { container } = renderCompare();

    expect(await screen.findByRole('button', { name: 'Add Heba Salem to Applied' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Tariq Mansour to Applied' })).toBeInTheDocument();
    expect(screen.queryByText(/Nabil Ahmed|Sara Ahmed|Mariam Fathy|Omar Ali/)).toBeNull();

    const summary = screen.getByRole('region', { name: 'Decision summary and ratings' });
    expect(within(summary).getByRole('heading', { name: /Recommended: Heba Salem/i })).toBeInTheDocument();
    expect(within(summary).getByText('Overall rating weights:')).toBeInTheDocument();
    expect(within(summary).getByRole('article', { name: 'Heba Salem rating summary' })).toBeInTheDocument();
    expect(within(summary).getByRole('article', { name: 'Tariq Mansour rating summary' })).toBeInTheDocument();

    expect(screen.getByText('100% (1/1 verified)')).toBeInTheDocument();
    expect(screen.getByText('0% (0/1 verified)')).toBeInTheDocument();
    const certifications = screen.getByRole('rowheader', { name: 'Certifications' }).closest('tr')!;
    expect(within(certifications).getByText('BLS')).toBeInTheDocument();
    expect(within(certifications).getByText('ACLS')).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Job Skills/i })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Experience Years of work & background/i })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Years of experience/i })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Qualifications & Languages/i })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Availability & Readiness/i })).toBeInTheDocument();
    expect(screen.getAllByText(/Not provided/i).length).toBeGreaterThan(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('surfaces screening outcomes, submitted interview ratings, and language ratings in the comparison matrix', async () => {
    const defaults = api.getApi.getMockImplementation()!;
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith(`/vacancies/${JOB_ID}/compare`)) {
        return {
          ...structuredClone(liveCompareResponse),
          vacancyRequirements: {
            minExperienceYears: 5,
            requiredCertifications: [],
            requiredEducation: [],
            requiredLanguages: [],
            preferredSkills: [],
          },
          candidates: [
            {
              ...liveCompareResponse.candidates[0],
              languages: ['Arabic (5/5 - Native)', 'English (4/5 - Fluent)'],
              application: { id: 'app-a', stage: 'Interview' },
              screening: {
                outcome: 'Passed',
                method: 'Phone',
                note: 'Strong ICU ownership',
                noticePeriodDays: 14,
                screenedAt: '2026-12-01T10:00:00Z',
                by: { id: 'u1', name: 'Mariam Farag' },
              },
              interviews: {
                evaluationCount: 2,
                averageRating: 4.5,
                maxRating: 5,
                recommendations: ['Strong Hire', 'Hire'],
                hrRecommendations: ['Recommend'],
                technicalRecommendations: ['Recommend'],
                finalDecisions: ['Select'],
                strengths: ['Calm under critical care load'],
                concerns: [],
              },
            },
            {
              ...liveCompareResponse.candidates[1],
              languages: ['English'],
              application: { id: 'app-b', stage: 'Screening' },
              screening: {
                outcome: 'On Hold',
                method: 'Phone',
                note: 'Needs ICU certification check',
                noticePeriodDays: 60,
                screenedAt: '2026-12-01T10:00:00Z',
                by: { id: 'u1', name: 'Mariam Farag' },
              },
              interviews: null,
            },
          ],
        };
      }
      return defaults(path);
    });

    renderCompare();

    const matrix = await screen.findByRole('region', { name: 'Candidate comparison matrix' });
    expect(within(matrix).getByRole('rowheader', { name: /Screening & Interviews/i })).toBeInTheDocument();
    expect(within(matrix).getByText('Passed')).toBeInTheDocument();
    expect(within(matrix).getByText('4.5/5 (90%)')).toBeInTheDocument();
    expect(within(matrix).getByText('Select')).toBeInTheDocument();
    expect(within(matrix).getByText(/Calm under critical care load/)).toBeInTheDocument();
    expect(within(matrix).getByText('5/5')).toBeInTheDocument();
    expect(within(matrix).getByText('4/5')).toBeInTheDocument();
  });

  it('uses the scoped comparison profile and membership when the candidates are outside the first bank page', async () => {
    const defaults = api.getApi.getMockImplementation()!;
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/candidates?')) return { data: [] };
      if (path.startsWith(`/vacancies/${JOB_ID}/compare`)) return {
        ...liveCompareResponse,
        candidates: [
          { ...liveCompareResponse.candidates[0], languages: ['English'], certifications: ['ACLS'], currentCompany: 'Test Hospital', profileSkills: ['Patient triage'], experienceYears: 0, application: { id: 'app-a', stage: 'Interview' } },
          { ...liveCompareResponse.candidates[1], application: null },
        ],
      };
      return defaults(path);
    });
    renderCompare();
    const matrix = await screen.findByRole('region', { name: 'Candidate comparison matrix' });
    expect(within(matrix).getByText('Test Hospital')).toBeInTheDocument();
    expect(within(matrix).getByText('Patient triage')).toBeInTheDocument();
    expect(within(matrix).getByText('0 years')).toBeInTheDocument();
    expect(within(matrix).getByText('English')).toBeInTheDocument();
    expect(within(matrix).getByRole('link', { name: 'Open file' })).toHaveAttribute('href', expect.stringContaining('/applications/app-a'));
    expect(api.getApi.mock.calls.some(([path]) => String(path).startsWith('/applications?'))).toBe(false);
  });

  it('starts comparison with an explicit candidate choice and supports remote bank search', async () => {
    renderCompare('/candidates/compare');
    expect(await screen.findByRole('heading', { name: 'Select 2 to 4 candidates to compare' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add candidate' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the candidate bank' }), { target: { value: 'Tariq' } });
    expect(await screen.findByRole('option', { name: /Tariq Mansour/ })).toHaveAttribute('aria-selected', 'false');
    expect(api.getApi).toHaveBeenCalledWith('/candidates?pageSize=100&page=1&status=Active&search=Tariq');
  });

  it('includes unmapped requirements in the evidenced percentage', async () => {
    const response = { ...liveCompareResponse, unmappedRequiredSkills: ['Unmapped skill'] };
    const defaults = api.getApi.getMockImplementation()!;
    api.getApi.mockImplementation(async (path: string) =>
      path.startsWith(`/vacancies/${JOB_ID}/compare`) ? response : defaults(path));
    renderCompare();
    expect(await screen.findByText('50% (1/2 verified)')).toBeInTheDocument();
  });

  it('shows Requirements needed instead of 0% when the vacancy has no required skills', async () => {
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/vacancies/work-queue')) return structuredClone(liveWorkQueue);
      if (path.startsWith('/candidates?')) return structuredClone(liveCandidates);
      if (path.startsWith(`/vacancies/${JOB_ID}/compare`)) return { ...structuredClone(liveCompareResponse), rows: [] };
      if (path.startsWith('/applications?')) return { data: [], total: 0 };
      throw new ApiError(404, 'not found');
    });

    renderCompare();
    expect(await screen.findByRole('note')).toHaveTextContent('Required skills aren’t set for this job');
    expect(screen.getByRole('link', { name: 'View job' })).toHaveAttribute('href', expect.stringContaining(`/vacancies/${JOB_ID}`));
    expect(screen.queryByRole('rowheader', { name: 'Required skills match' })).toBeNull();
    expect(screen.queryByText('0% (0/0 verified)')).toBeNull();
  });

  it('shows a retryable error state when loading fails and never falls back to fake sample data', async () => {
    api.getApi.mockRejectedValue(new ApiError(500, 'Backend unavailable'));
    renderCompare();

    expect(await screen.findByRole('alert')).toHaveTextContent('Backend unavailable');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText(/Nabil Ahmed|Sara Ahmed|Registered Nurse/)).toBeNull();
  });

  it('adds the named candidate directly at Applied without a second selection panel', async () => {
    renderCompare();
    fireEvent.click(await screen.findByRole('button', { name: 'Add Heba Salem to Applied' }));

    expect(api.postApi).toHaveBeenCalledWith('/applications', {
      vacancyId: JOB_ID,
      candidateId: CAND_A,
      source: 'Suggested from bank',
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Heba Salem added to Applied for ICU Nurse (VAC-2026-010).');

    expect(await screen.findByRole('button', { name: 'Add Tariq Mansour to Applied' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Add Heba Salem to Applied' })).toBeNull();
  });

  it('has a single Add candidate picker pill in the selection strip with no redundant blue Add candidates button', async () => {
    renderCompare();
    await screen.findByRole('button', { name: 'Add Heba Salem to Applied' });

    expect(screen.queryByRole('button', { name: /add candidates/i })).toBeNull();
    const addButtons = screen.getAllByRole('button', { name: /add candidate/i });
    expect(addButtons).toHaveLength(1);

    fireEvent.click(addButtons[0]);
    const listbox = screen.getByRole('listbox', { name: 'Select candidates to compare' });
    expect(within(listbox).getByRole('option', { name: /Heba Salem/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('uses a compact direct fit summary by default when comparing many skills and expands full details on toggle', async () => {
    const manySkillRows = ['SQL Server', 'REST API', 'React', 'Docker', 'HL7/FHIR'].map((name, idx) => ({
      skill: { id: `sk-${idx}`, name },
      cells: [
        { candidateId: CAND_A, status: idx < 2 ? 'evidence' as const : 'missing' as const, evidence: idx < 2 ? [{ id: `ev-${idx}`, sourceType: 'CV_TEXT', sourceRef: null, snippet: `${name} snippet`, addedBy: null, addedAt: '2026-11-01T10:00:00Z' }] : [] },
        { candidateId: CAND_B, status: 'missing' as const, evidence: [] },
      ],
    }));

    const defaults = api.getApi.getMockImplementation()!;
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith(`/vacancies/${JOB_ID}/compare`)) {
        return {
          ...structuredClone(liveCompareResponse),
          rows: manySkillRows,
          candidates: [
            { ...liveCompareResponse.candidates[0], certifications: [], profileSkills: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'] },
            { ...liveCompareResponse.candidates[1], certifications: [], profileSkills: [] },
          ],
          infoRows: [
            { key: 'notice-period', label: 'Notice period', cells: [{ candidateId: CAND_A, value: null, source: null }, { candidateId: CAND_B, value: null, source: null }] },
            { key: 'fit-note', label: 'Fit note', cells: [{ candidateId: CAND_A, value: 'Strong backend', source: 'screening' }, { candidateId: CAND_B, value: null, source: null }] },
          ],
        };
      }
      return defaults(path);
    });

    renderCompare();

    expect(await screen.findByRole('rowheader', { name: 'Matched skills' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'Missing skills' })).toBeInTheDocument();
    expect(screen.queryByRole('rowheader', { name: /Docker/i })).toBeNull();
    expect(screen.queryByRole('rowheader', { name: /Location/i })).toBeNull();
    expect(screen.queryByRole('rowheader', { name: /Notice period/i })).toBeNull();
    expect(screen.getByText('+2 more')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Show full details \(5 skills\)/i }));
    expect(screen.getByRole('rowheader', { name: /Docker/i })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Location/i })).toBeInTheDocument();
  });

  it('opens the AI Guide with an auto-submitted explanation when clicking How ratings work', async () => {
    const received: unknown[] = [];
    const listener = (ev: Event) => received.push((ev as CustomEvent).detail);
    window.addEventListener('rf2:open-assistant', listener);
    try {
      renderCompare();
      const helpBtn = await screen.findByRole('button', { name: /How ratings work/i });
      fireEvent.click(helpBtn);
      expect(received).toEqual([
        expect.objectContaining({
          question: expect.stringContaining('overall % rating'),
          autoSubmit: true,
        }),
      ]);
    } finally {
      window.removeEventListener('rf2:open-assistant', listener);
    }
  });
});
