import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import { useDiscardGuard } from '../../components/v2/DiscardChangesDialog';

let guard: ((event: PopStateEvent) => void) | null = null;

// Mounted before BrowserRouter so its history listener never sees a
// cancelled POP. Window listeners can run in registration order even
// for a capture listener attached later by a route component.
export function UserDraftHistoryGuard() {
  useLayoutEffect(() => {
    const handle = (event: PopStateEvent) => guard?.(event);
    window.addEventListener('popstate', handle, true);
    return () => window.removeEventListener('popstate', handle, true);
  }, []);
  return null;
}

/**
 * BrowserRouter (unlike a data router) cannot use useBlocker. A POP has
 * already moved the browser index by the time it fires. Restore that entry
 * before asking, then replay the original traversal only on discard.
 */
export function useUserDraftNavigation(dirty: boolean, busy: boolean, onClose: () => void, body: string) {
  const pending = useRef<(() => void) | null>(null);
  const { requestClose, dialogProps } = useDiscardGuard(dirty, () => {
    const action = pending.current ?? onClose;
    pending.current = null;
    if (!busy) action();
  }, body);

  const requestAction = (action: () => void) => {
    if (busy) return;
    pending.current = action;
    requestClose();
  };

  const confirmTraversal = useEffectEvent((resume: () => void) => requestAction(resume));
  const guarded = dirty || busy;
  useLayoutEffect(() => {
    if (!guarded) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const origin = window.history.state?.idx;
    let restoring = 0;
    let replay = false;
    const onPop = (event: PopStateEvent) => {
      const destination = event.state?.idx;
      // BrowserRouter assigns indices to its own entries only.
      if (replay || !Number.isInteger(origin) || !Number.isInteger(destination)) return;
      if (origin === destination && !restoring) return;
      event.stopImmediatePropagation();
      if (destination !== origin) {
        restoring = destination - origin;
        window.history.go(-restoring);
        return;
      }
      const delta = restoring;
      restoring = 0;
      confirmTraversal(() => {
        replay = true;
        window.history.go(delta);
      });
    };
    window.addEventListener('beforeunload', beforeUnload);
    guard = onPop;
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      if (guard === onPop) guard = null;
    };
  }, [guarded]);

  return {
    requestClose: () => requestAction(onClose),
    requestAction,
    dialogProps: {
      ...dialogProps,
      onKeepEditing: () => {
        pending.current = null;
        dialogProps.onKeepEditing();
      },
    },
  };
}
