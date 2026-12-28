import { useEffect, useId, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Info, Search, X } from 'lucide-react';
import { ButtonV2, EmptyStateV2, ErrorStateV2, ForbiddenStateV2, InputV2, SkeletonV2, WorkspaceHeaderV2 } from '../../components/v2';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { useAuth } from '../../auth/AuthContext';
import { scopedSearch, type ScopedSearch } from '../api/searchNotify';
import { canOpenRoute, routeActor, v2Redirect } from '../destinations';
import { usePageReturn } from '../returnTarget';
import type { Seat } from '../seat';
import '../styles/v2-layout.css';
import './search.css';

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading'; key: string }
  | { kind: 'ready'; key: string; data: ScopedSearch }
  | { kind: 'forbidden'; key: string }
  | { kind: 'error'; key: string; message: string };

const isSeat = (value: unknown): value is Seat => value === 'employee' || value === 'manager' || value === 'admin';
const slugifyId = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'group';

/** E07 full results page (/search?q=), v2 shell only. */
export function SearchV2() {
  const shell = useV2Shell();
  const user = useAuth().user;
  const meId = user?.id;
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const [draft, setDraft] = useState(q);
  const [attempt, setAttempt] = useState(0);
  const [clearedScope, setClearedScope] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestIdRef = useRef(0);
  const headingBaseId = useId();
  const pageReturn = usePageReturn();

  useEffect(() => { setDraft(q); }, [q]);

  const roleKey = (user?.roles ?? []).map((role) => role.code).sort().join(',');
  const permListKey = (user?.permissions ?? []).slice().sort().join(',');
  const seatKey = shell?.seat ?? '';
  const scopeKey = `${user?.organizationId ?? ''}|${meId ?? ''}|${seatKey}|${roleKey}|${permListKey}`;
  const requestKey = `${scopeKey}\n${q}`;

  const actor = shell && isSeat(shell.seat) ? routeActor(shell.seat, user) : null;

  const canOpenHref = (href: string): boolean => {
    if (!href.startsWith('/') || href.startsWith('//')) return false;
    if (!actor) return true;
    if (v2Redirect(actor.seat, href, actor) !== null) return false;
    if ((actor.permissions !== undefined || actor.isAdministrator) && !canOpenRoute(href, actor.permissions, actor.isAdministrator)) {
      return false;
    }
    return true;
  };

  const [state, setState] = useState<SearchState>({ kind: 'idle' });

  useEffect(() => {
    const reqId = ++requestIdRef.current;
    if (!shell || q.length < 2 || !meId) {
      setState((prev) => (prev.kind === 'idle' ? prev : { kind: 'idle' }));
      return undefined;
    }
    const sig = { aborted: false };
    setState({ kind: 'loading', key: requestKey });
    setClearedScope(null);
    scopedSearch(q, sig, pageReturn)
      .then((data) => {
        if (sig.aborted || requestIdRef.current !== reqId) return;
        setState({ kind: 'ready', key: requestKey, data });
      })
      .catch((e: { statusCode?: number; message?: string }) => {
        if (sig.aborted || requestIdRef.current !== reqId) return;
        if (e?.statusCode === 403) {
          setState({ kind: 'forbidden', key: requestKey });
        } else {
          const message = e?.message || 'Search failed.';
          setState({ kind: 'error', key: requestKey, message });
        }
      });
    return () => { sig.aborted = true; };
  }, [shell, q, meId, pageReturn, requestKey, attempt]);

  if (!shell) return <Navigate to="/" replace />;

  const activeState: SearchState = q.length < 2 || !meId
    ? { kind: 'idle' }
    : state.kind !== 'idle' && state.key === requestKey
      ? state
      : { kind: 'loading', key: requestKey };

  // Announce only the same scoped response that is currently visible.
  const announcement = () => {
    switch (activeState.kind) {
      case 'idle': return !q && clearedScope === scopeKey ? 'Search cleared.' : '';
      case 'loading': return `Searching for ${q}.`;
      case 'forbidden': return 'Your role does not include search.';
      case 'error': return `Search failed: ${activeState.message}`;
      case 'ready': {
        const { shown, hidden } = activeState.data;
        return shown === 0
          ? `No matches found for ${q}.`
          : `${shown} result${shown === 1 ? '' : 's'} shown for ${q}.${hidden ? ` ${hidden} outside your scope.` : ''}`;
      }
    }
  };

  const clearSearch = ({ replace = true, focus = true }: { replace?: boolean; focus?: boolean } = {}) => {
    const hadQuery = params.has('q');
    const hadContent = draft.length > 0 || hadQuery || state.kind !== 'idle';
    requestIdRef.current += 1;
    setDraft('');
    setState((prev) => (prev.kind === 'idle' ? prev : { kind: 'idle' }));
    if (hadContent) setClearedScope(scopeKey);
    if (hadQuery) {
      const next = new URLSearchParams(params);
      next.delete('q');
      setParams(next, replace ? { replace: true } : undefined);
    }
    if (focus) inputRef.current?.focus();
  };

  const retrySearch = () => {
    if (q.length >= 2) setAttempt((n) => n + 1);
  };

  const hasText = draft.length > 0 || q.length > 0;

  return (
    <div className="rf2-jobs">
      <WorkspaceHeaderV2 variant="hero" eyebrow="Saudi German Health · Workspace search"
        title="Search results" icon={<Search />}
        description={q.length < 2 ? 'Search candidates, jobs and your work.' : `Results for “${q}”`}>
        <form className="rf2-search-page-form" role="search" aria-label="Search workspace" noValidate onSubmit={(event) => {
          event.preventDefault();
          const value = draft.trim();
          if (!value) {
            clearSearch();
            return;
          }
          setDraft(value);
          if (value === q && params.get('q') === value) {
            if (value.length >= 2) setAttempt((n) => n + 1);
            return;
          }
          const next = new URLSearchParams(params);
          next.set('q', value);
          setParams(next);
        }}>
          <InputV2
            ref={inputRef}
            type="search"
            label="Search workspace"
            autoComplete="off"
            enterKeyHint="search"
            value={draft}
            onChange={(event) => {
              const value = event.target.value;
              if (value.trim() === '') {
                clearSearch({ replace: true, focus: true });
                return;
              }
              setDraft(value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && hasText) {
                event.preventDefault();
                clearSearch({ replace: true, focus: true });
              }
            }}
            placeholder="Name, position or code"
          />
          <div className="rf2-search-page-actions">
            {hasText ? (
              <ButtonV2 type="button" kind="secondary" icon={<X />} onClick={() => clearSearch({ replace: true, focus: true })}>Clear</ButtonV2>
            ) : null}
            <ButtonV2 type="submit" icon={<Search />} aria-busy={activeState.kind === 'loading' || undefined}>Search</ButtonV2>
          </div>
        </form>
      </WorkspaceHeaderV2>
      <p className="rf2-sr-only" role="status" aria-live="polite">{announcement()}</p>
      {q.length === 0 ? (
        <EmptyStateV2 icon={<Search />} title="Search your workspace" body="Enter at least 2 characters to search candidates, jobs, and tasks within your scope." />
      ) : q.length < 2 ? (
        <p className="rf2-inline-note" role="status">Type at least 2 characters to search.</p>
      ) : !meId || activeState.kind === 'loading' ? (
        <SkeletonV2 lines={5} label="Searching…" />
      ) : activeState.kind === 'forbidden' ? (
        <ForbiddenStateV2 body="Your role does not include search." />
      ) : activeState.kind === 'error' ? (
        <ErrorStateV2
          title="Search failed"
          body={activeState.message}
          action={<ButtonV2 kind="secondary" onClick={retrySearch}>Try again</ButtonV2>}
        />
      ) : activeState.kind === 'ready' && activeState.data.shown === 0 ? (
        <EmptyStateV2 title="No matches in your work" body={activeState.data.hidden ? 'Some matches are outside your scope and are not shown.' : 'Try a name, job title or code.'} />
      ) : activeState.kind === 'ready' ? activeState.data.groups.map((g) => {
        const groupId = `${headingBaseId}-${slugifyId(g.label)}`;
        return (
          <section key={g.label} className="rf2-panel" aria-labelledby={groupId}>
            <h2 id={groupId} className="rf2-jobs__section">{g.label} <span className="rf2-jtable__sub">{g.items.length}</span></h2>
            <ul className="rf2-sresults">{g.items.map((r) => {
              const allowed = r.href ? canOpenHref(r.href) : false;
              const sub = [r.meta, r.note, r.href && !allowed ? 'Not available for your role' : null].filter(Boolean).join(' · ');
              return (
                <li key={r.key}>
                  {r.href && allowed
                    ? <Link to={r.href} className="rf2-kcard__name">{r.title}</Link>
                    : <span className="rf2-jtable__name">{r.title}</span>}
                  {sub ? <span className="rf2-jtable__sub">{sub}</span> : null}
                </li>
              );
            })}</ul>
          </section>
        );
      }) : null}
      {q.length >= 2 && activeState.kind === 'ready' && activeState.data.partial ? (
        <p className="rf2-inline-note" data-tone="warning" role="status"><Info aria-hidden="true" /> Some supporting records could not be checked, so results or status details may be incomplete.</p>
      ) : null}
      {q.length >= 2 && activeState.kind === 'ready' && activeState.data.hidden ? (
        <p className="rf2-inline-note"><Info aria-hidden="true" /> {activeState.data.hidden} match{activeState.data.hidden === 1 ? ' is' : 'es are'} outside your scope and not shown. Other recruiters' jobs show title, site and seats only.</p>
      ) : null}
    </div>
  );
}
