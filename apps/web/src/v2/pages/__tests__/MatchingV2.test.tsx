import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import * as jfx from '../../api/__fixtures__/jobs';
import * as mfx from '../../api/__fixtures__/matching';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn(), postFormDataApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: jfx.ME, displayName: 'Mariam Farag' } }) }));
const shell = vi.hoisted(() => ({ value: null as null | { seat: string } }));
vi.mock('../../../components/v2/shell/AppShellV2', () => ({ useV2Shell: () => shell.value }));
import { JobPipelineV2 } from '../JobPipelineV2';
import { CandidatesV2 } from '../CandidatesV2';
import { CompareV2 } from '../CompareV2';
import { CandidatesListRoute } from '../CandidatesRoute';
import { fetchCompare, fetchSuggestions, matchErrorFromError, stripScores } from '../../api/matching';
import type { RoleFitSummary } from '../../api/cvImport';

let responses: Record<string, unknown> = {};
function serve(extra: Record<string, unknown> = {}) {
  responses = { '/vacancies/v1': jfx.jobDetail(), '/applications': mfx.myApplications, '/vacancies/v1/suggestions': mfx.suggestions, '/vacancies/v1/compare': mfx.compare, '/candidates': mfx.bank, ...extra };
  api.getApi.mockImplementation(async (path: string) => {
    const [p, qs] = path.split('?');
    if (p === '/applications' && qs?.includes('vacancyId=v1') && responses['/applications@v1']) return structuredClone(responses['/applications@v1']);
    if (p in responses) { const v = responses[p]; if (v instanceof Error) throw v; return structuredClone(v); }
    throw new ApiError(404, 'not found');
  });
}
function Loc() { const l = useLocation(); return <output data-testid="loc" hidden>{l.pathname + l.search}</output>; }
const renderAt = (path: string) => {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/vacancies/:id" element={<><JobPipelineV2 /><Loc /></>} />
    <Route path="/candidates" element={<><CandidatesV2 /><Loc /></>} />
    <Route path="/candidates/compare" element={<><CompareV2 /><Loc /></>} />
    <Route path="/applications/:id" element={<><p>E13</p><Loc /></>} />
  </Routes></MemoryRouter>);
};
const NO_SCORE = /\d\s?%|\b0\.93\b|\b93\b|\b77\b/i;
const NO_PAY = /42000|42,000|50000|salary|EGP|AED|compensation/i;
const NO_PII = /@x\.test|\+20 1|29001010101010/;

beforeEach(() => { Object.values(api).forEach((f) => f.mockReset()); serve(); });
afterEach(() => document.documentElement.removeAttribute('data-ui'));

describe('E4 adapters (B6 #13)', () => {
  it('suggestions / compare paths; scores and pay stripped from the payload', async () => {
    const s = await fetchSuggestions('v1');
    expect(api.getApi).toHaveBeenCalledWith('/vacancies/v1/suggestions');
    expect(JSON.stringify(s)).not.toMatch(/score|percent|salary|42000/i);
    const c = await fetchCompare('v1', ['c-a7', 'c-a4']);
    expect(api.getApi).toHaveBeenCalledWith('/vacancies/v1/compare?candidateIds=c-a7,c-a4');
    expect(JSON.stringify(c)).not.toMatch(/overallScore|77/);
    expect(stripScores({ a: 1, rank: 2, nested: [{ confidence: 0.4, b: 'x' }] })).toEqual({ a: 1, nested: [{ b: 'x' }] });
  });
  it.each([
    [400, 'Compare 2 to 4 candidates.', 'COMPARE_COUNT'],
    [404, 'One or more candidates were not found or are not active.', 'COMPARE_CANDIDATE_NOT_FOUND'],
    [403, 'Only the job owner, their manager or a full-access user can suggest or compare for this job.', 'NOT_JOB_OWNER'],
    [409, 'Candidate Heba Mansour has already applied to vacancy VAC-1.', 'APPLICATION_EXISTS'],
  ])('error codes: %s "%s" → %s (read from the code, not the message)', (status, msg, code) => {
    expect(matchErrorFromError(new ApiError(status, msg, { code, message: msg }, { code }))).toEqual({ code, message: msg });
    expect(matchErrorFromError(new ApiError(status, msg, undefined, { code: 'VALIDATION_ERROR' }))).toBeNull();
  });
});

describe('E23 bank adapter', () => {
  it('pages through everyone Active (100 a page) and keeps no contact fields', async () => {
    const row = (i: number) => ({ id: `c${i}`, candidateCode: `C${i}`, firstName: 'P', lastName: String(i), status: 'Active', email: 'x@y.z', phone: '1' });
    api.getApi.mockImplementation(async (p: string) => (p.includes('page=1&') ? { data: Array.from({ length: 100 }, (_, i) => row(i)), total: 130 } : { data: Array.from({ length: 30 }, (_, i) => row(100 + i)), total: 130 }));
    const { fetchBank } = await import('../../api/matching');
    const rows = await fetchBank('');
    expect(rows).toHaveLength(130);
    expect(api.getApi).toHaveBeenCalledWith('/candidates?pageSize=100&page=2&status=Active');
    expect(JSON.stringify(rows)).not.toMatch(/email|phone|x@y/);
  });
});

describe('E10 Suggest from bank', () => {
  it('shortlists evidenced matches who are new to the job and opens the full breakdown; axe', async () => {
    const u = userEvent.setup();
    const { baseElement } = renderAt('/vacancies/v1');
    await u.click(await screen.findByRole('button', { name: 'Suggest from bank' }));
    const d = await screen.findByRole('dialog', { name: 'Candidate matches' });
    expect(screen.getByTestId('loc')).toHaveTextContent('drawer=suggest');
    const cards = (await within(d).findByRole('list', { name: 'Suggestions' })).children;
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent(/Heba Mansour.*75% JD fit.*HRIS.*Payroll.*Oracle/);
    expect(cards[1]).toHaveTextContent(/Youssef Nabil.*50% JD fit.*HRIS.*Oracle/);
    expect(d).not.toHaveTextContent(/CAN-2026|Payroll Specialist|Owned HRIS|Arabic payroll law|Amr Fathy|Nourhan Sami|93%/);
    expect(within(d).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(d.textContent).not.toMatch(NO_PAY);
    expect(d.textContent).not.toMatch(NO_PII);
    expect(await axeViolations(baseElement)).toEqual([]);

    await u.click(within(d).getByRole('button', { name: 'View full matching' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const page = await screen.findByRole('region', { name: 'Candidate matching' });
    expect(within(page).getByRole('heading', { level: 1 })).toHaveFocus();
    const first = (within(page).getByRole('list', { name: 'Suggestions' }).children[0]) as HTMLElement;
    const breakdown = within(first).getByText('Requirement breakdown');
    await u.click(breakdown);
    expect(breakdown.closest('details')).toHaveAttribute('open');
    expect(within(first).getByText(/Owned HRIS master data for 2,000 staff/)).toBeVisible();
    expect(within(first).getByText('Arabic payroll law')).toBeVisible();
    expect(await axeViolations(baseElement)).toEqual([]);
    await u.click(within(page).getByRole('button', { name: 'Back to suggestions' }));
    expect(await screen.findByRole('dialog', { name: 'Candidate matches' })).toBeInTheDocument();
    expect(api.getApi.mock.calls.filter(([url]) => url === '/vacancies/v1/suggestions')).toHaveLength(1);
  });

  it('counts mandatory JD criteria, caps skill previews at three, and filters below half before rounding', async () => {
    const roleFit = (covered: number, total: number): RoleFitSummary => ({
      requirementsStatus: 'ready',
      fitBand: covered * 2 >= total ? 'Good fit' : 'Partial fit',
      evidencedRequiredSkills: covered - 1, totalRequiredSkills: total - 2,
      evidencedPreferredSkills: 1, totalPreferredSkills: 1,
      experienceYears: 5, minExperienceYears: 3, experienceStatus: 'evidence_found',
      evidencedCertifications: 0, totalRequiredCertifications: 1,
      evidenceFoundCount: covered + 1, confirmationNeededCount: 0, missingCount: total - covered,
      criteria: [
        ...Array.from({ length: total - 2 }, (_, index): RoleFitSummary['criteria'][number] => ({
          key: `skill-${index}`, label: `Skill ${index + 1}`, kind: 'required_skill',
          status: index < covered - 1 ? 'evidence_found' : 'missing', detail: '', evidence: [],
        })),
        { key: 'experience', label: 'Experience', kind: 'experience', status: 'evidence_found', detail: '', evidence: [] },
        { key: 'certificate', label: 'Required certificate', kind: 'certification', status: 'missing', detail: '', evidence: [] },
        { key: 'preferred', label: 'Preferred skill', kind: 'preferred_skill', status: 'evidence_found', detail: '', evidence: [] },
      ],
    });
    const [heba, youssef] = mfx.suggestions.suggestions;
    serve({ '/vacancies/v1/suggestions': { ...mfx.suggestions, suggestions: [
      { ...youssef, roleFit: roleFit(50, 101) },
      { ...heba, roleFit: roleFit(5, 6) },
      { ...heba, candidate: { ...heba!.candidate, id: 'existing', name: 'Previously rejected' }, applicationId: 'app-rejected', roleFit: roleFit(5, 6) },
    ] } });
    renderAt('/vacancies/v1?drawer=suggest');
    const list = await screen.findByRole('list', { name: 'Suggestions' });
    expect(list.children).toHaveLength(1);
    expect(list).toHaveTextContent(/Heba Mansour.*83% JD fit.*Skill 1.*Skill 2.*Skill 3/);
    expect(list).not.toHaveTextContent(/Skill 4|Preferred skill|Youssef Nabil|Previously rejected/);
  });

  it('Add to this job → POST /applications; already applied shows the server message', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValueOnce({ id: 'new' }).mockRejectedValueOnce(new ApiError(409, 'Candidate Youssef Nabil has already applied to vacancy VAC-2026-0041.', undefined, { code: 'CONFLICT' }));
    renderAt('/vacancies/v1?drawer=matching');
    const d = await screen.findByRole('region', { name: 'Candidate matching' });
    await u.click(await within(d).findByRole('button', { name: 'Add Heba Mansour to this job' }));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/applications', { vacancyId: 'v1', candidateId: 'c-heba', source: 'Suggested from bank' }));
    expect(await within(d).findByText('Added to Applied')).toBeInTheDocument();
    await u.click(within(d).getByRole('button', { name: 'Add Youssef Nabil to this job' }));
    expect(await within(d).findByRole('alert')).toHaveTextContent('has already applied');
  });
  it('#23 409 APPLICATION_EXISTS links to the existing file', async () => {
    const u = userEvent.setup();
    serve({ '/applications@v1': { data: [{ id: 'app-heba', candidateId: 'c-heba', vacancyId: 'v1' }], total: 1 } });
    api.postApi.mockRejectedValueOnce(new ApiError(409, 'Candidate Heba Mansour has already applied to vacancy VAC-1.', { statusCode: 409, code: 'APPLICATION_EXISTS', message: 'x' }, { code: 'APPLICATION_EXISTS' }));
    renderAt('/vacancies/v1?drawer=matching');
    const d = await screen.findByRole('region', { name: 'Candidate matching' });
    await u.click(await within(d).findByRole('button', { name: 'Add Heba Mansour to this job' }));
    expect(await within(d).findByRole('link', { name: 'Already on this job · open the file' })).toHaveAttribute('href', `/applications/app-heba?returnTo=${encodeURIComponent('/vacancies/v1?drawer=matching')}`);
  });
  it('select 2–4 → Compare link to E24; held job disables Add', async () => {
    const u = userEvent.setup();
    serve({ '/vacancies/v1': jfx.jobDetail('On Hold') });
    renderAt('/vacancies/v1?drawer=matching');
    const d = await screen.findByRole('region', { name: 'Candidate matching' });
    expect(await within(d).findByRole('button', { name: 'Add Heba Mansour to this job' })).toBeDisabled();
    expect(within(d).queryByRole('link', { name: /Compare .* on skills/ })).not.toBeInTheDocument();
    await u.click(within(d).getByRole('checkbox', { name: 'Select Heba Mansour to compare' }));
    await u.click(within(d).getByRole('checkbox', { name: 'Select Youssef Nabil to compare' }));
    expect(within(d).getByRole('link', { name: 'Compare 2 on skills' })).toHaveAttribute('href', '/candidates/compare?job=v1&ids=c-heba,c-youssef');
  });
  it('403 NOT_JOB_OWNER → clear message', async () => {
    serve({ '/vacancies/v1/suggestions': new ApiError(403, 'Only the job owner, their manager or a full-access user can suggest or compare for this job.', undefined, { code: 'FORBIDDEN' }) });
    renderAt('/vacancies/v1?drawer=suggest');
    expect(await screen.findByText('Suggestions are restricted for this job')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View full matching' })).not.toBeInTheDocument();
  });
  it('retries a failed request and shows the clean empty state', async () => {
    const u = userEvent.setup();
    serve({ '/vacancies/v1/suggestions': new ApiError(500, 'Unavailable') });
    renderAt('/vacancies/v1?drawer=suggest');
    const d = await screen.findByRole('dialog');
    expect(await within(d).findByRole('alert')).toHaveTextContent('Unavailable');
    serve({ '/vacancies/v1/suggestions': { ...mfx.suggestions, suggestions: [] } });
    await u.click(within(d).getByRole('button', { name: 'Try again' }));
    expect(await within(d).findByText('No new candidate matches')).toBeInTheDocument();
  });
});

describe('E23 Candidates', () => {
  it('active applications only (no Joined), allowlisted columns, no contact/pay; axe', async () => {
    const { container } = renderAt('/candidates');
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent(/Ahmed Embaby.*6 yrs · Laravel, HRIS.*HRIS Developer.*Interview.*LinkedIn.*Mariam Farag.*Scorecard missing/);
    expect(rows[3]).toHaveTextContent('Follow-up due 7 Oct 2026');
    expect(within(rows[0]).getByRole('link', { name: 'Ahmed Embaby' })).toHaveAttribute('href', '/applications/a7?returnTo=%2Fcandidates');
    expect(container.textContent).not.toMatch(NO_PAY);
    expect(container.textContent).not.toMatch(NO_PII);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('next action follows the stage when the list sends a past activity label', async () => {
    serve({
      '/applications': {
        data: [
          { id: 'n1', candidateId: 'c1', vacancyId: 'v1', stage: 'Screening', source: 'LinkedIn', positionTitle: 'HRIS Developer', primaryRecruiterName: 'Mariam Farag', lastActivityLabel: 'Note added', candidate: { firstName: 'Nour', lastName: 'Ali', currentTitle: 'Nurse', experienceYears: 4 }, gates: [{ gate: 'screen-note', code: 'SCREEN_NOTE', met: false, missing: ['note'] }] },
          { id: 'n2', candidateId: 'c2', vacancyId: 'v1', stage: 'Interview', source: 'LinkedIn', positionTitle: 'HRIS Developer', primaryRecruiterName: 'Mariam Farag', lastActivityLabel: 'Moved to Screening', candidate: { firstName: 'Heba', lastName: 'Salah', currentTitle: 'Nurse', experienceYears: 5 }, gates: [{ gate: 'scorecard', code: 'SCORECARD', met: false, missing: [] }] },
          { id: 'n3', candidateId: 'c3', vacancyId: 'v1', stage: 'Offer', source: 'LinkedIn', positionTitle: 'HRIS Developer', primaryRecruiterName: 'Mariam Farag', lastActivityLabel: 'Application updated', candidate: { firstName: 'Lina', lastName: 'Hassan', currentTitle: 'Analyst', experienceYears: 6 }, gates: [] },
        ],
        total: 3,
      },
    });
    renderAt('/candidates');
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Log screen');
    expect(rows[1]).toHaveTextContent('Schedule interview');
    expect(rows[2]).toHaveTextContent('Draft offer');
    expect(table).not.toHaveTextContent('Note added');
    expect(table).not.toHaveTextContent('Moved to Screening');
    expect(table).not.toHaveTextContent('Application updated');
  });
  it('compares two candidates on the same job without asking for a target job', async () => {
    const u = userEvent.setup();
    renderAt('/candidates');
    await screen.findByRole('table');
    await u.click(screen.getByRole('checkbox', { name: 'Select Ahmed Embaby (HRIS Developer)' }));
    const selected = screen.getByRole('group', { name: 'Compare candidates' });
    expect(within(selected).getByRole('button', { name: 'Compare candidates' })).toBeDisabled();
    expect(within(selected).getByRole('status')).toHaveTextContent('Select at least two different candidates.');
    await u.click(screen.getByRole('checkbox', { name: 'Select Nourhan Sami (HRIS Developer)' }));
    expect(within(selected).queryByRole('combobox', { name: 'Compare against' })).not.toBeInTheDocument();
    expect(within(selected).getByRole('link', { name: 'Compare 2 candidates' })).toHaveAttribute('href', '/candidates/compare?job=v1&ids=c-a7,c-a4');
    expect(screen.getByText('5 applications · 2 selected')).toBeInTheDocument();
    await u.click(within(selected).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('group', { name: 'Compare candidates' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Search people')).toHaveFocus();
    expect(screen.getByRole('checkbox', { name: 'Select Ahmed Embaby (HRIS Developer)' })).not.toBeChecked();
  });

  it('lets a manager pick a comparison job for mixed selections and restores both applications on return', async () => {
    const u = userEvent.setup();
    shell.value = { seat: 'manager' };
    try {
      renderAt('/candidates');
      await screen.findByRole('table');
      await u.click(screen.getByRole('checkbox', { name: 'Select Ahmed Embaby (HRIS Developer)' }));
      await u.click(screen.getByRole('checkbox', { name: 'Select Ahmed Saleh (Laravel Backend Engineer)' }));
      const selected = screen.getByRole('group', { name: 'Compare candidates' });
      const target = within(selected).getByRole('combobox', { name: 'Compare against' });
      expect(within(selected).getByRole('button', { name: 'Compare 2 candidates' })).toBeDisabled();
      expect(within(target).getByRole('option', { name: 'Laravel Backend Engineer' })).toHaveValue('v2');
      await u.selectOptions(target, 'v1');
      await u.click(within(selected).getByRole('link', { name: 'Compare 2 candidates' }));
      await screen.findByRole('heading', { name: 'Compare on skills — HRIS Developer' });
      expect(api.getApi).toHaveBeenCalledWith('/vacancies/v1/compare?candidateIds=c-a7,c-b2');
      await u.click(screen.getByRole('link', { name: 'Back to Candidates' }));
      await screen.findByRole('table');
      expect(screen.getByRole('checkbox', { name: 'Select Ahmed Embaby (HRIS Developer)' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select Ahmed Saleh (Laravel Backend Engineer)' })).toBeChecked();
    } finally {
      shell.value = null;
    }
  });
  it('filters + Bank tab (search to /candidates, no contact/pay)', async () => {
    const u = userEvent.setup();
    const { container } = renderAt('/candidates');
    await screen.findByRole('table');
    await u.selectOptions(screen.getByLabelText('Job'), 'v2');
    expect(screen.getAllByRole('row')).toHaveLength(2);
    screen.getByRole('tab', { name: 'Active applications' }).focus();
    await u.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Bank', selected: true })).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: 'Bank' })).toBeInTheDocument();
    expect(screen.getByTestId('loc')).toHaveTextContent('/candidates?tab=bank');
    expect(await screen.findByText('Heba Mansour')).toBeInTheDocument();
    expect(api.getApi).toHaveBeenCalledWith('/candidates?pageSize=100&page=1&status=Active');
    await u.type(screen.getByLabelText('Search people'), 'heba');
    await waitFor(() => expect(api.getApi).toHaveBeenCalledWith('/candidates?pageSize=100&page=1&status=Active&search=heba'));
    expect(container.textContent).not.toMatch(NO_PAY);
    expect(container.textContent).not.toMatch(NO_PII);
  });
});

describe('E24 Compare on skills', () => {
  it('evidence or written gap per cell; Open file + Reject (danger-outline) links; no %/score; axe', async () => {
    serve({ '/applications@v1': mfx.myApplications });
    const { container } = renderAt('/candidates/compare?job=v1&ids=c-a7,c-a4');
    expect(await screen.findByRole('heading', { name: 'Compare on skills — HRIS Developer' })).toBeInTheDocument();
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[1]).toHaveTextContent(/HRIS.*Maintained in-house HRIS modules.*CV · 30 Sept 2026|HRIS.*Maintained in-house HRIS modules.*CV · 30 Sep 2026/);
    expect(rows[2]).toHaveTextContent('Has Payroll on the profile — no evidence yet.');
    expect(rows[3]).toHaveTextContent('No Oracle on the profile.');
    expect(rows[4]).toHaveTextContent(/Notice period.*30 days.*screening.*Immediately.*profile/);
    expect(rows[5]).toHaveTextContent(/Fit note.*“Strong Laravel; HRIS from leave\/attendance only\.”.*Mariam Farag.*Not recorded\./);
    expect(screen.getByRole('link', { name: 'Back to Candidates' })).toHaveAttribute('href', '/candidates?job=v1&ids=c-a7,c-a4');
    expect(screen.getAllByRole('link', { name: 'Open file' })[0]).toHaveAttribute('href', `/applications/a7?returnTo=${encodeURIComponent('/candidates/compare?job=v1&ids=c-a7,c-a4')}`);
    const rej = screen.getAllByRole('link', { name: 'Reject for HRIS Developer' })[0];
    expect(rej).toHaveAttribute('href', `/applications/a7?drawer=reject&returnTo=${encodeURIComponent('/candidates/compare?job=v1&ids=c-a7,c-a4')}`);
    expect(rej.className).toMatch(/danger-outline/);
    expect(container.textContent).not.toMatch(NO_SCORE);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('preserves filters and selected candidate IDs from Candidates through Compare and Back to Candidates', async () => {
    const u = userEvent.setup();
    const bothInterviewLinkedIn = {
      data: mfx.myApplications.data.map((row) =>
        row.candidateId === 'c-a4' ? { ...row, stage: 'Interview', source: 'LinkedIn' } : row,
      ),
    };
    serve({ '/applications': bothInterviewLinkedIn, '/applications@v1': bothInterviewLinkedIn });
    renderAt('/candidates?search=HRIS&job=v1&source=LinkedIn&stage=Interview');
    await screen.findByRole('table');
    await u.click(screen.getByRole('checkbox', { name: 'Select Ahmed Embaby (HRIS Developer)' }));
    await u.click(screen.getByRole('checkbox', { name: 'Select Nourhan Sami (HRIS Developer)' }));
    const compareBtn = screen.getByRole('link', { name: 'Compare 2 candidates' });
    const compareUrl = '/candidates/compare?job=v1&ids=c-a7,c-a4&search=HRIS&source=LinkedIn&stage=Interview';
    expect(compareBtn).toHaveAttribute('href', compareUrl);
    await u.click(compareBtn);
    expect(await screen.findByRole('heading', { name: 'Compare on skills — HRIS Developer' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open file' })[0]).toHaveAttribute(
      'href',
      `/applications/a7?returnTo=${encodeURIComponent(compareUrl)}`,
    );
    const backLink = screen.getByRole('link', { name: 'Back to Candidates' });
    expect(backLink).toHaveAttribute(
      'href',
      '/candidates?search=HRIS&job=v1&source=LinkedIn&stage=Interview&ids=c-a7,c-a4',
    );
    await u.click(backLink);
    await screen.findByRole('table');
    expect(screen.getByLabelText('Search people')).toHaveValue('HRIS');
    expect(screen.getByLabelText('Job')).toHaveValue('v1');
    expect(screen.getByLabelText('Source')).toHaveValue('LinkedIn');
    expect(screen.getByLabelText('Stage')).toHaveValue('Interview');
    expect(screen.getByRole('checkbox', { name: 'Select Ahmed Embaby (HRIS Developer)' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Nourhan Sami (HRIS Developer)' })).toBeChecked();
  });
  it('bad count → COMPARE_COUNT message without calling the API; 403 → forbidden', async () => {
    const { unmount } = renderAt('/candidates/compare?job=v1&ids=c-a7');
    expect(await screen.findByText('Compare 2 to 4 candidates on one job.')).toBeInTheDocument();
    expect(api.getApi).not.toHaveBeenCalled();
    unmount();
    serve({ '/vacancies/v1/compare': new ApiError(403, 'Only the job owner, their manager or a full-access user can suggest or compare for this job.', undefined, { code: 'FORBIDDEN' }) });
    renderAt('/candidates/compare?job=v1&ids=c-a7,c-a4');
    expect(await screen.findByText(/Only the job owner, their manager/)).toBeInTheDocument();
  });
  // Meeting notes 2026-11-25 (item 2): candidate nationality vs the job's preference (soft signal).
  it('shows nationality as an info row and the job preference as a soft signal only', async () => {
    serve({
      '/applications@v1': mfx.myApplications,
      '/vacancies/v1/compare': {
        ...mfx.compare,
        nationalityPreference: ['Egyptian'],
        infoRows: [
          ...mfx.compare.infoRows,
          {
            key: 'nationality', label: 'Nationality',
            cells: [
              { candidateId: 'c-a7', value: 'Egyptian', source: 'profile' },
              { candidateId: 'c-a4', value: null, source: null },
            ],
          },
        ],
      },
    });
    renderAt('/candidates/compare?job=v1&ids=c-a7,c-a4');
    expect(await screen.findByRole('heading', { name: 'Compare on skills — HRIS Developer' })).toBeInTheDocument();
    expect(screen.getByText(/Nationality preference \(soft signal only\): Egyptian\./)).toBeInTheDocument();
    const table = screen.getByRole('table');
    const row = within(table).getAllByRole('row').find((r) => r.textContent?.includes('Nationality'));
    expect(row).toBeDefined();
    expect(row).toHaveTextContent(/Nationality.*Egyptian.*Not recorded\./);
    expect(row).toHaveTextContent('Candidate profile · soft signal only');
  });
});

describe('/candidates routes', () => {
  const r = (el: React.ReactElement) => render(<MemoryRouter><Suspense fallback="…">{el}</Suspense></MemoryRouter>);
  it('E23/E24 for the Employee seat', async () => {
    shell.value = { seat: 'employee' }; r(<CandidatesListRoute />);
    expect(await screen.findByRole('heading', { name: 'Candidates' })).toBeInTheDocument();
    shell.value = null;
  });
});
