import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { jobDetail, noDup } from '../../api/__fixtures__/jobs';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postFormDataApi: vi.fn(), postApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
import { ImportCvsDrawer } from '../ImportCvsDrawer';

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  api.getApi.mockResolvedValue([]);
  api.postApi.mockImplementation(async (path: string) => {
    if (path === '/candidates/duplicate-check') return noDup;
    if (path.endsWith('/evaluate-fit')) {
      return {
        fitBand: 'Partial fit',
        requirementsStatus: 'ok',
        requiredTotal: 3,
        requiredMatched: 1,
        preferredTotal: 0,
        preferredMatched: 0,
        evidenceFoundCount: 1,
        confirmationNeededCount: 0,
        missingCount: 2,
        criteria: [
          { key: 'skill:icu', label: 'ICU', kind: 'required_skill', status: 'evidence_found', source: 'cv', detail: 'Matched' },
          { key: 'skill:acls', label: 'ACLS', kind: 'required_skill', status: 'missing', source: null, detail: 'Missing' },
        ],
      };
    }
    return {};
  });
});

it.each([500, 503])('reports HTTP %s as a processing failure and retries the same file successfully', async (status) => {
  const u = userEvent.setup();
  api.postFormDataApi.mockRejectedValueOnce(new ApiError(status, 'Processing is temporarily unavailable.', undefined,
    { code: status === 503 ? 'INTEGRATION_UNAVAILABLE' : 'INTERNAL_ERROR', retryable: true }))
    .mockResolvedValueOnce({ firstName: 'Test', lastName: 'Applicant', email: 'test@example.com' });
  render(<MemoryRouter><ImportCvsDrawer job={{ ...jobDetail(), status: 'Open', assignments: [] }} onClose={vi.fn()} onDone={vi.fn()} /></MemoryRouter>);
  const d = screen.getByRole('dialog');
  await u.upload(within(d).getByLabelText(/Drop CVs or/), new File(['synthetic'], 'synthetic.pdf', { type: 'application/pdf' }));
  const list = within(d).getByRole('list', { name: 'CVs' });
  const row = await within(list).findByRole('listitem');
  await waitFor(() => expect(row).toHaveTextContent('Failed'));
  expect(row).not.toHaveTextContent('Unreadable');
  expect(within(row).getByRole('alert')).toHaveTextContent('Processing is temporarily unavailable.');
  await u.click(within(row).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(row).toHaveTextContent('Parsed'));
  await u.selectOptions(within(d).getByLabelText('Batch source'), 'LinkedIn');
  expect(within(d).getByRole('button', { name: 'Confirm & save (1)' })).toBeEnabled();
  expect(api.postFormDataApi).toHaveBeenCalledTimes(2);
  expect(api.postApi.mock.calls.some(([path]) => path === '/candidates/duplicate-check')).toBe(true);
});

it('keeps a real invalid-file response distinct from a processing outage and offers replace or manual entry', async () => {
  const u = userEvent.setup();
  api.postFormDataApi.mockRejectedValueOnce(new ApiError(400, 'No readable text. Upload a text PDF.', undefined, { code: 'FILE_INVALID' }));
  render(<MemoryRouter><ImportCvsDrawer job={{ ...jobDetail(), status: 'Open', assignments: [] }} onClose={vi.fn()} onDone={vi.fn()} /></MemoryRouter>);
  const d = screen.getByRole('dialog');
  await u.upload(within(d).getByLabelText(/Drop CVs or/), new File(['synthetic'], 'scan.pdf', { type: 'application/pdf' }));
  const list = within(d).getByRole('list', { name: 'CVs' });
  await waitFor(() => expect(within(list).getByRole('listitem')).toHaveTextContent('Unreadable'));
  expect(within(d).getByRole('button', { name: 'Replace file' })).toBeInTheDocument();
  expect(within(d).getByRole('button', { name: 'Enter details manually (keep CV)' })).toBeInTheDocument();
  expect(within(d).getByRole('button', { name: 'Confirm & save (0)' })).toBeDisabled();

  await u.click(within(d).getByRole('button', { name: 'Enter details manually (keep CV)' }));
  expect(await within(d).findByText('Manual entry (CV attached)')).toBeInTheDocument();
});

it('evaluates role fit without %, keeps missing requirements read-only, enforces referral name, and submits validated payload', async () => {
  const u = userEvent.setup();
  api.postFormDataApi
    .mockResolvedValueOnce({
      firstName: 'Salma',
      lastName: 'Mansour',
      email: 'salma.mansour@example.com',
      phone: '+971501234567',
      title: 'ICU Registered Nurse',
      experienceYears: 5,
      skills: ['icu', 'ecg', 'Critical Care'],
      clinicalDomain: 'Critical Care & ICU',
      parsingQuality: 'high',
      parserSource: 'local',
    })
    .mockResolvedValueOnce({ id: 'doc-1' });
  api.postApi.mockImplementation(async (path: string, body?: { skills?: string[] }) => {
    if (path === '/candidates/duplicate-check') return noDup;
    if (path.endsWith('/evaluate-fit')) {
      const hasAcls = (body?.skills ?? []).some((s) => s.toLowerCase() === 'acls');
      return {
        fitBand: hasAcls ? 'Strong fit' : 'Partial fit',
        requirementsStatus: 'ok',
        requiredTotal: 3,
        requiredMatched: hasAcls ? 3 : 2,
        preferredTotal: 0,
        preferredMatched: 0,
        evidenceFoundCount: hasAcls ? 3 : 2,
        confirmationNeededCount: 0,
        missingCount: hasAcls ? 0 : 1,
        criteria: [
          { key: 'skill:icu', label: 'ICU', kind: 'required_skill', status: 'evidence_found', source: 'cv', detail: 'Matched' },
          { key: 'skill:critical_care', label: 'Critical Care', kind: 'required_skill', status: 'evidence_found', source: 'cv', detail: 'Matched' },
          hasAcls
            ? { key: 'skill:acls', label: 'ACLS', kind: 'required_skill', status: 'evidence_found', source: 'recruiter', detail: 'Recruiter confirmed' }
            : { key: 'skill:acls', label: 'ACLS', kind: 'required_skill', status: 'missing', source: null, detail: 'Missing' },
        ],
      };
    }
    if (path === '/candidates') return { id: 'cand-new-1' };
    if (path === '/applications') return { id: 'app-new-1' };
    return {};
  });

  const jobWithCriteria = {
    ...jobDetail(),
    status: 'Open' as const,
    assignments: [],
    minExperienceYears: 3,
    requiredSkills: ['ICU', 'ACLS', 'Critical Care'],
  };

  render(<MemoryRouter><ImportCvsDrawer job={jobWithCriteria} onClose={vi.fn()} onDone={vi.fn()} /></MemoryRouter>);
  const d = screen.getByRole('dialog');

  // Target job criteria visible before upload
  expect(d).toHaveTextContent('Vacancy Requirements');
  expect(d).toHaveTextContent('3+ years');

  await u.upload(within(d).getByLabelText(/Drop CVs or/), new File(['synthetic'], 'salma-icu.pdf', { type: 'application/pdf' }));
  const list = within(d).getByRole('list', { name: 'CVs' });
  const row = await within(list).findByRole('listitem');
  await waitFor(() => expect(row).toHaveTextContent('Role Fit Evaluation'));

  // Zero numeric percentage anywhere in drawer
  expect(d.textContent).not.toMatch(/\d\s?%/);
  expect(row).toHaveTextContent('✓ ICU');
  expect(row).toHaveTextContent('− ACLS');

  // Inline edit extracted name; missing requirement pill must NOT be a clickable suggestion that adds ACLS automatically
  await u.click(within(row).getByRole('button', { name: 'Edit detected data' }));
  expect(row).toHaveTextContent('Skills & evidence');
  expect(row).toHaveTextContent('ECG');
  expect(within(row).queryByRole('button', { name: 'ACLS' })).not.toBeInTheDocument();

  const firstNameInput = within(row).getByLabelText('First name');
  await u.clear(firstNameInput);
  await u.type(firstNameInput, 'Dr. Salma');

  // Comma-separated multi-skill addition with explicit recruiter evidence source
  const addSkillInput = within(row).getByLabelText('Add skill');
  await u.type(addSkillInput, 'bls, ACLS');
  await u.click(within(row).getByRole('button', { name: 'Add skill with evidence' }));

  // Role fit recalculates live on server
  await waitFor(() => expect(row).toHaveTextContent('✓ ACLS'));
  expect(row).toHaveTextContent('BLS');
  expect(row).toHaveTextContent('Strong fit');

  // Source Referral requires referrer name before saving
  await u.selectOptions(within(row).getByLabelText(/^Candidate source/i), 'Referral');
  expect(within(d).getByRole('button', { name: 'Confirm & save (0)' })).toBeDisabled();
  await u.type(within(row).getByLabelText(/Referrer name/i), 'Dr. Tarek');
  expect(within(d).getByRole('button', { name: 'Confirm & save (1)' })).toBeEnabled();

  await u.click(within(d).getByRole('button', { name: 'Confirm & save (1)' }));
  await waitFor(() => expect(row).toHaveTextContent('Saved — ready for Screening.'));

  const createCall = api.postApi.mock.calls.find(([path]) => path === '/candidates');
  expect(createCall).toBeTruthy();
  expect(createCall?.[1]).toMatchObject({
    firstName: 'Dr. Salma',
    lastName: 'Mansour',
    email: 'salma.mansour@example.com',
    source: 'Referral',
    referrerName: 'Dr. Tarek',
    skills: expect.arrayContaining(['ICU', 'ECG', 'Critical Care', 'BLS', 'ACLS']),
  });
});

it('blocks save on identity conflict when email and phone point to different people until edited and rechecked', async () => {
  const u = userEvent.setup();
  api.postFormDataApi.mockResolvedValueOnce({
    firstName: 'Amira',
    lastName: 'Adel',
    email: 'amira@example.com',
    phone: '+201009998888',
  });
  api.postApi.mockImplementation(async (path: string, body?: { email?: string }) => {
    if (path === '/candidates/duplicate-check') {
      if (body?.email === 'amira.fixed@example.com') return noDup;
      return {
        normalized: { email: 'amira@example.com', phone: '201009998888' },
        isDuplicate: true,
        identityConflict: true,
        matches: [
          { candidateId: 'c-1', candidateCode: 'CAN-1', name: 'Amira Email', status: 'Active', matchedBy: ['email'] },
          { candidateId: 'c-2', candidateCode: 'CAN-2', name: 'Hoda Phone', status: 'Active', matchedBy: ['phone'] },
        ],
      };
    }
    return {};
  });

  render(<MemoryRouter><ImportCvsDrawer job={{ ...jobDetail(), status: 'Open', assignments: [] }} onClose={vi.fn()} onDone={vi.fn()} /></MemoryRouter>);
  const d = screen.getByRole('dialog');
  await u.upload(within(d).getByLabelText(/Drop CVs or/), new File(['synthetic'], 'conflict.pdf', { type: 'application/pdf' }));

  const list = within(d).getByRole('list', { name: 'CVs' });
  const row = await within(list).findByRole('listitem');
  await waitFor(() => expect(row).toHaveTextContent('Identity conflict'));
  expect(within(row).queryByLabelText(/^Candidate source/i)).not.toBeInTheDocument();
  expect(within(d).getByRole('button', { name: 'Confirm & save (0)' })).toBeDisabled();

  await u.click(within(row).getByRole('button', { name: 'Edit detected data' }));
  const emailInput = within(row).getByLabelText('Email');
  await u.clear(emailInput);
  await u.type(emailInput, 'amira.fixed@example.com');
  await u.click(within(row).getByRole('button', { name: 'Re-check duplicate' }));

  await waitFor(() => expect(within(row).getByLabelText(/^Candidate source/i)).toBeInTheDocument());
  await u.selectOptions(within(row).getByLabelText(/^Candidate source/i), 'LinkedIn');
  await waitFor(() => expect(within(d).getByRole('button', { name: 'Confirm & save (1)' })).toBeEnabled());
});
