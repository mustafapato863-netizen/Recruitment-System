import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MatchSkillsV2 } from '../MatchSkillsV2';

const api = vi.hoisted(() => ({
  getApi: vi.fn(),
  postApi: vi.fn(),
  deleteApi: vi.fn(),
  fetchVacancyList: vi.fn(),
}));

const toast = vi.hoisted(() => ({ show: vi.fn() }));

vi.mock('../../../api/client', async () => ({
  ...(await vi.importActual<object>('../../../api/client')),
  getApi: api.getApi,
  postApi: api.postApi,
  deleteApi: api.deleteApi,
}));
vi.mock('../../../utils/vacancyAccess', () => ({ fetchVacancyList: api.fetchVacancyList }));
vi.mock('../../../components/ui/ToastContext', () => ({ useToast: () => ({ show: toast.show }) }));
vi.mock('../../../components/vacancy/EditPositionRequirementsModal', () => ({ EditPositionRequirementsModal: () => null }));

const job = {
  id: 'v-icu',
  vacancyCode: 'VAC-ICU-01',
  title: 'ICU Nurse',
  status: 'Open',
  requiredSkills: ['ICU', 'ACLS'],
  minExperienceYears: 3,
  location: 'Riyadh',
  department: 'Critical Care',
};

const pools = [
  {
    id: 'pool-icu',
    name: 'ICU Critical Care Bench',
    description: 'Ready ICU nurses',
    tags: ['ICU', 'ACLS'],
    status: 'Active',
    candidateCount: 1,
    updatedAt: '2026-11-28T10:00:00.000Z',
  },
];

const people = [
  {
    id: 'cand-1',
    firstName: 'Lina',
    lastName: 'Hassan',
    candidateCode: 'CAN-1',
    status: 'Active',
    skills: ['ICU', 'ACLS'],
    certifications: ['SCFHS'],
    currentTitle: 'ICU Nurse',
    experienceYears: 5,
    location: 'Riyadh',
  },
  {
    id: 'cand-2',
    firstName: 'Omar',
    lastName: 'Zaki',
    candidateCode: 'CAN-2',
    status: 'Active',
    skills: ['Triage'],
    certifications: [],
    currentTitle: 'ER Nurse',
    experienceYears: 2,
    location: 'Jeddah',
  },
];

describe('Talent Pool & Skill Match V2 unified workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.fetchVacancyList.mockResolvedValue({ full: [job], redacted: [] });
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/talent-pools/pool-icu')) {
        return {
          pool: pools[0],
          candidates: [
            { id: 'm-1', candidateId: 'cand-1', candidateName: 'Lina Hassan', source: 'Bank', addedAt: '2026-11-28T10:00:00.000Z' },
          ],
          total: 1,
          page: 1,
          pageSize: 100,
        };
      }
      if (path.startsWith('/talent-pools')) return { data: pools, total: 1, page: 1, pageSize: 100 };
      if (path.includes('/suggestions')) return null;
      if (path.startsWith('/candidates')) return { data: people, total: 2 };
      return {};
    });
    api.postApi.mockResolvedValue({ id: 'new-1', name: 'ER Rapid Response', status: 'Active', candidateCount: 0, tags: [], updatedAt: '2026-11-29T10:00:00.000Z' });
  });

  it('switches to Talent Pools tab, inspects members, and filters Skill Match Bench via Match pool to job', async () => {
    const user = userEvent.setup();
    document.documentElement.setAttribute('data-ui', 'v2');
    render(
      <MemoryRouter initialEntries={['/sourcing-match']}>
        <MatchSkillsV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Talent Pool & Skill Match' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Lina Hassan' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Omar Zaki' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Talent Pools/i }));
    expect(await screen.findByRole('heading', { name: 'ICU Critical Care Bench' })).toBeInTheDocument();
    expect(await screen.findByText('Lina Hassan')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Match pool to job/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Lina Hassan' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Omar Zaki' })).not.toBeInTheDocument();
    });
  });

  it('opens Save to pool modal from a candidate card and adds candidate to selected pool', async () => {
    const user = userEvent.setup();
    document.documentElement.setAttribute('data-ui', 'v2');
    render(
      <MemoryRouter initialEntries={['/sourcing-match']}>
        <MatchSkillsV2 />
      </MemoryRouter>,
    );

    const omarHeading = await screen.findByRole('heading', { name: 'Omar Zaki' });
    const omarCard = omarHeading.closest('article')!;
    await user.click(within(omarCard).getByRole('button', { name: /Save to pool/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Save to Talent Pool' });
    await user.click(within(dialog).getByRole('button', { name: 'Save to pool' }));

    await waitFor(() => {
      expect(api.postApi).toHaveBeenCalledWith('/talent-pools/pool-icu/candidates', { candidateId: 'cand-2' });
    });
  });
});
