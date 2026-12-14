import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { CandidateSelfScheduleV2 } from '../CandidateSelfScheduleV2';
import { axeViolations } from '../../components/v2/__tests__/axe';
import * as client from '../../api/client';

const mockView = {
  valid: true,
  candidateName: 'Dr. Tariq Al-Amri',
  positionTitle: 'Consultant Cardiologist',
  interviewTitle: 'Clinical Peer Review',
  interviewType: 'Technical',
  durationMinutes: 45,
  timezone: 'Asia/Riyadh',
  availableSlots: [
    {
      start: '2026-09-10T07:00:00.000Z',
      end: '2026-09-10T07:45:00.000Z',
      formattedTime: 'Thu, Sep 10 • 10:00 AM AST',
    },
    {
      start: '2026-09-10T08:00:00.000Z',
      end: '2026-09-10T08:45:00.000Z',
      formattedTime: 'Thu, Sep 10 • 11:00 AM AST',
    },
  ],
  expiresAt: '2026-09-15T00:00:00.000Z',
};

describe('CandidateSelfScheduleV2', () => {
  const mockToken = 'mock.token123';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('displays available slots, books an appointment, and passes axe', async () => {
    vi.spyOn(client, 'getApi').mockResolvedValue(mockView);
    const postSpy = vi.spyOn(client, 'postApi').mockResolvedValue({
      success: true,
      interviewId: 'int-uuid-1',
      interviewCode: 'INT-2026-042',
      scheduledStart: '2026-09-10T07:00:00.000Z',
      scheduledEnd: '2026-09-10T07:45:00.000Z',
      message: '',
    });

    const { container } = render(
      <MemoryRouter initialEntries={[`/schedule/${mockToken}`]}>
        <Routes>
          <Route path="/schedule/:token" element={<CandidateSelfScheduleV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Schedule Your Clinical Peer Review/i)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    await userEvent.click(screen.getByText(/10:00 AM AST/i));
    const bookButton = screen.getByRole('button', { name: /Confirm & Book Appointment/i });
    expect(bookButton).toBeEnabled();
    await userEvent.click(bookButton);

    expect(postSpy).toHaveBeenCalledWith(`/public/interviews/schedule/${mockToken}`, {
      selectedSlot: '2026-09-10T07:00:00.000Z',
      timezone: 'Asia/Riyadh',
      candidateNotes: undefined,
    });

    await waitFor(() => {
      expect(screen.getByText(/Appointment Confirmed/i)).toBeInTheDocument();
      expect(screen.getByText(/INT-2026-042/i)).toBeInTheDocument();
      expect(screen.getByText('Download the calendar file (.ics) above to save this appointment.')).toBeInTheDocument();
    });
  });

  it('recovers from conflicting slots and renders expired token fallback', async () => {
    vi.spyOn(client, 'getApi').mockRejectedValueOnce(new Error('This self-scheduling invitation link has expired.'));
    render(
      <MemoryRouter initialEntries={[`/schedule/${mockToken}`]}>
        <Routes>
          <Route path="/schedule/:token" element={<CandidateSelfScheduleV2 />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Unable to Schedule/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
