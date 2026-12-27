import * as React from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, X } from 'lucide-react';
import { DiscardChangesDialog } from './DiscardChangesDialog';
import { SkeletonV2, ForbiddenStateV2, ErrorStateV2 } from './PageStates';

const FOCUSABLE = 'a[href],area[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';

export type DrawerStatus = 'ready' | 'loading' | 'error' | 'forbidden';

export interface DrawerV2Props {
  open: boolean;
  presentation?: 'drawer' | 'page';
  /** Called for Escape, backdrop click and the close button (after the guard). */
  onClose: () => void;
  kicker?: string;
  title: string;
  titleIcon?: React.ReactNode;
  subtitle?: React.ReactNode;
  children?: React.ReactNode;
  /** The ONE primary action (a ButtonV2 kind="primary"). */
  primaryAction?: React.ReactNode;
  /** Optional secondary / tertiary actions rendered before the primary. */
  secondaryAction?: React.ReactNode;
  status?: DrawerStatus;
  errorMessage?: string;
  onRetry?: () => void;
  /**
   * Unsaved-changes guard. Return true to allow closing. Applies to Escape,
   * backdrop and the close button.
   */
  confirmClose?: () => boolean;
  /** When true, closing shows the in-app DiscardChangesDialog instead of closing immediately. */
  dirty?: boolean;
  discardTitle?: string;
  discardBody?: string;
  /** Element to focus first; defaults to the first focusable in the body, then the close button. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  closeLabel?: string;
}

/**
 * v2 Drawer: right side, 560px opaque panel, modal dialog. Focus trap, initial focus,
 * focus return, Escape/backdrop close with optional guard, body scroll lock.
 * No dependency: the repo only has Radix alert-dialog, not Dialog.
 */
export function DrawerV2({
  open, onClose, kicker, title, titleIcon, subtitle, children, primaryAction, secondaryAction,
  status = 'ready', errorMessage, onRetry, confirmClose, dirty = false, discardTitle, discardBody, initialFocusRef, presentation = 'drawer', closeLabel = presentation === 'page' ? 'Back' : 'Close',
}: DrawerV2Props) {
  const panelRef = React.useRef<HTMLDivElement>(null);
  const closeRef = React.useRef<HTMLButtonElement>(null);
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  const page = presentation === 'page';
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const titleId = React.useId();
  const descId = React.useId();

  const requestClose = React.useCallback(() => {
    if (confirmClose && !confirmClose()) return;
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onClose();
  }, [confirmClose, dirty, onClose]);

  // Remember the trigger, lock body scroll, set initial focus; restore on close.
  React.useEffect(() => {
    if (!open) return undefined;
    if (page) {
      (initialFocusRef?.current ?? titleRef.current)?.focus();
      return undefined;
    }
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    const { body } = document;
    const prevOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
    body.setAttribute('data-rf2-scroll-locked', '');
    const target = initialFocusRef?.current
      ?? panelRef.current?.querySelector('.rf2-drawer__body')?.querySelector<HTMLElement>(FOCUSABLE)
      ?? closeRef.current;
    target?.focus();
    return () => {
      body.style.overflow = prevOverflow;
      body.removeAttribute('data-rf2-scroll-locked');
      const back = returnFocusRef.current;
      if (back && document.contains(back)) back.focus();
    };
  }, [open, page, initialFocusRef]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      requestClose();
      return;
    }
    if (page || e.key !== 'Tab' || !panelRef.current) return;
    const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute('inert'));
    if (items.length === 0) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !panelRef.current.contains(active))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (active === last || !panelRef.current.contains(active))) { e.preventDefault(); first.focus(); }
  };

  if (!open) return null;

  let body: React.ReactNode = children;
  if (status === 'loading') body = <SkeletonV2 lines={6} label={`Loading ${title}`} />;
  else if (status === 'forbidden') body = <ForbiddenStateV2 headingLevel={3} />;
  else if (status === 'error') {
    body = (
      <ErrorStateV2 headingLevel={3} title="Something went wrong" body={errorMessage ?? 'This could not be loaded. Try again.'}
        action={onRetry ? <button type="button" className="rf2-btn rf2-btn--secondary rf2-btn--md" onClick={onRetry}>Try again</button> : undefined} />
    );
  }
  const Heading = page ? 'h1' : 'h2';
  const panel = (
    <>
      <div
        ref={panelRef}
        className={page ? 'rf2-workflow-page' : 'rf2-drawer'}
        role={page ? 'region' : 'dialog'}
        aria-modal={page ? undefined : true}
        aria-labelledby={titleId}
        aria-describedby={subtitle ? descId : undefined}
        aria-busy={status === 'loading' || undefined}
        onKeyDown={onKeyDown}
      >
        {page ? (
          <header className="rf2-drawer__header rf2-workflow-page__hero" role="presentation">
            <svg className="rf2-workflow-page__wave" viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true">
              <path d="M40 220 C 160 120, 260 210, 390 95 C 470 25, 535 110, 620 20" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
              <path d="M70 230 C 190 135, 290 220, 420 110 C 500 40, 560 125, 640 40" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.16" />
              <path d="M10 210 C 140 95, 250 185, 375 75 C 455 5, 520 90, 600 5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.20" />
            </svg>
            <button ref={closeRef} type="button" className="rf2-workflow-page__back" onClick={requestClose}>
              <ArrowLeft aria-hidden="true" /> {closeLabel}
            </button>
            <div className="rf2-drawer__heading">
              {kicker ? <p className="rf2-drawer__kicker">{kicker}</p> : null}
              <Heading ref={titleRef} id={titleId} tabIndex={-1} className={titleIcon ? 'rf2-drawer__title rf2-drawer__title--icon' : 'rf2-drawer__title'}>
                {titleIcon ? <><span className="rf2-drawer__title-icon" aria-hidden="true">{titleIcon}</span><span>{title}</span></> : title}
              </Heading>
              {subtitle ? <p id={descId} className="rf2-drawer__subtitle">{subtitle}</p> : null}
            </div>
          </header>
        ) : (
          <header className="rf2-drawer__header" role="presentation">
            <div className="rf2-drawer__heading">
              {kicker ? <p className="rf2-drawer__kicker">{kicker}</p> : null}
              <Heading ref={titleRef} id={titleId} className={titleIcon ? 'rf2-drawer__title rf2-drawer__title--icon' : 'rf2-drawer__title'}>
                {titleIcon ? <><span className="rf2-drawer__title-icon" aria-hidden="true">{titleIcon}</span><span>{title}</span></> : title}
              </Heading>
              {subtitle ? <p id={descId} className="rf2-drawer__subtitle">{subtitle}</p> : null}
            </div>
            <button ref={closeRef} type="button" className="rf2-drawer__close" aria-label={closeLabel} onClick={requestClose}>
              <X aria-hidden="true" />
            </button>
          </header>
        )}
        <div className="rf2-drawer__body">{body}</div>
        {status === 'ready' && (primaryAction || secondaryAction) ? (
          <footer className="rf2-drawer__footer" role={page ? 'presentation' : undefined}>
            {secondaryAction}
            {primaryAction}
          </footer>
        ) : null}
      </div>
      <DiscardChangesDialog
        open={discardOpen}
        title={discardTitle}
        body={discardBody}
        onKeepEditing={() => setDiscardOpen(false)}
        onDiscard={() => {
          setDiscardOpen(false);
          onClose();
        }}
      />
    </>
  );

  if (page) return panel;
  return createPortal(
    <div className="rf2-drawer-root">
      <div className="rf2-drawer__scrim" data-testid="rf2-drawer-scrim" aria-hidden="true" onMouseDown={requestClose} />
      {panel}
    </div>,
    document.body,
  );
}
