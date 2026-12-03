import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadCvPageV2 } from '../UploadCvPageV2';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), postFormDataApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'me', displayName: 'Mariam Farag', roles: [{ code: 'RECRUITER' }] } }),
}));

const jobPayload = {
  id: 'v-icu',
  vacancyCode: 'VAC-2026-099',
  status: 'Open',
  approvedHeadcount: 2,
  joinedHeadcount: 0,
  department: 'Critical Care',
  branch: { id: 'b1', name: 'SGH Riyadh' },
  position: { id: 'p1', title: 'ICU Nurse' },
  requiredSkills: ['ICU Care', 'Ventilator Management'],
};

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getApi.mockImplementation(async (path: string) => {
    if (path === '/vacancies/v-icu') return structuredClone(jobPayload);
    if (path.startsWith('/applications?')) return { data: [], total: 0 };
    return {};
  });
});

describe('Full-page CV upload', () => {
  it('uses guided intake on a job even with a saved batch URL', async () => {
    render(
      <MemoryRouter initialEntries={['/vacancies/v-icu/upload-cv?mode=batch']}>
        <Routes><Route path="/vacancies/:id/upload-cv" element={<UploadCvPageV2 />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: /Upload CVs — ICU Nurse/i })).toBeInTheDocument();
    const input = screen.getByLabelText('Choose CV file for intake engine');
    expect(input).not.toHaveAttribute('multiple');
    expect(screen.queryByRole('tab', { name: /Batch Upload/ })).not.toBeInTheDocument();
  });

  it('tracks a mixed batch, reviews and edits certifications, and saves the valid CV', async () => {
    const u = userEvent.setup();
    api.postFormDataApi.mockImplementation(async (path: string) => {
      if (path === '/resume/parse') {
        return {
          firstName: 'Laila',
          lastName: 'Nasser',
          email: 'laila@example.com',
          phone: '+966501234567',
          title: 'ICU Nurse',
          experienceYears: 5,
          skills: ['ICU Care'],
          certifications: ['BLS — AHA (2025)'],
          rawText: 'ICU Care BLS AHA 2025',
        };
      }
      if (path === '/documents/upload') return { id: 'doc-1' };
      return {};
    });
    api.postApi.mockImplementation(async (path: string) => {
      if (path === '/candidates/duplicate-check') return { normalized: { email: 'laila@example.com', phone: '+966501234567' }, isDuplicate: false, matches: [] };
      if (path === '/candidates') return { id: 'cand-new' };
      return {};
    });

    document.documentElement.setAttribute('data-ui', 'v2');
    render(
      <MemoryRouter initialEntries={['/candidates/upload-cv?mode=batch&job=v-icu']}>
        <Routes>
          <Route path="/candidates/upload-cv" element={<UploadCvPageV2 />} />
          <Route path="/vacancies/:id" element={<p>Back on pipeline</p>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: /CV Intake & Profile Extraction/i })).toBeInTheDocument();

    const fileInput = screen.getByLabelText(/Drop CVs or/) as HTMLInputElement;
    expect(fileInput).toHaveAttribute('multiple');
    expect(screen.queryByRole('combobox', { name: 'Target job' })).not.toBeInTheDocument();
    const validFile = new File(['cv bytes'], 'laila.pdf', { type: 'application/pdf' });
    const badFile = new File(['zip'], 'archive.zip', { type: 'application/zip' });
    fireEvent.change(fileInput, { target: { files: [validFile, badFile] } });

    expect(await screen.findByText('BLS — AHA (2025)')).toBeInTheDocument();
    expect(screen.getByText(/Not a PDF or Word file/i)).toBeInTheDocument();
    const progress = screen.getByRole('status', { name: 'CV batch progress' });
    expect(progress).toHaveTextContent('2 CVs');
    expect(progress).toHaveTextContent('0 ready to save');
    expect(screen.getByText('Complete intake details')).toBeInTheDocument();

    // Edit and add a certification before commit
    await u.click(screen.getByRole('button', { name: /Edit detected data/i }));
    await u.type(screen.getByLabelText(/^Add certification/i), 'ACLS — 2026');
    await u.click(screen.getByRole('button', { name: 'Add certification' }));
    expect(screen.getAllByText('ACLS — 2026').length).toBeGreaterThan(0);

    await u.selectOptions(screen.getByLabelText(/^Candidate source/i), 'LinkedIn');
    expect(progress).toHaveTextContent('1 ready to save');
    expect(screen.getByText('Ready to save')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /Confirm & save \(1\)/i }));
    await waitFor(() => {
      expect(api.postApi).toHaveBeenCalledWith(
        '/candidates',
        expect.objectContaining({
          certifications: ['BLS — AHA (2025)', 'ACLS — 2026'],
          source: 'LinkedIn',
        }),
      );
    });
    expect(progress).toHaveTextContent('1 saved');
    expect(api.postApi).not.toHaveBeenCalledWith('/applications', expect.anything());
    expect(screen.queryByRole('link', { name: /Open screening form/i })).not.toBeInTheDocument();
  });

  it('blocks saving while identity is checked and marks a reusable bank match ready', async () => {
    const user = userEvent.setup();
    let resolveIdentity!: (value: object) => void;
    api.postFormDataApi.mockResolvedValue({ firstName: 'Laila', email: 'laila@example.com' });
    api.postApi.mockImplementation(async (path: string) => {
      if (path === '/candidates/duplicate-check') return new Promise((resolve) => { resolveIdentity = resolve; });
      return {};
    });
    render(
      <MemoryRouter initialEntries={['/candidates/upload-cv?mode=batch&job=v-icu']}>
        <Routes><Route path="/candidates/upload-cv" element={<UploadCvPageV2 />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: /CV Intake & Profile Extraction/i });
    fireEvent.change(document.getElementById('cv-files')!, {
      target: { files: [new File(['cv bytes'], 'laila.pdf', { type: 'application/pdf' })] },
    });

    expect(await screen.findByText('Checking identity', { exact: true })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/^Candidate source/i), 'LinkedIn');
    expect(screen.getByRole('button', { name: 'Confirm & save (0)' })).toBeDisabled();

    resolveIdentity({
      normalized: { email: 'laila@example.com', phone: null },
      isDuplicate: true,
      matches: [{ candidateId: 'cand-1', candidateCode: 'C-1', name: 'Laila', status: 'Active', matchedBy: ['email'] }],
    });
    expect(await screen.findByText('Bank match')).toBeInTheDocument();
    expect(screen.getByText('Ready to save')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm & save (1)' })).toBeEnabled();
  });

  it('opens Guided Intake Studio by default on /candidates/upload-cv with 4-stage flow, clinical intelligence, spoken languages, and copyable code', async () => {
    const u = userEvent.setup();
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/vacancies')) return { data: [jobPayload] };
      if (path.startsWith('/candidates/import/jobs')) return { data: [], total: 0 };
      if (path.startsWith('/master-data/catalog/candidate-sources')) return ['LinkedIn', 'Employee Referral'];
      if (path.startsWith('/master-data/catalog/nationalities')) return ['Saudi', 'Egyptian'];
      if (path.startsWith('/master-data/catalog/rejection-reasons')) return ['Insufficient clinical experience'];
      return {};
    });
    api.postFormDataApi.mockImplementation(async (path: string) => {
      if (path === '/resume/parse') {
        return {
          firstName: 'Tariq',
          lastName: 'Mansoor',
          email: 'tariq@example.com',
          phone: '+966501112233',
          title: 'Senior ICU Nurse',
          experienceYears: 6,
          location: 'Riyadh',
          clinicalDomain: 'Critical Care',
          skills: ['ICU Care', 'icu care', 'Ventilator Management', 'Development:'],
          certifications: ['SCFHS'],
          languages: ['Arabic', 'English'],
          rawText: 'Tariq Mansoor ICU Care Ventilator Management SCFHS',
          parsingQuality: 'high',
          parserSource: 'affinda',
        };
      }
      if (path === '/documents/upload') return { id: 'doc-tariq' };
      return {};
    });
    api.postApi.mockImplementation(async (path: string, body: unknown) => {
      if (path === '/candidates/duplicate-check') return { normalized: { email: 'tariq@example.com', phone: '+966501112233' }, isDuplicate: false, matches: [] };
      if (path === '/candidates') return { id: 'cand-tariq', candidateCode: 'CAN-2026-88', ...(body as object) };
      if (path === '/applications') return { id: 'app-tariq' };
      return {};
    });

    document.documentElement.setAttribute('data-ui', 'v2');
    render(
      <MemoryRouter initialEntries={['/candidates/upload-cv']}>
        <Routes>
          <Route path="/candidates/upload-cv" element={<UploadCvPageV2 />} />
          <Route path="/candidates" element={<p>Back on candidates</p>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: /CV Intake & Profile Extraction/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Guided Intake Studio/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Recent Intake Batches')).toBeInTheDocument();

    const fileInput = screen.getByLabelText('Choose CV file for intake engine') as HTMLInputElement;
    await u.upload(fileInput, new File(['pdf'], 'tariq.pdf', { type: 'application/pdf' }));

    expect(await screen.findByRole('heading', { name: 'Tariq Mansoor' })).toBeInTheDocument();
    expect(screen.getByText('AI Clinical Domain')).toBeInTheDocument();
    expect(screen.getByText('Parsing Fidelity')).toBeInTheDocument();
    expect(screen.getByLabelText('Spoken languages list')).toHaveTextContent('Arabic');
    await u.click(screen.getByRole('button', { name: 'Rate Arabic 5 of 5 (Native)' }));
    await u.type(screen.getByLabelText('Add spoken language'), 'French');
    await u.click(screen.getByRole('button', { name: 'New language 3 of 5 (Intermediate)' }));
    await u.click(screen.getByRole('button', { name: 'Add language' }));
    expect(screen.getByLabelText('Spoken languages list')).toHaveTextContent('5/5 · Native');
    expect(screen.getByLabelText('Spoken languages list')).toHaveTextContent('3/5 · Intermediate');
    expect(screen.getAllByRole('button', { name: 'Remove skill ICU Care' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Remove skill Development/ })).not.toBeInTheDocument();
    const nationality = screen.getByRole('combobox', { name: 'Nationality (optional)' });
    await u.type(nationality, 'brazil');
    expect(screen.getByRole('option', { name: 'Brazil' })).toBeInTheDocument();
    await u.keyboard('{ArrowDown}{Enter}');
    expect(nationality).toHaveValue('Brazil');

    await u.click(screen.getByRole('button', { name: /Refresh domain & summary/i }));
    expect(await screen.findByText(/AI clinical domain & summary refreshed/i)).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: /Validate & View Job Fit/i }));
    expect(await screen.findByText('Verified unique')).toBeInTheDocument();
    expect(screen.getByText(/4-Criteria Fit Breakdown/i)).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: /Confirm & Apply to ICU Nurse/i }));
    expect(await screen.findByText('CAN-2026-88')).toBeInTheDocument();
    expect(api.postApi).toHaveBeenCalledWith('/candidates', expect.objectContaining({
      nationality: 'Brazil',
      skills: ['ICU Care', 'Ventilator Management'],
      languages: ['Arabic (5/5 · Native)', 'English', 'French (3/5 · Intermediate)'],
    }));
    expect(screen.getByRole('link', { name: /Open screening form/i })).toHaveAttribute(
      'href',
      expect.stringContaining('/applications/app-tariq/screening'),
    );
  });
});
