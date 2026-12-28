import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CandidateJobRecommendation } from '@recruitflow/contracts';

const auth = vi.hoisted(() => ({ user: { permissions: [] as string[] } }));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => auth }));

const atsApi = vi.hoisted(() => ({
  fetchCandidateJobRecommendations: vi.fn(),
}));

const clientApi = vi.hoisted(() => ({
  postApi: vi.fn(),
}));

vi.mock('../../api/ats', () => atsApi);
vi.mock('../../../api/client', async () => ({
  ...(await vi.importActual<object>('../../../api/client')),
  postApi: clientApi.postApi,
}));

import { SuggestJobsDrawer } from '../SuggestJobsDrawer';

describe('SuggestJobsDrawer', () => {
  const mockRecommendations: CandidateJobRecommendation[] = [
    {
      vacancyId: 'vac-1',
      vacancyCode: 'JOB-001',
      title: 'Senior ICU Specialist',
      department: 'Clinical',
      branchName: 'Riyadh Hospital',
      atsScore: 94.5,
      mustHaveMatched: true,
      matchedSkillsCount: 4,
      totalRequiredSkillsCount: 4,
      alreadyApplied: false,
      matchedKeywords: ['ICU', 'Ventilator Management', 'BLS', 'ACLS'],
      missingKeywords: [],
      fitReasons: ['Matched main keywords: ICU, Ventilator Management, BLS, ACLS'],
      keywordEvidence: [{ keyword: 'ICU', source: 'cv-text', snippet: '5 years ICU Charge Nurse experience' }],
    },
    {
      vacancyId: 'vac-2',
      vacancyCode: 'JOB-002',
      title: 'Triage Nurse',
      department: 'Emergency',
      branchName: 'Jeddah Hospital',
      atsScore: 78.0,
      mustHaveMatched: false,
      matchedSkillsCount: 2,
      totalRequiredSkillsCount: 3,
      alreadyApplied: true,
      existingApplicationId: 'app-999',
    },
  ];

  beforeEach(() => {
    vi.resetAllMocks();
    auth.user.permissions = ['CANDIDATE_VIEW', 'APPLICATION_CREATE', 'APPLICATION_VIEW'];
    atsApi.fetchCandidateJobRecommendations.mockResolvedValue(mockRecommendations);
    clientApi.postApi.mockResolvedValue({ id: 'app-new-123' });
  });

  it('renders recommendation list with ATS scores, roles, and branch names', async () => {
    render(
      <MemoryRouter>
        <SuggestJobsDrawer
          candidateId="cand-1"
          candidateName="Sarah Ahmed"
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );

    // Header check
    expect(screen.getByText('Suggest Active Roles')).toBeInTheDocument();
    expect(screen.getByText(/ATS recommended opportunities for Sarah Ahmed/)).toBeInTheDocument();

    // Recommendations rendered
    await waitFor(() => {
      expect(screen.getByText('Senior ICU Specialist')).toBeInTheDocument();
      expect(screen.getByText('Triage Nurse')).toBeInTheDocument();
    });

    expect(screen.getByText(/94\.5% Match/i)).toBeInTheDocument();
    expect(screen.getByText(/78% Match/i)).toBeInTheDocument();
    expect(screen.getByText(/Riyadh Hospital/)).toBeInTheDocument();
    expect(screen.getByText('4/4 skills matched')).toBeInTheDocument();
    expect(screen.getByText('2/3 skills matched')).toBeInTheDocument();
    expect(screen.getByText('Ventilator Management')).toBeInTheDocument();
    expect(screen.getByText('Matched main keywords: ICU, Ventilator Management, BLS, ACLS')).toBeInTheDocument();
    expect(screen.getByText(/5 years ICU Charge Nurse experience/)).toBeInTheDocument();
  });

  it('allows applying an unapplied candidate to a recommended job', async () => {
    const user = userEvent.setup();
    const onApplied = vi.fn();

    render(
      <MemoryRouter>
        <SuggestJobsDrawer
          candidateId="cand-1"
          candidateName="Sarah Ahmed"
          onClose={vi.fn()}
          onApplied={onApplied}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Senior ICU Specialist')).toBeInTheDocument();
    });

    const applyBtn = screen.getByRole('button', { name: /Apply Candidate/i });
    await user.click(applyBtn);

    expect(clientApi.postApi).toHaveBeenCalledWith('/applications', {
      vacancyId: 'vac-1',
      candidateId: 'cand-1',
      source: 'Recruiter ATS Suggestion',
    });

    await waitFor(() => {
      const links = screen.getAllByRole('link', { name: /Open File/i });
      expect(links.some((l) => l.getAttribute('href') === '/applications/app-new-123')).toBe(true);
    });
    expect(onApplied).toHaveBeenCalled();
  });

  it('shows existing application link for already applied role', async () => {
    render(
      <MemoryRouter>
        <SuggestJobsDrawer
          candidateId="cand-1"
          candidateName="Sarah Ahmed"
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Triage Nurse')).toBeInTheDocument();
    });

    const viewFileLink = screen.getByRole('link', { name: /Open File/i });
    expect(viewFileLink).toHaveAttribute('href', '/applications/app-999');
  });

  it('allows browsing suggestions without creating applications and only links accessible files', async () => {
    auth.user.permissions = ['CANDIDATE_VIEW', 'APPLICATION_VIEW'];
    const panel = <MemoryRouter><SuggestJobsDrawer candidateId="cand-1" candidateName="Sample" onClose={vi.fn()} /></MemoryRouter>;
    const { rerender } = render(panel);
    expect(await screen.findByRole('link', { name: 'Open File' })).toHaveAttribute('href', '/applications/app-999');
    expect(screen.queryByRole('button', { name: 'Apply Candidate' })).toBeNull();

    auth.user.permissions = ['CANDIDATE_VIEW'];
    rerender(<MemoryRouter><SuggestJobsDrawer candidateId="cand-1" candidateName="Sample" onClose={vi.fn()} /></MemoryRouter>);
    expect(screen.getByText('Applied')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Open File' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply Candidate' })).toBeNull();
    expect(clientApi.postApi).not.toHaveBeenCalled();
  });

  it('does not request candidate matches without candidate view access', () => {
    auth.user.permissions = ['APPLICATION_CREATE'];
    render(<MemoryRouter><SuggestJobsDrawer candidateId="cand-1" candidateName="Sample" onClose={vi.fn()} /></MemoryRouter>);
    expect(atsApi.fetchCandidateJobRecommendations).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Apply Candidate' })).toBeNull();
  });

  it('shows empty state when no matching jobs are found', async () => {
    atsApi.fetchCandidateJobRecommendations.mockResolvedValue([]);

    render(
      <MemoryRouter>
        <SuggestJobsDrawer
          candidateId="cand-empty"
          candidateName="New Candidate"
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('No open opportunities match')).toBeInTheDocument();
    });
  });

  it('renders the full job title and metadata with the correct action and score in the same row', async () => {
    const longTitle = 'Cardiology Clinical Nurse Specialist in Emergency Medicine and Critical Care';
    const longDepartment = 'Advanced Clinical Specialty & Critical Care Unit';
    const longBranch = 'Cairo International Medical Center Campus';

    atsApi.fetchCandidateJobRecommendations.mockResolvedValue([
      {
        vacancyId: 'vac-long',
        vacancyCode: 'QA123',
        title: longTitle,
        department: longDepartment,
        branchName: longBranch,
        atsScore: 93,
        mustHaveMatched: false,
        matchedSkillsCount: 3,
        totalRequiredSkillsCount: 4,
        alreadyApplied: false,
        matchedKeywords: ['Nursing', 'Clinical care'],
      },
    ]);

    render(
      <MemoryRouter>
        <SuggestJobsDrawer
          candidateId="cand-long"
          candidateName="Synthetic Alexandra Montgomery Wellington Longname Test"
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );

    const heading = await screen.findByRole('heading', { name: longTitle });
    const row = heading.closest('li');
    expect(row).toHaveTextContent(longDepartment);
    expect(row).toHaveTextContent(longBranch);
    expect(row).toHaveTextContent('QA123');
    expect(row).toContainElement(screen.getByText('93% Match'));
    expect(row).toContainElement(screen.getByRole('button', { name: /Apply Candidate/i }));
  });
});
