import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot,
  CalendarClock,
  ChartNoAxesColumn,
  Check,
  Copy,
  FileSignature,
  Globe,
  Info,
  Lock,
  MessageSquareText,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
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
import {
  classifyAskError,
  classifySuggestionKind,
  classifySuggestionsError,
  extractVerifiedLiveScope,
  prefersReducedMotion,
  resolveSafeAssistantRoute,
  sanitizeErrorCode,
  sanitizeRouteContext,
  type AssistantErrorKind,
  type SuggestionCardKind,
} from './assistantHelpers';
import {
  detectInitialGuideLocale,
  getGuideCopy,
  pageLabelForPath,
  type GuideCopy,
  type GuideLocale,
} from './guideCopy';
import {
  getAvailableWalkthroughs,
  getWalkthroughById,
  type WalkthroughId,
} from './walkthroughs';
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

interface AskErrorState {
  kind: AssistantErrorKind;
  message: string;
  canRetry: boolean;
  lastQuestion: string;
  lastErrorCode?: string;
}

interface SuggestionsErrorState {
  kind: AssistantErrorKind;
  message: string;
  canRetry: boolean;
}

export interface AssistantDrawerProps {
  open: boolean;
  seat: AssistantSeat;
  /** Optional identity/permission fingerprint from the shell; changing it clears stale state and protected links. */
  scopeKey?: string;
  /** Optional shell route policy predicate; when provided, only permitted native V2 links are kept. */
  canOpenRoute?: (route: string) => boolean;
  /** True only when the signed-in caller has the ADMINISTRATOR role required for Users mutations. */
  canManageUsers?: boolean;
  initialQuestion?: string | null;
  initialErrorCode?: string | null;
  autoSubmit?: boolean;
  onInitialQuestionConsumed?: () => void;
  onClose: () => void;
}

const MAX_SUGGESTION_CARDS = 3;
const RELATED_DETAILS_HEADING = '\n\n**Related guide details:**\n\n';
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]:not([tabindex="-1"])';

function renderInlineMarkdown(line: string): ReactNode[] {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code key={i} dir="ltr" className="rf2-assistant-code">
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={i}>{tok}</Fragment>;
  });
}

type ProseBlock = {
  kind: 'paragraph' | 'heading' | 'bullets' | 'steps';
  lines: string[];
  start?: number;
};

function AssistantProse({ text }: { text: string }) {
  const blocks: ProseBlock[] = [];
  let current: ProseBlock | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      // Models sometimes insert blank lines between consecutive list items.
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
      if (step?.[1]) {
        current.start = Number(
          step[1].replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)),
        );
      }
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
          return kind === 'steps' ? (
            <ol key={index} start={start}>
              {items}
            </ol>
          ) : (
            <ul key={index}>{items}</ul>
          );
        }
        return (
          <p key={index}>
            {lines.map((line, i) => (
              <Fragment key={i}>
                {i > 0 ? <br /> : null}
                {renderInlineMarkdown(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

const LIVE_SCOPE_LINE_RE = /^(?:Scope|Verified scope|النطاق(?:\s+الموثّ?ق)?)\s*:\s*(.+)$/iu;
const LIVE_DATE_RANGE_LINE_RE = /^(?:Date range|Period|Range|Time range|الفترة(?:\s+الزمنية)?|النطاق\s+الزمني)\s*:\s*(.+)$/iu;

function omitVerifiedLiveMetaLines(
  text: string,
  liveMeta: { scope?: string; dateRange?: string } | null,
): string {
  if (!liveMeta || (!liveMeta.scope && !liveMeta.dateRange)) return text;
  let skippedScope = false;
  let skippedDateRange = false;
  const kept: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const clean = raw.replace(/\*\*/g, '').replace(/^[-*•]\s+/, '').trim();
    if (!skippedScope && liveMeta.scope) {
      const m = clean.match(LIVE_SCOPE_LINE_RE);
      if (m?.[1]?.trim() === liveMeta.scope) {
        skippedScope = true;
        continue;
      }
    }
    if (!skippedDateRange && liveMeta.dateRange) {
      const m = clean.match(LIVE_DATE_RANGE_LINE_RE);
      if (m?.[1]?.trim() === liveMeta.dateRange) {
        skippedDateRange = true;
        continue;
      }
    }
    kept.push(raw);
  }
  return kept.join('\n');
}

function AssistantResponse({
  turn,
  copy,
  liveMeta,
}: {
  turn: ChatTurn;
  copy: GuideCopy;
  liveMeta: { scope?: string; dateRange?: string } | null;
}) {
  const detailsStart = turn.text.indexOf(RELATED_DETAILS_HEADING);

  if (turn.mode !== 'grounded-fallback' || detailsStart < 0) {
    const displayText = turn.mode === 'live-report' ? omitVerifiedLiveMetaLines(turn.text, liveMeta) : turn.text;
    return <AssistantProse text={displayText} />;
  }

  return (
    <>
      <AssistantProse text={turn.text.slice(0, detailsStart)} />
      <details className="rf2-assistant-citations">
        <summary>{copy.relatedDetailsSummary}</summary>
        <AssistantProse text={turn.text.slice(detailsStart + RELATED_DETAILS_HEADING.length)} />
      </details>
    </>
  );
}

function SuggestionIcon({ kind }: { kind: SuggestionCardKind }) {
  switch (kind) {
    case 'report':
      return <ChartNoAxesColumn size={16} aria-hidden="true" />;
    case 'blocker':
      return <ShieldAlert size={16} aria-hidden="true" />;
    case 'access':
      return <Users size={16} aria-hidden="true" />;
    case 'interview':
      return <CalendarClock size={16} aria-hidden="true" />;
    case 'offer':
      return <FileSignature size={16} aria-hidden="true" />;
    case 'guide':
    default:
      return <MessageSquareText size={16} aria-hidden="true" />;
  }
}

function suggestionHint(kind: SuggestionCardKind, copy: GuideCopy): string {
  if (kind === 'report') return copy.suggestedHintReport;
  if (kind === 'blocker') return copy.suggestedHintBlocker;
  return copy.suggestedHintGuide;
}

export function AssistantDrawer({
  open,
  seat,
  scopeKey,
  canOpenRoute,
  canManageUsers = false,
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
  const bodyRef = useRef<HTMLDivElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const walkthroughHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const navigatingRef = useRef(false);

  const isMountedRef = useRef(true);
  const submittingRef = useRef(false);
  const conversationEpochRef = useRef(0);
  const activeAskIdRef = useRef(0);
  const suggestionRequestRef = useRef(0);
  const loadedSuggestionKeyRef = useRef<string | null>(null);
  const turnSequenceRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const consumedSeedRef = useRef<string | null>(null);
  const isNearBottomRef = useRef(true);
  const prevScopeRef = useRef(`${scopeKey ?? ''}|${seat}`);
  const prevRouteRef = useRef(sanitizeRouteContext(location.pathname, location.search));

  const onInitialQuestionConsumedRef = useRef(onInitialQuestionConsumed);
  useEffect(() => {
    onInitialQuestionConsumedRef.current = onInitialQuestionConsumed;
  }, [onInitialQuestionConsumed]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const canOpenRouteRef = useRef(canOpenRoute);
  useEffect(() => {
    canOpenRouteRef.current = canOpenRoute;
  }, [canOpenRoute]);

  const [locale, setLocale] = useState<GuideLocale>(detectInitialGuideLocale);
  const copy = useMemo(() => getGuideCopy(locale), [locale]);
  const copyRef = useRef(copy);
  useEffect(() => {
    copyRef.current = copy;
  }, [copy]);

  const [question, setQuestion] = useState('');
  const [pendingErrorCode, setPendingErrorCode] = useState<string | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [prompts, setPrompts] = useState<string[]>([]);
  const [suggestionsMode, setSuggestionsMode] = useState<AssistantAnswerMode | null>(null);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState<SuggestionsErrorState | null>(null);
  const [sending, setSending] = useState(false);
  const [askError, setAskError] = useState<AskErrorState | null>(null);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [copyFailedTurnId, setCopyFailedTurnId] = useState<string | null>(null);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);
  const [routeChanged, setRouteChanged] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [activeWalkthroughId, setActiveWalkthroughId] = useState<WalkthroughId | null>(null);
  const [walkthroughStep, setWalkthroughStep] = useState(0);

  const turnsRef = useRef(turns);
  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  const currentRoute = useMemo(
    () => sanitizeRouteContext(location.pathname, location.search),
    [location.pathname, location.search],
  );
  const pageLabel = pageLabelForPath(location.pathname, locale);
  const currentScopeToken = `${scopeKey ?? ''}|${seat}`;
  const currentSuggestionKey = `${currentScopeToken}|${currentRoute}`;
  const visiblePrompts = useMemo(() => prompts.slice(0, MAX_SUGGESTION_CARDS), [prompts]);
  const isRtl = locale === 'ar';
  const canOpenUsers = useMemo(
    () => (canOpenRoute ? canOpenRoute('/users') : seat === 'admin'),
    [canOpenRoute, seat],
  );
  const availableWalkthroughs = useMemo(
    () => getAvailableWalkthroughs({
      pathname: location.pathname,
      seat,
      canOpenUsers,
      canManageUsers,
    }),
    [location.pathname, seat, canOpenUsers, canManageUsers],
  );
  const activeWalkthrough = useMemo(() => {
    const wt = getWalkthroughById(activeWalkthroughId);
    if (!wt) return null;
    if (seat !== 'admin' || !canOpenUsers) return null;
    if (wt.requiresMutation && !canManageUsers) return null;
    return wt;
  }, [activeWalkthroughId, seat, canOpenUsers, canManageUsers]);
  const currentWalkthroughStep = activeWalkthrough
    ? activeWalkthrough.steps[Math.min(walkthroughStep, activeWalkthrough.steps.length - 1)] ?? null
    : null;
  const resolvedStepRoute = useMemo(() => {
    if (!currentWalkthroughStep?.route) return null;
    return resolveSafeAssistantRoute(currentWalkthroughStep.route, canOpenRoute);
  }, [currentWalkthroughStep, canOpenRoute]);

  const announce = useCallback((message: string) => {
    setAnnouncement(message);
  }, []);

  const scrollToLatest = useCallback((force = false) => {
    const end = threadEndRef.current;
    if (!end || typeof end.scrollIntoView !== 'function') return;
    if (!force && !isNearBottomRef.current) {
      setHasUnreadBelow(true);
      return;
    }
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    end.scrollIntoView({ block: 'end', behavior });
    setHasUnreadBelow(false);
    isNearBottomRef.current = true;
  }, []);

  const handleBodyScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 72;
    isNearBottomRef.current = nearBottom;
    if (nearBottom) setHasUnreadBelow(false);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Invalidate protected state, suggestions, and in-flight requests whenever seat or permission scope changes.
  useEffect(() => {
    if (prevScopeRef.current === currentScopeToken) return;
    prevScopeRef.current = currentScopeToken;
    conversationEpochRef.current += 1;
    activeAskIdRef.current += 1;
    suggestionRequestRef.current += 1;
    loadedSuggestionKeyRef.current = null;
    submittingRef.current = false;
    setSending(false);
    setLoadingSuggestions(false);
    setQuestion('');
    setTurns([]);
    setPrompts([]);
    setSuggestionsMode(null);
    setSuggestionsError(null);
    setAskError(null);
    setPendingErrorCode(null);
    setRouteChanged(false);
    setHasUnreadBelow(false);
    setCopiedTurnId(null);
    setCopyFailedTurnId(null);
    setActiveWalkthroughId(null);
    setWalkthroughStep(0);
    announce(copyRef.current.announceScopeReset);
  }, [currentScopeToken, announce]);

  // Clear stale error codes after navigation and label the updated screen context cleanly.
  useEffect(() => {
    if (prevRouteRef.current === currentRoute) return;
    prevRouteRef.current = currentRoute;
    setPendingErrorCode(null);
    loadedSuggestionKeyRef.current = null;
    setPrompts([]);
    setSuggestionsMode(null);
    setSuggestionsError(null);
    setRouteChanged(turnsRef.current.length > 0);
  }, [currentRoute]);

  // Invalidate in-flight requests when closing so a late response cannot attach to a reopened session.
  useEffect(() => {
    if (open) return;
    conversationEpochRef.current += 1;
    activeAskIdRef.current += 1;
    suggestionRequestRef.current += 1;
    submittingRef.current = false;
    setSending(false);
  }, [open]);

  const loadSuggestions = useCallback(
    async (force = false) => {
      if (!force && loadedSuggestionKeyRef.current === currentSuggestionKey) return;
      const requestId = ++suggestionRequestRef.current;
      const requestScope = currentScopeToken;
      setLoadingSuggestions(true);
      setSuggestionsError(null);
      try {
        const res = await fetchAssistantSuggestions(currentRoute, seat);
        if (
          !isMountedRef.current
          || requestId !== suggestionRequestRef.current
          || requestScope !== prevScopeRef.current
        ) {
          return;
        }
        setPrompts(Array.isArray(res.prompts) ? res.prompts : []);
        setSuggestionsMode(res.mode ?? null);
        loadedSuggestionKeyRef.current = currentSuggestionKey;
      } catch (err) {
        if (
          !isMountedRef.current
          || requestId !== suggestionRequestRef.current
          || requestScope !== prevScopeRef.current
        ) {
          return;
        }
        const classified = classifySuggestionsError(err, copyRef.current);
        setSuggestionsError(classified);
        setPrompts([]);
        setSuggestionsMode(null);
      } finally {
        if (isMountedRef.current && requestId === suggestionRequestRef.current) {
          setLoadingSuggestions(false);
        }
      }
    },
    [currentRoute, currentScopeToken, currentSuggestionKey, seat],
  );

  useEffect(() => {
    if (!open) return undefined;
    void loadSuggestions();
    return () => {
      suggestionRequestRef.current += 1;
    };
  }, [open, loadSuggestions]);

  // Track visual viewport only while open so small-screen software keyboards keep the panel visible.
  useEffect(() => {
    if (!open) return undefined;
    const vv = window.visualViewport;
    const dialog = dialogRef.current;
    if (!vv || !dialog) return undefined;

    const syncViewport = () => {
      dialog.style.setProperty('--rf2-assistant-vv-height', `${Math.round(vv.height)}px`);
      dialog.style.setProperty('--rf2-assistant-vv-offset-top', `${Math.round(vv.offsetTop)}px`);
    };

    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
      dialog.style.removeProperty('--rf2-assistant-vv-height');
      dialog.style.removeProperty('--rf2-assistant-vv-offset-top');
    };
  }, [open]);

  // Focus trap, body scroll lock, Escape handling, and safe focus restoration.
  useEffect(() => {
    if (!open) return undefined;
    navigatingRef.current = false;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const { body } = document;
    const prevOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
    body.setAttribute('data-rf2-scroll-locked', '');

    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const stops = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (stop) => !stop.hasAttribute('inert') && (!stop.closest('details:not([open])') || stop.tagName === 'SUMMARY'),
      );
      const first = stops[0];
      const last = stops.at(-1);
      if (!first || !last) return;
      const active = document.activeElement;
      if (!dialogRef.current.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
      body.style.overflow = prevOverflow;
      body.removeAttribute('data-rf2-scroll-locked');
      const back = previousFocusRef.current;
      if (!navigatingRef.current && back && back.isConnected) {
        back.focus();
      }
    };
  }, [open]);

  const submitQuestion = useCallback(
    async (
      rawText: string,
      options: {
        retry?: boolean;
        explicitErrorCode?: string;
        source?: 'composer' | 'chip' | 'handoff' | 'retry';
      } = {},
    ) => {
      const { retry = false, explicitErrorCode, source = 'composer' } = options;
      const trimmed = rawText.trim();
      if (trimmed.length < 2 || submittingRef.current) return;

      const epoch = conversationEpochRef.current;
      const requestId = ++activeAskIdRef.current;
      submittingRef.current = true;

      const resolvedErrorCode = sanitizeErrorCode(explicitErrorCode ?? (retry ? undefined : pendingErrorCode));
      const priorTurns = turnsRef.current;
      const historySource = retry && priorTurns.at(-1)?.role === 'user' ? priorTurns.slice(0, -1) : priorTurns;
      const history: AssistantHistoryTurn[] = historySource
        .slice(-6)
        .map((t) => ({ role: t.role, content: t.text.slice(0, 1200) }));

      if (!retry) {
        const userTurn: ChatTurn = {
          id: `u-${++turnSequenceRef.current}`,
          role: 'user',
          text: trimmed,
        };
        setTurns((prev) => [...prev, userTurn]);
      }

      // Preserve unsent composer drafts when triggered by a suggestion card, follow-up, retry, or error handoff.
      if (source === 'composer') setQuestion('');
      if (source === 'composer' || source === 'handoff') setPendingErrorCode(null);
      setAskError(null);
      setSending(true);
      announce(copyRef.current.announceLoading);

      // Scroll to bottom when the user initiates a question.
      window.requestAnimationFrame(() => scrollToLatest(true));

      try {
        const res: AssistantAskResponse = await askAssistant({
          question: trimmed,
          currentRoute,
          seat,
          history,
          ...(resolvedErrorCode ? { errorCode: resolvedErrorCode } : {}),
        });
        if (
          !isMountedRef.current
          || epoch !== conversationEpochRef.current
          || requestId !== activeAskIdRef.current
        ) {
          return;
        }
        const safeActions = (res.suggestedActions ?? []).flatMap((act) => {
          const resolved = resolveSafeAssistantRoute(act.route, canOpenRouteRef.current);
          return resolved ? [{ ...act, route: resolved }] : [];
        });
        const botTurn: ChatTurn = {
          id: `a-${++turnSequenceRef.current}`,
          role: 'assistant',
          text: res.answer,
          mode: res.mode,
          provider: res.provider,
          citations: res.citations,
          suggestedActions: safeActions,
          followUpQuestions: res.followUpQuestions,
          warnings: res.warnings,
        };
        setTurns((prev) => [...prev, botTurn]);
        const activeCopy = copyRef.current;
        const modeLabel = res.mode === 'live-report' ? activeCopy.answerLiveReport : activeCopy.answerGuide;
        announce(activeCopy.announceAnswerReady(modeLabel));
        window.requestAnimationFrame(() => scrollToLatest(false));
      } catch (err) {
        if (
          !isMountedRef.current
          || epoch !== conversationEpochRef.current
          || requestId !== activeAskIdRef.current
        ) {
          return;
        }
        const classified = classifyAskError(err, copyRef.current);
        setAskError({
          ...classified,
          lastQuestion: trimmed,
          ...(resolvedErrorCode ? { lastErrorCode: resolvedErrorCode } : {}),
        });
        announce(copyRef.current.announceError(classified.message));
        window.requestAnimationFrame(() => scrollToLatest(false));
      } finally {
        if (
          isMountedRef.current
          && epoch === conversationEpochRef.current
          && requestId === activeAskIdRef.current
        ) {
          submittingRef.current = false;
          setSending(false);
        }
      }
    },
    [announce, currentRoute, pendingErrorCode, scrollToLatest, seat],
  );

  const submitQuestionRef = useRef(submitQuestion);
  useEffect(() => {
    submitQuestionRef.current = submitQuestion;
  }, [submitQuestion]);

  useEffect(() => {
    if (!open || !initialQuestion) {
      consumedSeedRef.current = null;
      return;
    }
    const safeCode = sanitizeErrorCode(initialErrorCode);
    const seedKey = `${initialQuestion}::${safeCode ?? ''}::${autoSubmit ? '1' : '0'}`;
    if (consumedSeedRef.current === seedKey) return;
    consumedSeedRef.current = seedKey;

    onInitialQuestionConsumedRef.current?.();
    if (autoSubmit) {
      void submitQuestionRef.current(initialQuestion, {
        explicitErrorCode: safeCode,
        source: 'handoff',
      });
      return;
    }
    setQuestion(initialQuestion);
    setPendingErrorCode(safeCode ?? null);
  }, [open, initialQuestion, initialErrorCode, autoSubmit]);

  const copyAnswer = async (turn: ChatTurn) => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(turn.text);
      setCopyFailedTurnId(null);
      setCopiedTurnId(turn.id);
    } catch {
      setCopiedTurnId(null);
      setCopyFailedTurnId(turn.id);
    }
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (!isMountedRef.current) return;
      setCopiedTurnId(null);
      setCopyFailedTurnId(null);
    }, 2000);
  };

  const startNewTopic = () => {
    conversationEpochRef.current += 1;
    activeAskIdRef.current += 1;
    submittingRef.current = false;
    setSending(false);
    setTurns([]);
    setAskError(null);
    setPendingErrorCode(null);
    setRouteChanged(false);
    setHasUnreadBelow(false);
    setCopiedTurnId(null);
    setCopyFailedTurnId(null);
    setActiveWalkthroughId(null);
    setWalkthroughStep(0);
    announce(copy.announceNewTopic);
    inputRef.current?.focus();
  };

  const onFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question, { source: 'composer' });
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitQuestion(question, { source: 'composer' });
    }
  };

  const restoreDraftForEdit = () => {
    if (!askError) return;
    setQuestion(askError.lastQuestion);
    if (askError.lastErrorCode) setPendingErrorCode(askError.lastErrorCode);
    setAskError(null);
    inputRef.current?.focus();
  };

  if (!open) return null;

  return createPortal(
    <div
      className="rf2-assistant-backdrop"
      dir={isRtl ? 'rtl' : 'ltr'}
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
        lang={locale}
        dir={isRtl ? 'rtl' : 'ltr'}
        className="rf2-assistant-drawer"
      >
        <div className="rf2-sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announcement}
        </div>

        <header className="rf2-assistant-header">
          <div className="rf2-assistant-title-wrap">
            <span className="rf2-assistant-emblem" aria-hidden="true">
              <Bot size={18} />
            </span>
            <div className="rf2-assistant-title-copy">
              <h2 id={titleId} className="rf2-assistant-title">
                {copy.title}
              </h2>
              <div className="rf2-assistant-meta">
                {pageLabel ? (
                  <span className="rf2-assistant-badge rf2-assistant-badge--context">{pageLabel}</span>
                ) : null}
                <span className="rf2-assistant-badge rf2-assistant-badge--seat">
                  {copy.seatDisplay[seat]}
                </span>
              </div>
            </div>
          </div>

          <div className="rf2-assistant-header-actions">
            <button
              type="button"
              className="rf2-assistant-lang-btn"
              aria-label={copy.switchLanguageLabel}
              aria-pressed={locale === 'ar'}
              onClick={() => setLocale((prev) => (prev === 'en' ? 'ar' : 'en'))}
            >
              <Globe size={14} aria-hidden="true" />
              <span>{copy.switchLanguageText}</span>
            </button>
            <button
              type="button"
              className="rf2-icon-button rf2-assistant-close"
              aria-label={copy.closeLabel}
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div ref={bodyRef} className="rf2-assistant-body" onScroll={handleBodyScroll}>
          {routeChanged && pageLabel && turns.length > 0 ? (
            <div className="rf2-assistant-context-banner" role="note">
              <Info size={14} aria-hidden="true" />
              <span>
                {copy.contextUpdatedPrefix}: <strong>{pageLabel}</strong>
              </span>
            </div>
          ) : null}

          {activeWalkthrough && currentWalkthroughStep ? (
            <section
              className="rf2-assistant-walkthrough"
              aria-label={activeWalkthrough.title[locale]}
            >
              <div className="rf2-assistant-turn-head">
                <div className="rf2-assistant-badge-row">
                  <span className="rf2-assistant-answer-type" data-guide="true">
                    <BookOpen size={14} aria-hidden="true" />
                    {copy.walkthroughBadge}
                  </span>
                  <span className="rf2-assistant-subtag">
                    {copy.walkthroughStepOf(walkthroughStep + 1, activeWalkthrough.steps.length)}
                  </span>
                </div>
                <button
                  type="button"
                  className="rf2-btn rf2-btn--tertiary rf2-btn--sm"
                  onClick={() => {
                    setActiveWalkthroughId(null);
                    setWalkthroughStep(0);
                    window.requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                >
                  {copy.walkthroughExit}
                </button>
              </div>
              <h3 ref={walkthroughHeadingRef} tabIndex={-1} className="rf2-assistant-walkthrough-title" dir="auto">
                {currentWalkthroughStep.title[locale]}
              </h3>
              <p className="rf2-assistant-walkthrough-purpose" dir="auto">
                {currentWalkthroughStep.purpose[locale]}
              </p>
              <AssistantProse text={currentWalkthroughStep.body[locale]} />
              {currentWalkthroughStep.note ? (
                <div className="rf2-assistant-warning" role="note">
                  <Info size={14} aria-hidden="true" />
                  <span dir="auto">{currentWalkthroughStep.note[locale]}</span>
                </div>
              ) : null}
              <div className="rf2-assistant-walkthrough-nav">
                <div className="rf2-assistant-actions">
                  <button
                    type="button"
                    className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                    disabled={walkthroughStep === 0}
                    onClick={() => {
                      setWalkthroughStep((s) => Math.max(0, s - 1));
                      window.requestAnimationFrame(() => walkthroughHeadingRef.current?.focus());
                    }}
                  >
                    {copy.walkthroughBack}
                  </button>
                  {walkthroughStep < activeWalkthrough.steps.length - 1 ? (
                    <button
                      type="button"
                      className="rf2-btn rf2-btn--primary rf2-btn--sm"
                      onClick={() => {
                        setWalkthroughStep((s) => Math.min(activeWalkthrough.steps.length - 1, s + 1));
                        window.requestAnimationFrame(() => walkthroughHeadingRef.current?.focus());
                      }}
                    >
                      {copy.walkthroughNext}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="rf2-btn rf2-btn--primary rf2-btn--sm"
                      onClick={() => {
                        setActiveWalkthroughId(null);
                        setWalkthroughStep(0);
                        window.requestAnimationFrame(() => inputRef.current?.focus());
                      }}
                    >
                      {copy.walkthroughDone}
                    </button>
                  )}
                </div>
                {resolvedStepRoute && currentWalkthroughStep.routeLabel ? (
                  <Link
                    to={resolvedStepRoute}
                    className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                    onClick={(event) => {
                      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                        navigatingRef.current = true;
                        onClose();
                      }
                    }}
                  >
                    <span dir="auto">{currentWalkthroughStep.routeLabel[locale]}</span>
                    <ArrowUpRight size={14} className="rf2-assistant-ext-icon" aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
              <p className="rf2-assistant-fallback-note">
                <BookOpen size={13} aria-hidden="true" />
                <span>{copy.walkthroughLocalNote}</span>
              </p>
            </section>
          ) : null}

          {turns.length === 0 ? (
            <section className="rf2-assistant-prompts" aria-label={copy.suggestedRegionLabel}>
              <p className="rf2-assistant-intro">{copy.intro}</p>

              {!activeWalkthrough && availableWalkthroughs.length > 0 ? (
                <div className="rf2-assistant-walkthrough-list" role="group" aria-label={copy.walkthroughsTitle}>
                  <p className="rf2-assistant-section-label">{copy.walkthroughsTitle}</p>
                  <div className="rf2-assistant-card-grid">
                    {availableWalkthroughs.map((wt) => (
                      <button
                        key={wt.id}
                        type="button"
                        className="rf2-assistant-card rf2-assistant-card--walkthrough"
                        onClick={() => {
                          setActiveWalkthroughId(wt.id);
                          setWalkthroughStep(0);
                        }}
                      >
                        <span className="rf2-assistant-card-icon" data-kind={wt.kind} aria-hidden="true">
                          <SuggestionIcon kind={wt.kind} />
                        </span>
                        <span className="rf2-assistant-card-content">
                          <span className="rf2-assistant-card-text" dir="auto">
                            {wt.title[locale]}
                          </span>
                          <span className="rf2-assistant-card-hint" dir="auto">
                            {wt.summary[locale]}
                          </span>
                        </span>
                        <ArrowRight size={15} className="rf2-assistant-dir-icon" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="rf2-assistant-section-head">
                <p className="rf2-assistant-section-label">{copy.suggestedTitle}</p>
                {suggestionsMode === 'grounded-fallback' ? (
                  <span className="rf2-assistant-mode-note">{copy.answerTagGrounded}</span>
                ) : null}
              </div>

              {loadingSuggestions ? (
                <SkeletonV2 lines={3} label={copy.loadingSuggestions} />
              ) : suggestionsError ? (
                <div
                  className="rf2-assistant-error"
                  data-kind={suggestionsError.kind}
                  role="alert"
                >
                  <div className="rf2-assistant-error-head">
                    {suggestionsError.kind === 'restricted' ? (
                      <Lock size={15} aria-hidden="true" />
                    ) : (
                      <AlertCircle size={15} aria-hidden="true" />
                    )}
                    <span className="rf2-assistant-error-tag">
                      {suggestionsError.kind === 'restricted'
                        ? copy.restrictedBadge
                        : suggestionsError.kind === 'rate-limited'
                          ? copy.rateLimitedBadge
                          : copy.errorBadge}
                    </span>
                  </div>
                  <span>{suggestionsError.message}</span>
                  {suggestionsError.canRetry ? (
                    <div className="rf2-assistant-actions">
                      <button
                        type="button"
                        className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                        onClick={() => void loadSuggestions(true)}
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        {copy.retry}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : visiblePrompts.length === 0 ? (
                <div className="rf2-assistant-empty">
                  <MessageSquareText size={18} aria-hidden="true" />
                  <div>
                    <p className="rf2-assistant-empty-title">{copy.suggestedEmptyTitle}</p>
                    <p className="rf2-assistant-empty-body">{copy.suggestedEmptyBody}</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="rf2-assistant-card-grid">
                    {visiblePrompts.map((prompt) => {
                      const kind = classifySuggestionKind(prompt);
                      return (
                        <button
                          key={prompt}
                          type="button"
                          className="rf2-assistant-card"
                          disabled={sending}
                          onClick={() => void submitQuestion(prompt, { source: 'chip' })}
                        >
                          <span className="rf2-assistant-card-icon" data-kind={kind} aria-hidden="true">
                            <SuggestionIcon kind={kind} />
                          </span>
                          <span className="rf2-assistant-card-content">
                            <span className="rf2-assistant-card-text" dir="auto">
                              {prompt}
                            </span>
                            <span className="rf2-assistant-card-hint">
                              {suggestionHint(kind, copy)}
                            </span>
                          </span>
                          <ArrowRight size={15} className="rf2-assistant-dir-icon" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                  {suggestionsMode === 'grounded-fallback' ? (
                    <p className="rf2-assistant-fallback-note" role="status">
                      <BookOpen size={14} aria-hidden="true" />
                      <span>{copy.suggestionsFallbackNote}</span>
                    </p>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          <div className="rf2-assistant-thread">
            {turns.map((turn, index) => {
              const liveMeta = turn.mode === 'live-report' ? extractVerifiedLiveScope(turn.text) : null;
              const isCopySuccess = copiedTurnId === turn.id;
              const isCopyError = copyFailedTurnId === turn.id;

              return (
                <article
                  key={turn.id}
                  className={`rf2-assistant-msg rf2-assistant-msg--${turn.role === 'user' ? 'user' : 'bot'}`}
                >
                  {turn.role === 'user' ? (
                    <span dir="auto">{turn.text}</span>
                  ) : (
                    <>
                      <div className="rf2-assistant-turn-head">
                        <div className="rf2-assistant-badge-row">
                          <span
                            className="rf2-assistant-answer-type"
                            data-live={turn.mode === 'live-report' || undefined}
                            data-guide={turn.mode !== 'live-report' || undefined}
                          >
                            {turn.mode === 'live-report' ? (
                              <ChartNoAxesColumn size={14} aria-hidden="true" />
                            ) : turn.mode === 'llm' ? (
                              <Sparkles size={14} aria-hidden="true" />
                            ) : (
                              <BookOpen size={14} aria-hidden="true" />
                            )}
                            {turn.mode === 'live-report' ? copy.answerLiveReport : copy.answerGuide}
                          </span>
                          {turn.mode === 'llm' ? (
                            <span className="rf2-assistant-subtag">{copy.answerTagAi}</span>
                          ) : turn.mode === 'grounded-fallback' ? (
                            <span className="rf2-assistant-subtag rf2-assistant-subtag--grounded">
                              {copy.answerTagGrounded}
                            </span>
                          ) : null}
                        </div>

                        <button
                          type="button"
                          className="rf2-assistant-copy"
                          aria-label={isCopySuccess ? copy.copiedAnswer : isCopyError ? copy.copyFailedLabel : copy.copyAnswer}
                          onClick={() => void copyAnswer(turn)}
                        >
                          {isCopySuccess ? (
                            <>
                              <Check size={13} aria-hidden="true" />
                              <span>{copy.copiedLabel}</span>
                            </>
                          ) : isCopyError ? (
                            <>
                              <AlertCircle size={13} aria-hidden="true" />
                              <span>{copy.copyFailedLabel}</span>
                            </>
                          ) : (
                            <>
                              <Copy size={13} aria-hidden="true" />
                              <span>{copy.copyLabel}</span>
                            </>
                          )}
                        </button>
                      </div>

                      {liveMeta && (liveMeta.scope || liveMeta.dateRange) ? (
                        <div className="rf2-assistant-live-meta" role="note">
                          {liveMeta.scope ? (
                            <span>
                              <strong>{copy.liveScopeLabel}:</strong> <span dir="auto">{liveMeta.scope}</span>
                            </span>
                          ) : null}
                          {liveMeta.dateRange ? (
                            <span>
                              <strong>{copy.liveDateRangeLabel}:</strong> <span dir="auto">{liveMeta.dateRange}</span>
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      <AssistantResponse turn={turn} copy={copy} liveMeta={liveMeta} />

                      {turn.mode === 'grounded-fallback' && !turn.warnings?.length ? (
                        <p className="rf2-assistant-fallback-note">
                          <BookOpen size={13} aria-hidden="true" />
                          <span>{copy.answerGroundedNotice}</span>
                        </p>
                      ) : null}

                      {turn.warnings?.length ? (
                        <div className="rf2-assistant-warning" role="status">
                          <Info size={14} aria-hidden="true" />
                          <span dir="auto">{turn.warnings.join(' ')}</span>
                        </div>
                      ) : null}

                      {turn.suggestedActions?.length ? (
                        <div className="rf2-assistant-next" role="group" aria-label={copy.nextStepsLabel}>
                          <p className="rf2-assistant-section-label">{copy.nextStepsLabel}</p>
                          <div className="rf2-assistant-actions">
                            {turn.suggestedActions.map((act, actionIndex) => (
                              <Link
                                key={act.route}
                                to={act.route}
                                className={`rf2-btn rf2-btn--${actionIndex === 0 ? 'primary' : 'secondary'} rf2-btn--sm`}
                                onClick={(event) => {
                                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                                    navigatingRef.current = true;
                                    onClose();
                                  }
                                }}
                              >
                                <span dir="auto">{act.label}</span>
                                <ArrowUpRight size={14} className="rf2-assistant-ext-icon" aria-hidden="true" />
                              </Link>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {index === turns.length - 1 && turn.followUpQuestions?.length ? (
                        <div className="rf2-assistant-next" role="group" aria-label={copy.followUpsLabel}>
                          <p className="rf2-assistant-section-label">{copy.followUpsLabel}</p>
                          <div className="rf2-assistant-chip-list">
                            {turn.followUpQuestions.map((fq) => (
                              <button
                                key={fq}
                                type="button"
                                className="rf2-assistant-chip"
                                disabled={sending}
                                onClick={() => void submitQuestion(fq, { source: 'chip' })}
                              >
                                <span dir="auto">{fq}</span>
                                <ArrowRight size={15} className="rf2-assistant-dir-icon" aria-hidden="true" />
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {turn.citations?.length ? (
                        <details className="rf2-assistant-citations">
                          <summary>{copy.citationsSummary(turn.citations.length)}</summary>
                          <ul>
                            {turn.citations.map((c) => (
                              <li key={c.chunkId}>
                                <strong dir="auto">{c.title}</strong> —{' '}
                                <code dir="ltr" className="rf2-assistant-code">
                                  {c.sourceDoc}
                                </code>
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                    </>
                  )}
                </article>
              );
            })}

            {sending ? (
              <div className="rf2-assistant-msg rf2-assistant-msg--bot rf2-assistant-msg--loading">
                <SkeletonV2 lines={3} label={copy.lookingUpAnswer} />
              </div>
            ) : null}

            {askError ? (
              <div className="rf2-assistant-error" data-kind={askError.kind} role="alert">
                <div className="rf2-assistant-error-head">
                  {askError.kind === 'restricted' || askError.kind === 'auth' ? (
                    <Lock size={15} aria-hidden="true" />
                  ) : (
                    <AlertCircle size={15} aria-hidden="true" />
                  )}
                  <span className="rf2-assistant-error-tag">
                    {askError.kind === 'restricted' || askError.kind === 'auth'
                      ? copy.restrictedBadge
                      : askError.kind === 'rate-limited'
                        ? copy.rateLimitedBadge
                        : copy.errorBadge}
                  </span>
                </div>
                <span dir="auto">{askError.message}</span>
                <div className="rf2-assistant-actions">
                  {askError.canRetry ? (
                    <button
                      type="button"
                      className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                      disabled={sending}
                      onClick={() =>
                        void submitQuestion(askError.lastQuestion, {
                          retry: true,
                          explicitErrorCode: askError.lastErrorCode,
                          source: 'retry',
                        })
                      }
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      {copy.retryQuestion}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="rf2-btn rf2-btn--tertiary rf2-btn--sm"
                    disabled={sending}
                    onClick={restoreDraftForEdit}
                  >
                    {copy.editQuestion}
                  </button>
                </div>
              </div>
            ) : null}

            <div ref={threadEndRef} />
          </div>
        </div>

        <footer className="rf2-assistant-composer">
          {hasUnreadBelow ? (
            <div className="rf2-assistant-jump-wrap">
              <button
                type="button"
                className="rf2-assistant-jump"
                onClick={() => scrollToLatest(true)}
              >
                <ArrowDown size={14} aria-hidden="true" />
                <span>{copy.jumpToLatest}</span>
              </button>
            </div>
          ) : null}

          {pendingErrorCode ? (
            <div className="rf2-assistant-pending-code">
              <span>
                {copy.pendingErrorPrefix}:{' '}
                <code dir="ltr" className="rf2-assistant-code">
                  {pendingErrorCode}
                </code>
              </span>
              <button
                type="button"
                className="rf2-assistant-pending-clear"
                aria-label={copy.dismissErrorCode}
                onClick={() => setPendingErrorCode(null)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <form className="rf2-assistant-form" onSubmit={onFormSubmit}>
            <textarea
              ref={inputRef}
              className="rf2-assistant-input"
              aria-label={copy.composerLabel}
              dir="auto"
              placeholder={copy.composerPlaceholder}
              maxLength={4000}
              rows={2}
              value={question}
              disabled={sending}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onInputKeyDown}
            />
            <button
              type="submit"
              className="rf2-btn rf2-btn--primary rf2-btn--lg rf2-assistant-send"
              aria-label={copy.sendLabel}
              disabled={sending || question.trim().length < 2}
            >
              <Send size={16} className="rf2-assistant-dir-icon" aria-hidden="true" />
              <span>{copy.askButton}</span>
            </button>
          </form>

          <div className="rf2-assistant-footer-meta">
            <span className="rf2-assistant-hint">{copy.composerHint}</span>
            {turns.length > 0 ? (
              <button
                type="button"
                className="rf2-btn rf2-btn--tertiary rf2-btn--sm"
                disabled={sending}
                onClick={startNewTopic}
              >
                {copy.newTopic}
              </button>
            ) : null}
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

export default AssistantDrawer;
