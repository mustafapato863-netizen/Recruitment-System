import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

function ModalHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open dialog</button>
      <Modal isOpen={open} onClose={() => setOpen(false)} title="Decision dialog">
        <button type="button">First action</button>
        <button type="button">Last action</button>
      </Modal>
    </>
  );
}

function RerenderingModalHarness() {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open editor</button>
      <Modal isOpen={open} onClose={() => setOpen(false)} title="Editor dialog">
        <label htmlFor="modal-editor-input">Role code</label>
        <input id="modal-editor-input" value={value} onChange={(event) => setValue(event.target.value)} />
      </Modal>
    </>
  );
}

describe('Modal', () => {
  it('moves focus inside, closes with Escape, and returns focus', async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close dialog' })).toHaveFocus());
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('keeps focus in an input when the parent rerenders while typing', async () => {
    const user = userEvent.setup();
    render(<RerenderingModalHarness />);
    await user.click(screen.getByRole('button', { name: 'Open editor' }));
    const input = screen.getByRole('textbox', { name: 'Role code' });
    await user.click(input);
    await user.type(input, 'QA_ROLE');
    expect(input).toHaveFocus();
    expect(input).toHaveValue('QA_ROLE');
  });

  it('does not steal focus back to Close dialog when a delayed animation frame runs after focus enters the dialog', async () => {
    const user = userEvent.setup();
    const queuedFrames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    try {
      function DelayedRafHarness() {
        const [open, setOpen] = useState(false);
        const [reason, setReason] = useState('');
        return (
          <>
            <button type="button" onClick={() => setOpen(true)}>Record No-show</button>
            <Modal isOpen={open} onClose={() => setOpen(false)} title="Record No-show">
              <textarea
                aria-label="Reason"
                autoFocus
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </Modal>
          </>
        );
      }

      render(<DelayedRafHarness />);
      await user.click(screen.getByRole('button', { name: 'Record No-show' }));
      const textarea = screen.getByRole('textbox', { name: 'Reason' });
      expect(textarea).toHaveFocus();
      expect(queuedFrames.length).toBeGreaterThan(0);

      // Simulate the modal's initial focus rAF firing after focus is already inside the dialog.
      const pending = queuedFrames.splice(0);
      for (const cb of pending) cb(performance.now());

      expect(textarea).toHaveFocus();
      await user.type(textarea, 'Candidate unreachable on start date.');
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(textarea).toHaveValue('Candidate unreachable on start date.');
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('cancels its pending focus animation frame when closed before the frame fires', async () => {
    const user = userEvent.setup();
    const queuedFrames = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++;
      queuedFrames.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      queuedFrames.delete(id);
    });
    try {
      render(<ModalHarness />);
      const trigger = screen.getByRole('button', { name: 'Open dialog' });
      await user.click(trigger);
      expect(queuedFrames.size).toBe(1);
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(queuedFrames.size).toBe(0);
      expect(trigger).toHaveFocus();
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });
});

describe('Modal description', () => {
  it('exposes aria-describedby when descriptionId is provided', () => {
    render(
      <Modal isOpen onClose={() => undefined} title="Named dialog" descriptionId="dlg-desc">
        <p id="dlg-desc">Supporting detail for screen readers.</p>
      </Modal>,
    );
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-describedby', 'dlg-desc');
  });
});

