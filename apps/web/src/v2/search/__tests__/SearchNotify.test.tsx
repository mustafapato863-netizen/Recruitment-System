import { useEffect } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import * as jfx from '../../api/__fixtures__/jobs';
import * as sfx from '../../api/__fixtures__/searchNotify';

const api = vi.hoisted(() => ({ getApi: vi.fn(), postApi: vi.fn(), patchApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
const auth = vi.hoisted(() => ({
  user: { id: 'u-me', displayName: 'Mariam Farag' } as {
    id: string;
    displayName: string;
    roles?: Array<{ code: string }>;
    permissions?: string[];
  },
}));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }));
const shell = vi.hoisted(() => ({ value: { seat: 'employee' } as null | { seat: string } }));
vi.mock('../../../components/v2/shell/AppShellV2', () => ({ useV2Shell: () => shell.value }));
import { HeaderSearch } from '../HeaderSearch';
import { NotificationsBell, NOTIFICATIONS_CHANGED } from '../NotificationsBell';
import { SearchV2 } from '../SearchV2';
import { notificationHref, scopedSearch } from '../../api/searchNotify';

let responses: Record<string, unknown> = {};
const serve = (extra: Record<string, unknown> = {}) => {
  responses = { '/search': sfx.search, '/applications': sfx.myApps, '/vacancies/work-queue': jfx.workQueue, mine: jfx.workQueueMine, '/vacancies': jfx.vacancyList, '/notifications': sfx.notifications(), ...extra };
  api.getApi.mockImplementation(async (path: string) => {
    const p = path.startsWith('/vacancies/work-queue?mine=true') ? 'mine' : path.split('?')[0];
    if (p in responses) { const v = responses[p]; if (v instanceof Error) throw v; return structuredClone(v); }
    throw new ApiError(404, 'nf');
  });
};
function Loc() { const l = useLocation(); return <output data-testid="loc">{l.pathname + l.search}</output>; }
const renderUI = (path = '/my-work', unread = 2) => {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(<MemoryRouter initialEntries={[path]}><HeaderSearch placeholder="Search candidates and jobs" meId={jfx.ME} /><NotificationsBell unread={unread} />
    <Routes><Route path="/search" element={<SearchV2 />} /><Route path="*" element={null} /></Routes><Loc /></MemoryRouter>);
};
const renderSearchOnly = (path = '/search') => {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(<MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/search" element={<SearchV2 />} /><Route path="*" element={null} /></Routes><Loc /></MemoryRouter>);
};
const LEAK_IN_RESULTS = /@mail\.test|Staff Nurse NICU|APP-2026-0200|42,000|EGP/;
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  serve();
  shell.value = { seat: 'employee' };
  auth.user = { id: jfx.ME, displayName: 'Mariam Farag' };
});

describe('scopedSearch (client mitigation of an unscoped /search)', () => {
  it('keeps my files/jobs, redacts team jobs, drops out-of-scope jobs/files/offers, strips candidate email', async () => {
    const r = await scopedSearch('Ahmed');
    expect(api.getApi).toHaveBeenCalledWith('/search?q=Ahmed&limit=10');
    expect(api.getApi).toHaveBeenCalledWith('/applications?search=Ahmed&pageSize=50');
    const flat = r.groups.flatMap((g) => g.items);
    expect(flat.map((i) => [i.title, i.href])).toEqual([
      ['Ahmed Embaby', '/applications/a7'],
      ['Ahmed Fathy', '/candidates/c-x'],
      ['HRIS Developer', '/vacancies/v1'],
      ['Pharmacist', '/vacancies/r1'],
      ['Lab Technician', '/vacancies/r9'],
      ['Call Ahmed Embaby', '/my-work'],
    ]);
    expect(flat[0].meta).toBe('HRIS Developer · Interview · Owner: Mariam Farag');
    expect(flat[1].meta).toBe('Staff Nurse · In the bank');
    expect(flat[3]).toMatchObject({ kind: 'redacted-job', note: 'Owned by another recruiter' });
    expect(flat[4]).toMatchObject({ kind: 'redacted-job', meta: 'SGH Riyadh · 1 of 2 seats' });
    expect(flat[5].meta).toBe('High · Due 12 Oct');
    expect(r.hidden).toBe(3);
    const kept = await scopedSearch('Ahmed', undefined, '/my-work?filter=waiting');
    const keptFlat = kept.groups.flatMap((g) => g.items);
    expect(keptFlat.find((i) => i.title === 'Ahmed Embaby')?.href).toBe(`/applications/a7?returnTo=${encodeURIComponent('/my-work?filter=waiting')}`);
    expect(keptFlat.find((i) => i.title === 'Ahmed Fathy')?.href).toBe(`/candidates/c-x?returnTo=${encodeURIComponent('/my-work?filter=waiting')}`);
    expect(keptFlat.find((i) => i.title === 'HRIS Developer')?.href).toBe('/vacancies/v1');
    const fromSearch = await scopedSearch('Ahmed', undefined, '/search?q=Ahmed');
    expect(fromSearch.groups.flatMap((g) => g.items).find((i) => i.title === 'Ahmed Embaby')?.href).toBe(`/applications/a7?returnTo=${encodeURIComponent('/search?q=Ahmed')}`);
    expect(JSON.stringify(r)).not.toMatch(/@mail\.test|EGP|APP-2026-0200|NICU|VAC-2026-0099/);
  });
  it('notificationHref: the file by applicationId first, else safe entity pages', () => {
    const [a, i, v, o] = sfx.notifications().data;
    expect([a, i, v, o].map((item) => notificationHref(item))).toEqual(['/applications/a10', '/applications/a7', '/vacancies/v1', '/applications/a10']);
    expect(notificationHref({ ...o, applicationId: null })).toBe('/offers/o1');
    expect(notificationHref({ ...o, applicationId: null, entityType: 'VacancyRequest', entityId: 'r1' })).toBe('/vacancy-requests?req=r1');
    expect(notificationHref({ ...o, applicationId: null, entityType: 'Interview', entityId: 'i9' })).toBe('/my-interviews?interview=i9');
    expect(notificationHref({ ...o, applicationId: null, entityType: 'HiringCase', entityId: 'h1' })).toBe('/hires/h1');
    expect(notificationHref({ ...o, applicationId: null, entityType: 'Candidate', entityId: 'c1' })).toBe('/candidates/c1');
    const kept = '/my-work?day=tomorrow&tab=interviews';
    expect(notificationHref(a, kept)).toBe(`/applications/a10?returnTo=${encodeURIComponent(kept)}`);
    expect(notificationHref({ ...o, applicationId: null }, kept)).toBe(`/offers/o1?returnTo=${encodeURIComponent(kept)}`);
    expect(notificationHref({ ...o, applicationId: null, entityType: 'HiringCase', entityId: 'h1' }, kept)).toBe(`/hires/h1?returnTo=${encodeURIComponent(kept)}`);
    expect(notificationHref(v, kept)).toBe('/vacancies/v1');
    expect(notificationHref({ ...o, applicationId: null, entityType: 'Candidate', entityId: 'c1' }, kept)).toBe(`/candidates/c1?returnTo=${encodeURIComponent(kept)}`);
    expect(notificationHref(a, '/search?q=Ahmed')).toBe(`/applications/a10?returnTo=${encodeURIComponent('/search?q=Ahmed')}`);
    expect(notificationHref(a, 'https://evil.example/my-work')).toBe('/applications/a10');
  });
  it('preserves server-scoped search matches with partial metadata when /applications lookup fails, and surfaces multiple open applications per candidate', async () => {
    serve({ '/applications': new ApiError(503, 'Unavailable') });
    const partialRes = await scopedSearch('Ahmed');
    expect(partialRes.partial).toBe(true);
    const partialFlat = partialRes.groups.flatMap((g) => g.items);
    expect(partialFlat.find((i) => i.title === 'Ahmed Fathy')?.note).toBe('Application status unavailable');

    serve({
      '/applications': {
        data: [
          { id: 'a7-1', candidateId: 'c-a7', stage: 'Interview', positionTitle: 'HRIS Developer', primaryRecruiterName: 'Mariam Farag' },
          { id: 'a7-2', candidateId: 'c-a7', stage: 'Screening', positionTitle: 'Payroll Lead', primaryRecruiterName: 'Mariam Farag' },
        ],
      },
    });
    const multiRes = await scopedSearch('Ahmed');
    const multiFiles = multiRes.groups.flatMap((g) => g.items).filter((i) => i.title === 'Ahmed Embaby');
    expect(multiFiles.map((i) => i.href)).toEqual(['/applications/a7-1', '/applications/a7-2']);
  });
});

describe('E07 standalone search workspace', () => {
  it('can start a scoped query directly from the bare route, and clear its old results', async () => {
    const u = userEvent.setup();
    const { container } = renderSearchOnly('/search');
    expect(screen.getByRole('heading', { name: 'Search your workspace' })).toBeInTheDocument();
    const box = screen.getByRole('searchbox', { name: 'Search workspace' });
    await u.type(box, 'Ahmed');
    await u.keyboard('{Enter}');
    expect(await screen.findByRole('link', { name: 'Ahmed Embaby' })).toBeInTheDocument();
    expect(screen.getByTestId('loc')).toHaveTextContent('/search?q=Ahmed');
    expect(await axeViolations(container)).toEqual([]);
    await u.clear(box);
    await u.keyboard('{Enter}');
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
    expect(screen.queryByText(/outside your scope and not shown/)).not.toBeInTheDocument();
    expect(screen.getByTestId('loc')).toHaveTextContent('/search');
  });

  it('clears query, URL, and stale results via Clear button and Escape while keeping focus', async () => {
    const u = userEvent.setup();
    renderSearchOnly('/search?q=Ahmed');
    const box = screen.getByRole('searchbox', { name: 'Search workspace' });
    expect(await screen.findByRole('link', { name: 'Ahmed Embaby' })).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Clear' }));
    expect(box).toHaveValue('');
    expect(box).toHaveFocus();
    expect(screen.getByTestId('loc')).toHaveTextContent('/search');
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
    expect(screen.queryByText(/outside your scope and not shown/)).not.toBeInTheDocument();

    await u.type(box, 'Ahmed{Enter}');
    expect(await screen.findByRole('link', { name: 'Ahmed Embaby' })).toBeInTheDocument();
    await u.click(box);
    await u.keyboard('{Escape}');
    expect(box).toHaveValue('');
    expect(box).toHaveFocus();
    expect(screen.getByTestId('loc')).toHaveTextContent('/search');
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
  });

  it('guards deep links, trims whitespace, rejects nested returnTo, and handles 1-char queries', async () => {
    const u = userEvent.setup();
    renderSearchOnly('/search?q=%20Ahmed%20&returnTo=%2Fmy-work&junk=1');
    const box = screen.getByRole('searchbox', { name: 'Search workspace' });
    expect(box).toHaveValue('Ahmed');
    expect(await screen.findByRole('link', { name: 'Ahmed Embaby' })).toHaveAttribute(
      'href',
      `/applications/a7?returnTo=${encodeURIComponent('/search?q=Ahmed')}`,
    );

    await u.clear(box);
    await u.type(box, 'a{Enter}');
    expect(screen.getByTestId('loc')).toHaveTextContent('/search?returnTo=%2Fmy-work&junk=1&q=a');
    expect(screen.getByText('Type at least 2 characters to search.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
  });

  it('retires the prior live result count on a one-character submission without clearing first', async () => {
    const u = userEvent.setup();
    renderSearchOnly('/search?q=Ahmed');
    const box = screen.getByRole('searchbox', { name: 'Search workspace' });
    expect(await screen.findByText(/results shown for Ahmed/)).toBeInTheDocument();
    await u.click(box);
    await u.keyboard('{Control>}a{/Control}x{Enter}');
    expect(screen.getByText('Type at least 2 characters to search.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText(/results shown for Ahmed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
  });

  it('drops stale async responses when a newer query completes first', async () => {
    const u = userEvent.setup();
    let resolveAhmed!: (v: unknown) => void;
    let resolveLina!: (v: unknown) => void;
    const ahmedPromise = new Promise((r) => { resolveAhmed = r; });
    const linaPromise = new Promise((r) => { resolveLina = r; });

    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/search?q=Ahmed')) return ahmedPromise;
      if (path.startsWith('/search?q=Lina')) return linaPromise;
      const p = path.startsWith('/vacancies/work-queue?mine=true') ? 'mine' : path.split('?')[0];
      if (p in responses) return structuredClone(responses[p]);
      throw new ApiError(404, 'nf');
    });

    renderSearchOnly('/search?q=Ahmed');
    const box = screen.getByRole('searchbox', { name: 'Search workspace' });
    expect(screen.getByRole('status', { name: 'Searching…' })).toBeInTheDocument();

    await u.clear(box);
    await u.type(box, 'Lina{Enter}');
    expect(screen.getByTestId('loc')).toHaveTextContent('/search?q=Lina');

    resolveLina({
      query: 'Lina',
      total: 1,
      groups: [{ entityType: 'task', label: 'Tasks', items: [{ entityType: 'task', entityId: 't-lina', title: 'Call Lina Hassan', subtitle: 'High', status: 'Open' }] }],
    });
    expect(await screen.findByRole('link', { name: 'Call Lina Hassan' })).toBeInTheDocument();

    resolveAhmed(sfx.search);
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Call Lina Hassan' })).toBeInTheDocument();
    });
  });

  it('recovers from search errors with Try again and handles 403 forbidden clearly', async () => {
    const u = userEvent.setup();
    serve({ '/search': new ApiError(500, 'Upstream unavailable') });
    renderSearchOnly('/search?q=Ahmed');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Search failed.*Upstream unavailable/);

    serve();
    await u.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Ahmed Embaby' })).toBeInTheDocument();

    serve({ '/search': new ApiError(403, 'Access denied') });
    await u.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your role does not include search.');
  });

  it('shows partial-data warning when supporting lookups fail and disables unauthorized result links', async () => {
    serve({ '/applications': new ApiError(503, 'Unavailable') });
    const { unmount } = renderSearchOnly('/search?q=Ahmed');
    expect((await screen.findAllByRole('link', { name: 'Ahmed Embaby' })).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Some supporting records could not be checked/)).toBeInTheDocument();
    unmount();

    serve();
    auth.user = {
      id: 'u-int',
      displayName: 'Dr. Tarek',
      roles: [{ code: 'INTERVIEWER' }],
      permissions: ['VACANCY_VIEW', 'TASK_VIEW'],
    };
    renderSearchOnly('/search?q=Ahmed');
    expect(await screen.findByRole('link', { name: 'Call Ahmed Embaby' })).toHaveAttribute('href', '/my-work');
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ahmed Fathy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'HRIS Developer' })).not.toBeInTheDocument();
    expect(screen.getByText('Ahmed Embaby')).toBeInTheDocument();
    expect(screen.getAllByText(/Not available for your role/).length).toBeGreaterThanOrEqual(3);
  });

  it('clears previous user results synchronously when the signed-in user changes', async () => {
    const view = renderSearchOnly('/search?q=Ahmed');
    expect(await screen.findByRole('link', { name: 'Ahmed Embaby' })).toBeInTheDocument();

    let resolveNext!: (v: unknown) => void;
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/search?q=Ahmed')) return new Promise((r) => { resolveNext = r; });
      const p = path.startsWith('/vacancies/work-queue?mine=true') ? 'mine' : path.split('?')[0];
      if (p in responses) return structuredClone(responses[p]);
      throw new ApiError(404, 'nf');
    });

    auth.user = { id: 'u-other', displayName: 'Omar Nabil' };
    view.rerender(
      <MemoryRouter initialEntries={['/search?q=Ahmed']}>
        <Routes><Route path="/search" element={<SearchV2 />} /><Route path="*" element={null} /></Routes>
        <Loc />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Searching…' })).toBeInTheDocument();

    expect(screen.queryByText(/results shown for Ahmed/)).not.toBeInTheDocument();
    resolveNext({ query: 'Ahmed', total: 0, groups: [] });
    expect(await screen.findByRole('heading', { name: 'No matches in your work' })).toBeInTheDocument();
  });

  it('clears results and URL promptly on empty input change without Enter, preserves unrelated params and focus, avoids spurious history, and ignores late responses', async () => {
    const u = userEvent.setup();
    const navEvents: Array<{ path: string; navType: string; key: string }> = [];
    function NavSpy() {
      const location = useLocation();
      const navType = useNavigationType();
      useEffect(() => {
        navEvents.push({ path: location.pathname + location.search, navType, key: location.key });
      }, [location.pathname, location.search, location.key, navType]);
      return null;
    }

    document.documentElement.setAttribute('data-ui', 'v2');
    const { unmount } = render(
      <MemoryRouter initialEntries={['/search?q=Ahmed&keep=1']}>
        <Routes><Route path="/search" element={<SearchV2 />} /><Route path="*" element={null} /></Routes>
        <Loc />
        <NavSpy />
      </MemoryRouter>,
    );

    const box = screen.getByRole('searchbox', { name: 'Search workspace' });
    expect(await screen.findByRole('link', { name: 'Ahmed Embaby' })).toBeInTheDocument();
    expect(navEvents).toHaveLength(1);

    await u.clear(box);
    expect(box).toHaveValue('');
    expect(box).toHaveFocus();
    expect(screen.getByTestId('loc')).toHaveTextContent('/search?keep=1');
    expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
    expect(screen.queryByText(/outside your scope and not shown/)).not.toBeInTheDocument();
    expect(navEvents).toHaveLength(2);
    expect(navEvents[1]).toMatchObject({ path: '/search?keep=1', navType: 'REPLACE' });

    await u.type(box, 'a');
    await u.clear(box);
    expect(screen.getByTestId('loc')).toHaveTextContent('/search?keep=1');
    expect(navEvents).toHaveLength(2);
    unmount();

    let resolveLate!: (v: unknown) => void;
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/search?q=Ahmed')) return new Promise((r) => { resolveLate = r; });
      const p = path.startsWith('/vacancies/work-queue?mine=true') ? 'mine' : path.split('?')[0];
      if (p in responses) return structuredClone(responses[p]);
      throw new ApiError(404, 'nf');
    });

    renderSearchOnly('/search?q=Ahmed&keep=1');
    const pendingBox = screen.getByRole('searchbox', { name: 'Search workspace' });
    expect(screen.getByRole('status', { name: 'Searching…' })).toBeInTheDocument();

    await u.clear(pendingBox);
    expect(pendingBox).toHaveFocus();
    expect(screen.getByTestId('loc')).toHaveTextContent('/search?keep=1');
    expect(screen.getByRole('heading', { name: 'Search your workspace' })).toBeInTheDocument();

    resolveLate(sfx.search);
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Ahmed Embaby' })).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Search your workspace' })).toBeInTheDocument();
    });
  });

  it('uses valid unique group heading IDs when labels contain spaces', async () => {
    serve({
      '/search': {
        query: 'Ahmed',
        total: 1,
        groups: [{ entityType: 'task', label: 'My tasks', items: [{ entityType: 'task', entityId: 't1', title: 'Call Ahmed', subtitle: 'High', status: 'Open' }] }],
      },
    });
    renderSearchOnly('/search?q=Ahmed');
    const heading = await screen.findByRole('heading', { name: /Tasks/ });
    expect(heading.id).toMatch(/^[\w:-]+$/);
    expect(heading.id).not.toMatch(/\s/);
  });
});

describe('E07 header search', () => {
  it('combobox: debounced, grouped, keyboard Enter opens the file; scope note; no leaks; axe', async () => {
    const u = userEvent.setup();
    const { container } = renderUI();
    const box = screen.getByRole('combobox', { name: 'Search candidates and jobs' });
    await u.type(box, 'Ahmed');
    const lb = await screen.findByRole('listbox', { name: 'Search results' });
    await within(lb).findAllByRole('option');
    expect(api.getApi.mock.calls.filter(([p]) => String(p).startsWith('/search')).length).toBe(1);
    expect(screen.getByText(/6 results · items outside your scope are not shown/)).toBeInTheDocument();
    expect(within(lb).getByRole('group', { name: 'Candidates' })).toBeInTheDocument();
    expect(lb.textContent).not.toMatch(LEAK_IN_RESULTS);
    expect(await axeViolations(container)).toEqual([]);
    await u.keyboard('{ArrowDown}');
    expect(box).toHaveAttribute('aria-activedescendant', expect.stringMatching(/o0$/));
    await u.keyboard('{Enter}');
    expect(screen.getByTestId('loc')).toHaveTextContent(`/applications/a7?returnTo=${encodeURIComponent('/my-work')}`);
  });
  it('keeps the My Work query on a file opened from the header', async () => {
    const u = userEvent.setup();
    renderUI('/my-work?day=tomorrow&tab=interviews');
    await u.type(screen.getByRole('combobox', { name: 'Search candidates and jobs' }), 'Ahmed');
    await screen.findAllByRole('option');
    await u.keyboard('{ArrowDown}{Enter}');
    expect(screen.getByTestId('loc')).toHaveTextContent(`/applications/a7?returnTo=${encodeURIComponent('/my-work?day=tomorrow&tab=interviews')}`);
  });
  it('Enter with no option → results page; Escape closes', async () => {
    const u = userEvent.setup();
    renderUI();
    const box = screen.getByRole('combobox');
    await u.type(box, 'Ahmed');
    await screen.findAllByRole('option');
    await u.keyboard('{Escape}');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    await u.click(box);
    await u.keyboard('{Enter}');
    expect(screen.getByTestId('loc')).toHaveTextContent('/search?q=Ahmed');
    expect(await screen.findByRole('heading', { name: 'Search results' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Pharmacist' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ahmed Embaby' })).toHaveAttribute('href', `/applications/a7?returnTo=${encodeURIComponent('/search?q=Ahmed')}`);
    expect(screen.getByText(/3 matches are outside your scope/)).toBeInTheDocument();
  });
  it('403 from /search → clear message', async () => {
    const u = userEvent.setup();
    serve({ '/search': new ApiError(403, 'Access denied') });
    renderUI();
    await u.type(screen.getByRole('combobox'), 'Ahmed');
    expect(await screen.findByRole('alert')).toHaveTextContent('Your role does not include search.');
  });
  it('focuses the global search combobox on Ctrl+K shortcut', async () => {
    const u = userEvent.setup();
    renderUI();
    const box = screen.getByRole('combobox', { name: 'Search candidates and jobs' });
    expect(box).not.toHaveFocus();
    await u.keyboard('{Control>}k{/Control}');
    expect(box).toHaveFocus();
  });
});

describe('E06 notifications panel', () => {
  it('lists, marks one read and routes to E13; unread refresh event; pay text hidden; axe', async () => {
    const u = userEvent.setup();
    const changed = vi.fn(); window.addEventListener(NOTIFICATIONS_CHANGED, changed);
    api.patchApi.mockResolvedValue({});
    const { container } = renderUI('/my-work', 2);
    await u.click(screen.getByRole('button', { name: 'Notifications, 2 unread' }));
    const d = await screen.findByRole('dialog', { name: 'Notifications' });
    const items = await within(d).findAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent(/Karim Hassan commented.*12 min ago.*New/);
    expect(items[3]).toHaveTextContent('Details are on the file.');
    expect(d.textContent).not.toMatch(/42,000|EGP/);
    expect(within(d).getByRole('link', { name: 'See all notifications' })).toHaveAttribute('href', '/notifications'); // v1 page (CoS)
    expect(await axeViolations(container)).toEqual([]);
    await u.click(within(items[0]).getByRole('button'));
    expect(api.patchApi).toHaveBeenCalledWith('/notifications/n1/read', {});
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent(`/applications/a10?returnTo=${encodeURIComponent('/my-work')}`));
    expect(changed).toHaveBeenCalled();
    window.removeEventListener(NOTIFICATIONS_CHANGED, changed);
  });
  it('keeps the My Work day and tab on a notification opened from that page', async () => {
    const u = userEvent.setup();
    api.patchApi.mockResolvedValue({});
    renderUI('/my-work?day=tomorrow&tab=interviews');
    await u.click(screen.getByRole('button', { name: 'Notifications, 2 unread' }));
    const d = await screen.findByRole('dialog', { name: 'Notifications' });
    const items = await within(d).findAllByRole('listitem');
    await u.click(within(items[0]).getByRole('button'));
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent(`/applications/a10?returnTo=${encodeURIComponent('/my-work?day=tomorrow&tab=interviews')}`));
  });
  it('Mark all read → POST /notifications/read-all; Escape closes and returns focus', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({ count: 2 });
    renderUI();
    const bell = screen.getByRole('button', { name: 'Notifications, 2 unread' });
    await u.click(bell);
    const d = await screen.findByRole('dialog');
    await u.click(await within(d).findByRole('button', { name: 'Mark all read' }));
    expect(api.postApi).toHaveBeenCalledWith('/notifications/read-all', {});
    await waitFor(() => expect(within(d).queryByText('New')).not.toBeInTheDocument());
    await u.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(bell).toHaveFocus();
  });
  it('empty and 403 states', async () => {
    const u = userEvent.setup();
    serve({ '/notifications': { data: [], total: 0 } });
    const { unmount } = renderUI('/', 0);
    await u.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText("You're all caught up.")).toBeInTheDocument();
    unmount();
    serve({ '/notifications': new ApiError(403, 'no') });
    renderUI('/', 0);
    await u.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your role does not include notifications.');
  });
});
