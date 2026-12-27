import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, CircleCheck, Clock, MapPin, MessageSquare, Phone, Users, Video } from 'lucide-react';
import { ButtonV2 } from '../../components/v2/Button';
import { DrawerV2 } from '../../components/v2/Drawer';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import {
  UserPicker,
  interviewersAdapter,
  type UserOption,
  type UserPickerAdapter,
} from '../../components/v2/UserPicker';
import { useInterviewTypeOptions } from '../../hooks/useInterviewTypeOptions';
import { computeEndTimeLabel, deviceTimeZone, deviceTimeZoneLabel, localDateTimeToIso } from '../utils/deviceTime';
import { scheduleInterview, updateInterview } from '../api/applicationFile';
import { StageFormSection } from './StageFormSection';
import '../pages/application-file.css';

function createResilientInterviewersAdapter(): UserPickerAdapter {
  return interviewersAdapter();
}

export interface InterviewScheduleCandidateOption {
  applicationId: string;
  candidateName: string;
  positionTitle: string;
  screenNoteSaved?: boolean;
}

export interface InterviewScheduleInitialValues {
  interviewId?: string;
  applicationId?: string;
  candidateName: string;
  positionTitle: string;
  interviewType?: string;
  date?: string;
  time?: string;
  duration?: string;
  roomUrl?: string;
  interviewers?: UserOption[];
  screenNoteSaved?: boolean;
}

export interface InterviewScheduleDrawerV2Props {
  open: boolean;
  mode: 'create' | 'edit';
  initialValues: InterviewScheduleInitialValues;
  candidates?: InterviewScheduleCandidateOption[];
  onClose: () => void;
  onSaved: (summary: {
    mode: 'create' | 'edit';
    candidateName: string;
    positionTitle: string;
    interviewType: string;
    date: string;
    time: string;
    duration: string;
    roomUrl: string;
    interviewers: UserOption[];
  }) => void;
}

/**
 * Shared V2 Interview Schedule & Edit Drawer.
 * Reuses the exact E15 `ScheduleDrawer` template from `FileDrawers.tsx` (`DrawerV2`, `SelectV2`,
 * `InputV2`, `UserPicker`, and `application-file.css`) so creating or editing an interview anywhere
 * in the app has the exact same look, validation, and interaction.
 */
export function InterviewScheduleDrawerV2({
  open,
  mode,
  initialValues,
  onClose,
  onSaved,
}: InterviewScheduleDrawerV2Props) {
  const [selectedAppId, setSelectedAppId] = useState(initialValues.applicationId ?? '');
  const [candidateName, setCandidateName] = useState(initialValues.candidateName);
  const [positionTitle, setPositionTitle] = useState(initialValues.positionTitle);
  const [screenNoteSaved, setScreenNoteSaved] = useState(initialValues.screenNoteSaved ?? true);

  const { options: catalogInterviewTypes } = useInterviewTypeOptions({ enabled: open });
  const [type, setType] = useState(initialValues.interviewType || 'Technical');
  const [date, setDate] = useState(initialValues.date || '');
  const [time, setTime] = useState(initialValues.time || '10:00');
  const [duration, setDuration] = useState(initialValues.duration || '60');
  const typeTouchedRef = useRef(false);
  const durationTouchedRef = useRef(false);
  const localTz = useMemo(() => deviceTimeZone(), []);
  const localTzLabel = useMemo(() => deviceTimeZoneLabel(localTz), [localTz]);
  const [modeFormat, setModeFormat] = useState<'online' | 'in_person' | 'phone'>('online');
  const [customTitle, setCustomTitle] = useState('');
  const [room, setRoom] = useState(initialValues.roomUrl || '');
  const [roomName, setRoomName] = useState('');
  const [interviewerTitle, setInterviewerTitle] = useState('');
  const [people, setPeople] = useState<UserOption[]>(initialValues.interviewers || []);
  const [reason, setReason] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const endPreview = computeEndTimeLabel(time, Number(duration));
  const interviewerIds = [...new Set(people.map((person) => person.id))];
  const interviewTypeOptions = useMemo(() => {
    const initialType = initialValues.interviewType?.trim();
    if (
      mode === 'edit' &&
      initialType &&
      !catalogInterviewTypes.some((item) => item.name.toLowerCase() === initialType.toLowerCase())
    ) {
      return [
        { code: initialType, name: initialType, defaultDuration: Number(initialValues.duration) || 60 },
        ...catalogInterviewTypes,
      ];
    }
    return catalogInterviewTypes;
  }, [catalogInterviewTypes, mode, initialValues.interviewType, initialValues.duration]);
  const durationOptions = useMemo(
    () => [...new Set(['30', '45', '60', '90', duration])].sort((a, b) => Number(a) - Number(b)),
    [duration],
  );

  const adapter = useMemo(() => createResilientInterviewersAdapter(), []);

  useEffect(() => {
    if (!open) return;
    typeTouchedRef.current = false;
    durationTouchedRef.current = false;
    setSelectedAppId(initialValues.applicationId ?? '');
    setCandidateName(initialValues.candidateName);
    setPositionTitle(initialValues.positionTitle);
    setScreenNoteSaved(initialValues.screenNoteSaved ?? true);
    setType(initialValues.interviewType || 'Technical');
    setDate(initialValues.date || '');
    setTime(initialValues.time || '10:00');
    setDuration(initialValues.duration || '60');
    setModeFormat('online');
    setCustomTitle('');
    setRoom(initialValues.roomUrl || '');
    setRoomName('');
    setInterviewerTitle('');
    setPeople(initialValues.interviewers || []);
    setReason('');
    setErrs({});
  }, [open, initialValues]);

  useEffect(() => {
    if (!open || mode !== 'create' || typeTouchedRef.current || interviewTypeOptions.length === 0) return;
    const existing = interviewTypeOptions.find((item) => item.code === type);
    if (!existing) {
      const first = interviewTypeOptions[0];
      setType(first.code);
      if (!durationTouchedRef.current && !initialValues.duration) {
        setDuration(String(first.defaultDuration));
      }
      return;
    }
    if (!durationTouchedRef.current && !initialValues.duration && existing.defaultDuration && String(existing.defaultDuration) !== duration) {
      setDuration(String(existing.defaultDuration));
    }
  }, [open, mode, interviewTypeOptions, type, duration, initialValues.duration]);

  const submit = async () => {
    const next: Record<string, string> = {};
    if (!date) next.date = 'Pick a date.';
    if (!/^\d{2}:\d{2}$/.test(time)) next.time = 'Pick a start time.';
    if (room.trim()) {
      try {
        if (new URL(room.trim()).protocol !== 'https:') {
          next.room = 'The room link must start with https://';
        }
      } catch {
        next.room = 'Paste a valid meeting room URL (https://…).';
      }
    }
    if (!interviewerIds.length) {
      next.people = 'Add at least one interviewer.';
    }
    setErrs(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    try {
      const start = localDateTimeToIso(date, time, localTz);
      const end = new Date(new Date(start).getTime() + Number(duration) * 60_000).toISOString();
      const resolvedTitle = customTitle.trim() || `${type} interview: ${candidateName}`;

      if (mode === 'edit' && initialValues.interviewId) {
        await updateInterview(initialValues.interviewId, {
          scheduledStart: start,
          scheduledEnd: end,
          rescheduleReason: reason.trim() || 'Updated from Interviews desk',
          ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
          ...(room.trim() ? { locationUrl: room.trim() } : { locationUrl: '' }),
          ...(roomName.trim() ? { roomName: roomName.trim() } : {}),
          ...(interviewerTitle.trim() ? { interviewerJobTitle: interviewerTitle.trim() } : {}),
          attendeeUserIds: interviewerIds,
          interviewType: type,
        });
      } else if (selectedAppId) {
        await scheduleInterview({
          applicationId: selectedAppId,
          title: resolvedTitle,
          interviewType: type,
          scheduledStart: start,
          scheduledEnd: end,
          timezone: localTz,
          ...(room.trim() ? { locationUrl: room.trim() } : {}),
          ...(roomName.trim() ? { roomName: roomName.trim() } : {}),
          ...(interviewerTitle.trim() ? { interviewerJobTitle: interviewerTitle.trim() } : {}),
          attendeeUserIds: interviewerIds,
        });
      } else {
        setErrs({ form: 'Choose a candidate application before scheduling.' });
        return;
      }

      onSaved({
        mode,
        candidateName,
        positionTitle,
        interviewType: type,
        date,
        time,
        duration,
        roomUrl: room.trim(),
        interviewers: people,
      });
      onClose();
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : 'Unable to save this interview.';
      setErrs({ form: message });
    } finally {
      setBusy(false);
    }
  };

  const drawerTitle =
    mode === 'edit'
      ? `Edit interview — ${candidateName}`
      : `Schedule interview — ${candidateName}`;

  return (
    <DrawerV2
      open={open}
      onClose={onClose}
      kicker="Interview"
      title={drawerTitle}
      subtitle={positionTitle}
      primaryAction={
        <ButtonV2 onClick={() => void submit()} loading={busy}>
          {mode === 'edit' ? 'Save changes' : 'Schedule interview'}
        </ButtonV2>
      }
      secondaryAction={
        <ButtonV2 kind="secondary" onClick={onClose}>
          Cancel
        </ButtonV2>
      }
    >
      <div className="rf2-drawer-form rf2-stage-form">
        <ul className="rf2-gates" aria-label="Gate to Interview">
          <li className="rf2-gate" data-ok={screenNoteSaved ? 'true' : 'false'}>
            {screenNoteSaved ? <CircleCheck aria-hidden="true" /> : <Clock aria-hidden="true" />}
            <span>
              Screen note saved
              {!screenNoteSaved ? (
                <span className="rf2-gate__hint"> — log the screen first</span>
              ) : null}
            </span>
          </li>
        </ul>

        <StageFormSection title="Time & location" icon={CalendarClock}>
          <SelectV2
            label="Interview type"
            value={type}
            onChange={(e) => {
              const nextType = e.target.value;
              typeTouchedRef.current = true;
              setType(nextType);
              if (mode === 'create' && !durationTouchedRef.current && !initialValues.duration) {
                const matched = interviewTypeOptions.find((item) => item.code === nextType);
                if (matched?.defaultDuration) setDuration(String(matched.defaultDuration));
              }
            }}
          >
            {interviewTypeOptions.map((item) => (
              <option key={item.code} value={item.code}>
                {item.name}
              </option>
            ))}
          </SelectV2>

          <div className="rf2-mode-group" role="group" aria-label="Interview format">
            <button type="button" className="rf2-mode-btn" aria-pressed={modeFormat === 'online'} onClick={() => setModeFormat('online')}>
              <Video size={15} aria-hidden="true" /> Online
            </button>
            <button type="button" className="rf2-mode-btn" aria-pressed={modeFormat === 'in_person'} onClick={() => setModeFormat('in_person')}>
              <MapPin size={15} aria-hidden="true" /> In-person
            </button>
            <button type="button" className="rf2-mode-btn" aria-pressed={modeFormat === 'phone'} onClick={() => setModeFormat('phone')}>
              <Phone size={15} aria-hidden="true" /> Phone / WhatsApp
            </button>
          </div>
          <div className="rf2-drawer-form__row">
            <InputV2
              label="Date"
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              error={errs.date}
            />
            <InputV2
              label={`Start (${localTzLabel})`}
              type="time"
              required
              value={time}
              onChange={(e) => setTime(e.target.value)}
              error={errs.time}
              hint={endPreview ? `Ends at ${endPreview} · ${localTz}` : `Device timezone: ${localTz}`}
            />
            <SelectV2
              label="Length"
              value={duration}
              onChange={(e) => {
                durationTouchedRef.current = true;
                setDuration(e.target.value);
              }}
            >
              {durationOptions.map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </SelectV2>
          </div>

          <InputV2
            label={modeFormat === 'phone' ? 'Phone / WhatsApp details (optional)' : modeFormat === 'in_person' ? 'Branch / room location (optional)' : 'Manual location or room note (optional)'}
            type="text"
            maxLength={200}
            placeholder={modeFormat === 'phone' ? 'e.g. Candidate WhatsApp call or extension' : modeFormat === 'in_person' ? 'e.g. Ajman Hospital · Meeting Room 2B' : 'e.g. Backup phone or room name'}
            value={roomName}
            onChange={(e) => setRoomName(e.target.value)}
          />

          <InputV2
            label={modeFormat === 'online' ? 'Room URL (optional)' : 'Meeting URL (optional backup)'}
            type="url"
            placeholder="https:// (leave blank for in-person or TBD)"
            value={room}
            onChange={(e) => setRoom(e.target.value)}
            error={errs.room}
            hint="Optional meeting link. When provided, it must use https:// on an approved meeting host."
          />

          <InputV2
            label="Custom title (optional)"
            type="text"
            maxLength={200}
            placeholder={`${type} interview: ${candidateName}`}
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
          />
        </StageFormSection>

        <StageFormSection title="Interview panel" icon={Users} tone="success">
          <UserPicker
            label="Interviewers"
            required={interviewerIds.length === 0}
            multiple
            adapter={adapter}
            value={people}
            onChange={setPeople}
            error={errs.people}
          />
          <InputV2
            label="Interviewer role / title (optional)"
            type="text"
            maxLength={120}
            placeholder="e.g. Head of IT, Clinical Supervisor"
            value={interviewerTitle}
            onChange={(e) => setInterviewerTitle(e.target.value)}
          />
        </StageFormSection>
        {errs.form ? <p className="rf2-drawer-form__error" role="alert">{errs.form}</p> : null}

        {mode === 'edit' ? (
          <StageFormSection title="Schedule changes" icon={MessageSquare} tone="warning">
            <TextareaV2
              label="Reschedule / update note (optional)"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason for updating interview time or panel..."
            />
          </StageFormSection>
        ) : null}
      </div>
    </DrawerV2>
  );
}
