import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserDraftHistoryGuard, useUserDraftNavigation } from '../useUserDraftNavigation';

const list = '/users?q=team&page=2';
const edit = list + '&drawer=edit&user=u11';

function openEditor(dirty = true, busy = false) {
  window.history.replaceState({ idx: 0, usr: { source: 'team' } }, '', list);
  window.history.pushState({ idx: 1 }, '', edit);
  const close = vi.fn();
  const hook = renderHook(() => useUserDraftNavigation(dirty, busy, close, 'Unsaved user'));
  return { ...hook, close };
}

beforeEach(() => { renderHook(UserDraftHistoryGuard); });
afterEach(() => { window.history.replaceState(null, '', '/'); });

describe('Users browser history', () => {
  it('restores the editor before prompting and replays only the accepted Back without pushing any history', async () => {
    const { result, close } = openEditor();
    const depth = window.history.length;
    act(() => window.history.back());
    await waitFor(() => expect(result.current.dialogProps.open).toBe(true));
    expect(window.location.search).toBe(edit.slice(6));
    act(() => result.current.dialogProps.onKeepEditing());
    expect(result.current.dialogProps.open).toBe(false);
    act(() => window.history.back());
    await waitFor(() => expect(result.current.dialogProps.open).toBe(true));
    act(() => result.current.dialogProps.onDiscard());
    await waitFor(() => expect(window.history.state.idx).toBe(0));
    expect(window.location.search).toBe(list.slice(6));
    expect(window.history.state.usr).toEqual({ source: 'team' });
    expect(window.history.length).toBe(depth);
    expect(close).not.toHaveBeenCalled();
  });

  it('lets a clean editor go back immediately', async () => {
    const { result } = openEditor(false);
    act(() => window.history.back());
    await waitFor(() => expect(window.history.state.idx).toBe(0));
    expect(result.current.dialogProps.open).toBe(false);
  });

  it('restores a busy editor without offering to discard a pending save', async () => {
    const { result, close } = openEditor(true, true);
    const go = vi.spyOn(window.history, 'go');
    act(() => window.history.back());
    await waitFor(() => expect(go).toHaveBeenCalledWith(1));
    await waitFor(() => expect(window.history.state.idx).toBe(1));
    expect(result.current.dialogProps.open).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it('guards a separate action without converting the next Cancel into that action', () => {
    const { result, close } = openEditor();
    const other = vi.fn();
    act(() => result.current.requestAction(other));
    act(() => result.current.dialogProps.onKeepEditing());
    act(() => result.current.requestClose());
    act(() => result.current.dialogProps.onDiscard());
    expect(close).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });
});
