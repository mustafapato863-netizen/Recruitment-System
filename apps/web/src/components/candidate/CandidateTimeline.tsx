import type { ReactNode } from 'react';
import type { CandidateActivityEntry } from '@recruitflow/contracts';
import {
  Activity, AlarmClock, ArrowRightLeft, CalendarClock, CalendarDays, CheckCheck,
  CircleAlert, CircleCheck, ClipboardCheck, Clock, FileCheck, FileSignature,
  Mail, MessageSquareText, Phone, Users, type LucideIcon,
} from 'lucide-react';
import './candidate-timeline.css';

const icons = new Map<string, LucideIcon>([
  ['Call', Phone], ['Note', MessageSquareText], ['Email', Mail], ['Meeting', Users],
  ['Document Verification', FileCheck], ['Offer Follow-up', FileSignature],
  ['FollowUp', CalendarClock], ['Screening', CheckCheck], ['Interview', CalendarDays],
  ['Stage change', ArrowRightLeft], ['Interview assessment', ClipboardCheck],
]);

const dayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const clockFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function activityDate(value: string) {
  const date = new Date(value);
  return `${dayFormat.format(date)} · ${clockFormat.format(date)}`;
}

export function activityKind(kind: string) {
  return kind === 'FollowUp' ? 'Follow-up' : kind;
}

// The service appends schedule changes to the task description, even when
// there was no original note. Keep the audit trail separate from the summary.
function taskDetails(detail: CandidateActivityEntry['detail']) {
  const lines = detail?.split('\n') ?? [];
  let end = lines.length;
  while (end > 0 && /^\[Rescheduled \S+ -> \S+\]$/.test(lines[end - 1])) end--;
  return { note: lines.slice(0, end).join('\n'), history: lines.slice(end) };
}

interface TimelineProps {
  entries: CandidateActivityEntry[];
  asOf: Date;
  actions: (entry: CandidateActivityEntry) => ReactNode;
}

export function CandidateTimeline({ entries, asOf, actions }: TimelineProps) {
  const today = dayFormat.format(asOf);
  const yesterday = new Date(asOf);
  yesterday.setDate(yesterday.getDate() - 1);

  return (
    <ol className="rf-cand-timeline" aria-label="Activity timeline">
      {entries.map((entry, index) => {
        const at = new Date(entry.at);
        const day = dayFormat.format(at);
        const firstOfDay = !index || day !== dayFormat.format(new Date(entries[index - 1].at));
        const relative = day === today ? 'Today' : day === dayFormat.format(yesterday) ? 'Yesterday' : null;
        const Icon = icons.get(entry.kind) ?? Activity;
        const completed = entry.status === 'Completed';
        const open = entry.status === 'Open';
        const overdue = open && entry.dueAt && new Date(entry.dueAt) < asOf;
        const StatusIcon = overdue ? CircleAlert : completed ? CircleCheck : Clock;
        const status = overdue ? 'Overdue' : entry.status;
        // A paired follow-up stores its actual summary in the description.
        const { note, history } = taskDetails(entry.detail);
        const useNote = note && entry.title === `${entry.kind} activity`;
        return (
          <li key={entry.id} data-status={status}>
            {firstOfDay && (
              <h4 className="rf-cand-timeline__day">
                {relative && <strong>{relative}</strong>}
                {day}
              </h4>
            )}
            <div className="rf-cand-timeline__row">
              <span className="rf-cand-timeline__marker" aria-hidden="true"><Icon size={16} /></span>
              <div className="rf-cand-timeline__body">
                <div className="rf-cand-timeline__meta">
                  <strong>{activityKind(entry.kind)}</strong>
                  {entry.status !== 'Event' && (
                    <span className="rf-cand-timeline__status"><StatusIcon size={13} aria-hidden="true" />{status}</span>
                  )}
                  <time dateTime={entry.at} title={activityDate(entry.at)} aria-label={activityDate(entry.at)}>{clockFormat.format(at)}</time>
                </div>
                <p className="rf-cand-timeline__summary">{useNote ? note : entry.title}</p>
                {note && !useNote && <p className="rf-cand-timeline__note">{note}</p>}
                <p>{completed ? 'Completed by ' : open ? 'Assigned to ' : ''}{entry.actorName}</p>
                {entry.dueAt && (
                  <p className="rf-cand-timeline__due">
                    <AlarmClock size={14} aria-hidden="true" />
                    <time dateTime={entry.dueAt}>{open ? 'Due' : 'Was due'} {activityDate(entry.dueAt)}</time>
                  </p>
                )}
                {history.length > 0 && (
                  <details>
                    <summary>Reschedule history ({history.length})</summary>
                    {history.map((line, i) => <p key={i}>{line}</p>)}
                  </details>
                )}
                {actions(entry)}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
