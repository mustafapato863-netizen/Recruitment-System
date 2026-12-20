import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import { CandidateProfileV2 } from '../CandidateProfileV2';

const authState = vi.hoisted(() => ({
  roles: [{ code: 'RECRUITER', name: 'Recruiter' }],
  permissions: ['CANDIDATE_VIEW', 'CANDIDATE_EDIT', 'APPLICATION_VIEW', 'APPLICATION_CREATE', 'VACANCY_VIEW'],
}));

vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'me',
      displayName: 'Mariam Farag',
      email: 'mariam@x.test',
      seat: 'employee',
      roles: authState.roles,
      permissions: authState.permissions,
    },
    isLoading: false,
    login: async () => {},
    logout: async () => {},
    refreshUser: async () => {},
  }),
}));

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn(), deleteApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));

const emptyActivities = {
  completed: 0, completedByMe: 0, pending: 0, overdue: 0,
  lastActivityAt: null, nextFollowUpAt: null, byKind: {}, byRecruiter: [],
  entries: [], totalEntries: 0, page: 1, pageSize: 20,
};

const skillNames = Array.from({ length: 20 }, (_, i) => `Skill ${String(i + 1).padStart(2, '0')}`);

function candidate(skills: string[]) {
  return {
    id: 'c1',
    firstName: 'Test',
    lastName: 'Candidate',
    status: 'Active',
    candidateCode: 'CND-2026-999',
    currentTitle: 'Nurse',
    currentCompany: 'SGH',
    location: 'Cairo',
    email: 't@x.test',
    phone: '+20 100',
    source: 'Referral',
    consentStatus: 'Given',
    createdAt: '2026-01-01T00:00:00.000Z',
    skills,
  };
}

function serveCandidate(skills: string[]) {
  api.getApi.mockImplementation(async (path: string) => {
    if (path === '/candidates/c1') return candidate(skills);
    if (path.startsWith('/applications?candidateId=c1')) return { data: [], total: 0 };
    if (path === '/interviews?candidateId=c1') return [];
    if (path === '/offers?candidateId=c1') return [];
    if (path === '/documents/candidate/c1') return [];
    if (path === '/vacancies') return [];
    if (path === '/candidates/c1/activities?page=1') return emptyActivities;
    throw new ApiError(404, 'not found');
  });
}

function renderProfile(path = '/candidates/c1') {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/candidates/:id" element={<CandidateProfileV2 />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  authState.roles = [{ code: 'RECRUITER', name: 'Recruiter' }];
  authState.permissions = ['CANDIDATE_VIEW', 'CANDIDATE_EDIT', 'APPLICATION_VIEW', 'APPLICATION_CREATE', 'VACANCY_VIEW'];
});

it('offers a different open vacancy for a rejected candidate without duplicating the first job', async () => {
  serveCandidate([]);
  const fallback = api.getApi.getMockImplementation()!;
  api.getApi.mockImplementation(async (path: string) => {
    if (path.startsWith('/applications?')) return { data: [{ id: 'a1', vacancyId: 'v1', stage: 'Rejected' }], total: 1 };
    if (path === '/vacancies') return ['v1', 'v2', 'v3'].map(id => ({
      id, status: id === 'v3' ? 'Closed' : 'Open', vacancyCode: id, position: { title: id },
    }));
    return fallback(path);
  });
  renderProfile('/candidates/c1?assign=1');
  expect(await screen.findByRole('option', { name: 'v2 (Open)' })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: /v1|v3/ })).not.toBeInTheDocument();
  const submit = screen.getByRole('button', { name: 'Add to job' }) as HTMLButtonElement;
  expect(submit).toBeEnabled();
  expect(submit.form).toBeTruthy();
  expect(screen.getByRole('combobox', { name: /^Job/ })).toHaveValue('v2');
  fireEvent.click(submit);
  await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/applications', { candidateId: 'c1', vacancyId: 'v2' }));
});

describe('candidate profile skills list', () => {
  it('shows only the first 12 skills with a Show all control, and expands/collapses', async () => {
    serveCandidate(skillNames);
    renderProfile();

    await screen.findByText('Skill 01');
    // Collapsed by default: the first 12 are visible, the rest are not.
    expect(screen.getByText('Skill 12')).toBeInTheDocument();
    expect(screen.queryByText('Skill 13')).not.toBeInTheDocument();
    expect(screen.queryByText('Skill 20')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Show all 20 skills' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(screen.getByText('Skill 20')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show fewer skills' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Show fewer skills' }));
    expect(screen.queryByText('Skill 13')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show all 20 skills' })).toBeInTheDocument();
  });

  it('does not show a toggle when the candidate has 12 or fewer skills', async () => {
    serveCandidate(skillNames.slice(0, 5));
    renderProfile();

    await screen.findByText('Skill 01');
    expect(screen.getByText('Skill 05')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show all \d+ skills/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show fewer skills' })).not.toBeInTheDocument();
  });

  it('adding a skill expands the list so the new skill is visible', async () => {
    serveCandidate(skillNames);
    api.patchApi.mockImplementation(async (_path: string, body: unknown) => {
      const skills = (body as { skills: string[] }).skills;
      return candidate(skills);
    });
    renderProfile();

    await screen.findByText('Skill 01');
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    fireEvent.change(screen.getByPlaceholderText('e.g. React, Python, Project Management'), {
      target: { value: 'Skill 21' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));

    await waitFor(() => expect(api.patchApi).toHaveBeenCalledWith('/candidates/c1', { skills: [...skillNames, 'Skill 21'] }));
    expect(await screen.findByText('Skill 21')).toBeInTheDocument();
    expect(screen.getByText('Skill 20')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show fewer skills' })).toBeInTheDocument();
  });

  it('keeps the native V2 candidate profile accessible with zero axe violations', async () => {
    serveCandidate(skillNames.slice(0, 6));
    const { container } = renderProfile();
    await screen.findByRole('heading', { name: 'Test Candidate', level: 1 });
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('R2 candidate anonymization UI', () => {
  it('hides the Anonymize candidate action from non-administrators', async () => {
    serveCandidate([]);
    renderProfile();
    await screen.findByRole('heading', { name: 'Test Candidate', level: 1 });
    expect(screen.queryByRole('button', { name: 'Anonymize candidate' })).not.toBeInTheDocument();
  });

  it('requires non-PII reason, ANONYMIZE phrase, and explicit checkbox for administrators before submitting', async () => {
    authState.roles = [{ code: 'ADMINISTRATOR', name: 'Administrator' }];
    authState.permissions = ['CANDIDATE_VIEW', 'CANDIDATE_EDIT', 'CANDIDATE_ANONYMIZE', 'APPLICATION_VIEW', 'VACANCY_VIEW'];
    serveCandidate(['ICU']);
    api.postApi.mockResolvedValue({ id: 'c1', status: 'anonymized', anonymizedAt: '2026-12-20T10:00:00.000Z' });

    renderProfile();
    await screen.findByRole('heading', { name: 'Test Candidate', level: 1 });

    fireEvent.click(screen.getByRole('button', { name: 'Anonymize candidate' }));
    const confirmBtn = screen.getByRole('button', { name: 'Confirm anonymization' });
    expect(confirmBtn).toBeDisabled();

    // Rejects candidate PII in reason
    const reasonBox = screen.getByLabelText(/Erasure reason/);
    fireEvent.change(reasonBox, { target: { value: 'Erasure for t@x.test' } });
    expect(screen.getByText(/Do not include the candidate’s name, email, or phone number/)).toBeInTheDocument();

    fireEvent.change(reasonBox, { target: { value: 'Legal erasure request ticket #ER-2026-77' } });
    fireEvent.change(screen.getByLabelText(/Type ANONYMIZE to confirm/), { target: { value: 'ANONYMIZE' } });
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(screen.getByLabelText(/I understand this action permanently removes personal data/));
    expect(confirmBtn).toBeEnabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/candidates/c1/anonymize', {
      reason: 'Legal erasure request ticket #ER-2026-77',
      confirmed: true,
      confirmationPhrase: 'ANONYMIZE',
    }));
  });

  it('displays anonymized state, document cleanup status, retry action on Failed, and passes axe check', async () => {
    authState.roles = [{ code: 'ADMINISTRATOR', name: 'Administrator' }];
    authState.permissions = ['CANDIDATE_VIEW', 'CANDIDATE_EDIT', 'CANDIDATE_ANONYMIZE', 'APPLICATION_VIEW', 'VACANCY_VIEW'];
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/candidates/c1') {
        return {
          ...candidate(['ICU']),
          firstName: 'Anonymized',
          lastName: 'candidate',
          status: 'Archived',
          email: null,
          phone: null,
          anonymizedAt: '2026-12-20T10:00:00.000Z',
          documentCleanup: { total: 1, pending: 0, completed: 0, failed: 1, lastError: 'Storage permission denied' },
        };
      }
      if (path.startsWith('/applications?candidateId=c1')) return { data: [], total: 0 };
      if (path === '/interviews?candidateId=c1') return [];
      if (path === '/offers?candidateId=c1') return [];
      if (path === '/documents/candidate/c1') return [];
      if (path === '/vacancies') return [];
      if (path === '/candidates/c1/activities?page=1') return emptyActivities;
      throw new ApiError(404, 'not found');
    });
    api.postApi.mockResolvedValue({ id: 'c1', status: 'already_anonymized', anonymizedAt: '2026-12-20T10:00:00.000Z' });

    const { container } = renderProfile();
    await screen.findByRole('heading', { name: 'Anonymized candidate', level: 1 });
    expect(screen.getByText('Anonymized')).toBeInTheDocument();
    expect(screen.getByText('Document cleanup: Failed')).toBeInTheDocument();
    expect(screen.getByText('Storage permission denied')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Anonymize candidate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive candidate' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/candidates/c1/anonymize', {
      reason: 'Retry pending document file cleanup',
      confirmed: true,
      confirmationPhrase: 'ANONYMIZE',
    }));

    expect(await axeViolations(container)).toEqual([]);
  });
});
