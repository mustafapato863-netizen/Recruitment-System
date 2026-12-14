import { Fragment, useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, BookOpen, Bot, ChartNoAxesColumn, Check, Copy, RefreshCw, Send, Sparkles, X } from 'lucide-react';
import type {
  AssistantActionLink,
  AssistantAnswerMode,
  AssistantAskResponse,
  AssistantCitation,
  AssistantHistoryTurn,
  AssistantSeat,
} from '@recruitflow/contracts';
import { SkeletonV2 } from '../../components/v2';
import { askAssistant, fetchAssistantSuggestions } from '../api/assistant';
import './assistant.css';

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mode?: AssistantAnswerMode;
  provider?: string;
  citations?: AssistantCitation[];
  suggestedActions?: AssistantActionLink[];
  followUpQuestions?: string[];
  warnings?: string[];
}

export interface AssistantDrawerProps {
  open: boolean;
  seat: AssistantSeat;
  initialQuestion?: string | null;
  initialErrorCode?: string | null;
  autoSubmit?: boolean;
  onInitialQuestionConsumed?: () => void;
  onClose: () => void;
}

const SEAT_DISPLAY: Record<AssistantSeat, string> = {
  employee: 'Employee Workspace',
  manager: 'Manager Workspace',
  admin: 'Admin Workspace',
};

function pageLabelForPath(pathname: string): string | null {
  if (pathname.startsWith('/candidates/compare')) return 'Candidate Compare';
  if (pathname.startsWith('/candidates/upload-cv') || /^\/vacancies\/[^/]+\/upload-cv/.test(pathname)) return 'CV Intake';
  if (pathname.startsWith('/cv-bank')) return 'CV Bank';
  if (pathname.startsWith('/candidates')) return 'Candidates';
  if (pathname.startsWith('/sourcing-match')) return 'Smart Match';
  if (/^\/applications\/[^/]+\/screening/.test(pathname)) return 'Screening';
  if (pathname.startsWith('/applications')) return 'Application File';
  if (/^\/interviews\/[^/]+\/scorecard/.test(pathname)) return 'Scorecard';
  if (pathname.startsWith('/my-interviews')) return 'My Interviews';
  if (pathname.startsWith('/team-interviews')) return 'Team Interviews';
  if (pathname.startsWith('/interviews')) return 'Interviews';
  if (pathname.startsWith('/vacancies')) return 'Jobs';
  if (pathname.startsWith('/vacancy-requests')) return 'Requisitions';
  if (pathname.startsWith('/approvals')) return 'Approvals';
  if (pathname.startsWith('/offers')) return 'Offers';
  if (pathname.startsWith('/hires') || pathname.startsWith('/joinings')) return 'Hires & Joining';
  if (pathname.startsWith('/licenses')) return 'Medical Licenses';
  if (pathname.startsWith('/reports')) return 'Reports';
  if (pathname.startsWith('/master-data')) return 'Master Data';
  if (pathname.startsWith('/pipeline-settings')) return 'Pipeline Settings';
  if (pathname.startsWith('/whatsapp-templates')) return 'WhatsApp Templates';
  if (pathname.startsWith('/users')) return 'Users & Access';
  if (pathname.startsWith('/roles')) return 'Roles & Permissions';
  if (pathname.startsWith('/audit-log')) return 'Audit Log';
  if (pathname.startsWith('/integrations')) return 'Integrations';
  if (pathname.startsWith('/my-work')) return 'My Work';
  if (pathname.startsWith('/team-work')) return 'Team Work';
  if (pathname.startsWith('/my-result')) return 'My Result';
  return null;
}

function renderInlineMarkdown(line: string): ReactNode[] {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return <code key={i}>{tok.slice(1, -1)}</code>;
    }
    return <Fragment key={i}>{tok}</Fragment>;
  });
}

type ProseBlock = { kind: 'paragraph' | 'heading' | 'bullets' | 'steps'; lines: string[]; start?: number };

function AssistantProse({ text }: { text: string }) {
  const blocks: ProseBlock[] = [];
  let current: ProseBlock | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      // Models sometimes put blank lines between consecutive list items.
      if (current?.kind !== 'steps' && current?.kind !== 'bullets') current = undefined;
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    const step = line.match(/^([0-9٠-٩]+)[.)]\s+(.+)$/u);
    const bullet = line.match(/^[-*•]\s+(.+)$/);
    const kind = heading ? 'heading' : step ? 'steps' : bullet ? 'bullets' : 'paragraph';
    const content = heading?.[1] ?? step?.[2] ?? bullet?.[1] ?? line;
    if (!current || current.kind !== kind || kind === 'heading') {
      current = { kind, lines: [] };
      if (step?.[1]) current.start = Number(step[1].replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)));
      blocks.push(current);
    }
    current.lines.push(content);
  }
  return (
    <div className="rf2-assistant-prose" dir="auto">
      {blocks.map(({ kind, lines, start }, index) => {
        if (kind === 'heading') return <h3 key={index}>{renderInlineMarkdown(lines[0]!)}</h3>;
        if (kind === 'steps' || kind === 'bullets') {
          const items = lines.map((line, i) => <li key={i}>{renderInlineMarkdown(line)}</li>);
          return kind === 'steps' ? <ol key={index} start={start}>{items}</ol> : <ul key={index}>{items}</ul>;
        }
        return <p key={index}>{lines.map((line, i) => <Fragment key={i}>{i > 0 ? <br /> : null}{renderInlineMarkdown(line)}</Fragment>)}</p>;
      })}
    </div>
  );
}

function AssistantResponse({ turn }: { turn: ChatTurn }) {
  const detailsHeading = '\n\n**Related guide details:**\n\n';
  const detailsStart = turn.text.indexOf(detailsHeading);

  if (turn.mode !== 'grounded-fallback' || detailsStart < 0) {
    return <AssistantProse text={turn.text} />;
  }

  return (
    <>
      <AssistantProse text={turn.text.slice(0, detailsStart)} />
      <details className="rf2-assistant-citations">
        <summary>View related guide details</summary>
        <AssistantProse text={turn.text.slice(detailsStart + detailsHeading.length)} />
      </details>
    </>
  );
}

export function AssistantDrawer({
  open,
  seat,
  initialQuestion,
  initialErrorCode,
  autoSubmit = false,
  onInitialQuestionConsumed,
  onClose,
}: AssistantDrawerProps) {
  const location = useLocation();

  const titleId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const submitting = useRef(false);
  const suggestionRequest = useRef(0);
  const turnSequence = useRef(0);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const consumedSeedRef = useRef<string | null>(null);
  const onInitialQuestionConsumedRef = useRef(onInitialQuestionConsumed);
  useEffect(() => { onInitialQuestionConsumedRef.current = onInitialQuestionConsumed; }, [onInitialQuestionConsumed]);

  const [question, setQuestion] = useState('');
  const [pendingErrorCode, setPendingErrorCode] = useState<string | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [prompts, setPrompts] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [askError, setAskError] = useState<{ message: string; lastQuestion: string; lastErrorCode?: string } | null>(null);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);

  const currentRoute = `${location.pathname}${location.search}`;
  const pageLabel = pageLabelForPath(location.pathname);

  const loadSuggestions = useCallback(async () => {
    const request = ++suggestionRequest.current;
    setLoadingSuggestions(true);
    setSuggestionsError(null);
    try {
      const res = await fetchAssistantSuggestions(currentRoute, seat);
      if (request === suggestionRequest.current) setPrompts(res.prompts);
    } catch {
      if (request === suggestionRequest.current) setSuggestionsError('Could not load suggested questions.');
    } finally {
      if (request === suggestionRequest.current) setLoadingSuggestions(false);
    }
  }, [currentRoute, seat]);

  useEffect(() => {
    if (!open) return undefined;
    void loadSuggestions();
    return () => { suggestionRequest.current += 1; };
  }, [open, loadSuggestions]);

  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const previousFocus = document.activeElement;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const stops = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea:not(:disabled), a[href], summary');
      const visible = Array.from(stops ?? []).filter((stop) => !stop.closest('details:not([open])') || stop.tagName === 'SUMMARY');
      const first = visible[0];
      const last = visible.at(-1);
      if (!first || !last) return;
      if (!dialogRef.current?.contains(document.activeElement) || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [open]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const submitQuestion = useCallback(
    async (rawText: string, retry = false, explicitErrorCode?: string) => {
      const trimmed = rawText.trim();
      if (trimmed.length < 2 || submitting.current) return;
      submitting.current = true;

      const resolvedErrorCode = explicitErrorCode ?? pendingErrorCode ?? undefined;
      const userTurn: ChatTurn = {
        id: `u-${++turnSequence.current}`,
        role: 'user',
        text: trimmed,
      };
      const history: AssistantHistoryTurn[] = (retry ? turns.slice(0, -1) : turns)
        .slice(-6)
        .map((t) => ({ role: t.role, content: t.text.slice(0, 1200) }));

      if (!retry) setTurns((prev) => [...prev, userTurn]);
      setQuestion('');
      setPendingErrorCode(null);
      setAskError(null);
      setSending(true);

      try {
        const res: AssistantAskResponse = await askAssistant({
          question: trimmed,
          currentRoute,
          seat,
          history,
          ...(resolvedErrorCode ? { errorCode: resolvedErrorCode } : {}),
        });
        const botTurn: ChatTurn = {
          id: `a-${++turnSequence.current}`,
          role: 'assistant',
          text: res.answer,
          mode: res.mode,
          provider: res.provider,
          citations: res.citations,
          suggestedActions: res.suggestedActions,
          followUpQuestions: res.followUpQuestions,
          warnings: res.warnings,
        };
        setTurns((prev) => [...prev, botTurn]);
      } catch (err) {
        const apiErr = err as { statusCode?: number; retryAfterSeconds?: number | null; message?: string };
        const message =
          apiErr?.statusCode === 429
            ? `Rate limit reached. Please wait ${apiErr.retryAfterSeconds ?? 30}s before asking again.`
            : apiErr?.message || 'Unable to reach the RecruitFlow Guide Assistant right now.';
        setAskError({ message, lastQuestion: trimmed, ...(resolvedErrorCode ? { lastErrorCode: resolvedErrorCode } : {}) });
      } finally {
        submitting.current = false;
        setSending(false);
      }
    },
    [currentRoute, pendingErrorCode, seat, turns],
  );

  const submitQuestionRef = useRef(submitQuestion);
  useEffect(() => { submitQuestionRef.current = submitQuestion; }, [submitQuestion]);

  useEffect(() => {
    if (!open || !initialQuestion) {
      consumedSeedRef.current = null;
      return;
    }
    const seedKey = `${initialQuestion}::${initialErrorCode ?? ''}::${autoSubmit ? '1' : '0'}`;
    if (consumedSeedRef.current === seedKey) return;
    consumedSeedRef.current = seedKey;

    const seedQuestion = initialQuestion;
    const seedCode = initialErrorCode ?? undefined;
    onInitialQuestionConsumedRef.current?.();
    if (autoSubmit) {
      void submitQuestionRef.current(seedQuestion, false, seedCode);
      return;
    }
    setQuestion(seedQuestion);
    setPendingErrorCode(seedCode ?? null);
  }, [open, initialQuestion, initialErrorCode, autoSubmit]);

  useEffect(() => {
    if (turns.length > 0 && typeof threadEndRef.current?.scrollIntoView === 'function') {
      threadEndRef.current.scrollIntoView({ block: 'end' });
    }
  }, [turns, sending]);

  const copyAnswer = async (turn: ChatTurn) => {
    try {
      await navigator.clipboard?.writeText(turn.text);
      setCopiedTurnId(turn.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedTurnId(null), 2000);
    } catch {
      /* clipboard permission is optional */
    }
  };

  const onFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitQuestion(question);
    }
  };

  if (!open) return null;

  return createPortal(
    <div
      className="rf2-assistant-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="rf2-assistant-drawer"
      >
        <header className="rf2-assistant-header">
          <div className="rf2-assistant-title-wrap">
            <span className="rf2-assistant-emblem" aria-hidden="true">
              <Bot size={18} />
            </span>
            <div>
              <h2 id={titleId} className="rf2-assistant-title">
                RecruitFlow Guide Assistant
              </h2>
              <div className="rf2-assistant-meta">
                <span className="rf2-assistant-badge">{SEAT_DISPLAY[seat]}</span>
                {pageLabel ? (
                  <span className="rf2-assistant-badge rf2-assistant-badge--context">{pageLabel}</span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="rf2-assistant-header-actions">
            <button
              type="button"
              className="rf2-icon-button"
              aria-label="Close RecruitFlow Guide Assistant"
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="rf2-assistant-body">
          {turns.length === 0 ? (
            <div className="rf2-assistant-prompts" aria-label="Suggested questions">
              <p className="rf2-assistant-intro">Ask in English or Arabic how to finish a hiring step, resolve an error, or check live numbers in Reports.</p>
              <p className="rf2-assistant-section-label">Suggested questions</p>
              {loadingSuggestions ? (
                <SkeletonV2 lines={3} label="Loading guide prompts..." />
              ) : suggestionsError ? (
                <div className="rf2-assistant-error" role="alert">
                  <span>{suggestionsError}</span>
                  <button
                    type="button"
                    className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                    onClick={() => void loadSuggestions()}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    Retry
                  </button>
                </div>
              ) : (
                <div className="rf2-assistant-chip-list">
                  {prompts.map((p) => (
                    <button
                      key={p}
                      type="button"
                      className="rf2-assistant-chip"
                      onClick={() => void submitQuestion(p)}
                    >
                      <span dir="auto">{p}</span><ArrowRight size={15} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          <div className="rf2-assistant-thread" aria-live="polite">
            {turns.map((turn, index) => (
              <div
                key={turn.id}
                className={`rf2-assistant-msg rf2-assistant-msg--${turn.role === 'user' ? 'user' : 'bot'}`}
              >
                {turn.role === 'user' ? (
                  <span dir="auto">{turn.text}</span>
                ) : (
                  <>
                    <div className="rf2-assistant-turn-head">
                      <span
                        className="rf2-assistant-answer-type"
                        data-live={turn.mode === 'live-report' || undefined}
                        data-ai={turn.mode === 'llm' || undefined}
                      >
                        {turn.mode === 'live-report' ? (
                          <ChartNoAxesColumn size={14} aria-hidden="true" />
                        ) : turn.mode === 'llm' ? (
                          <Sparkles size={14} aria-hidden="true" />
                        ) : (
                          <BookOpen size={14} aria-hidden="true" />
                        )}
                        {turn.mode === 'live-report'
                          ? 'Live report'
                          : turn.mode === 'llm'
                            ? 'AI Guide'
                            : 'Workflow guidance'}
                      </span>
                      <button
                        type="button"
                        className="rf2-assistant-copy"
                        aria-label={copiedTurnId === turn.id ? 'Copied answer' : 'Copy answer'}
                        onClick={() => void copyAnswer(turn)}
                      >
                        {copiedTurnId === turn.id ? (
                          <>
                            <Check size={13} aria-hidden="true" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy size={13} aria-hidden="true" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <AssistantResponse turn={turn} />

                    {turn.warnings?.length ? (
                      <div className="rf2-assistant-warning" role="status">
                        {turn.warnings.join(' ')}
                      </div>
                    ) : null}

                    {turn.suggestedActions?.length ? (
                      <div className="rf2-assistant-next" role="group" aria-label="Where to go next">
                        <p className="rf2-assistant-section-label">Where to go next</p>
                        <div className="rf2-assistant-actions">
                          {turn.suggestedActions.map((act, actionIndex) => (
                            <Link
                              key={act.route}
                              to={act.route}
                              className={`rf2-btn rf2-btn--${actionIndex === 0 ? 'primary' : 'secondary'} rf2-btn--sm`}
                              onClick={(event) => {
                                if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onClose();
                              }}
                            >
                              <span>{act.label}</span><ArrowUpRight size={14} aria-hidden="true" />
                            </Link>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {index === turns.length - 1 && turn.followUpQuestions?.length ? (
                      <div className="rf2-assistant-next" role="group" aria-label="Follow-up questions">
                        <p className="rf2-assistant-section-label">Follow-up questions</p>
                        <div className="rf2-assistant-chip-list">
                          {turn.followUpQuestions.map((fq) => (
                            <button key={fq} type="button" className="rf2-assistant-chip" onClick={() => void submitQuestion(fq)} disabled={sending}>
                              <span dir="auto">{fq}</span><ArrowRight size={15} aria-hidden="true" />
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {turn.citations?.length ? (
                      <details className="rf2-assistant-citations">
                        <summary>Verified sources ({turn.citations.length})</summary>
                        <ul>
                          {turn.citations.map((c) => (
                            <li key={c.chunkId}>
                              <strong>{c.title}</strong> — <code>{c.sourceDoc}</code>
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </>
                )}
              </div>
            ))}

            {sending ? (
              <div className="rf2-assistant-msg rf2-assistant-msg--bot">
                <SkeletonV2 lines={3} label="Looking up your answer…" />
              </div>
            ) : null}

            {askError ? (
              <div className="rf2-assistant-error" role="alert">
                <span>{askError.message}</span>
                <div className="rf2-assistant-actions">
                  <button
                    type="button"
                    className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                    onClick={() => void submitQuestion(askError.lastQuestion, true, askError.lastErrorCode)}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    Retry question
                  </button>
                </div>
              </div>
            ) : null}

            <div ref={threadEndRef} />
          </div>
        </div>

        <footer className="rf2-assistant-composer">
          <form className="rf2-assistant-form" onSubmit={onFormSubmit}>
            <textarea
              ref={inputRef}
              className="rf2-assistant-input"
              aria-label="Ask a question about RecruitFlow"
              dir="auto"
              placeholder="Ask a question…"
              maxLength={4000}
              rows={2}
              value={question}
              disabled={sending}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onInputKeyDown}
            />
            <button
              type="submit"
              className="rf2-btn rf2-btn--primary rf2-btn--lg"
              aria-label="Send question"
              disabled={sending || question.trim().length < 2}
            >
              <Send size={16} aria-hidden="true" />
              <span>Ask</span>
            </button>
          </form>
          {turns.length > 0 ? (
            <div className="rf2-assistant-footer-meta">
              <button
                type="button"
                className="rf2-btn rf2-btn--tertiary rf2-btn--sm"
                disabled={sending}
                onClick={() => {
                  setTurns([]);
                  setQuestion('');
                  setAskError(null);
                  inputRef.current?.focus();
                }}
              >
                New topic
              </button>
            </div>
          ) : null}
        </footer>
      </section>
    </div>,
    document.body,
  );
}

export default AssistantDrawer;
