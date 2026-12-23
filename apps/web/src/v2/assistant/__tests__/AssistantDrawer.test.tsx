import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantAskResponse } from '@recruitflow/contracts';
import { axeViolations } from '../../../components/v2/__tests__/axe';

const getApi = vi.fn();
const postApi = vi.fn();

vi.mock('../../../api/client', () => ({
  getApi: (p: string) => getApi(p),
  postApi: (p: string, b?: unknown) => postApi(p, b),
}));

import { AssistantDrawer } from '../AssistantDrawer';
import { FormError } from '../../drawers/fileDrawerShared';
import {
  extractVerifiedLiveScope,
  isSafeInternalRoute,
  sanitizeErrorCode,
  sanitizeRouteContext,
} from '../assistantHelpers';

function RouteSwitcher({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      {label}
    </button>
  );
}

function renderDrawer(
  props: Partial<React.ComponentProps<typeof AssistantDrawer>> = {},
  initialPath = '/applications/a1',
  extra?: React.ReactNode,
) {
  document.documentElement.setAttribute('data-ui', 'v2');
  const onClose = props.onClose ?? vi.fn();
  const res = render(
    <MemoryRouter initialEntries={[initialPath]}>
      {extra}
      <Routes>
        <Route
          path="*"
          element={
            <AssistantDrawer
              open={props.open ?? true}
              seat={props.seat ?? 'employee'}
              scopeKey={props.scopeKey}
              canOpenRoute={props.canOpenRoute}
              canManageUsers={props.canManageUsers}
              initialQuestion={props.initialQuestion}
              initialErrorCode={props.initialErrorCode}
              autoSubmit={props.autoSubmit}
              onInitialQuestionConsumed={props.onInitialQuestionConsumed}
              onClose={onClose}
            />
          }
        />
        <Route path="/my-work" element={<p>navigated to my work</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return { onClose, ...res };
}

beforeEach(() => {
  getApi.mockReset();
  postApi.mockReset();
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';
});

afterEach(() => {
  document.documentElement.removeAttribute('data-ui');
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AssistantDrawer', () => {
  it('loads up to 3 suggestion cards, renders answers with citations & authorized links, and has zero axe violations', async () => {
    getApi.mockResolvedValue({
      seat: 'employee',
      mode: 'llm',
      prompts: [
        'Why did Move to Offer return GATE_SCORECARD_NOT_SUBMITTED?',
        'How do I log a screening call?',
        'How many open roles are in Riyadh?',
        'Extra fourth prompt should stay hidden',
      ],
    });
    postApi.mockResolvedValue({
      answer: '**Where to go:** `/applications/:id`\n\n**Next action:** Submit a scorecard on `/my-interviews` before advancing.',
      mode: 'llm',
      seat: 'employee',
      provider: 'gemini:gemini-3.5-flash-lite',
      citations: [
        {
          chunkId: 'wf-stage-gates',
          title: 'Canonical 8-Stage Application Pipeline & 5 Server Hard Gates',
          topic: 'workflow',
          sourceDoc: 'ai-assistant/KNOWLEDGE_CHUNKS.jsonl',
          routes: ['/applications/:id'],
          errorCodes: ['GATE_SCORECARD_NOT_SUBMITTED'],
        },
      ],
      suggestedActions: [
        { label: 'Open My Work', route: '/my-work' },
        { label: 'Open Reports', route: '/reports' },
        { label: 'Unsafe Link', route: 'javascript:alert(1)' },
        { label: 'External Link', route: '//evil.example/steal' },
      ],
      followUpQuestions: ['Which 5 server hard gates block application stage moves?'],
    });

    const u = userEvent.setup();
    const { onClose } = renderDrawer();

    const dialog = await screen.findByRole('dialog', { name: 'RecruitFlow Guide' });
    expect(dialog).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /GATE_SCORECARD_NOT_SUBMITTED/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Extra fourth prompt/ })).not.toBeInTheDocument();
    expect(screen.getByText('Blocker help')).toBeInTheDocument();
    expect(screen.getByText('Live report question')).toBeInTheDocument();
    expect(await axeViolations(document.body)).toEqual([]);

    await u.click(screen.getByRole('button', { name: /GATE_SCORECARD_NOT_SUBMITTED/ }));

    expect(await screen.findByText(/Submit a scorecard on/)).toBeInTheDocument();
    expect(screen.getByText('Guide answer')).toBeInTheDocument();
    expect(screen.getByText('AI')).toBeInTheDocument();
    expect(screen.getByText(/Verified sources \(1\)/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Unsafe Link/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /External Link/ })).not.toBeInTheDocument();
    expect(postApi).toHaveBeenCalledWith(
      '/assistant/ask',
      expect.objectContaining({
        seat: 'employee',
        currentRoute: '/applications/a1',
        question: 'Why did Move to Offer return GATE_SCORECARD_NOT_SUBMITTED?',
      }),
    );

    const primaryAction = screen.getByRole('link', { name: 'Open My Work' });
    const secondaryAction = screen.getByRole('link', { name: 'Open Reports' });
    expect(primaryAction.className).toContain('rf2-btn--primary');
    expect(secondaryAction.className).toContain('rf2-btn--secondary');

    await u.click(primaryAction);
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByText('navigated to my work')).toBeInTheDocument();
  });

  it('distinguishes Live report answers with verified scope and Grounded guide fallback answers', async () => {
    getApi.mockResolvedValue({
      seat: 'manager',
      mode: 'grounded-fallback',
      prompts: ['How many offers are pending approval?'],
    });
    postApi
      .mockResolvedValueOnce({
        answer: 'Scope: Riyadh Medical Center\nDate range: 2026-11-01 to 2026-11-30\n\nTotal pending offers: 4.',
        mode: 'live-report',
        seat: 'manager',
        citations: [],
        suggestedActions: [{ label: 'Open Reports', route: '/reports' }],
        followUpQuestions: ['Show grounded approval policy'],
      })
      .mockResolvedValueOnce({
        answer: 'Approvers review offers in `/approvals`.\n\n**Related guide details:**\n\nSecondary policy notes.',
        mode: 'grounded-fallback',
        seat: 'manager',
        citations: [],
        suggestedActions: [],
        followUpQuestions: [],
      });

    const u = userEvent.setup();
    renderDrawer({ seat: 'manager' }, '/reports');

    expect(await screen.findByText(/Grounded guide mode/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /How many offers are pending approval/ }));

    expect(await screen.findByText('Live report')).toBeInTheDocument();
    expect(screen.getAllByText('Riyadh Medical Center')).toHaveLength(1);
    expect(screen.getAllByText('2026-11-01 to 2026-11-30')).toHaveLength(1);
    expect(screen.getByText('Total pending offers: 4.')).toBeInTheDocument();
    expect(await axeViolations(document.body)).toEqual([]);

    await u.click(screen.getByRole('button', { name: /Show grounded approval policy/ }));
    expect(await screen.findByText('Guide answer')).toBeInTheDocument();
    expect(screen.getAllByText('Grounded').length).toBeGreaterThan(0);
    expect(screen.getByText('View related guide details')).toBeInTheDocument();
  });

  it('shows rate-limit recovery UI on 429, retries without duplicating turns, and allows editing', async () => {
    getApi.mockResolvedValue({ seat: 'manager', mode: 'grounded-fallback', prompts: [] });
    postApi
      .mockRejectedValueOnce({ statusCode: 429, retryAfterSeconds: 12, message: 'Too many requests' })
      .mockResolvedValueOnce({
        answer: '**Where to go:** `/vacancy-requests`',
        mode: 'grounded-fallback',
        seat: 'manager',
        citations: [],
        suggestedActions: [],
        followUpQuestions: [],
      });

    const u = userEvent.setup();
    renderDrawer({ seat: 'manager', initialQuestion: 'Why does DUE_DATE_REQUIRED happen?' });

    const input = await screen.findByLabelText('Ask a question about RecruitFlow');
    expect(input).toHaveValue('Why does DUE_DATE_REQUIRED happen?');
    await u.click(screen.getByRole('button', { name: 'Send question' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Rate limit reached.*12s/i);
    expect(screen.getByRole('button', { name: 'Edit question' })).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Retry question' }));
    expect(await screen.findByText('/vacancy-requests')).toBeInTheDocument();
    expect(screen.getAllByText('Why does DUE_DATE_REQUIRED happen?')).toHaveLength(1);
    expect(postApi).toHaveBeenLastCalledWith('/assistant/ask', expect.objectContaining({ history: [] }));
  });

  it('switches drawer chrome between English and Arabic RTL without mutating document lang/dir', async () => {
    getApi.mockResolvedValue({ seat: 'employee', mode: 'grounded-fallback', prompts: ['إزاي أبعت الأوفر بعد الموافقة؟'] });
    postApi.mockResolvedValue({
      answer: 'العرض جاهز بعد الموافقة.\n\n### الخطوات\n١. افتح العرض.\n\n٢. راجع تاريخ البداية.\n\nالمطلوب\n- القالب\n- التاريخ',
      mode: 'grounded-fallback',
      seat: 'employee',
      citations: [],
      suggestedActions: [{ label: 'افتح العروض الجاهزة', route: '/offers?status=Approved' }],
      followUpQuestions: ['إزاي أسجل الرد؟'],
    });

    const user = userEvent.setup();
    renderDrawer();

    const dialog = await screen.findByRole('dialog', { name: 'RecruitFlow Guide' });
    expect(dialog).toHaveAttribute('dir', 'ltr');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');

    await user.click(screen.getByRole('button', { name: 'Switch guide language to Arabic' }));
    expect(dialog).toHaveAttribute('dir', 'rtl');
    expect(dialog).toHaveAttribute('lang', 'ar');
    expect(screen.getByRole('heading', { name: 'دليل RecruitFlow' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');

    await user.click(await screen.findByRole('button', { name: /إزاي أبعت/ }));
    const list = screen.getAllByRole('list')[0]!;
    expect(list.tagName).toBe('OL');
    expect(list.closest('[dir="auto"]')).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'افتح العروض الجاهزة' })).toHaveAttribute('href', '/offers?status=Approved');
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('closes on Escape, restores focus to launcher, and keeps help in the assistant', async () => {
    getApi.mockResolvedValue({ seat: 'admin', mode: 'grounded-fallback', prompts: [] });
    const u = userEvent.setup();
    const onCloseSpy = vi.fn();

    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Launcher
          </button>
          <AssistantDrawer
            open={open}
            seat="admin"
            onClose={() => {
              onCloseSpy();
              setOpen(false);
            }}
          />
        </>
      );
    }

    document.documentElement.setAttribute('data-ui', 'v2');
    render(
      <MemoryRouter initialEntries={['/users']}>
        <Host />
      </MemoryRouter>,
    );

    const launcher = screen.getByRole('button', { name: 'Launcher' });
    await u.click(launcher);
    await screen.findByRole('dialog', { name: 'RecruitFlow Guide' });
    expect(screen.queryByRole('button', { name: 'Page Guide' })).not.toBeInTheDocument();

    await u.keyboard('{Escape}');
    await waitFor(() => expect(onCloseSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(launcher).toHaveFocus();
  });

  it('preserves unsent composer draft when clicking a suggestion card and does not submit during IME composition', async () => {
    getApi.mockResolvedValue({
      seat: 'employee',
      mode: 'llm',
      prompts: ['How do I schedule an interview?'],
    });
    postApi.mockResolvedValue({
      answer: 'Open the application file and pick Schedule.',
      mode: 'llm',
      seat: 'employee',
      citations: [],
      suggestedActions: [],
      followUpQuestions: [],
    });

    const u = userEvent.setup();
    renderDrawer();

    const input = await screen.findByLabelText('Ask a question about RecruitFlow');
    await u.type(input, 'My unsent draft');
    expect(input).toHaveValue('My unsent draft');

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(postApi).not.toHaveBeenCalled();

    await u.click(await screen.findByRole('button', { name: /How do I schedule an interview/ }));
    expect(await screen.findByText(/Open the application file/)).toBeInTheDocument();
    expect(input).toHaveValue('My unsent draft');
  });

  it('drops stale ask responses after permission scopeKey and seat change', async () => {
    const firstAsk = createDeferred<AssistantAskResponse>();
    getApi.mockResolvedValue({ seat: 'admin', mode: 'llm', prompts: ['Show admin users help'] });
    postApi.mockReturnValueOnce(firstAsk.promise);

    document.documentElement.setAttribute('data-ui', 'v2');
    const u = userEvent.setup();
    const { rerender } = render(
      <MemoryRouter initialEntries={['/users']}>
        <AssistantDrawer open seat="admin" scopeKey="u1:org1:ADMIN:USERS_VIEW" onClose={vi.fn()} />
      </MemoryRouter>,
    );

    await u.click(await screen.findByRole('button', { name: /Show admin users help/ }));
    expect(await screen.findByLabelText('Looking up your answer…')).toBeInTheDocument();

    // Switch scope/seat while request is in flight.
    getApi.mockResolvedValueOnce({ seat: 'employee', mode: 'llm', prompts: ['Employee task help'] });
    rerender(
      <MemoryRouter initialEntries={['/users']}>
        <AssistantDrawer open seat="employee" scopeKey="u1:org1:RECRUITER:VACANCY_VIEW" onClose={vi.fn()} />
      </MemoryRouter>,
    );

    firstAsk.resolve({
      answer: 'STALE ADMIN ANSWER MUST NOT APPEAR',
      mode: 'llm',
      seat: 'admin',
      citations: [],
      suggestedActions: [{ label: 'Admin Users', route: '/users' }],
      followUpQuestions: [],
    });

    // Wait for both the new scope suggestions and any microtasks from the stale resolution.
    expect(await screen.findByRole('button', { name: /Employee task help/ })).toBeInTheDocument();
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText('STALE ADMIN ANSWER MUST NOT APPEAR')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Admin Users/ })).not.toBeInTheDocument();
  });

  it('drops stale suggestions responses after route change and avoids duplicate requests for unchanged context', async () => {
    const staleSuggestions = createDeferred<{ seat: string; mode: string; prompts: string[] }>();
    getApi
      .mockReturnValueOnce(staleSuggestions.promise)
      .mockResolvedValueOnce({ seat: 'employee', mode: 'llm', prompts: ['Reports help'] });

    function StatefulHost() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <RouteSwitcher to="/reports" label="Go to reports" />
          <button type="button" onClick={() => setOpen((v) => !v)}>
            Toggle drawer
          </button>
          <AssistantDrawer open={open} seat="employee" onClose={() => setOpen(false)} />
        </>
      );
    }

    document.documentElement.setAttribute('data-ui', 'v2');
    const u = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/applications/a1']}>
        <StatefulHost />
      </MemoryRouter>,
    );

    await u.click(screen.getByRole('button', { name: 'Go to reports' }));
    staleSuggestions.resolve({ seat: 'employee', mode: 'llm', prompts: ['STALE APPLICATION PROMPT'] });

    expect(await screen.findByRole('button', { name: /Reports help/ })).toBeInTheDocument();
    await Promise.resolve();
    expect(screen.queryByRole('button', { name: /STALE APPLICATION PROMPT/ })).not.toBeInTheDocument();

    const callsBeforeClose = getApi.mock.calls.length;
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await u.click(screen.getByRole('button', { name: 'Toggle drawer' }));
    expect(await screen.findByRole('button', { name: /Reports help/ })).toBeInTheDocument();
    expect(getApi).toHaveBeenCalledTimes(callsBeforeClose);
  });

  it('shows restricted empty suggestions without a retry loop on 403', async () => {
    getApi.mockRejectedValue({ statusCode: 403, message: 'Forbidden' });
    renderDrawer({ seat: 'employee' }, '/audit-log');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/not available for your current access/i);
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('shows active-page context badge, copies AI answers, and auto-submits error handoffs with errorCode', async () => {
    getApi.mockResolvedValue({ seat: 'employee', mode: 'llm', prompts: [] });
    postApi.mockResolvedValue({
      answer: 'Save a non-empty Screening note first, then move the file to Interview.',
      mode: 'llm',
      seat: 'employee',
      provider: 'nvidia:meta/llama-3.3-70b-instruct',
      citations: [],
      suggestedActions: [],
      followUpQuestions: [],
    });

    const onConsumed = vi.fn();
    const u = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderDrawer(
      {
        seat: 'employee',
        initialQuestion: 'Why did this action fail with GATE_SCREEN_NOTE_MISSING and what is my Next action?',
        initialErrorCode: 'GATE_SCREEN_NOTE_MISSING',
        autoSubmit: true,
        onInitialQuestionConsumed: onConsumed,
      },
      '/candidates/compare?job=job-1',
    );

    expect(await screen.findByText('Candidate Compare')).toBeInTheDocument();
    expect(await screen.findByText('Guide answer')).toBeInTheDocument();
    expect(await screen.findByText(/Save a non-empty Screening note first/)).toBeInTheDocument();
    expect(onConsumed).toHaveBeenCalledTimes(1);
    expect(postApi).toHaveBeenCalledWith(
      '/assistant/ask',
      expect.objectContaining({
        seat: 'employee',
        currentRoute: '/candidates/compare?job=job-1',
        errorCode: 'GATE_SCREEN_NOTE_MISSING',
      }),
    );

    await u.click(screen.getByRole('button', { name: 'Copy answer' }));
    expect(writeText).toHaveBeenCalledWith('Save a non-empty Screening note first, then move the file to Interview.');
    expect(await screen.findByRole('button', { name: 'Copied answer' })).toBeInTheDocument();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('clears prior error context when navigating to another page', async () => {
    getApi.mockResolvedValue({ seat: 'employee', mode: 'llm', prompts: [] });
    const u = userEvent.setup();

    renderDrawer(
      {
        initialQuestion: 'Explain this error',
        initialErrorCode: 'GATE_SCREEN_NOTE_MISSING',
        autoSubmit: false,
      },
      '/applications/a1',
      <RouteSwitcher to="/reports" label="Go to reports" />,
    );

    expect(await screen.findByText('GATE_SCREEN_NOTE_MISSING')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Go to reports' }));
    await waitFor(() => {
      expect(screen.queryByText('GATE_SCREEN_NOTE_MISSING')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Reports')).toBeInTheDocument();
  });

  it('FormError dispatches a PII-free rf2:open-assistant event with inferred gate code', async () => {
    const events: unknown[] = [];
    const listener = (ev: Event) => events.push((ev as CustomEvent).detail);
    window.addEventListener('rf2:open-assistant', listener);
    try {
      const u = userEvent.setup();
      render(<FormError text="Interview needs a saved screen note. Missing: screen note. Log the screen with a note first." />);
      await u.click(screen.getByRole('button', { name: /Ask AI Guide/i }));
      expect(events).toEqual([
        {
          question: 'Why did this action fail with GATE_SCREEN_NOTE_MISSING and what is my Next action?',
          errorCode: 'GATE_SCREEN_NOTE_MISSING',
          autoSubmit: true,
        },
      ]);
    } finally {
      window.removeEventListener('rf2:open-assistant', listener);
    }
  });
});

describe('assistantHelpers', () => {
  it('validates safe internal routes and strips sensitive query params', () => {
    expect(isSafeInternalRoute('/my-work')).toBe(true);
    expect(isSafeInternalRoute('/offers?status=Approved')).toBe(true);
    expect(isSafeInternalRoute('//evil.com')).toBe(false);
    expect(isSafeInternalRoute('javascript:alert(1)')).toBe(false);
    expect(isSafeInternalRoute('https://example.com')).toBe(false);
    expect(isSafeInternalRoute('/path\\escape')).toBe(false);

    expect(sanitizeRouteContext('/candidates/compare', '?job=job-1&token=secret&email=a@b.com'))
      .toBe('/candidates/compare?job=job-1');
    expect(sanitizeErrorCode('gate_screen_note_missing')).toBe('GATE_SCREEN_NOTE_MISSING');
    expect(sanitizeErrorCode('bad payload with spaces')).toBeUndefined();
  });

  it('extracts only explicitly verified live-report scope and date range', () => {
    expect(extractVerifiedLiveScope('Total open roles: 12.')).toEqual({});
    expect(extractVerifiedLiveScope('**Scope:** Jeddah Hospital\n**Date range:** Last 30 days\nTotal: 8'))
      .toEqual({ scope: 'Jeddah Hospital', dateRange: 'Last 30 days' });
  });
});

describe('Users walkthroughs (ADM-24b)', () => {
  it('shows only read-only Find inactive users for view-only Admin and never shows Delete', async () => {
    getApi.mockResolvedValue({ seat: 'admin', mode: 'grounded-fallback', prompts: [] });
    renderDrawer(
      {
        seat: 'admin',
        scopeKey: 'u1:org1:ADMINISTRATOR:USERS_VIEW',
        canOpenRoute: (route) => route.startsWith('/users'),
        canManageUsers: false,
      },
      '/users',
    );

    expect(await screen.findByRole('button', { name: /Find inactive users/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Deactivate an account/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reactivate an account/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();
  });

  it('steps through Deactivate walkthrough locally with Back/Next, Open Users link, and Arabic RTL', async () => {
    getApi.mockRejectedValue({ statusCode: 503, message: 'Provider offline' });
    const u = userEvent.setup();
    renderDrawer(
      {
        seat: 'admin',
        scopeKey: 'u1:org1:ADMINISTRATOR:USERS_MANAGE,USERS_VIEW',
        canOpenRoute: (route) => route.startsWith('/users'),
        canManageUsers: true,
      },
      '/users',
    );

    expect(await screen.findByRole('button', { name: /Find inactive users/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Deactivate an account/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reactivate an account/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete an eligible invited user/i })).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: /Deactivate an account/i }));
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Users' })).toHaveAttribute('href', '/users');
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Confirm deactivate/ })).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 3 of 4')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'If blocked by USER_OWNS_OPEN_WORK' }),
    ).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Switch guide language to Arabic' }));
    expect(screen.getByText('الخطوة 3 من 4')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'إذا تم الإيقاف بسبب USER_OWNS_OPEN_WORK' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'السابق' })).toBeEnabled();
    expect(postApi).not.toHaveBeenCalled();
  });

  it('preserves the active step when reopening on /users and performs no mutation', async () => {
    getApi.mockResolvedValue({ seat: 'admin', mode: 'grounded-fallback', prompts: [] });
    const u = userEvent.setup();
    document.documentElement.setAttribute('data-ui', 'v2');
    const drawerProps = {
      seat: 'admin' as const,
      scopeKey: 'u1:org1:ADMINISTRATOR:USERS_MANAGE,USERS_VIEW',
      canOpenRoute: (route: string) => route.startsWith('/users'),
      canManageUsers: true,
      onClose: vi.fn(),
    };
    const { rerender } = render(
      <MemoryRouter initialEntries={['/users']}>
        <AssistantDrawer open {...drawerProps} />
      </MemoryRouter>,
    );

    await u.click(await screen.findByRole('button', { name: /Deactivate an account/i }));
    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();

    rerender(
      <MemoryRouter initialEntries={['/users']}>
        <AssistantDrawer open={false} {...drawerProps} />
      </MemoryRouter>,
    );
    rerender(
      <MemoryRouter initialEntries={['/users']}>
        <AssistantDrawer open {...drawerProps} />
      </MemoryRouter>,
    );

    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Confirm deactivate/ })).toBeInTheDocument();
    expect(postApi).not.toHaveBeenCalled();
  });

  it('resets active walkthrough when scopeKey changes', async () => {
    getApi.mockResolvedValue({ seat: 'admin', mode: 'grounded-fallback', prompts: [] });
    const u = userEvent.setup();
    document.documentElement.setAttribute('data-ui', 'v2');
    const { rerender } = render(
      <MemoryRouter initialEntries={['/users']}>
        <AssistantDrawer
          open
          seat="admin"
          scopeKey="u1:org1:ADMINISTRATOR:USERS_MANAGE,USERS_VIEW"
          canOpenRoute={(route) => route.startsWith('/users')}
          canManageUsers
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );

    await u.click(await screen.findByRole('button', { name: /Reactivate an account/i }));
    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();

    rerender(
      <MemoryRouter initialEntries={['/users']}>
        <AssistantDrawer
          open
          seat="employee"
          scopeKey="u1:org1:RECRUITER:VACANCY_VIEW"
          canOpenRoute={() => false}
          canManageUsers={false}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByText('Step 2 of 3')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reactivate an account/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();
  });

  it('steps through Delete an eligible invited user locally with gated Audit link, Arabic RTL, axe check, and no API writes', async () => {
    getApi.mockResolvedValue({ seat: 'admin', mode: 'grounded-fallback', prompts: [] });
    const u = userEvent.setup();
    renderDrawer(
      {
        seat: 'admin',
        scopeKey: 'u1:org1:ADMINISTRATOR:USERS_MANAGE,USERS_VIEW',
        canOpenRoute: (route) => route.startsWith('/users'),
        canManageUsers: true,
      },
      '/users',
    );

    await u.click(await screen.findByRole('button', { name: /Delete an eligible invited user/i }));
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Filter by Status: Invited' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Users' })).toHaveAttribute('href', '/users');
    expect(await axeViolations(document.body)).toEqual([]);

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /check server eligibility/i })).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 3 of 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Confirm permanent delete/i })).toBeInTheDocument();
    expect(screen.getByText(/never opens a confirm dialog/i)).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 4 of 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Verify removal and check Audit if permitted' })).toBeInTheDocument();
    // Audit link is hidden when canOpenRoute does not permit /audit-log.
    expect(screen.queryByRole('link', { name: 'Open Audit Log' })).not.toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Switch guide language to Arabic' }));
    expect(screen.getByText('الخطوة 4 من 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'تحقق من إزالة الحساب وراجع سجل التدقيق إن كانت لديك صلاحية' })).toBeInTheDocument();
    expect(postApi).not.toHaveBeenCalled();
  });
});
