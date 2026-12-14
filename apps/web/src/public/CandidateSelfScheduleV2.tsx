import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { AlertTriangle, Check, CheckCircle2, Clock, Download, RotateCw } from 'lucide-react';
import type {
  BookSelfScheduleResult,
  CandidateSelfScheduleSlot,
  SelfScheduleInvitationView,
} from '@recruitflow/contracts';
import { ApiError, getApi, postApi } from '../api/client';
import { ButtonV2, SkeletonV2, StatusChip, TextareaV2 } from '../components/v2';
import { PublicSiteLayout } from './PublicSiteLayout';

export function CandidateSelfSchedulePage() {
  const { token } = useParams<{ token: string }>();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<SelfScheduleInvitationView | null>(null);

  const [selectedDateKey, setSelectedDateKey] = useState<string>('');
  const [selectedSlot, setSelectedSlot] = useState<CandidateSelfScheduleSlot | null>(null);
  const [candidateNotes, setCandidateNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [bookingResult, setBookingResult] = useState<BookSelfScheduleResult | null>(null);

  const reloadSlots = useCallback(() => {
    if (!token) {
      setError('No scheduling token provided.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    setSelectedSlot(null);

    getApi<SelfScheduleInvitationView>(`/public/interviews/schedule/${token}`)
      .then((data) => {
        setInvitation(data);
        if (data.availableSlots && data.availableSlots.length > 0) {
          setSelectedDateKey(new Date(data.availableSlots[0].start).toDateString());
        } else {
          setSelectedDateKey('');
        }
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError || err instanceof Error) {
          setError(err.message);
        } else {
          setError('Unable to load scheduling details. This link may have expired.');
        }
      })
      .finally(() => {
        setLoading(false);
      });
  }, [token]);

  useEffect(() => {
    reloadSlots();
  }, [reloadSlots]);

  const slotsByDate = useMemo(() => {
    if (!invitation?.availableSlots) return new Map<string, CandidateSelfScheduleSlot[]>();
    const map = new Map<string, CandidateSelfScheduleSlot[]>();
    for (const slot of invitation.availableSlots) {
      const dKey = new Date(slot.start).toDateString();
      if (!map.has(dKey)) map.set(dKey, []);
      map.get(dKey)!.push(slot);
    }
    return map;
  }, [invitation]);

  const availableDateKeys = useMemo(() => Array.from(slotsByDate.keys()), [slotsByDate]);

  const currentSlots = useMemo(() => {
    if (!selectedDateKey) return [];
    return slotsByDate.get(selectedDateKey) || [];
  }, [selectedDateKey, slotsByDate]);

  const handleBook = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !selectedSlot) return;

    setIsSubmitting(true);
    setError(null);

    try {
      const res = await postApi<BookSelfScheduleResult>(`/public/interviews/schedule/${token}`, {
        selectedSlot: selectedSlot.start,
        timezone: 'Asia/Riyadh',
        candidateNotes: candidateNotes.trim() || undefined,
      });
      setBookingResult(res);
    } catch (err: unknown) {
      if (err instanceof ApiError || err instanceof Error) {
        setError(err.message);
      } else {
        setError('Failed to book this slot. It may have just been reserved. Please try another time.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadIcs = () => {
    if (!bookingResult || !invitation || !selectedSlot) return;
    const start = new Date(selectedSlot.start);
    const end = new Date(selectedSlot.end);
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date) =>
      `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Saudi German Health//RecruitFlow Calendar//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      `UID:${bookingResult.interviewCode || 'interview'}@recruitflow.sghgroup.sa`,
      `DTSTAMP:${fmt(new Date())}`,
      `DTSTART:${fmt(start)}`,
      `DTEND:${fmt(end)}`,
      `SUMMARY:${invitation.interviewTitle} - Saudi German Health`,
      `DESCRIPTION:Interview with Saudi German Health for ${invitation.positionTitle}. Candidate: ${invitation.candidateName}`,
      'LOCATION:Saudi German Health • Video Interview',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `interview-${bookingResult.interviewCode || 'schedule'}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <PublicSiteLayout
      organizationName="Saudi German Health"
      subtitle="Recruitment Portal"
      headerBadge="Encrypted Self-Schedule"
    >
      <main className="rf2-pub__main rf2-pub__main--narrow">
        {loading ? (
          <section className="rf2-pub__card rf2-pub__center-card" role="status" aria-live="polite">
            <h1 className="rf2-pub__section-title">Loading Available Time Slots...</h1>
            <p className="rf2-pub__prose">Verifying recruiter calendar and checking availability.</p>
            <SkeletonV2 lines={4} label="Loading available time slots…" />
          </section>
        ) : error && !invitation && !bookingResult ? (
          <section className="rf2-pub__card rf2-pub__center-card" role="alert">
            <span className="rf2-pub__icon-tile" aria-hidden="true">
              <AlertTriangle size={22} />
            </span>
            <h1 className="rf2-pub__section-title">Unable to Schedule</h1>
            <p className="rf2-pub__prose">{error}</p>
            <p className="rf2-field__hint">
              Please contact the Saudi German Health talent team if you require a new appointment link.
            </p>
            <ButtonV2 kind="secondary" icon={<RotateCw />} onClick={reloadSlots}>
              Try again
            </ButtonV2>
          </section>
        ) : bookingResult ? (
          <section className="rf2-pub__card rf2-pub__center-card">
            <span className="rf2-pub__icon-tile rf2-pub__icon-tile--success" aria-hidden="true">
              <CheckCircle2 size={24} />
            </span>
            <StatusChip tone="success" label="Appointment Confirmed" />
            <h1 className="rf2-pub__title">You&apos;re All Set, {invitation?.candidateName}!</h1>
            <p className="rf2-pub__lead">
              Your <strong>{invitation?.interviewTitle}</strong> for{' '}
              <strong>{invitation?.positionTitle}</strong> has been booked.
            </p>

            <div className="rf2-pub__ref" style={{ textAlign: 'left' }}>
              <dl className="rf2-pub__dl">
                <div>
                  <dt>Confirmation Code</dt>
                  <dd>{bookingResult.interviewCode}</dd>
                </div>
                <div>
                  <dt>Date &amp; Time</dt>
                  <dd>
                    {new Date(bookingResult.scheduledStart).toLocaleString('en-US', {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                      timeZone: 'Asia/Riyadh',
                    })}{' '}
                    AST
                  </dd>
                </div>
                <div>
                  <dt>Duration</dt>
                  <dd>{invitation?.durationMinutes} minutes</dd>
                </div>
              </dl>
            </div>

            <ButtonV2 icon={<Download />} onClick={handleDownloadIcs}>
              Add to Calendar (.ics)
            </ButtonV2>
            <p className="rf2-field__hint">
              {bookingResult.message || 'Download the calendar file (.ics) above to save this appointment.'}
            </p>
          </section>
        ) : (
          <section className="rf2-pub__card rf2-pub__card--hero">
            <header style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="rf2-pub__meta">
                <StatusChip tone="info" label={`${invitation?.interviewType} Round`} />
                <StatusChip tone="success" label={`${invitation?.durationMinutes} mins`} />
                <StatusChip tone="neutral" label="Asia/Riyadh (AST)" />
              </div>
              <h1 className="rf2-pub__title">Schedule Your {invitation?.interviewTitle}</h1>
              <p className="rf2-pub__lead">
                Welcome, <strong>{invitation?.candidateName}</strong>. Please select your preferred consultation slot for the{' '}
                <strong>{invitation?.positionTitle}</strong> vacancy at Saudi German Health.
              </p>
            </header>

            <form onSubmit={(e) => void handleBook(e)} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--rf2-space-3)' }}>
              <div className="rf2-pub__divider-section">
                <span className="rf2-pub__subhead">Step 1 · Select Date</span>
                {availableDateKeys.length === 0 ? (
                  <p className="rf2-pub__prose">
                    No available time slots found for the upcoming dates. Please contact your recruitment specialist.
                  </p>
                ) : (
                  <div className="rf2-pub__date-grid" role="group" aria-label="Available dates">
                    {availableDateKeys.map((dKey) => {
                      const dateObj = new Date(dKey);
                      const isSelected = selectedDateKey === dKey;
                      const count = slotsByDate.get(dKey)?.length || 0;
                      const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
                      const dayMonth = dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                      return (
                        <button
                          key={dKey}
                          type="button"
                          aria-pressed={isSelected}
                          className="rf2-pub__slot-btn"
                          onClick={() => {
                            setSelectedDateKey(dKey);
                            setSelectedSlot(null);
                          }}
                        >
                          <span className="rf2-pub__slot-sub">{weekday}</span>
                          <span>{dayMonth}</span>
                          <span className="rf2-pub__slot-sub">{count} slots</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {selectedDateKey ? (
                <div className="rf2-pub__divider-section">
                  <div className="rf2-pub__row-between">
                    <span className="rf2-pub__subhead">Step 2 · Select Time Slot</span>
                    <span className="rf2-field__hint">Duration: <strong>{invitation?.durationMinutes} mins</strong></span>
                  </div>
                  <div className="rf2-pub__date-grid" role="group" aria-label="Available time slots">
                    {currentSlots.map((slot) => {
                      const isSelected = selectedSlot?.start === slot.start;
                      const timeStr = new Date(slot.start).toLocaleTimeString('en-US', {
                        hour: '2-digit',
                        minute: '2-digit',
                        timeZone: 'Asia/Riyadh',
                      });
                      return (
                        <button
                          key={slot.start}
                          type="button"
                          aria-pressed={isSelected}
                          className="rf2-pub__slot-btn rf2-pub__slot-btn--time"
                          onClick={() => setSelectedSlot(slot)}
                        >
                          <Clock size={14} aria-hidden="true" />
                          <span>{timeStr} AST</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {selectedSlot ? (
                <div className="rf2-pub__divider-section">
                  <TextareaV2
                    id="self-schedule-notes"
                    label="Step 3 · Additional Notes (Optional)"
                    rows={2}
                    value={candidateNotes}
                    onChange={(e) => setCandidateNotes(e.target.value)}
                    placeholder="Provide any information for the clinical panel or questions you may have..."
                  />
                </div>
              ) : null}

              {error ? (
                <div className="rf2-form-error" role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span>{error}</span>
                  <div>
                    <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={reloadSlots}>
                      Refresh available slots
                    </ButtonV2>
                  </div>
                </div>
              ) : null}

              <div className="rf2-pub__card-foot">
                <div>
                  {selectedSlot ? (
                    <span>
                      Selected:{' '}
                      <strong>
                        {new Date(selectedSlot.start).toLocaleString('en-US', {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                          timeZone: 'Asia/Riyadh',
                        })}{' '}
                        AST
                      </strong>
                    </span>
                  ) : (
                    <span>Please pick a time slot above to proceed.</span>
                  )}
                </div>
                <ButtonV2 type="submit" icon={<Check />} disabled={!selectedSlot || isSubmitting} loading={isSubmitting}>
                  Confirm &amp; Book Appointment
                </ButtonV2>
              </div>
            </form>
          </section>
        )}
      </main>
    </PublicSiteLayout>
  );
}

export default CandidateSelfSchedulePage;

export { CandidateSelfSchedulePage as CandidateSelfScheduleV2 };
