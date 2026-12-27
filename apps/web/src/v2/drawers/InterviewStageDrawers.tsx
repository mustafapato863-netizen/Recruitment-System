import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { CalendarClock, ClipboardCheck, Clock, MapPin, MessageSquare, Phone, Users, Video } from 'lucide-react';
import { isScorecardSubmitted } from '../../utils/scorecardStatus';
import { useAuth } from '../../auth/AuthContext';
import { useInterviewTypeOptions } from '../../hooks/useInterviewTypeOptions';
import { ButtonV2 } from '../../components/v2/Button';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { StatusChip } from '../../components/v2/StatusChip';
import { UserPicker, interviewersAdapter, type UserOption } from '../../components/v2/UserPicker';
import { StageFormSection } from './StageFormSection';
import { sendScorecardReminder } from '../../api/myInterviews';
import {
  RECOMMENDATIONS, candidateName, gateState, reviseScorecard, scheduleInterview, submitScorecard, updateInterview,
  type FileStage, type InterviewItem, type Recommendation, type ScorecardItem,
} from '../api/applicationFile';
import {
  ApplicationStagePage, FormError, Gate, Note, advanceTo, errorText, useSubmit,
  type DrawerProps, type StageCursor,
} from './fileDrawerShared';
import { computeEndTimeLabel, deviceTimeZone, deviceTimeZoneLabel, localDateTimeToIso } from '../utils/deviceTime';

type InterviewMode = 'online' | 'in_person' | 'phone';

/* ── E15 Schedule interview (device local timezone + optional manual details) ── */
export function cairoIso(date: string, time: string): string {
  return localDateTimeToIso(date, time, 'Africa/Cairo');
}

export function ScheduleDrawer({ file, onClose, onDone, params }: DrawerProps) {
  const app = file.workspace.application;
  const openInterview = file.interviews.find((i) => i.id === params?.get('interview') && (i.status === 'Scheduled' || i.status === 'Rescheduled'));
  const preHireContext = !openInterview && (params?.get('context') === 'prehire' || app.stage === 'Pre-Hire');
  const current = file.workspace.stages.find(step => step.isCurrent);
  const assessment = current?.behaviorCode === 'Assessment' || current?.stageType?.toLowerCase() === 'assessment' || /assessment/i.test(current?.name ?? '');
  const { options: catalogInterviewTypes } = useInterviewTypeOptions({ enabled: !openInterview });
  const interviewTypeOptions = useMemo(() => {
    if ((preHireContext || assessment) && !catalogInterviewTypes.some((item) => item.name.toLowerCase() === 'assessment')) {
      return [...catalogInterviewTypes, { code: 'Assessment' as const, name: 'Assessment', defaultDuration: 60 }];
    }
    return catalogInterviewTypes;
  }, [catalogInterviewTypes, preHireContext, assessment]);
  const [type, setType] = useState(preHireContext || assessment ? 'Assessment' : 'Technical');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('10:00');
  const [duration, setDuration] = useState('60');
  const typeTouchedRef = useRef(false);
  const durationTouchedRef = useRef(false);
  const localTz = useMemo(() => deviceTimeZone(), []);
  const localTzLabel = useMemo(() => deviceTimeZoneLabel(localTz), [localTz]);
  const [mode, setMode] = useState<InterviewMode>(
    openInterview?.locationUrl ? 'online' : openInterview?.roomName ? (/phone|call|whatsapp|\+\d/i.test(openInterview.roomName) ? 'phone' : 'in_person') : 'online',
  );
  const [customTitle, setCustomTitle] = useState(openInterview?.title ?? '');
  const [room, setRoom] = useState(openInterview?.locationUrl ?? '');
  const [roomName, setRoomName] = useState(openInterview?.roomName ?? '');
  const [interviewerTitle, setInterviewerTitle] = useState('');
  const [reason, setReason] = useState('');
  const [people, setPeople] = useState<UserOption[]>([]);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const cursorRef = useRef<StageCursor>({ id: app.id, stage: app.stage as FileStage, version: app.version });
  const adapter = useMemo(() => interviewersAdapter(), []);
  const interviewerIds = [...new Set(people.map((person) => person.id))];
  const durationOptions = useMemo(
    () => [...new Set(['30', '45', '60', '90', duration])].sort((a, b) => Number(a) - Number(b)),
    [duration],
  );
  const endPreview = computeEndTimeLabel(time, Number(duration));

  useEffect(() => {
    if (openInterview || interviewTypeOptions.length === 0 || typeTouchedRef.current) return;
    if (preHireContext || assessment) {
      const matchedAssessment = interviewTypeOptions.find((item) => item.name.toLowerCase() === 'assessment');
      if (matchedAssessment) {
        if (type !== matchedAssessment.code) setType(matchedAssessment.code);
        if (!durationTouchedRef.current) setDuration(String(matchedAssessment.defaultDuration));
      }
      return;
    }
    const existing = interviewTypeOptions.find((item) => item.code === type);
    if (!existing) {
      const first = interviewTypeOptions[0];
      setType(first.code);
      if (!durationTouchedRef.current) setDuration(String(first.defaultDuration));
    } else if (!durationTouchedRef.current && existing.defaultDuration && String(existing.defaultDuration) !== duration) {
      setDuration(String(existing.defaultDuration));
    }
  }, [openInterview, interviewTypeOptions, preHireContext, assessment, type, duration]);
  const s = useSubmit(onDone, ['scheduledStart', 'scheduledEnd', 'locationUrl', 'roomName', 'attendeeUserIds', 'interviewType', 'title', 'interviewerJobTitle', 'rescheduleReason']);
  const gate = gateState(file);
  const needsMove = ['Applied', 'Screening'].includes(cursorRef.current.stage);
  const submit = () => {
    const next: Record<string, string> = {};
    if (!date) next.date = 'Pick a date.';
    if (!/^\d{2}:\d{2}$/.test(time)) next.time = 'Pick a start time.';
    if (room.trim()) {
      try { if (new URL(room.trim()).protocol !== 'https:') next.room = 'The room link must start with https://'; } catch { next.room = 'Paste a valid meeting room URL (https://…).'; }
    }
    if (openInterview) {
      if (reason.trim().length < 3) next.reason = 'Say why this time changed.';
    } else {
      if (!interviewerIds.length) next.people = 'Add at least one interviewer.';
    }
    setErrs(next);
    if (Object.keys(next).length) return;
    if (!openInterview && ((needsMove && (gate.unknown.screening || !gate.screenNote)) || gate.unknown.interviews)) return;
    const start = localDateTimeToIso(date, time, localTz);
    const end = new Date(new Date(start).getTime() + Number(duration) * 60_000).toISOString();
    const resolvedTitle = customTitle.trim() || `${type} interview: ${candidateName(app)}`;
    const trimmedRoomName = roomName.trim();
    const trimmedInterviewerTitle = interviewerTitle.trim();
    void s.run(async () => {
      if (openInterview) {
        await updateInterview(openInterview.id, {
          scheduledStart: start,
          scheduledEnd: end,
          rescheduleReason: reason.trim(),
          ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
          ...(room.trim() ? { locationUrl: room.trim() } : {}),
          ...(trimmedRoomName ? { roomName: trimmedRoomName } : {}),
          ...(trimmedInterviewerTitle ? { interviewerJobTitle: trimmedInterviewerTitle } : {}),
        });
        return;
      }
      if (['Applied', 'Screening'].includes(cursorRef.current.stage)) {
        await advanceTo(cursorRef, 'Interview');
      }
      try {
        await scheduleInterview({
          applicationId: app.id,
          title: resolvedTitle,
          interviewType: type,
          ...(preHireContext || current?.behaviorCode === 'Pre-Hire' || (type === 'Assessment' && !assessment) ? { stageContext: 'Pre-Hire' as const } : {}),
          scheduledStart: start,
          scheduledEnd: end,
          timezone: localTz,
          ...(room.trim() ? { locationUrl: room.trim() } : {}),
          ...(trimmedRoomName ? { roomName: trimmedRoomName } : {}),
          ...(trimmedInterviewerTitle ? { interviewerJobTitle: trimmedInterviewerTitle } : {}),
          attendeeUserIds: interviewerIds,
        });
      } catch (err) {
        if (cursorRef.current.stage !== app.stage) {
          setPartialNotice(`File moved to ${cursorRef.current.stage}, but scheduling the interview did not finish. Fix any error and retry to schedule without moving the stage again.`);
        }
        throw err;
      }
    });
  };
  const markNoShow = () => {
    if (!openInterview) return;
    void s.run(() => updateInterview(openInterview.id, { status: 'No-show' }));
  };
  const cancelInterview = () => {
    if (!openInterview) return;
    void s.run(() => updateInterview(openInterview.id, {
      status: 'Cancelled',
      ...(reason.trim() ? { cancellationReason: reason.trim() } : {}),
    } as Parameters<typeof updateInterview>[1]));
  };
  const unresolvedNoShows = file.interviews.filter((i) => i.status === 'No-show');
  return (
    <ApplicationStagePage open onClose={onClose} kicker={preHireContext ? 'Pre-hire assessment' : 'Interview'} title={`${openInterview ? 'Reschedule interview' : preHireContext ? 'Schedule assessment interview' : 'Schedule interview'} — ${candidateName(app)}`} subtitle={app.positionTitle}
      primaryAction={<ButtonV2 onClick={submit} loading={s.busy} disabled={!openInterview && ((needsMove && (gate.unknown.screening || !gate.screenNote)) || gate.unknown.interviews)}>{openInterview ? 'Reschedule' : 'Schedule interview'}</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        {partialNotice ? <Note tone="warning">{partialNotice}</Note> : null}
        {!openInterview && unresolvedNoShows.length > 0 ? (
          <Note tone="warning">
            {unresolvedNoShows.length} unresolved no-show interview{unresolvedNoShows.length === 1 ? '' : 's'} on this file. Scheduling a new interview or resolving it with a documented note on the Interviews tab clears the blocker.
          </Note>
        ) : null}
        {needsMove ? (
          <ul className="rf2-gates" aria-label="Gate to Interview">
            <Gate ok={gate.screenNote} unknown={gate.unknown.screening} label="Screen note saved" hint="log the screen first" />
          </ul>
        ) : null}
        <StageFormSection headingLevel={2} title="Time & location" icon={CalendarClock}>
          {openInterview ? null : (
            <SelectV2
              label="Interview type"
              value={type}
              onChange={(e) => {
                const nextType = e.target.value;
                typeTouchedRef.current = true;
                setType(nextType);
                if (!durationTouchedRef.current) {
                  const matched = interviewTypeOptions.find((item) => item.code === nextType);
                  if (matched?.defaultDuration) setDuration(String(matched.defaultDuration));
                }
              }}
              error={s.at('interviewType')}
            >
              {interviewTypeOptions.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
            </SelectV2>
          )}
          <div className="rf2-mode-group" role="group" aria-label="Interview format">
            <button type="button" className="rf2-mode-btn" aria-pressed={mode === 'online'} onClick={() => setMode('online')}>
              <Video size={15} aria-hidden="true" /> Online
            </button>
            <button type="button" className="rf2-mode-btn" aria-pressed={mode === 'in_person'} onClick={() => setMode('in_person')}>
              <MapPin size={15} aria-hidden="true" /> In-person
            </button>
            <button type="button" className="rf2-mode-btn" aria-pressed={mode === 'phone'} onClick={() => setMode('phone')}>
              <Phone size={15} aria-hidden="true" /> Phone / WhatsApp
            </button>
          </div>
          <div className="rf2-drawer-form__row">
            <InputV2 label="Date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} error={errs.date ?? s.at('scheduledStart')} />
            <InputV2 label={`Start (${localTzLabel})`} type="time" required value={time} onChange={(e) => setTime(e.target.value)} error={errs.time ?? s.at('scheduledEnd')}
              hint={endPreview ? `Ends at ${endPreview} · ${localTz}` : `Device timezone: ${localTz}`} />
            <SelectV2
              label="Length"
              value={duration}
              onChange={(e) => {
                durationTouchedRef.current = true;
                setDuration(e.target.value);
              }}
            >
              {durationOptions.map((m) => <option key={m} value={m}>{m} min</option>)}
            </SelectV2>
          </div>
          {mode === 'online' ? (
            <InputV2 label="Room URL (optional)" type="url" placeholder="https://teams.microsoft.com/..." value={room} onChange={(e) => setRoom(e.target.value)} error={errs.room ?? s.at('locationUrl')}
              hint="Optional meeting link. When provided, it must be on an approved meeting host." />
          ) : null}
          <InputV2
            label={mode === 'phone' ? 'Phone / WhatsApp details (optional)' : mode === 'in_person' ? 'Branch / room location (optional)' : 'Manual location or room note (optional)'}
            type="text"
            maxLength={200}
            placeholder={mode === 'phone' ? 'e.g. Candidate WhatsApp call or extension' : mode === 'in_person' ? 'e.g. Ajman Hospital · Meeting Room 2B' : 'e.g. Backup phone or room name'}
            value={roomName}
            onChange={(e) => setRoomName(e.target.value)}
            error={s.at('roomName')}
          />
          {mode !== 'online' ? (
            <InputV2 label="Meeting URL (optional backup)" type="url" placeholder="https:// (optional)" value={room} onChange={(e) => setRoom(e.target.value)} error={errs.room ?? s.at('locationUrl')} />
          ) : null}
          <InputV2
            label="Custom title (optional)"
            type="text"
            maxLength={200}
            placeholder={`${type} interview: ${candidateName(app)}`}
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
            error={s.at('title')}
          />
        </StageFormSection>
        {openInterview ? (
          <StageFormSection headingLevel={2} title="Schedule changes" icon={Clock} tone="warning">
            <TextareaV2 label="Why this time changed" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={errs.reason ?? s.at('rescheduleReason')} />
            <ButtonV2 kind="tertiary" onClick={markNoShow} loading={s.busy}>Mark no-show</ButtonV2>
            <ButtonV2 kind="tertiary" onClick={cancelInterview} loading={s.busy}>Cancel interview</ButtonV2>
          </StageFormSection>
        ) : (
          <StageFormSection headingLevel={2} title="Interview panel" icon={Users} tone="success">
            <UserPicker label="Interviewers" required={interviewerIds.length === 0} multiple adapter={adapter} value={people} onChange={setPeople} error={errs.people ?? s.at('attendeeUserIds')} />
            <InputV2
              label="Interviewer role / title (optional)"
              type="text"
              maxLength={120}
              placeholder="e.g. Head of IT, Clinical Supervisor"
              value={interviewerTitle}
              onChange={(e) => setInterviewerTitle(e.target.value)}
              error={s.at('interviewerJobTitle')}
            />
          </StageFormSection>
        )}
        <FormError text={s.error} />
      </div>
    </ApplicationStagePage>
  );
}

/* ── E16 Scorecard ──────────────────────────────────────────────────────── */
export function ScorecardDrawer({ file, onClose, onDone, params }: DrawerProps) {
  const app = file.workspace.application;
  const { user } = useAuth();
  const gate = gateState(file);
  const interviews = file.interviews.filter((i) => i.status !== 'Cancelled' && i.status !== 'No-show');
  const scoreUnknown = gate.unknown.interviews || gate.unknown.scorecards;
  const [interviewId, setInterviewId] = useState(params?.get('interview') ?? interviews[interviews.length - 1]?.id ?? '');
  const iv: InterviewItem | undefined = interviews.find((i) => i.id === interviewId);
  const cards = file.scorecards[interviewId] ?? [];
  const mine = cards.filter((c) => c.interviewerId === user?.id).sort((a, b) => (b.revision ?? 1) - (a.revision ?? 1))[0];
  const submitted = isScorecardSubmitted(mine);
  const panelIds = panelInterviewerIds(iv);
  const isPanelMember = Boolean(mine) || panelIds.includes(user?.id ?? '');
  const submittedByUser = new Set(cards.filter(isScorecardSubmitted).map((c) => c.interviewerId));
  const pendingPanel = (iv?.attendees ?? []).filter((a) => a.userId && !submittedByUser.has(a.userId));
  const [form, setForm] = useState({ overallRating: mine?.overallRating ?? 0, recommendation: (mine?.recommendation ?? 'Hire') as Recommendation, strengths: mine?.strengths ?? '', concerns: mine?.concerns ?? '', notes: mine?.notes ?? '', reason: '' });
  const [revising, setRevising] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [reminderBusy, setReminderBusy] = useState(false);
  const [reminderNote, setReminderNote] = useState<string | null>(null);
  const s = useSubmit(onDone, ['overallRating', 'recommendation', 'strengths', 'concerns', 'notes', 'reason']);
  const started = iv ? iv.status === 'Completed' || new Date(iv.scheduledStart).getTime() <= Date.now() : false;
  const editable = isPanelMember && (!submitted || revising);

  const redirectInterview = iv as InterviewItem | undefined;
  if (redirectInterview) {
    const returnTab = params?.get('tab');
    const appReturn = `/applications/${encodeURIComponent(app.id)}${returnTab === 'activity' || returnTab === 'documents' ? `?tab=${returnTab}` : ''}`;
    const returnTo = params?.get('returnTo') ?? appReturn;
    const query = new URLSearchParams({ returnTo }).toString();
    return <Navigate to={`/interviews/${encodeURIComponent(redirectInterview.id)}/scorecard?${query}`} replace />;
  }

  const send = (status: 'Draft' | 'Submitted') => {
    const next: Record<string, string> = {};
    if (status === 'Submitted' && (form.overallRating < 1 || form.overallRating > 5)) next.rating = 'Choose a rating from 1 to 5.';
    if (!form.notes.trim()) next.notes = 'Write the evidence behind your rating.';
    if (revising && form.reason.trim().length < 3) next.reason = 'Say why you are revising (at least 3 characters).';
    setErrs(next);
    if (Object.keys(next).length || scoreUnknown || !isPanelMember) return;
    const body = { overallRating: form.overallRating || 1, recommendation: form.recommendation, notes: form.notes.trim(), ...(form.strengths.trim() ? { strengths: form.strengths.trim() } : {}), ...(form.concerns.trim() ? { concerns: form.concerns.trim() } : {}) };
    void s.run(() => (revising ? reviseScorecard(interviewId, { ...body, reason: form.reason.trim() }) : submitScorecard(interviewId, { ...body, status })));
  };

  const remind = async () => {
    if (!interviewId || reminderBusy || scoreUnknown) return;
    setReminderBusy(true);
    setReminderNote(null);
    s.setError(null);
    try {
      await sendScorecardReminder(interviewId);
      setReminderNote('Scorecard reminder sent to pending interviewers.');
    } catch (e) {
      s.setError(errorText(e));
    } finally {
      setReminderBusy(false);
    }
  };

  return (
    <ApplicationStagePage open onClose={onClose} kicker="Scorecard" title={`Scorecard — ${candidateName(app)}`} subtitle={iv ? `${iv.title} · ${new Date(iv.scheduledStart).toLocaleDateString('en-GB', { timeZone: deviceTimeZone(), day: 'numeric', month: 'short' })}` : 'No interview yet'}
      primaryAction={scoreUnknown ? <ButtonV2 disabled>Scorecard unavailable</ButtonV2> : editable && iv ? <ButtonV2 onClick={() => send('Submitted')} loading={s.busy} disabled={!started && !revising}>{revising ? 'Submit revision' : 'Submit scorecard'}</ButtonV2>
        : !isPanelMember && iv && pendingPanel.length > 0 ? <ButtonV2 onClick={() => void remind()} loading={reminderBusy}>Remind pending interviewers</ButtonV2>
        : submitted && isPanelMember ? <ButtonV2 kind="secondary" onClick={() => setRevising(true)}>Revise with a reason</ButtonV2> : undefined}
      secondaryAction={scoreUnknown ? <ButtonV2 kind="tertiary" onClick={onClose}>Close</ButtonV2> : editable && iv && !revising ? <ButtonV2 kind="secondary" onClick={() => send('Draft')} disabled={s.busy}>Save draft</ButtonV2> : <ButtonV2 kind="tertiary" onClick={onClose}>Close</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        {interviews.length > 1 ? (
          <SelectV2 label="Interview" value={interviewId} onChange={(e) => setInterviewId(e.target.value)}>
            {interviews.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
          </SelectV2>
        ) : null}
        {scoreUnknown ? <Note tone="warning">Interviews or scorecards could not be checked. Submitting is turned off so a failed read is not treated as a missing scorecard.</Note> : null}
        {!scoreUnknown && !iv ? <Note tone="warning">There is no interview on this file yet. Schedule one first.</Note> : null}
        {!scoreUnknown && iv && isPanelMember && !started && !submitted ? <Note>The interview has not started yet. You can save a draft now and submit once it starts.</Note> : null}
        {!scoreUnknown && iv && !isPanelMember ? (
          <>
            <Note>Only assigned interviewers on this panel can submit a scorecard. Only assigned interviewers on this panel can submit or revise a scorecard. As the file owner, you can review submitted scorecards and remind pending interviewers.</Note>
            <ul className="rf2-approvals" aria-label="Panel progress">
              {(iv.attendees ?? []).map((att, idx) => {
                const name = att.displayName ?? att.name ?? 'Interviewer';
                const done = Boolean(att.userId && submittedByUser.has(att.userId));
                return (
                  <li key={att.userId ?? idx}>
                    {name} · {done ? 'Scorecard submitted' : 'Pending scorecard'}
                  </li>
                );
              })}
            </ul>
            {reminderNote ? <p role="status" className="rf2-drawer-form__note rf2-drawer-form__note--info">{reminderNote}</p> : null}
          </>
        ) : null}
        <ul className="rf2-gates" aria-label="Gate to Offer"><Gate ok={gate.scorecard} unknown={gate.unknown.scorecards || gate.unknown.interviews} label="A scorecard is submitted" hint="Offer is blocked until then" /></ul>
        {file.workspace.readiness?.missingScorecards?.length ? (
          <ul className="rf2-approvals" aria-label="Missing scorecards by round">
            {file.workspace.readiness.missingScorecards.map((ms) => {
              const targetRoute = (ms.scorecardRoute || `/interviews/${encodeURIComponent(ms.interviewId)}/scorecard`).replace(/^\/v2(?=\/|\?|$)/, '');
              return (
                <li key={`${ms.interviewId}-${ms.interviewerId}`}>
                  <strong>{ms.roundName}</strong> · {ms.interviewerName} — <Link className="rf2-link" to={targetRoute}>Open scorecard</Link>
                </li>
              );
            })}
          </ul>
        ) : null}
        {iv ? (
          <p className="rf2-file__muted">
            <Link className="rf2-link" to={`/interviews/${encodeURIComponent(iv.id)}/scorecard`}>Open full SGH evaluation form</Link>
          </p>
        ) : null}
        {cards.filter((c) => c !== mine).map((c) => <ScorecardSummary key={c.id} card={c} />)}
        {submitted && !revising ? <ScorecardSummary card={mine} own /> : null}
        {editable && iv ? (
          <>
            <StageFormSection headingLevel={2} title="Rating & recommendation" icon={ClipboardCheck} tone="warning">
              <fieldset className="rf2-rating" aria-describedby={errs.rating ?? s.at('overallRating') ? 'sc-rating-err' : undefined}>
                <legend className="rf2-field__label">Overall rating<span className="rf2-field__req" aria-hidden="true">*</span></legend>
                <div className="rf2-rating__options">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <label key={n} className="rf2-rating__option"><input type="radio" name="rating" value={n} checked={form.overallRating === n} onChange={() => setForm({ ...form, overallRating: n })} /> <span>{n}</span></label>
                  ))}
                </div>
                {errs.rating ?? s.at('overallRating') ? <p id="sc-rating-err" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.rating ?? s.at('overallRating')}</p> : null}
              </fieldset>
              <SelectV2 label="Recommendation" value={form.recommendation} onChange={(e) => setForm({ ...form, recommendation: e.target.value as Recommendation })} error={s.at('recommendation')}>
                {RECOMMENDATIONS.map((r) => <option key={r}>{r}</option>)}
              </SelectV2>
            </StageFormSection>
            <StageFormSection headingLevel={2} title="Interview evidence" icon={MessageSquare}>
              <TextareaV2 label="Strengths" rows={2} value={form.strengths} onChange={(e) => setForm({ ...form, strengths: e.target.value })} error={s.at('strengths')} />
              <TextareaV2 label="Concerns" rows={2} value={form.concerns} onChange={(e) => setForm({ ...form, concerns: e.target.value })} error={s.at('concerns')} />
              <TextareaV2 label="Evidence" required rows={5} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} error={errs.notes ?? s.at('notes')} />
              {revising ? <TextareaV2 label="Reason for revising" required rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} error={errs.reason ?? s.at('reason')} hint="The first version stays in the history." /> : null}
            </StageFormSection>
          </>
        ) : null}
        <FormError text={s.error} />
      </div>
    </ApplicationStagePage>
  );
}

function panelInterviewerIds(interview: InterviewItem | undefined): string[] {
  if (!interview) return [];
  const listed = interview as InterviewItem & { interviewerIds?: string[] };
  const fromAttendees = (interview.attendees ?? []).flatMap((attendee) => (attendee.userId ? [attendee.userId] : []));
  const fromIds = (listed.interviewerIds ?? []).filter((id) => Boolean(id));
  return [...new Set([...fromAttendees, ...fromIds])];
}

function ScorecardSummary({ card, own }: { card: ScorecardItem; own?: boolean }) {
  const st = isScorecardSubmitted(card) ? 'Submitted' : 'Draft';
  return (
    <section className="rf2-scard" aria-label={`Scorecard by ${own ? 'you' : card.interviewerName ?? 'interviewer'}`}>
      <header><strong>{own ? 'Your scorecard' : card.interviewerName ?? 'Interviewer'}</strong> <StatusChip tone={st === 'Submitted' ? 'success' : 'neutral'} label={st === 'Submitted' ? `Submitted${card.revision && card.revision > 1 ? ` · rev ${card.revision}` : ''}` : 'Draft'} /></header>
      <p>{card.overallRating} of 5 · {card.recommendation}</p>
      {card.notes ? <p className="rf2-scard__notes">{card.notes}</p> : null}
    </section>
  );
}
