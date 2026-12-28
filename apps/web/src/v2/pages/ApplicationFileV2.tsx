import type React from 'react';
import { isScorecardSubmitted } from '../../utils/scorecardStatus';
import { deviceTimeZone } from '../utils/deviceTime';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle, ArrowLeft, ArrowRight, Award, Briefcase, CalendarDays, Check, ChevronDown, ChevronUp,
  CircleCheck, ClipboardCheck, Clock, Download, FileSignature, FileText, Lock,
  MapPin, MessageSquare, RotateCw, Send, Sparkles, Star, UserCheck, XCircle,
} from 'lucide-react';
import {
  approvalLabel,
  formatWaitingDuration,
  forwardStage,
  normalizeReadinessRoute,
  readinessFirstBlocker,
  readinessIssue,
  resolveFileActionTarget,
  roleLabel,
  workflowOwner,
  type WorkflowRequirementStatus,
} from '../api/readiness';
import { AtsMatchCard } from '../components/AtsMatchCard';
import { SuggestJobsDrawer } from '../drawers/SuggestJobsDrawer';
import { ApiError } from '../../api/client';
import { ButtonV2 } from '../../components/v2/Button';
import { StatusChip } from '../../components/v2/StatusChip';
import { EmptyStateV2, ForbiddenStateV2, SkeletonV2 } from '../../components/v2/PageStates';
import { InputV2, TextareaV2 } from '../../components/v2/Field';
import { TabsV2, TabPanelV2 } from '../../components/v2/Tabs';
import '../../components/v2/v2-primitives.css';
import './application-file.css';
import { moveStage, fileSteps, isExtraStage, addNote, blockingSection, candidateName, downloadDocument, gateState, isClosedStage, isCvDoc, loadApplicationFile, loadMessageSection, reloadFileSection, resolveNoShow, setFollowUp, updateInterview, type ApplicationFile, type FileMessages, type FileSectionKey, type InterviewItem, type SectionState } from '../api/applicationFile';
import { canRetrySection, isSectionKnown, SECTION_LABEL, sectionProblem } from '../api/sectionState';
import { DocumentHistory, MessagesCard } from './FileHistory';
import { DRAWERS, DRAWER_KEYS, errorText, sentBack, type DrawerKey } from '../drawers/FileDrawers';
import { OfferDecisionDrawer } from '../drawers/OfferDecisionDrawer';
import { canSeePay, money } from '../api/offerDecision';
import { useAuth } from '../../auth/AuthContext';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { useSetBreadcrumbTitle } from '../../context/BreadcrumbContext';
import { authorizedLanding, routeActor, type RoutePolicy } from '../destinations';
import { readPipelineSourceSet } from '../api/jobs';
import { allowedReturnDest, fileReturnTo, withInterviewReturnTo, withReturnTo } from '../returnTarget';
import { CandidateActivityPanel } from '../../components/candidate/CandidateActivityPanel';
import { getInitials } from '../userIdentity';
import { DEFAULT_VIEW_STALE_MS, readViewCache, setViewCacheUser, writeViewCache } from '../api/viewCache';

export { fileReturnTo };

type Load =
  | { kind: 'loading'; id: string }
  | { kind: 'ready'; id: string; file: ApplicationFile }
  | { kind: 'forbidden'; id: string; message: string }
  | { kind: 'missing'; id: string }
  | { kind: 'error'; id: string; message: string };

const STAGE_LABEL: Record<string, string> = { 'Pre-Hire': 'Pre-hire' };
const label = (s: string) => STAGE_LABEL[s] ?? s;
const LOCAL_TZ = deviceTimeZone();
const fmt = (iso: string, withTime = false) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: LOCAL_TZ, day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}) }).format(d);
};

/** Drawers that move or close a file: never open on a closed file (#21 FILE_CLOSED). */
const MOVING_DRAWERS: DrawerKey[] = ['stage', 'screen', 'schedule', 'offer', 'send', 'answer', 'prehire', 'reject', 'waiting'];

const ACTIVE_OFFER = new Set(['Pending Approval', 'Approved', 'Sent', 'Accepted', 'Changes Requested', 'Expired', 'Withdrawn']);

/** An offer already in flight leads the file, even while the stage is still Screening or Interview. */
function offerLeadsFile(file: ApplicationFile): boolean {
  const offer = file.offer;
  return Boolean(offer && (sentBack(offer) || ACTIVE_OFFER.has(offer.status)));
}

function offerPrimary(file: ApplicationFile): { key: DrawerKey; label: string; icon: React.ReactElement } | null {
  const st = file.offer?.status;
  if (!file.offer) return { key: 'offer', label: 'Draft offer', icon: <Send /> };
  if (sentBack(file.offer)) return { key: 'offer', label: 'Revise and resubmit', icon: <Send /> };
  if (st === 'Draft') return { key: 'waiting', label: 'Submit for approval', icon: <Send /> };
  if (st === 'Pending Approval') return { key: 'waiting', label: 'View approval', icon: <Clock /> };
  if (st === 'Approved') return { key: 'send', label: 'Send offer', icon: <Send /> };
  if (st === 'Sent') return { key: 'answer', label: 'Record answer', icon: <Check /> };
  if (st === 'Withdrawn' && !isClosedStage(file.workspace.application.stage)) return { key: 'answer', label: 'Finish withdrawal', icon: <Check /> };
  if (st === 'Accepted') return { key: 'prehire', label: 'Move to Pre-hire', icon: <ArrowRight /> };
  if (st === 'Expired') return { key: 'offer', label: 'New offer version', icon: <Send /> };
  return null;

}

/** Drawer for the offer that exists now. A missing, expired, or sent-back offer opens the draft form. */
export function offerDrawerFor(file: ApplicationFile): DrawerKey {
  const offer = file.offer;
  const status = offer?.status;
  if (!offer || sentBack(offer) || status === 'Expired') return 'offer';
  if (status === 'Draft' || status === 'Pending Approval') return 'waiting';
  if (status === 'Approved') return 'send';
  if (status === 'Sent' || (status === 'Withdrawn' && !isClosedStage(file.workspace.application.stage))) return 'answer';
  if (status === 'Accepted') return 'prehire';
  return 'offer';
}

export type PrimaryAction =
  | { kind?: 'drawer'; key: DrawerKey; label: string; icon: React.ReactElement; disabled?: boolean; disabledReason?: string }
  | { kind: 'route'; key?: undefined; to: string; label: string; icon: React.ReactElement; disabled?: boolean; disabledReason?: string }
  | { kind: 'tab'; key?: undefined; tab: FileTab; label: string; icon: React.ReactElement; disabled?: boolean; disabledReason?: string };

function iconForDrawer(key: DrawerKey): React.ReactElement {
  return key === 'schedule' ? <CalendarDays /> : key === 'scorecard' ? <Star /> : key === 'waiting' ? <Clock /> : key === 'prehire' ? <CircleCheck /> : key === 'answer' || key === 'screen' || key === 'stage' ? <Check /> : <Send />;
}

/** The one primary action per stage (v2 §7/§8) and the drawer/route it opens. Unknown required reads do not invent one. */
export function primaryFor(file: ApplicationFile): PrimaryAction | null {
  if (blockingSection(file)) return null;
  const readiness = file.workspace.readiness ?? file.workspace.application.readiness;
  if (readiness) {
    if (isClosedStage(readiness.currentStage?.behaviorCode ?? file.workspace.application.stage)) {
      return null;
    }
    const action = readiness.nextAction;
    if (action?.label) {
      const target = resolveFileActionTarget(action.resolutionAction ?? action);
      const disabled = Boolean(action.disabled);
      const disabledReason = action.disabledReason ?? undefined;
      if (target?.kind === 'drawer') {
        const key: DrawerKey = target.drawer === 'decision' ? 'waiting' : target.drawer;
        if (DRAWER_KEYS.includes(key)) {
          return { kind: 'drawer', key, label: action.label, icon: iconForDrawer(key), disabled, disabledReason };
        }
      }
      if (target?.kind === 'route') {
        return { kind: 'route', to: target.to, label: action.label, icon: <ArrowRight />, disabled, disabledReason };
      }
      if (target?.kind === 'tab') {
        return { kind: 'tab', tab: target.tab, label: action.label, icon: <FileText />, disabled, disabledReason };
      }
    }
    return null;
  }
  const { stage } = file.workspace.application;
  const g = gateState(file);
  if ((stage === 'Screening' || stage === 'Interview') && offerLeadsFile(file)) return offerPrimary(file);
  if (isExtraStage(stage) || (isExtraStage(file.workspace.nextStage) && (stage !== 'Screening' || g.screenNote))) {
    return { key: 'stage', label: 'Review stage', icon: <Check /> };
  }
  switch (stage) {
    case 'Applied':
    case 'Screening':
      return g.screenNote ? { key: 'schedule', label: 'Schedule interview', icon: <CalendarDays /> } : { key: 'screen', label: 'Log screen', icon: <Check /> };
    case 'Interview': {
      const live = file.interviews.filter((i) => i.status !== 'Cancelled' && i.status !== 'No-show');
      if (live.length === 0) return { key: 'schedule', label: 'Schedule interview', icon: <CalendarDays /> };
      const waitingScore = live.some(
        (i) =>
          i.status === 'Completed' ||
          ((i.status === 'Scheduled' || i.status === 'Rescheduled') &&
            new Date(i.scheduledStart).getTime() <= Date.now()),
      );
      if (!g.scorecard && !waitingScore) return { key: 'schedule', label: 'Schedule interview', icon: <CalendarDays /> };
      return g.scorecard ? { key: 'offer', label: 'Draft offer', icon: <Send /> } : { key: 'scorecard', label: 'Open scorecard', icon: <Star /> };
    }
    case 'Offer':
      return offerPrimary(file);
    case 'Pre-Hire':
      return { key: 'prehire', label: 'Pre-hire checklist', icon: <CircleCheck /> };
    default:
      return null;
  }
}

type GateRow = {
  to: string;
  label: string;
  ok: boolean;
  unknown?: boolean;
  resolution?: WorkflowRequirementStatus['resolutionAction'];
};

function gateRows(file: ApplicationFile): GateRow[] {
  const readiness = file.workspace.readiness ?? file.workspace.application.readiness;
  if (readiness) {
    const nextName = forwardStage(readiness)?.name ?? file.workspace.nextStage ?? label(readiness.currentStage?.name ?? file.workspace.application.stage);
    const items = [...readiness.missingRequirements, ...readiness.completedRequirements];
    if (items.length > 0) {
      return items.map((req) => ({
        to: nextName,
        label: req.label,
        ok: Boolean(req.complete),
        resolution: req.resolutionAction,
      }));
    }
  }
  const g = gateState(file);
  const stage = file.workspace.application.stage;
  if (stage === 'Applied' || stage === 'Screening') {
    return [{
      to: 'Interview',
      label: 'Screen note saved',
      ok: g.screenNote,
      unknown: g.unknown.screening,
    }];
  }
  if (stage === 'Interview') {
    return [{
      to: 'Offer',
      label: 'Scorecard submitted',
      ok: g.scorecard,
      unknown: g.unknown.interviews || g.unknown.scorecards,
    }];
  }
  if (stage === 'Offer') {
    return [{
      to: 'Pre-hire',
      label: 'Offer accepted',
      ok: g.offerAccepted,
      unknown: g.unknown.offer,
    }];
  }
  if (stage === 'Pre-Hire') {
    if (g.unknown.joining) return [{ to: 'Joined', label: 'Required checks', ok: false, unknown: true }];
    if (g.joining.length === 0) return [{ to: 'Joined', label: 'Required checks', ok: false }];
    return g.joining.map((j) => ({
      to: 'Joined',
      label: `${j.label} checked`,
      ok: j.done,
    }));
  }
  return [];
}

type FileTab = 'overview' | 'documents' | 'interviews' | 'history';
type FileMode = 'owner' | 'manager' | 'approver' | 'licence';
/** The file's tabs. Old links keep working: ?tab=activity opens History, ?tab=cv opens CV & documents. */
const hubTab = (raw: string | null): FileTab => {
  if (raw === 'documents' || raw === 'cv') return 'documents';
  if (raw === 'interviews' || raw === 'scorecards') return 'interviews';
  if (raw === 'activity' || raw === 'history') return 'history';
  return 'overview';
};

function fallbackBack(actor: RoutePolicy): { href: string; label: string; crumb: string } {
  const landing = authorizedLanding(actor);
  if (landing === '/hires/approvals/inbox') return { href: landing, label: 'Final approvals', crumb: 'Final approvals' };
  if (landing === '/licenses') return { href: landing, label: 'Licences', crumb: 'Licences' };
  if (landing === '/users') return { href: landing, label: 'Back to Users', crumb: 'Users' };
  if (landing === '/my-interviews') return { href: landing, label: 'Back to My interviews', crumb: 'My interviews' };
  return actor.seat === 'manager'
    ? { href: '/my-work', label: 'Team work', crumb: 'Team work' }
    : { href: '/my-work', label: 'Back to My Work', crumb: 'My Work' };
}

function destination(file: ApplicationFile, mode: FileMode, raw: string | null, actor: RoutePolicy): { href: string; label: string; crumb: string } {
  const app = file.workspace.application;
  const title = app.positionTitle ?? 'Job';
  const pipeline = `/vacancies/${encodeURIComponent(app.vacancyId)}`;
  const dest = allowedReturnDest(raw, actor);
  if (mode === 'approver') {
    if (dest?.kind === 'notifications') return { href: dest.href, label: 'Back to Notifications', crumb: 'Notifications' };
    if (dest?.kind === 'search') return { href: dest.href, label: 'Back to Search', crumb: 'Search' };
    return { href: '/hires/approvals/inbox', label: 'Final approvals', crumb: 'Final approvals' };
  }
  if (mode === 'licence') {
    if (dest?.kind === 'notifications') return { href: dest.href, label: 'Back to Notifications', crumb: 'Notifications' };
    if (dest?.kind === 'search') return { href: dest.href, label: 'Back to Search', crumb: 'Search' };
    return { href: '/licenses', label: 'Licences', crumb: 'Licences' };
  }
  if (dest?.kind === 'offers') return { href: dest.href, label: 'Back to Offers', crumb: 'Offers' };
  if (mode === 'manager') {
    if (dest?.kind === 'team-work' || dest?.kind === 'my-work') return { href: dest.href, label: 'Team work', crumb: 'Team work' };
    if (dest?.kind === 'reports') return { href: dest.href, label: 'Back to Reports', crumb: 'Reports' };
    if (dest?.kind === 'notifications') return { href: dest.href, label: 'Back to Notifications', crumb: 'Notifications' };
    if (dest?.kind === 'search') return { href: dest.href, label: 'Back to Search', crumb: 'Search' };
    return { href: '/team-work', label: 'Team work', crumb: 'Team work' };
  }
  if (dest?.kind === 'candidates') return { href: dest.href, label: 'Back to Candidates', crumb: 'Candidates' };
  if (dest?.kind === 'cv-bank') return { href: dest.href, label: 'Back to CV Bank', crumb: 'CV Bank' };
  if (dest?.kind === 'compare') return { href: dest.href, label: 'Back to Compare', crumb: 'Compare' };
  if (dest?.kind === 'my-work') return { href: dest.href, label: 'Back to My Work', crumb: 'My Work' };
  if (dest?.kind === 'reports') return { href: dest.href, label: 'Back to Reports', crumb: 'Reports' };
  if (dest?.kind === 'my-result') return { href: dest.href, label: 'Back to My result', crumb: 'My result' };
  if (dest?.kind === 'notifications') return { href: dest.href, label: 'Back to Notifications', crumb: 'Notifications' };
  if (dest?.kind === 'search') return { href: dest.href, label: 'Back to Search', crumb: 'Search' };
  if (dest?.kind === 'vacancy') {
    const same = dest.vacancyId === app.vacancyId;
    return { href: dest.href, label: same ? `${title} pipeline` : 'Job pipeline', crumb: same ? title : 'Job' };
  }
  if (allowedReturnDest(pipeline, actor)) {
    return { href: pipeline, label: `${title} pipeline`, crumb: title };
  }
  return fallbackBack(actor);
}

function crumbTrail(back: { href: string; crumb: string }, jobLabel: string, jobHref: string | null, name: string): Array<{ label: string; to?: string }> {
  const here = { label: name };
  if (back.crumb === jobLabel) return [{ label: jobLabel, to: back.href }, here];
  return [{ label: back.crumb, to: back.href }, jobHref ? { label: jobLabel, to: jobHref } : { label: jobLabel }, here];
}

const personLine = (name: string | null | undefined, role: string) => (name ? `${name} · ${role}` : `${role} not named on this file`);

const JOINING_LIMIT = 'Verified checks are recorded on the file. They are not joining. Hiring policy and final approval still have to be reviewed before a hire is recorded.';

function nextCopy(file: ApplicationFile, mode: FileMode = 'owner'): { title: string; detail: string; who: string; status: string } {
  const app = file.workspace.application;
  const blocked = blockingSection(file);
  const skipped = Boolean(blocked && (mode === 'licence' || mode === 'approver') && file.sections?.[blocked]?.status === 'unavailable');
  const primary = skipped && mode === 'licence' && app.stage === 'Pre-Hire' ? { key: 'prehire' as const } : primaryFor(file);
  const g = gateState(file);
  const readiness = file.workspace.readiness ?? app.readiness;
  const owner = readiness?.pendingApproval
    ? workflowOwner(readiness)!
    : readiness?.responsibleRole && readiness.responsibleRole !== 'RECRUITER'
      ? personLine(readiness.responsibleUser?.name, roleLabel(readiness.responsibleRole) ?? 'Owner')
      : personLine(readiness?.responsibleUser?.name ?? app.primaryRecruiterName, 'Recruiter');
  if (isClosedStage(app.stage)) {
    const detail = app.stage === 'Rejected'
      ? `Closed as Rejected${app.rejectionReason ? ` — ${app.rejectionReason}` : ''}.`
      : `${app.stage}: this file is closed and does not move.`;
    return { title: 'This file is closed', detail, who: owner, status: 'Closed' };
  }
  if (blocked && !skipped) {
    const problem = sectionProblem(SECTION_LABEL[blocked], file.sections?.[blocked]);
    return {
      title: 'Next action unavailable',
      detail: problem?.message ?? `${SECTION_LABEL[blocked]} could not be checked.`,
      who: owner,
      status: 'Action unavailable',
    };
  }
  if (readiness && !skipped) {
    const waiting = readiness.pendingApproval
      ? formatWaitingDuration({ waitingDays: readiness.pendingApproval.waitingDays, waitingSince: readiness.pendingApproval.waitingSince })
      : null;
    const approverName = readiness.pendingApproval?.approver?.name;
    const stageLabel = readiness.currentStage?.name ? label(readiness.currentStage.name) : label(app.stage);
    const title = readiness.pendingApproval
      ? approverName
        ? `Waiting on ${approverName}'s approval`
        : readiness.nextAction.label || 'Waiting on approval'
      : readiness.nextAction.label || stageLabel;
    const issue = readinessIssue(readiness);
    const next = forwardStage(readiness);
    const detail = readinessFirstBlocker(readiness)
      ?? issue
      ?? (next ? `Ready to move to ${next.name}.` : null)
      ?? (readiness.nextAction.label
        ? `${readiness.nextAction.label} is the next step for ${stageLabel}.`
        : `Current stage: ${stageLabel}.`);
    return {
      title,
      detail,
      who: approverName ? `${approverName} · ${roleLabel(readiness.responsibleRole) ?? 'Approver'}${waiting ? ` · ${waiting}` : ''}` : owner,
      status: readiness.pendingApproval
        ? 'Waiting on approval'
        : issue
          ? 'Action required'
          : next
            ? `Ready for ${next.name}`
            : stageLabel,
    };
  }
  const live = file.interviews.filter((i) => i.status !== 'Cancelled' && i.status !== 'No-show');
  const unscored = live.find((i) => !(file.scorecards[i.id] ?? []).some(isScorecardSubmitted));
  switch (primary?.key) {
    case 'stage': {
      const current = file.workspace.stages.find(s => s.isCurrent)?.name ?? app.stage;
      const next = file.workspace.stages.find(s => s.isNext)?.name;
      return { title: current, detail: next ? 'Review requirements before moving to ' + next + '.' : 'Review this stage and its requirements.', who: owner, status: current };
    }
    case 'screen':
      return { title: 'Screening note still needed', detail: 'Interview stays locked until a screen note is saved.', who: owner, status: 'Screen note required' };
    case 'schedule':
      return {
        title: 'Schedule the interview',
        detail: g.screenNote ? 'The screen note is saved. An interview is the next step.' : 'A screen note is still required before the interview.',
        who: owner,
        status: 'Interview to schedule',
      };
    case 'scorecard':
      return {
        title: unscored?.interviewerName ? `Waiting on ${unscored.interviewerName}'s scorecard` : 'Scorecard still required',
        detail: 'The offer stage stays locked until a submitted scorecard is on the file.',
        who: unscored?.interviewerName ? `${unscored.interviewerName} · Interviewer` : owner,
        status: 'Scorecard required',
      };
    case 'offer': {
      if (file.offer && sentBack(file.offer)) {
        const comment = file.offer.currentVersion?.approvals?.find((a) => a.status === 'Rejected')?.comment;
        return {
          title: 'Offer sent back',
          detail: comment ? `The manager sent the offer back: ${comment}` : 'The manager sent the offer back. Revise the terms and resubmit.',
          who: owner,
          status: 'Sent back',
        };
      }
      if (file.offer?.status === 'Expired') return { title: 'Offer expired', detail: 'A new offer version is required before the file can move.', who: owner, status: 'Offer expired' };
      return {
        title: file.offer ? 'Offer needs a new draft' : 'Draft the offer',
        detail: g.scorecard ? 'A submitted scorecard is on the file. Drafting the offer is the next step.' : 'The offer is the next step from this stage.',
        who: owner,
        status: 'Offer to draft',
      };
    }
    case 'waiting': {
      if (file.offer?.status === 'Pending Approval') {
        const approver = file.offer.currentVersion?.approvals?.find((a) => a.status === 'Pending')?.approverName
          ?? file.offer.currentVersion?.approvals?.[0]?.approverName;
        return {
          title: approver ? `Waiting on ${approver}'s approval` : 'Waiting on approval',
          detail: 'The offer stays with the approver until they decide.',
          who: approver ? `${approver} · Approver` : owner,
          status: 'Waiting on approval',
        };
      }
      return { title: 'Offer is still a draft', detail: 'Submit it for approval when the terms are ready.', who: owner, status: 'Offer in draft' };
    }
    case 'send':
      return { title: 'Send the approved offer', detail: 'The offer is approved. Sending it is the next step.', who: owner, status: 'Ready to send' };
    case 'answer':
      if (file.offer?.status === 'Withdrawn') {
        return { title: 'Finish closing withdrawn offer', detail: 'The offer is recorded as Withdrawn, but this file is still open. Finish closing the file.', who: owner, status: 'Withdrawal to finish' };
      }
      return { title: 'Waiting for the candidate to accept', detail: 'The offer is sent and this file stays on Offer. Record Accepted to open pre-hire, or Declined to close the file. Opening WhatsApp does not record the answer.', who: owner, status: 'Acceptance not recorded' };
    case 'prehire': {
      if (app.stage === 'Offer') {
        return { title: 'Move to pre-hire', detail: 'The candidate accepted the offer. Moving to pre-hire opens the checklist. It does not record joining, and the file stays on Offer until you confirm the move.', who: owner, status: 'Accepted — pre-hire not started' };
      }
      const pending = g.joining.filter((j) => !j.done);
      if (g.unknown.joining) {
        const problem = sectionProblem(SECTION_LABEL.joiningChecks, file.sections?.joiningChecks);
        return { title: 'Next action unavailable', detail: problem?.message ?? 'Joining checks could not be checked.', who: owner, status: 'Action unavailable' };
      }
      if (g.joining.length === 0) return { title: 'Review the joining checklist', detail: `No required checks are on the file yet. ${JOINING_LIMIT}`, who: owner, status: 'Checklist to review' };
      if (pending.length) return { title: 'Joining checklist still open', detail: `Still to review: ${pending.map((j) => j.label).join(', ')}. ${JOINING_LIMIT}`, who: owner, status: 'Checklist to review' };
      return { title: 'Checklist recorded', detail: `Every check on this file is verified. ${JOINING_LIMIT}`, who: owner, status: 'Checklist recorded' };
    }
    default:
      return { title: 'Review this file', detail: 'No stage action is available on this view.', who: owner, status: label(app.stage) };
  }
}

type ActivityRow = { at: string; title: string; sub?: string; system?: boolean };
type MessageAttempt = { at: string; templateName: string; state: string; reason?: string | null };

/** Automation, a blank or system author, and stale or SLA alert text are not candidate evidence. */
export function isSystemNote(note: { authorId?: string | null; authorName?: string | null; content?: string | null }): boolean {
  const authorName = note.authorName?.trim() ?? '';
  const content = note.content?.trim() ?? '';
  if (!note.authorId && (!authorName || /^system$/i.test(authorName))) return true;
  if (/^(?:system|automation)$/i.test(authorName)) return true;
  if (/^\[(?:automation|system)\]/i.test(content)) return true;
  if (/\b(?:stale applicant alert|stale alert|sla breach|automated alert|stage email queued)\b/i.test(content)) return true;
  return false;
}


/** Drawer a stage-rail click may open. A later stage whose gate is still open uses the current next action and does not move the file. */
export function drawerForStage(file: ApplicationFile, target: string): DrawerKey | null {
  if (blockingSection(file)) return null;
  const steps = fileSteps(file.workspace);
  const order = steps.map(s => s.key);
  const current = file.workspace.application.stage;
  const found = order.indexOf(current);
  // A file whose stage is not in the configured pipeline (a brand-new "Applied" file
  // when the first configured stage is named "Screening", for example) has no
  // position. Treat it as the earliest stage so a later stage can never fall through
  // to its own drawer: only the review-only drawer or the current next action opens.
  const cur = found < 0 ? 0 : found;
  const tgt = order.indexOf(target);
  if (tgt < 0) return null;
  if (isExtraStage(target) || tgt > cur) {
    if (primaryFor(file)?.key === 'stage') return 'stage';
    const blocked = gateRows(file).some((gate) => !gate.ok);
    if (blocked) return primaryFor(file)?.key ?? null;
    return 'stage';
  }
  const targetStep = steps[tgt];
  const semanticTarget = targetStep?.behaviorCode ?? target;
  const gates = gateState(file);
  if (semanticTarget === 'Applied' || semanticTarget === 'Screening') return gates.screenNote ? 'schedule' : 'screen';
  if (semanticTarget === 'Interview') {
    const live = file.interviews.filter((interview) => interview.status !== 'Cancelled' && interview.status !== 'No-show');
    return live.length === 0 ? 'schedule' : 'scorecard';
  }
  if (semanticTarget === 'Offer') return offerDrawerFor(file);
  if (semanticTarget === 'Pre-Hire' || semanticTarget === 'Joined') return 'prehire';
  return null;
}

function collectTimeline(file: ApplicationFile, messages: MessageAttempt[] = []): ActivityRow[] {
  const rows: ActivityRow[] = [];
  for (const h of file.history) {
    if (!h.createdAt) continue;
    rows.push({
      at: h.createdAt,
      title: h.fromStage ? `Moved ${label(h.fromStage)} → ${label(h.toStage)}` : `Applied (${label(h.toStage)})`,
      sub: [h.changedByName && `by ${h.changedByName}`, h.reason].filter(Boolean).join(' · ') || undefined,
    });
  }
  for (const s of file.screening) {
    if (!s.screenedAt) continue;
    const screener = s.screenerName?.trim();
    const detail = [
      s.notes?.trim() || null,
      s.method?.trim() ? `Method: ${s.method.trim()}` : null,
      s.evidenceSource?.trim() ? `Evidence source: ${s.evidenceSource.trim()}` : null,
      s.nextStep?.trim() ? `Next step: ${s.nextStep.trim()}` : null,
    ].filter(Boolean).join(' · ');
    rows.push({
      at: s.screenedAt,
      title: `Screening logged${screener ? ` by ${screener}` : ''} — ${s.outcome}`,
      sub: detail || undefined,
    });
  }
  for (const i of file.interviews) {
    if (!i.createdAt) continue;
    rows.push({
      at: i.createdAt,
      title: `Interview recorded — ${i.title}`,
      sub: [`Appointment ${fmt(i.scheduledStart, true)}`, i.status !== 'Scheduled' ? i.status : null].filter(Boolean).join(' · '),
    });
  }
  for (const cards of Object.values(file.scorecards)) {
    for (const c of cards) {
      if (!isScorecardSubmitted(c) || !c.submittedAt) continue;
      rows.push({ at: c.submittedAt, title: `Scorecard submitted${c.interviewerName ? ` by ${c.interviewerName}` : ''}`, sub: c.notes ?? undefined });
    }
  }
  for (const v of file.offer?.versions ?? []) {
    if (!v.createdAt) continue;
    rows.push({
      at: v.createdAt,
      title: `Offer v${v.versionNumber} — ${v.status === 'Changes Requested' ? 'sent back by the manager (offer back in Draft)' : v.status ?? v.approvalStatus}`,
      sub: v.proposedJoiningDate ? `Start ${fmt(v.proposedJoiningDate)}` : undefined,
    });
  }
  const interviewTitles = file.interviews.map((i) => i.title.trim().toLowerCase()).filter(Boolean);
  for (const note of file.notes) {
    if (!note.createdAt) continue;
    const author = note.authorName?.trim();
    const text = note.content?.trim() ?? '';
    if (isSystemNote(note)) {
      const lowered = text.toLowerCase();
      // Hide duplicate system notes that simply restate an interview already recorded above.
      if (lowered.startsWith('scheduled ') && interviewTitles.some((t) => lowered.includes(t))) {
        continue;
      }
      rows.push({
        at: note.createdAt,
        title: /stale/i.test(text) ? 'System activity — automated stale alert' : 'System activity',
        sub: text || undefined,
        system: true,
      });
      continue;
    }
    rows.push({ at: note.createdAt, title: author ? `Note by ${author}` : 'Note', sub: text || undefined, system: false });
  }
  for (const message of messages) {
    if (!message.at || !message.templateName) continue;
    rows.push({
      at: message.at,
      title: `Message ${message.state}: ${message.templateName}`,
      sub: message.reason || undefined,
      system: false,
    });
  }
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = `${row.at}|${row.title}|${row.sub ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Same events as Chatter, newest first. Ties break by title, then detail. */
function recordedRows(file: ApplicationFile, messages: MessageAttempt[] = []): ActivityRow[] {
  return collectTimeline(file, messages).sort((a, b) => b.at.localeCompare(a.at) || a.title.localeCompare(b.title) || (a.sub ?? '').localeCompare(b.sub ?? ''));
}

/** Same events as the activity timeline, oldest first. Ties break by title, then detail. */
export function chatterRows(file: ApplicationFile, messages: MessageAttempt[] = []): ActivityRow[] {
  return collectTimeline(file, messages).sort((a, b) => a.at.localeCompare(b.at) || a.title.localeCompare(b.title) || (a.sub ?? '').localeCompare(b.sub ?? ''));
}

function evidenceOf(file: ApplicationFile): Array<{ text: string; by: string }> {
  const items: Array<{ at: string; text: string; by: string }> = [];
  for (const s of file.screening) {
    const text = s.notes?.trim();
    if (text) items.push({ at: s.screenedAt, text, by: s.screenerName ? `Screening notes · recorded by ${s.screenerName}` : 'Screening notes' });
  }
  for (const n of file.notes) {
    if (isSystemNote(n)) continue;
    const text = n.content?.trim();
    if (text) items.push({ at: n.createdAt, text, by: n.authorName ? `Note · recorded by ${n.authorName}` : 'Note' });
  }
  const fit = (file.workspace.application as { fitSummary?: string | null }).fitSummary?.trim();
  if (fit) items.push({ at: file.workspace.application.updatedAt, text: fit, by: 'Fit summary on the file' });
  for (const cards of Object.values(file.scorecards)) {
    for (const c of cards) {
      const text = c.notes?.trim();
      if (isScorecardSubmitted(c) && text) items.push({ at: c.submittedAt, text, by: c.interviewerName ? `Scorecard · recorded by ${c.interviewerName}` : 'Scorecard' });
    }
  }
  const newest = new Map<string, { at: string; text: string; by: string }>();
  for (const item of items) {
    const key = `${item.by}|${item.text}`;
    const prev = newest.get(key);
    if (!prev || item.at.localeCompare(prev.at) > 0) newest.set(key, item);
  }
  return [...newest.values()].sort((a, b) => b.at.localeCompare(a.at) || a.by.localeCompare(b.by) || a.text.localeCompare(b.text));
}

const NOTICE_KEYS: FileSectionKey[] = ['history', 'notes', 'screening', 'interviews', 'scorecards', 'offer', 'hiring', 'joiningChecks', 'documents'];

function retryName(key: FileSectionKey): string {
  const label = SECTION_LABEL[key];
  return label === 'The offer' ? 'the offer' : label.toLowerCase();
}

function sectionKnown(file: ApplicationFile, key: FileSectionKey): boolean {
  return isSectionKnown(file.sections?.[key]);
}

function applyRetriedSection(latest: ApplicationFile, incoming: ApplicationFile, key: FileSectionKey): ApplicationFile {
  const merged: ApplicationFile = { ...latest };
  if (key === 'history') merged.history = incoming.history;
  else if (key === 'notes') merged.notes = incoming.notes;
  else if (key === 'screening') merged.screening = incoming.screening;
  else if (key === 'interviews') {
    merged.interviews = incoming.interviews;
    merged.scorecards = incoming.scorecards;
  } else if (key === 'scorecards') merged.scorecards = incoming.scorecards;
  else if (key === 'offer') merged.offer = incoming.offer;
  else if (key === 'hiring') merged.hiring = incoming.hiring;
  else if (key === 'joiningChecks') merged.joiningChecks = incoming.joiningChecks;
  else if (key === 'documents') merged.documents = incoming.documents;
  if (latest.sections && incoming.sections && key !== 'messages') {
    merged.sections = {
      ...latest.sections,
      [key]: incoming.sections[key],
      ...(key === 'interviews' ? { scorecards: incoming.sections.scorecards } : {}),
    } as ApplicationFile['sections'];
  }
  return merged;
}

function markSectionLoading(file: ApplicationFile, key: FileSectionKey): ApplicationFile {
  if (!file.sections || key === 'messages') return file;
  return {
    ...file,
    sections: {
      ...file.sections,
      [key]: { status: 'loading' },
      ...(key === 'interviews' ? { scorecards: { status: 'loading' } } : {}),
    } as NonNullable<ApplicationFile['sections']>,
  };
}

function RejectedActions({ app, stages, onDone }: {
  app: ApplicationFile['workspace']['application'];
  stages: ApplicationFile['workspace']['stages'];
  onDone: () => void;
}) {
  const { user } = useAuth();
  const reopenStages = stages.filter(
    (s) =>
      s.behaviorCode !== 'Rejected'
      && s.behaviorCode !== 'Withdrawn'
      && s.behaviorCode !== 'Joined'
      && !/^(rejected|withdrawn|joined)$/i.test(s.stageKey ?? s.name)
      && !/^(rejected|withdrawn|joined)$/i.test(s.name),
  );
  const screeningStage = reopenStages.find((s) => s.behaviorCode === 'Screening')
    ?? reopenStages.find((s) => (s.stageKey ?? s.name) === 'Screening');
  const defaultTarget = screeningStage ? (screeningStage.stageKey ?? screeningStage.name) : (reopenStages[0]?.stageKey ?? reopenStages[0]?.name ?? 'Screening');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [targetStage, setTargetStage] = useState(defaultTarget);
  const [evidenceVerified, setEvidenceVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const can = (permission: string) => user?.permissions?.includes(permission);
  const id = app.candidateId && can('CANDIDATE_VIEW') ? encodeURIComponent(app.candidateId) : '';
  const blockedCandidateReason = app.candidate?.isAnonymized
    ? 'Anonymized candidates cannot be reopened.'
    : app.candidate?.isBlacklisted
      ? 'Blacklisted candidates cannot be reopened.'
      : app.candidate?.isArchived
        ? 'Archived candidates cannot be reopened.'
        : null;
  const selectedStageObj = reopenStages.find((s) => (s.stageKey ?? s.name) === targetStage) ?? null;
  const selectedBehavior = selectedStageObj?.behaviorCode
    ?? (targetStage === 'Screening' || targetStage === 'Applied' ? targetStage : null);
  const needsEvidenceCheck = selectedBehavior !== 'Screening' && selectedBehavior !== 'Applied';
  async function reopen() {
    if (!reason.trim() || busy || blockedCandidateReason) return;
    if (needsEvidenceCheck && !evidenceVerified) {
      setError('Confirm fresh or revalidated evidence before skipping past Screening.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await moveStage(app, targetStage, reason.trim(), undefined, needsEvidenceCheck ? { reopenEvidenceVerified: true } : undefined);
      onDone();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return (
    <>
      <div className="rf2-file__actions">
        {id && can('VACANCY_VIEW') && can('APPLICATION_CREATE') && <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={'/candidates/' + id + '?assign=1'}>Apply to another job</Link>}
        {id && can('CANDIDATE_EDIT') && <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={'/candidates/upload-cv?candidateId=' + id}>Update CV</Link>}
        {can('APPLICATION_MOVE_STAGE') && (
          <ButtonV2 kind="secondary" aria-expanded={open} disabled={busy || Boolean(blockedCandidateReason)} onClick={() => setOpen(!open)}>
            {open ? 'Cancel reopening' : 'Reopen application'}
          </ButtonV2>
        )}
      </div>
      {blockedCandidateReason ? <p className="rf2-file__muted" role="note">{blockedCandidateReason}</p> : null}
      {open && !blockedCandidateReason && <div className="rf2-drawer-form">
        {reopenStages.length > 1 ? (
          <label className="rf2-field">
            <span className="rf2-field__label">Reopen to stage</span>
            <select className="rf2-input" value={targetStage} disabled={busy} onChange={(e) => setTargetStage(e.target.value)}>
              {reopenStages.map((s) => (
                <option key={s.id} value={s.stageKey ?? s.name}>{s.name}</option>
              ))}
            </select>
          </label>
        ) : null}
        <TextareaV2 label="Reason for reopening" required rows={2} value={reason} disabled={busy}
          onChange={event => setReason(event.target.value)} placeholder="What changed in the CV or qualifications?"
          hint="The previous rejection stays in the application history." error={error || undefined} />
        {needsEvidenceCheck ? (
          <label className="rf2-check">
            <input type="checkbox" checked={evidenceVerified} disabled={busy} onChange={(e) => setEvidenceVerified(e.target.checked)} />
            <span>Fresh or revalidated screening/interview evidence has been verified</span>
          </label>
        ) : null}
        <ButtonV2 disabled={!reason.trim() || (needsEvidenceCheck && !evidenceVerified)} loading={busy} onClick={() => void reopen()}>
          {selectedBehavior === 'Screening' ? `Return to ${selectedStageObj?.name ?? 'Screening'}` : `Reopen to ${selectedStageObj?.name ?? targetStage}`}
        </ButtonV2>
      </div>}
    </>
  );
}

export function ApplicationFileV2({ load = loadApplicationFile, mode = 'owner' }: { load?: typeof loadApplicationFile; mode?: FileMode } = {}) {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const shellSeat = useV2Shell()?.seat;
  // #34: 'approver' = a final-hire approver without APPLICATION_VIEW: read-only like the Manager view (no drawers,
  // notes or follow-up), no offer decision, no pay, CV download allowed.
  const approver = mode === 'approver';
  const licence = mode === 'licence';
  const manager = mode === 'manager' || approver || licence;
  // Pay (salary, band) only for the Manager seat holding OFFER_PAY_VIEW.
  const showPay = mode === 'manager' && canSeePay('manager', user?.permissions);
  const [toast, setToast] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [noteSignal, setNoteSignal] = useState(0);
  const [params, setParams] = useSearchParams();
  const [contactOpen, setContactOpen] = useState(() => params.get('contact') === '1');
  const [glanceOpen, setGlanceOpen] = useState(false);
  const [suggestJobsOpen, setSuggestJobsOpen] = useState(false);
  setViewCacheUser(user?.id ?? null);
  const fileCacheKey = `application-file:${id}:pay=${showPay ? 1 : 0}:mode=${mode}`;
  const [state, setState] = useState<Load>(() => {
    const hit = load === loadApplicationFile ? readViewCache<ApplicationFile>(fileCacheKey, DEFAULT_VIEW_STALE_MS) : null;
    return hit ? { kind: 'ready', id, file: hit.data } : { kind: 'loading', id };
  });
  const [attempt, setAttempt] = useState(0);
  const [messages, setMessages] = useState<SectionState<FileMessages>>({ status: 'loading' });
  const [messageAttempt, setMessageAttempt] = useState(0);
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-file-surface', 'true');
    return () => { root.removeAttribute('data-file-surface'); };
  }, []);
  useEffect(() => {
    if (params.get('tab') === 'documents') setMoreOpen(true);
  }, [id, params]);
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const root = moreMenuRef.current;
      const target = event.target;
      if (target instanceof Node && root?.contains(target)) return;
      setMoreOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [moreOpen]);
  const viewGen = useRef(0);
  const sectionGen = useRef<Partial<Record<FileSectionKey, number>>>({});
  const fileRef = useRef<ApplicationFile | null>(null);
  const currentState: Load = state.id === id ? state : { kind: 'loading', id };
  fileRef.current = currentState.kind === 'ready' ? currentState.file : null;
  const drawer = params.get('drawer') as DrawerKey | null;
  const licenceDrawerSet = useRef(false);
  useEffect(() => {
    if (!licence || licenceDrawerSet.current) return;
    licenceDrawerSet.current = true;
    if (params.get('drawer') === 'prehire') return;
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('drawer', 'prehire');
      return next;
    }, { replace: true });
  }, [licence, params, setParams]);

  useEffect(() => {
    const epoch = ++viewGen.current;
    const requested = id;
    let alive = true;
    const cacheKey = `application-file:${requested}:pay=${showPay ? 1 : 0}:mode=${mode}`;
    const hit = load === loadApplicationFile ? readViewCache<ApplicationFile>(cacheKey, DEFAULT_VIEW_STALE_MS) : null;
    if (hit && attempt === 0) {
      setState({ kind: 'ready', id: requested, file: hit.data });
      if (hit.fresh) return () => { alive = false; };
    }
    load(requested, { keepScreeningPay: showPay })
      .then((file) => {
        if (!alive || epoch !== viewGen.current) return;
        if (file.requestedId && file.requestedId !== requested) return;
        if (load === loadApplicationFile) writeViewCache(cacheKey, file);
        setState({ kind: 'ready', id: requested, file });
      })
      .catch((e: unknown) => {
        if (!alive || epoch !== viewGen.current) return;
        if (hit && attempt === 0) return;
        if (e instanceof ApiError && e.statusCode === 403) setState({ kind: 'forbidden', id: requested, message: e.message });
        else if (e instanceof ApiError && e.statusCode === 404) setState({ kind: 'missing', id: requested });
        else setState({ kind: 'error', id: requested, message: e instanceof Error ? e.message : 'Could not load this file.' });
      });
    return () => { alive = false; };
  }, [id, load, attempt, showPay, mode]);

  useEffect(() => {
    if (manager) return undefined;
    let live = true;
    const requested = id;
    setMessages({ status: 'loading' });
    void loadMessageSection(requested).then((next) => {
      if (live && requested === id) setMessages(next);
    });
    return () => { live = false; };
  }, [id, manager, attempt, messageAttempt]);

  const retrySection = useCallback((key: FileSectionKey) => {
    const current = fileRef.current;
    if (!current?.sections || key === 'messages') return;
    if (current.sections[key]?.status === 'loading') return;
    const requested = id;
    const epoch = viewGen.current;
    const gen = (sectionGen.current[key] ?? 0) + 1;
    sectionGen.current[key] = gen;
    const scoreGen = key === 'interviews' ? (sectionGen.current.scorecards ?? 0) + 1 : undefined;
    if (scoreGen !== undefined) sectionGen.current.scorecards = scoreGen;
    setState((prev) => {
      if (prev.kind !== 'ready' || prev.id !== requested) return prev;
      if ((prev.file.requestedId ?? prev.file.workspace.application.id) !== requested) return prev;
      return { kind: 'ready', id: requested, file: markSectionLoading(prev.file, key) };
    });
    void reloadFileSection(current, key, { keepScreeningPay: showPay, approver }).then((next) => {
      if (epoch !== viewGen.current || sectionGen.current[key] !== gen) return;
      if (scoreGen !== undefined && sectionGen.current.scorecards !== scoreGen) return;
      if ((next.requestedId ?? requested) !== requested) return;
      setState((prev) => {
        if (prev.kind !== 'ready' || prev.id !== requested) return prev;
        const shown = prev.file.requestedId ?? prev.file.workspace.application.id;
        if (shown !== requested) return prev;
        return { kind: 'ready', id: requested, file: applyRetriedSection(prev.file, next, key) };
      });
    });
  }, [approver, id, showPay]);

  const headerName = currentState.kind === 'ready' ? candidateName(currentState.file.workspace.application) : null;
  useSetBreadcrumbTitle(headerName);

  const fileHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousDrawerRef = useRef<DrawerKey | null>(null);
  const openDrawer = useCallback((key: DrawerKey, extra?: Record<string, string>) => {
    setParams((p) => {
      const n = new URLSearchParams(p); n.set('drawer', key); n.delete('step');
      n.delete('interview');
      n.delete('context');
      for (const [k, v] of Object.entries(extra ?? {})) n.set(k, v);
      return n;
    });
  }, [setParams]);
  const closeDrawer = useCallback(() => setParams((p) => { const n = new URLSearchParams(p); n.delete('drawer'); n.delete('step'); n.delete('interview'); n.delete('context'); n.delete('decide'); return n; }), [setParams]);
  const done = useCallback(() => { closeDrawer(); setAttempt((n) => n + 1); }, [closeDrawer]);
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !drawer && !params.get('decide')) setAttempt((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [drawer, params]);
  useEffect(() => {
    const open = drawer != null && DRAWER_KEYS.includes(drawer);
    if (previousDrawerRef.current && !open) {
      const trigger = previousDrawerRef.current === 'reject' ? moreButtonRef.current : null;
      (trigger ?? fileHeadingRef.current)?.focus();
    }
    previousDrawerRef.current = open ? drawer : null;
  }, [drawer]);

  if (currentState.kind === 'loading') return <div className="rf2-file"><SkeletonV2 lines={8} label="Loading the application file…" /></div>;
  if (currentState.kind === 'forbidden') return <div className="rf2-file"><ForbiddenStateV2 title="This file belongs to another owner" body="Ask the owner or your manager if you need it." action={<Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={mode === 'licence' ? '/licenses' : '/my-work'}>{mode === 'licence' ? 'Back to Licences' : 'Back to My Work'}</Link>} /></div>;
  if (currentState.kind === 'missing') return <div className="rf2-file"><EmptyStateV2 title="File not found" body="It may have been moved or closed." /></div>;
  if (currentState.kind === 'error') return <div className="rf2-file" role="alert"><EmptyStateV2 title="Could not load this file" body={currentState.message} action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>} /></div>;

  const { file } = currentState;
  const app = file.workspace.application;
  const name = candidateName(app);
  const blockedKey = blockingSection(file);
  const roleSkipped = Boolean(blockedKey && (licence || approver) && file.sections?.[blockedKey]?.status === 'unavailable');
  const actionBlocked = roleSkipped ? null : blockedKey;
  const blockedProblem = actionBlocked && !isClosedStage(app.stage)
    ? sectionProblem(SECTION_LABEL[actionBlocked], file.sections?.[actionBlocked]) ?? { tone: 'danger' as const, message: `${SECTION_LABEL[actionBlocked]} could not be checked.` }
    : null;
  const primary = primaryFor(file);
  const facts = gateState(file);
  // #21 (B2-4): Joined/Rejected/Withdrawn files are closed (409 FILE_CLOSED): no move, no reject, and no drawer that moves the file.
  const closed = isClosedStage(app.stage);
  const Drawer = drawer && DRAWER_KEYS.includes(drawer) && (licence ? drawer === 'prehire' : !manager && !(closed && MOVING_DRAWERS.includes(drawer))) ? DRAWERS[drawer] : null;
  if (Drawer && drawer !== 'reject') {
    return (
      <div className="rf2-file">
        <Drawer file={file} onClose={closeDrawer} onDone={done} params={params} />
      </div>
    );
  }
  // Manager: the offer decision opens here, over the file (Figma 09). ?decide=<offerId> deep-links from Team work.
  const pendingOffer = file.offer && file.offer.status === 'Pending Approval' ? file.offer : null;
  const decideId = mode === 'manager' ? params.get('decide') : null;
  const latestScreen = [...file.screening].sort((a, b) => b.screenedAt.localeCompare(a.screenedAt))[0] ?? null;
  const tab = hubTab(params.get('tab'));
  const actor = routeActor(shellSeat ?? (mode === 'manager' ? 'manager' : 'employee'), user);
  const back = destination(file, mode, params.get('returnTo'), actor);
  const sourceSet = mode === 'owner' ? readPipelineSourceSet(back.href) : null;
  const validSet = sourceSet && sourceSet.vacancyId === app.vacancyId && sourceSet.applicationIds.includes(app.id) && sourceSet.applicationIds.length > 1 ? sourceSet : null;
  const seqIndex = validSet ? validSet.applicationIds.indexOf(app.id) : -1;
  const prevAppId = validSet && seqIndex > 0 ? validSet.applicationIds[seqIndex - 1] : null;
  const nextAppId = validSet && seqIndex >= 0 && seqIndex < validSet.applicationIds.length - 1 ? validSet.applicationIds[seqIndex + 1] : null;
  const copy = nextCopy(file, mode);
  const gates = gateRows(file);
  const jobLabel = app.positionTitle ?? 'Job';
  const defaultPipeline = `/vacancies/${encodeURIComponent(app.vacancyId)}`;
  const canOpenVacancy = mode === 'owner' && allowedReturnDest(defaultPipeline, actor) != null;
  const crumbs = crumbTrail(back, jobLabel, canOpenVacancy ? defaultPipeline : null, name);
  const steps = fileSteps(file.workspace);
  const stageAt = steps.findIndex(s => s.key === app.stage || s.label === app.stage);
  const statusTone = closed ? 'closed' : /required/i.test(copy.status) ? 'attention' : 'steady';
  const scorecardFuture = (app.stage === 'Applied' || app.stage === 'Screening') && file.interviews.length === 0;
  const offerFuture = !file.offer && !facts.scorecard && (app.stage === 'Applied' || app.stage === 'Screening' || app.stage === 'Interview');
  const prehireFuture = !facts.offerAccepted && app.stage !== 'Pre-Hire';
  const screeningKnown = sectionKnown(file, 'screening');
  const noticeDays = screeningKnown ? file.screening.find((s) => s.noticePeriodDays != null)?.noticePeriodDays : undefined;
  const evidence = evidenceOf(file);
  const evidenceKnown = (['screening', 'notes', 'scorecards'] as const).every((key) => sectionKnown(file, key));
  const activityKnown = (['history', 'screening', 'interviews', 'scorecards', 'offer'] as const).every((key) => sectionKnown(file, key));
  const chatterMessages = !manager && messages.status === 'ready' ? messages.data.attempts : [];
  const chatterKnown = activityKnown && sectionKnown(file, 'notes') && (manager || messages.status === 'ready');
  const documentsKnown = sectionKnown(file, 'documents');
  const showDocuments = tab === 'documents';
  const unavailableLabels = NOTICE_KEYS.filter((key) => file.sections?.[key]?.status === 'unavailable');
  const unavailableNote = unavailableLabels.length >= 2 ? `Not requested for this role: ${unavailableLabels.map((key) => SECTION_LABEL[key]).join(', ')}.` : null;
  const sectionRows = NOTICE_KEYS.flatMap((key) => {
    if (key === actionBlocked) return [];
    if (key === 'scorecards' && !sectionKnown(file, 'interviews')) return [];
    if (key === 'documents' && showDocuments && !manager) return [];
    const section = file.sections?.[key];
    if (!section || section.status === 'ready' || section.status === 'empty') return [];
    if (unavailableNote && section.status === 'unavailable') return [];
    const problem = sectionProblem(SECTION_LABEL[key], section);
    return problem ? [{ key, problem, retry: canRetrySection(section) }] : [];
  });
  const openTab = (key: FileTab) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', key); return n; });
  const readiness = file.workspace.readiness ?? app.readiness;
  const dueAtIso = readiness?.currentStage?.dueAt ?? (app.followUpDate ? `${app.followUpDate}T23:59:59Z` : null);
  const isOverdue = Boolean(readiness?.currentStage?.overdue || (app.followUpDate && !closed && app.followUpDate < new Date().toISOString().slice(0, 10)));
  const pendingApproval = readiness?.pendingApproval ?? null;
  const resolveRequirement = (resolution?: WorkflowRequirementStatus['resolutionAction']) => {
    const target = resolveFileActionTarget(resolution);
    if (!target) return null;
    if (target.kind === 'route') return { kind: 'link' as const, to: target.to, label: resolution?.label ?? 'Resolve' };
    if (target.kind === 'tab') return { kind: 'button' as const, onClick: () => openTab(target.tab), label: resolution?.label ?? 'Open' };
    return { kind: 'button' as const, onClick: () => openDrawer(target.drawer === 'decision' ? 'waiting' : target.drawer), label: resolution?.label ?? 'Resolve' };
  };
  const openDocuments = () => openTab('documents');
  const focusNote = () => { setMoreOpen(true); openTab('history'); setNoteSignal((n) => n + 1); };
  const initials = getInitials(name);
  const nextAppointment = [...file.interviews].filter((i) => i.status === 'Scheduled' || i.status === 'Rescheduled').sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart))[0] ?? null;
  const latestInterview = [...file.interviews].sort((a, b) => b.scheduledStart.localeCompare(a.scheduledStart))[0] ?? null;
  const interviewForMessage = nextAppointment ?? latestInterview;
  const onMoreMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('.rf2-file__menu-item:not(:disabled)'),
    );
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Home') { items[0].focus(); return; }
    if (event.key === 'End') { items[items.length - 1].focus(); return; }
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const next = current === -1
      ? (delta > 0 ? 0 : items.length - 1)
      : (current + delta + items.length) % items.length;
    items[next].focus();
  };

  return (
    <div className="rf2-file">
      <section className="rf2-card rf2-file__head rf2-file__hero rf2-file__hero--ocean" aria-labelledby="file-name">
        <div className="rf2-file__hero-banner">
          <svg className="rf2-screen-hero__wave" viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true">
            <path d="M40 220 C 160 120, 260 210, 390 95 C 470 25, 535 110, 620 20" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
            <path d="M70 230 C 190 135, 290 220, 420 110 C 500 40, 560 125, 640 40" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.16" />
            <path d="M10 210 C 140 95, 250 185, 375 75 C 455 5, 520 90, 600 5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.20" />
          </svg>
          <div className="rf2-file__navline">
            <Link className="rf2-file__back" to={back.href}><ArrowLeft aria-hidden="true" /> {back.label}</Link>
            <nav className="rf2-file__crumbs" aria-label="Breadcrumb">
              <ol>
                {crumbs.map((item, index) => (
                  <li key={`${item.label}-${index}`}>
                    {index > 0 ? <span aria-hidden="true">/</span> : null}
                    {item.to && index < crumbs.length - 1 ? <Link to={item.to}>{item.label}</Link> : <span aria-current={index === crumbs.length - 1 ? 'page' : undefined}>{item.label}</span>}
                  </li>
                ))}
              </ol>
            </nav>
            {validSet ? (
              <nav className="rf2-file__seq" aria-label="Candidate sequence">
                {prevAppId ? (
                  <Link className="rf2-link" to={withReturnTo(`/applications/${encodeURIComponent(prevAppId)}`, back.href)} aria-label="Previous candidate">
                    <ArrowLeft aria-hidden="true" /> Previous
                  </Link>
                ) : (
                  <span className="rf2-file__muted" aria-disabled="true">Previous</span>
                )}
                <span className="rf2-file__muted" aria-live="polite">{seqIndex + 1} of {validSet.applicationIds.length}</span>
                {nextAppId ? (
                  <Link className="rf2-link" to={withReturnTo(`/applications/${encodeURIComponent(nextAppId)}`, back.href)} aria-label="Next candidate">
                    Next <ArrowRight aria-hidden="true" />
                  </Link>
                ) : (
                  <span className="rf2-file__muted" aria-disabled="true">Next</span>
                )}
              </nav>
            ) : null}
          </div>
          <div className="rf2-file__identity-row">
            <span className="rf2-file__avatar" aria-hidden="true">{initials}</span>
            <div className="rf2-file__intro">
              <h2 ref={fileHeadingRef} id="file-name" tabIndex={-1} className="rf2-file__name">{name}</h2>
              <p className="rf2-file__meta rf2-file__sub">{[app.positionTitle, app.vacancyBranchName ?? app.vacancyLocation].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="rf2-file__identity-meta">
              <span className="rf2-file__stage-pill" data-tone={statusTone}>
                {stageAt >= 0 ? steps[stageAt].label : label(app.stage)}
                {stageAt >= 0 && steps.length > 1 ? <span className="rf2-file__stage-step">step {stageAt + 1} of {steps.length}</span> : null}
              </span>
              <span className="rf2-file__code-pill">{app.applicationCode}</span>
              {app.reopenedAt ? <StatusChip tone="info" label={`Reopened${app.reopenEvidenceVerified ? ' · evidence verified' : ''}`} /> : null}
              {!manager && ((app.candidate?.phone && !/^\*+$/.test(app.candidate.phone.trim())) || (messages.status === 'ready' && messages.data.whatsappReady)) ? <a href="#msgs-h" className="rf2-file__wa-pill">WhatsApp candidate</a> : null}
            </div>
          </div>
        </div>
        <div className="rf2-file__stage">
          <ol className="rf2-rail rf2-rail--connected" aria-label="Stages">
            {steps.map(({ key: stage, label: stageName, id: stepId, behaviorCode }, index) => {
              const currentStep = index === stageAt;
              const place = stageAt < 0 ? 'later' : index < stageAt ? 'done' : currentStep ? 'current' : 'later';
              const stepBlocked = currentStep && Boolean(readiness?.missingRequirements?.length || (pendingApproval && !closed));
              const stepTerminalJoined = app.stage === 'Joined' && (behaviorCode === 'Joined' || stage === 'Joined');
              const icon = place === 'done' || stepTerminalJoined
                ? <Check className="rf2-rail__icon" aria-hidden="true" />
                : stepBlocked
                  ? <AlertCircle className="rf2-rail__icon" aria-hidden="true" />
                  : currentStep
                    ? <Clock className="rf2-rail__icon" aria-hidden="true" />
                    : null;
              const dataBlocked = stepBlocked ? 'true' : undefined;
              const dataTerminal = stepTerminalJoined ? 'joined' : undefined;
              if (manager || closed) {
                return (
                  <li key={stage} className="rf2-rail__item" data-place={place}>
                    <span className="rf2-rail__step" data-place={place} data-done={place === 'done' ? 'true' : undefined} data-blocked={dataBlocked} data-terminal={dataTerminal} aria-current={currentStep ? 'step' : undefined}>
                      {icon}
                      <span>{stageName}</span>
                    </span>
                  </li>
                );
              }
              return (
                <li key={stage} className="rf2-rail__item" data-place={place}>
                  <button type="button" className="rf2-rail__step" data-place={place} data-done={place === 'done' ? 'true' : undefined} data-blocked={dataBlocked} data-terminal={dataTerminal} aria-current={currentStep ? 'step' : undefined} disabled={actionBlocked != null} onClick={() => { const key = drawerForStage(file, stage); if (key) openDrawer(key, key === 'stage' ? { step: stepId } : undefined); }}>
                    {icon}
                    <span>{stageName}</span>
                  </button>
                </li>
              );
            })}
            {closed && (app.stage === 'Rejected' || app.stage === 'Withdrawn') ? (
              <li className="rf2-rail__item rf2-rail__item--terminal" data-place="terminal">
                <span className="rf2-rail__step" data-terminal="closed" aria-current="step">
                  <XCircle className="rf2-rail__icon" aria-hidden="true" />
                  <span>{app.stage}</span>
                </span>
              </li>
            ) : null}
          </ol>
          <p className="rf2-file__status" data-tone={statusTone}>{copy.status}</p>
        </div>
        <div className="rf2-file__hero-next">
          <div className="rf2-file__next-copy">
            <p className="rf2-file__next-cap">Next action</p>
            <h3 id="next-h" className="rf2-card__title rf2-file__next-title">{copy.title}</h3>
            {blockedProblem ? (
              <div className="rf2-file__section" role={blockedProblem.tone === 'loading' ? 'status' : 'alert'} data-tone={blockedProblem.tone === 'transient' || blockedProblem.tone === 'loading' ? 'warning' : blockedProblem.tone === 'unavailable' ? 'unavailable' : 'danger'}>
                <p>{blockedProblem.message}</p>
              </div>
            ) : (
              <p className={closed ? 'rf2-file__closed' : 'rf2-file__next-detail'} role={closed ? 'note' : undefined} data-testid={closed && app.stage !== 'Rejected' ? 'file-closed' : undefined}>{copy.detail}</p>
            )}
            {(dueAtIso || pendingApproval) && !closed ? (
              <div className="rf2-file__readiness-meta">
                {dueAtIso ? (
                  <StatusChip tone={isOverdue ? 'danger' : 'neutral'} label={`${isOverdue ? 'Overdue' : 'Due'} · ${fmt(dueAtIso)}`} />
                ) : null}
                {pendingApproval ? (
                  <StatusChip
                    tone="warning"
                    label={approvalLabel(pendingApproval)}
                  />
                ) : null}
              </div>
            ) : null}
            {gates.length ? (
              <ul className="rf2-gates rf2-gates--inline" aria-label={`Gate to ${gates[0].to}`}>
                <li className="rf2-gates__title">To move to {gates[0].to}:</li>
                {gates.map((g) => {
                  const rawFix = !g.ok && !g.unknown && !manager ? resolveRequirement(g.resolution) : null;
                  const fix = rawFix && (!primary || rawFix.label !== primary.label) ? rawFix : null;
                  return (
                    <li key={g.label} className="rf2-gate" data-ok={g.unknown ? 'unknown' : g.ok ? 'true' : 'false'}>
                      {g.ok && !g.unknown ? <CircleCheck aria-hidden="true" /> : <Clock aria-hidden="true" />}
                      <span>{g.label}{g.unknown ? <span className="rf2-gate__hint"> — could not be checked</span> : null}</span>
                      <span className="rf2-visually-hidden">{g.unknown ? '(unknown)' : g.ok ? '(done)' : '(not done)'}</span>
                      {fix ? (
                        fix.kind === 'link'
                          ? <Link className="rf2-link rf2-gate__fix" to={fix.to}>{fix.label}</Link>
                          : <button type="button" className="rf2-link rf2-gate__fix" onClick={fix.onClick}>{fix.label}</button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {readiness?.missingScorecards?.length && !closed ? (
              <ul className="rf2-file__scorecard-links" aria-label="Pending interviewer scorecards">
                {readiness.missingScorecards.map((ms) => {
                  const scRoute = normalizeReadinessRoute(ms.scorecardRoute) ?? `/interviews/${encodeURIComponent(ms.interviewId)}/scorecard`;
                  return (
                    <li key={`${ms.interviewId}-${ms.interviewerId}`}>
                      <span>{ms.roundName}: {ms.interviewerName}</span>
                      <Link className="rf2-link" to={withInterviewReturnTo(scRoute, `/applications/${encodeURIComponent(app.id)}`)}>Open scorecard</Link>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <p className="rf2-file__muted">{copy.who}</p>
            {app.stage === 'Rejected' && !licence && !approver && (
              <RejectedActions key={app.id} app={app} stages={file.workspace.stages} onDone={done} />
            )}
          </div>
        <div className="rf2-smart rf2-file__actions" ref={moreMenuRef} role="group" aria-label="Smart actions" onKeyDown={(event) => {
          if (event.key === 'Escape' && moreOpen) {
            setMoreOpen(false);
            moreButtonRef.current?.focus();
          }
        }}>
            {licence ? (
              <>
                <ButtonV2 size="md" icon={<CircleCheck />} onClick={() => openDrawer('prehire')}>Pre-hire</ButtonV2>
                <ButtonV2 kind="secondary" size="md" icon={<FileText />} aria-pressed={showDocuments} onClick={openDocuments}>Documents</ButtonV2>
              </>
            ) : manager ? (
              <>
                {actionBlocked && !closed && !approver ? <ButtonV2 size="md" disabled>Action unavailable</ButtonV2> : null}
                {actionBlocked && canRetrySection(file.sections?.[actionBlocked]) ? <ButtonV2 kind="secondary" size="md" icon={<RotateCw />} onClick={() => retrySection(actionBlocked)}>Retry {retryName(actionBlocked)}</ButtonV2> : null}
                <ButtonV2 kind="secondary" size="md" icon={<FileText />} aria-pressed={showDocuments} onClick={openDocuments}>Documents</ButtonV2>
                {pendingOffer && !approver ? <ButtonV2 size="md" icon={<CircleCheck />} onClick={() => setParams((p) => { const n = new URLSearchParams(p); n.set('decide', pendingOffer.id); return n; })}>Review offer</ButtonV2> : null}
              </>
            ) : (
              <>
                {actionBlocked && !closed ? <ButtonV2 size="md" disabled>Action unavailable</ButtonV2> : primary && !closed ? (
                  primary.kind === 'route' ? (
                    primary.disabled ? (
                      <ButtonV2 size="md" icon={primary.icon} disabled title={primary.disabledReason}>{primary.label}</ButtonV2>
                    ) : (
                      <Link
                        className="rf2-btn rf2-btn--primary rf2-btn--md"
                        to={/\/interviews\/[^/]+\/scorecard/.test(primary.to) ? withInterviewReturnTo(primary.to, `/applications/${encodeURIComponent(app.id)}`) : primary.to}
                      >
                        {primary.icon}
                        <span>{primary.label}</span>
                      </Link>
                    )
                  ) : primary.kind === 'tab' ? (
                    <ButtonV2 size="md" icon={primary.icon} disabled={primary.disabled} title={primary.disabledReason} onClick={() => openTab(primary.tab)}>{primary.label}</ButtonV2>
                  ) : (
                    <ButtonV2 size="md" icon={primary.icon} disabled={primary.disabled} title={primary.disabledReason} onClick={() => openDrawer(primary.key)}>{primary.label}</ButtonV2>
                  )
                ) : null}
                {actionBlocked && canRetrySection(file.sections?.[actionBlocked]) ? <ButtonV2 kind="secondary" size="md" icon={<RotateCw />} onClick={() => retrySection(actionBlocked)}>Retry {retryName(actionBlocked)}</ButtonV2> : null}
                <div className="rf2-file__menu-anchor">
                  <ButtonV2
                    ref={moreButtonRef}
                    kind="secondary"
                    size="md"
                    className="rf2-file__more-trigger"
                    icon={<ChevronDown className="rf2-file__more-chevron" aria-hidden="true" />}
                    iconPosition="end"
                    aria-expanded={moreOpen}
                    aria-haspopup="true"
                    aria-controls={moreOpen ? 'file-more-actions' : undefined}
                    onClick={() => setMoreOpen((open) => !open)}
                  >
                    More actions
                  </ButtonV2>
                  {moreOpen ? (
                    <div
                      id="file-more-actions"
                      className="rf2-file__menu-panel"
                      role="group"
                      aria-label="More actions"
                      onKeyDown={onMoreMenuKeyDown}
                    >
                      <span className="rf2-file__menu-section" aria-hidden="true">File tools</span>
                      <button type="button" className="rf2-file__menu-item" onClick={focusNote}>
                        <FileText aria-hidden="true" />
                        <span>Note</span>
                      </button>
                      <button type="button" className="rf2-file__menu-item" aria-pressed={showDocuments} onClick={openDocuments}>
                        <FileText aria-hidden="true" />
                        <span>Documents</span>
                        {showDocuments ? <span className="rf2-file__menu-active-dot" aria-hidden="true" /> : null}
                      </button>
                      <button type="button" className="rf2-file__menu-item" onClick={() => { setMoreOpen(false); setSuggestJobsOpen(true); }}>
                        <Briefcase aria-hidden="true" />
                        <span>Suggest roles</span>
                      </button>
                      {!closed ? (
                        <>
                          <div className="rf2-file__menu-divider" role="separator" />
                          <span className="rf2-file__menu-section" aria-hidden="true">Stage actions</span>
                          <Link className="rf2-file__menu-item" to={withReturnTo(`/applications/${encodeURIComponent(app.id)}/screening`, back.href)}>
                            <ClipboardCheck aria-hidden="true" />
                            <span>Screening page</span>
                          </Link>
                          <button
                            type="button"
                            className="rf2-file__menu-item"
                            disabled={facts.unknown.interviews || ((app.stage === 'Applied' || app.stage === 'Screening') && facts.unknown.screening)}
                            onClick={() => openDrawer('schedule')}
                          >
                            <CalendarDays aria-hidden="true" />
                            <span>Schedule</span>
                          </button>
                          {app.stage === 'Pre-Hire' ? (
                            <button
                              type="button"
                              className="rf2-file__menu-item"
                              disabled={facts.unknown.interviews}
                              onClick={() => openDrawer('schedule', { context: 'prehire' })}
                            >
                              <CalendarDays aria-hidden="true" />
                              <span>Assessment interview</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="rf2-file__menu-item"
                            disabled={facts.unknown.interviews || facts.unknown.scorecards || scorecardFuture}
                            data-future={scorecardFuture ? 'true' : undefined}
                            aria-describedby={scorecardFuture ? 'file-later-hint' : undefined}
                            onClick={() => openDrawer('scorecard')}
                          >
                            <Star aria-hidden="true" />
                            <span>Scorecard</span>
                            {scorecardFuture ? <Lock className="rf2-file__menu-lock" aria-hidden="true" /> : null}
                          </button>
                          <button
                            type="button"
                            className="rf2-file__menu-item"
                            disabled={facts.unknown.offer || (app.stage === 'Interview' && facts.unknown.scorecards) || offerFuture}
                            data-future={offerFuture ? 'true' : undefined}
                            aria-describedby={offerFuture ? 'file-later-hint' : undefined}
                            onClick={() => openDrawer(offerDrawerFor(file))}
                          >
                            <Send aria-hidden="true" />
                            <span>Offer</span>
                            {offerFuture ? <Lock className="rf2-file__menu-lock" aria-hidden="true" /> : null}
                          </button>
                          <button
                            type="button"
                            className="rf2-file__menu-item"
                            disabled={facts.unknown.offer || facts.unknown.hiring || facts.unknown.joining || prehireFuture}
                            data-future={prehireFuture ? 'true' : undefined}
                            aria-describedby={prehireFuture ? 'file-later-hint' : undefined}
                            onClick={() => openDrawer('prehire')}
                          >
                            <CircleCheck aria-hidden="true" />
                            <span>Pre-hire</span>
                            {prehireFuture ? <Lock className="rf2-file__menu-lock" aria-hidden="true" /> : null}
                          </button>
                          <p className="rf2-file__menu-hint" id="file-later-hint">Locked actions wait for the current step. They do not move the file.</p>
                          <div className="rf2-file__menu-divider" role="separator" />
                          <button
                            type="button"
                            className="rf2-file__menu-item rf2-file__menu-item--danger"
                            onClick={() => { setMoreOpen(false); openDrawer('reject'); }}
                          >
                            <XCircle aria-hidden="true" />
                            <span>Reject</span>
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      </section>
      {toast ? <p className="rf2-inline-note" role="status">{toast}</p> : null}

      <section className="rf2-card rf2-file__glance-strip" aria-labelledby="glance-h">
        <h3 id="glance-h" className="rf2-visually-hidden">At a glance</h3>
        <div className="rf2-file__glance-row">
        <dl className="rf2-file__glance-list">
          <div><dt>Email</dt><dd>{app.candidate?.email ?? 'Not recorded'}</dd></div>
          <div><dt>Phone</dt><dd>{app.candidate?.phone ?? 'Not recorded'}</dd></div>
          <div><dt>Source</dt><dd>{app.source ?? 'Not recorded'}</dd></div>
          <div><dt>Stage</dt><dd data-tone="action">{stageAt >= 0 ? steps[stageAt].label : label(app.stage)}</dd></div>
          <div><dt>Owner</dt><dd data-tone={app.primaryRecruiterName ? undefined : 'attention'}>{app.primaryRecruiterName ?? 'Not named'}</dd></div>
          <div><dt>Applied</dt><dd>{fmt(app.appliedAt)}</dd></div>
        </dl>
        <button type="button" className="rf2-file__glance-more" aria-expanded={glanceOpen} aria-controls="file-glance-more" onClick={() => setGlanceOpen((open) => !open)}>
          More <ChevronDown aria-hidden="true" />
        </button>
        </div>
        {glanceOpen ? (
          <div id="file-glance-more" className="rf2-file__glance-extra">
            <p className="rf2-file__fact-line"><span>Notice period</span><strong>{!screeningKnown ? (file.sections?.screening?.status === 'unavailable' ? 'not available for this role' : 'could not be checked') : noticeDays != null ? `${noticeDays} days` : 'Not recorded'}</strong></p>
            <p className="rf2-file__fact-line"><span>Record ID</span><strong>File {app.applicationCode}</strong></p>
            <p className="rf2-file__fact-line"><span>Last updated</span><strong>{fmt(app.updatedAt)}</strong></p>
            {!manager && app.candidateId ? (
              <div id="person-contact-follow-up" className="rf2-file__person-contact">
                <button type="button" className="rf2-link rf2-link-btn" aria-expanded={contactOpen} aria-controls="person-contact-panel" onClick={() => setContactOpen((open) => !open)}>Person contact &amp; timed follow-up</button>
                <div id="person-contact-panel">
                  {contactOpen ? <CandidateActivityPanel candidateId={app.candidateId} contextLabel="Person contact & timed follow-up — shared across this person's applications (distinct from application follow-up date)" /> : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {!approver && !licence ? (
        <AtsMatchCard applicationId={app.id} collapsible onSuggestJobs={!manager && app.candidateId ? () => setSuggestJobsOpen(true) : undefined} />
      ) : null}

      {unavailableNote ? <p className="rf2-file__section" role="note" data-tone="unavailable">{unavailableNote}</p> : null}
      {sectionRows.map((row) => (
        <div key={row.key} className="rf2-file__section" role={row.problem.tone === 'loading' ? 'status' : 'alert'} data-tone={row.problem.tone === 'transient' || row.problem.tone === 'loading' ? 'warning' : row.problem.tone === 'unavailable' ? 'unavailable' : 'danger'}>
          <p>{row.problem.message}</p>
          {row.retry ? <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => retrySection(row.key)}>Retry {retryName(row.key)}</ButtonV2> : null}
        </div>
      ))}
      <TabsV2
        ariaLabel="Application file sections"
        activeKey={tab}
        onChange={(key) => openTab(key as FileTab)}
        items={[
          { key: 'overview', label: 'Overview', controls: 'file-panel-overview' },
          { key: 'documents', label: 'CV & documents', count: documentsKnown ? file.documents.length : undefined, controls: 'file-panel-documents' },
          { key: 'interviews', label: 'Interviews & scorecards', count: sectionKnown(file, 'interviews') ? file.interviews.length : undefined, controls: 'file-panel-interviews' },
          { key: 'history', label: 'History', count: activityKnown ? file.history.length + file.notes.length : undefined, controls: 'file-panel-history' },
        ]}
      />

      <TabPanelV2 id="file-panel-overview" labelledBy="rf2-tab-overview" hidden={tab !== 'overview'}>
        <div className="rf2-file__panel">
          <EvidenceCard items={evidence} known={evidenceKnown} />

          <section className="rf2-card" aria-labelledby="terms-h">
            <div className="rf2-file__card-head">
              <span className="rf2-file__card-icon" data-tone="info" aria-hidden="true"><Clock /></span>
              <h3 id="terms-h" className="rf2-card__title">Availability &amp; terms</h3>
            </div>
            <dl className="rf2-terms">
              <dt>Notice period</dt><dd>{!screeningKnown ? (file.sections?.screening?.status === 'unavailable' ? 'Not available for this role' : 'Could not be checked') : noticeDays != null ? `${noticeDays} days` : 'Not recorded'}</dd>
              {showPay ? <><dt>Current salary</dt><dd>{amountOf(latestScreen?.currentSalary, latestScreen?.salaryCurrency)}</dd></> : null}
              {showPay ? <><dt>Expected salary</dt><dd>{amountOf(latestScreen?.expectedSalary, latestScreen?.salaryCurrency)}</dd></> : null}
              <dt>Latest screening</dt><dd>{latestScreen ? `${fmt(latestScreen.screenedAt)}${latestScreen.method ? ` · ${latestScreen.method}` : ''}` : 'Not screened yet'}</dd>
            </dl>
            <p className="rf2-file__muted">From the latest screening on this file. The band range shows in the offer decision.</p>
          </section>

          <section className="rf2-card" aria-labelledby="follow-h">
            <div className="rf2-file__card-head">
              <span className="rf2-file__card-icon" data-tone="info" aria-hidden="true"><CalendarDays /></span>
              <h3 id="follow-h" className="rf2-card__title">Follow-up</h3>
            </div>
            <div className="rf2-file__follow-body">
              {manager
                ? <p className="rf2-file__follow"><CalendarDays aria-hidden="true" /> <strong>Follow-up date</strong> <span>{app.followUpDate ? fmt(`${app.followUpDate}T12:00:00Z`) : 'Not set'}</span></p>
                : <FollowUp id={app.id} value={app.followUpDate ?? null} closed={closed} onSaved={() => setAttempt((n) => n + 1)} />}
            </div>
            <p className="rf2-file__muted">Application follow-up date applies to this job file only. Person contact &amp; timed follow-up applies to the candidate across applications.</p>
          </section>

            {file.offer ? (() => {
              const offerVer = file.offer.currentVersion ?? file.offer.versions?.[0];
              const isSentBack = sentBack(file.offer);
              const guideTone = isSentBack ? 'warning' : file.offer.status === 'Approved' || file.offer.status === 'Accepted' ? 'success' : file.offer.status === 'Pending Approval' ? 'info' : 'neutral';
              return (
                <section className="rf2-card" aria-labelledby="offer-h">
                  <div className="rf2-file__card-head">
                    <span className="rf2-file__card-icon" data-tone={isSentBack ? 'warning' : file.offer.status === 'Accepted' ? 'success' : 'info'} aria-hidden="true"><FileSignature /></span>
                    <h3 id="offer-h" className="rf2-card__title">Offer</h3>
                    <div className="rf2-file__card-badges">
                      <span className="rf2-file__mini-code">{file.offer.offerCode} · v{offerVer?.versionNumber ?? 1}</span>
                      {isSentBack ? <StatusChip tone="danger" label="Sent back" /> : null}
                      {isSentBack ? <StatusChip tone="neutral" label="Draft" /> : file.offer.status === 'Approved' ? <StatusChip tone="info" label="Approved — ready to send" /> : <StatusChip tone={file.offer.status === 'Accepted' ? 'success' : file.offer.status === 'Pending Approval' ? 'warning' : 'neutral'} label={file.offer.status} />}
                    </div>
                  </div>
                  <div className="rf2-file__offer-grid">
                    <div className="rf2-file__fact-tile">
                      <span className="rf2-file__fact-label"><CalendarDays aria-hidden="true" /> Start date</span>
                      <span className="rf2-file__fact-val">{offerVer?.proposedJoiningDate ? fmt(offerVer.proposedJoiningDate) : 'Not set'}</span>
                    </div>
                    <div className="rf2-file__fact-tile">
                      <span className="rf2-file__fact-label"><FileText aria-hidden="true" /> Contract</span>
                      <span className="rf2-file__fact-val">{offerVer?.contractType ?? 'Standard'}</span>
                    </div>
                    <div className="rf2-file__fact-tile">
                      <span className="rf2-file__fact-label"><Clock aria-hidden="true" /> Probation</span>
                      <span className="rf2-file__fact-val">{offerVer?.probationPeriod ?? 'Not specified'}</span>
                    </div>
                    <div className="rf2-file__fact-tile">
                      <span className="rf2-file__fact-label"><MapPin aria-hidden="true" /> Work location</span>
                      <span className="rf2-file__fact-val">{offerVer?.workLocation ?? app.vacancyBranchName ?? app.vacancyLocation ?? 'Hospital site'}</span>
                    </div>
                  </div>
                  <div className="rf2-file__guide-callout" data-tone={guideTone}>
                    {file.offer.status === 'Accepted' ? <CircleCheck aria-hidden="true" /> : isSentBack ? <XCircle aria-hidden="true" /> : file.offer.status === 'Pending Approval' ? <Clock aria-hidden="true" /> : <Send aria-hidden="true" />}
                    <p>{manager ? (pendingOffer ? 'Waiting on your decision. Review offer opens the pay and the band.' : 'Pay and the band show in the offer decision.') : 'Pay is set by the approving manager and not shown here.'}</p>
                  </div>
                </section>
              );
            })() : null}

            {showPay && screeningKnown ? (
              <section className="rf2-card" aria-labelledby="salary-h">
                <h3 id="salary-h" className="rf2-card__title">Salary</h3>
                <dl className="rf2-terms">
                  <dt>Current</dt><dd>{amountOf(latestScreen?.currentSalary, latestScreen?.salaryCurrency)}</dd>
                  <dt>Expected</dt><dd>{amountOf(latestScreen?.expectedSalary, latestScreen?.salaryCurrency)}</dd>
                </dl>
                <p className="rf2-file__muted">From the latest screening. The band range shows in the offer decision.</p>
              </section>
            ) : null}

          <section className="rf2-card" aria-labelledby="docs-summary-h">
            <div className="rf2-file__card-head">
              <span className="rf2-file__card-icon" data-tone="info" aria-hidden="true"><FileText /></span>
              <h3 id="docs-summary-h" className="rf2-card__title">Documents on this file</h3>
              <div className="rf2-file__card-badges">
                <ButtonV2 kind="secondary" size="sm" icon={<FileText />} onClick={() => openTab('documents')}>CV &amp; documents</ButtonV2>
              </div>
            </div>
            {!documentsKnown ? null : file.documents.length === 0 ? <p className="rf2-file__muted">No documents yet.</p> : (
              <ul className="rf2-docs">
                {[...file.documents].sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)).slice(0, 2).map((d) => (
                  <li key={d.id}><FileText aria-hidden="true" /><div><p>{d.name}</p><p className="rf2-timeline__sub">{[d.type, fmt(d.uploadedAt), d.uploadedBy ? `by ${d.uploadedBy.name}` : null].filter(Boolean).join(' · ')}</p></div></li>
                ))}
              </ul>
            )}
          </section>

          {manager ? null : (
            <MessagesCard
              applicationId={app.id}
              followUpDate={app.followUpDate ?? null}
              omitAttempts
              showDeliveryDestination
              read={messages}
              onReload={() => setMessageAttempt((n) => n + 1)}
              whatsappContext={{
                candidateId: app.candidateId,
                phone: app.candidate?.phone ?? '',
                candidateName: name,
                positionTitle: app.positionTitle ?? '',
                organizationName: 'Saudi German Health',
                stageName: app.stage,
                interviewType: interviewForMessage?.interviewType ?? '',
                interviewDate: nextAppointment ? fmt(nextAppointment.scheduledStart) : latestInterview ? fmt(latestInterview.scheduledStart) : '',
                interviewerName: interviewForMessage?.interviewerName ?? '',
                roomLink: interviewForMessage?.locationUrl ?? '',
                recruiterName: app.primaryRecruiterName || user?.displayName || 'Recruiter',
              }}
            />
          )}
        </div>
      </TabPanelV2>

      <TabPanelV2 id="file-panel-documents" labelledBy="rf2-tab-documents" hidden={tab !== 'documents'}>
        <div className="rf2-file__panel">
          <section className="rf2-card" aria-labelledby="docs-h">
            <h3 id="docs-h" className="rf2-card__title">Documents</h3>
            {manager ? (
              !documentsKnown ? null : file.documents.length === 0 ? <p className="rf2-file__muted">No documents yet.</p> : (
                <ul className="rf2-docs">
                  {file.documents.map((d) => (
                    <li key={d.id}><FileText aria-hidden="true" /><div><p>{d.name}</p><p className="rf2-timeline__sub">{[d.type, fmt(d.uploadedAt), d.uploadedBy ? `by ${d.uploadedBy.name}` : null].filter(Boolean).join(' · ')}</p></div>
                      {approver && isCvDoc(d) ? <ButtonV2 kind="secondary" size="sm" icon={<Download />} onClick={() => void downloadDocument(d).catch((e: unknown) => setToast(e instanceof Error ? e.message : 'Could not download the CV.'))}>Download CV</ButtonV2> : null}</li>
                  ))}
                </ul>
              )
            ) : <DocumentHistory applicationId={app.id} candidateId={app.candidateId} canReplaceCv={Boolean(user?.permissions?.includes('CANDIDATE_EDIT'))} fallback={file.documents} fallbackKnown={documentsKnown} section={file.sections?.documents} onRetrySection={() => retrySection('documents')} hideUnavailableAlert={Boolean(unavailableNote && file.sections?.documents?.status === 'unavailable')} onToast={setToast} />}
          </section>
        </div>
      </TabPanelV2>

      <TabPanelV2 id="file-panel-interviews" labelledBy="rf2-tab-interviews" hidden={tab !== 'interviews'}>
        <div className="rf2-file__panel">
          {manager ? <ScorecardFit file={file} /> : null}
          <InterviewList
            file={file}
            interviewsKnown={sectionKnown(file, 'interviews')}
            scorecardsKnown={sectionKnown(file, 'scorecards')}
            writable={!manager}
            onScorecard={manager ? undefined : (iid) => openDrawer('scorecard', { interview: iid })}
            onReschedule={manager ? undefined : (iid) => openDrawer('schedule', iid ? { interview: iid } : undefined)}
            onChanged={() => setAttempt((n) => n + 1)}
          />
        </div>
      </TabPanelV2>

      <TabPanelV2 id="file-panel-history" labelledBy="rf2-tab-history" hidden={tab !== 'history'}>
        <div className="rf2-file__panel">
          <Timeline file={file} messages={chatterMessages} chatterKnown={chatterKnown} />
          {manager ? null : <Notes file={file} signal={noteSignal} onAdded={() => setAttempt((n) => n + 1)} />}
        </div>
      </TabPanelV2>
      {Drawer && drawer === 'reject' ? <Drawer file={file} onClose={closeDrawer} onDone={done} params={params} /> : null}
      {decideId ? (
        <OfferDecisionDrawer offerId={decideId} ownerName={app.primaryRecruiterName ?? null} showPay={showPay} onClose={closeDrawer}
          onDone={(m) => { setToast(m); done(); }} />
      ) : null}
      {suggestJobsOpen && app.candidateId ? (
        <SuggestJobsDrawer
          isOpen={suggestJobsOpen}
          onClose={() => setSuggestJobsOpen(false)}
          candidateId={app.candidateId}
          candidateName={name}
        />
      ) : null}
    </div>
  );
}

/** Follow-up date (B5 PATCH /applications/:id/follow-up; owner only → 403 FOLLOW_UP_NOT_OWNER). */
function FollowUp({ id, value, closed, onSaved }: { id: string; value: string | null; closed: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState(value ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const save = async (v: string | null) => {
    setBusy(true); setErr(undefined);
    try { await setFollowUp(id, v); setEditing(false); onSaved(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  if (!editing) {
    return (
      <p className="rf2-file__follow"><CalendarDays aria-hidden="true" /> <strong>Follow-up date</strong> <span>{value ? fmt(`${value}T12:00:00Z`) : 'Not set'}</span>
        {!closed ? <button type="button" className="rf2-link" onClick={() => { setDate(value ?? ''); setEditing(true); }}>{value ? 'Change' : 'Set'}</button> : null}</p>
    );
  }
  return (
    <div className="rf2-follow">
      <InputV2 label="Follow-up date" type="date" value={date} onChange={(e) => setDate(e.target.value)} error={err} />
      <ButtonV2 kind="secondary" size="sm" loading={busy} disabled={!date} onClick={() => void save(date)}>Save</ButtonV2>
      {value ? <ButtonV2 kind="tertiary" size="sm" disabled={busy} onClick={() => void save(null)}>Clear</ButtonV2> : null}
      <ButtonV2 kind="tertiary" size="sm" disabled={busy} onClick={() => setEditing(false)}>Cancel</ButtonV2>
    </div>
  );
}

const amountOf = (v: number | string | null | undefined, cur?: string | null) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? money(n, cur ?? undefined) : '—';
};

/** Manager file (Figma 09): scorecards and fit at a glance. Submitted cards only. */
function ScorecardFit({ file }: { file: ApplicationFile }) {
  const cards = Object.values(file.scorecards).flat().filter(isScorecardSubmitted);
  const avg = cards.length ? Math.round((cards.reduce((t, c) => t + (Number(c.overallRating) || 0), 0) / cards.length) * 10) / 10 : null;
  const recs = cards.reduce<Record<string, number>>((m, c) => ({ ...m, [c.recommendation]: (m[c.recommendation] ?? 0) + 1 }), {});
  const fit = (file.workspace.application as { fitSummary?: string | null }).fitSummary ?? null;
  const avgPct = avg != null ? Math.min(100, Math.max(0, Math.round((avg / 5) * 100))) : 0;
  return (
    <section className="rf2-card" aria-labelledby="fit-h">
      <div className="rf2-file__card-head">
        <span className="rf2-file__card-icon" data-tone="info" aria-hidden="true"><Award /></span>
        <h3 id="fit-h" className="rf2-card__title">Scorecards and fit</h3>
      </div>
      {!sectionKnown(file, 'scorecards') ? null : cards.length === 0 ? (
        <div className="rf2-file__guide-callout" data-tone="neutral">
          <Clock aria-hidden="true" />
          <p>No submitted scorecards yet. Submitted interviewer evaluations will appear here.</p>
        </div>
      ) : (
        <div className="rf2-file__score-summary">
          <div className="rf2-file__fact-tile">
            <span className="rf2-file__fact-label"><Star aria-hidden="true" /> Scorecards</span>
            <span className="rf2-file__fact-val">{cards.length} submitted · average {avg} / 5</span>
            <div className="rf2-file__score-bar" aria-hidden="true">
              <span style={{ width: `${avgPct}%` }} />
            </div>
          </div>
          <div className="rf2-file__fact-tile">
            <span className="rf2-file__fact-label"><UserCheck aria-hidden="true" /> Recommendation</span>
            <div className="rf2-file__rec-chips">
              {Object.entries(recs).map(([r, n]) => (
                <StatusChip
                  key={r}
                  tone={/strong|hire/i.test(r) && !/no/i.test(r) ? 'success' : /hold/i.test(r) ? 'warning' : 'danger'}
                  label={`${n} ${r}`}
                />
              ))}
            </div>
          </div>
        </div>
      )}
      {fit ? (
        <div className="rf2-file__guide-callout" data-tone="info">
          <Sparkles aria-hidden="true" />
          <p>{fit}</p>
        </div>
      ) : null}
    </section>
  );
}

function EvidenceCard({ items, known }: { items: Array<{ text: string; by: string }>; known: boolean }) {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = items;
  return (
    <section className="rf2-card rf2-file__evidence" aria-labelledby="evidence-h">
      <div className="rf2-file__card-head">
        <span className="rf2-file__card-icon" data-tone="success" aria-hidden="true"><ClipboardCheck /></span>
        <h3 id="evidence-h" className="rf2-card__title">Evidence and fit</h3>
      </div>
      {items.length === 0 ? (known ? (
        <div className="rf2-file__guide-callout" data-tone="neutral">
          <MessageSquare aria-hidden="true" />
          <p>No screening note or fit evidence is recorded on this file yet.</p>
        </div>
      ) : null) : first ? (
        <>
          <div className="rf2-file__ev-tile">
            <p className="rf2-file__ev-text">{first.text}</p>
            <p className="rf2-file__ev-by"><UserCheck aria-hidden="true" /> <span>{first.by}</span></p>
          </div>
          {rest.length > 0 ? (
            <>
              <button type="button" className="rf2-link rf2-file__ev-toggle" aria-expanded={open} aria-controls="evidence-more" onClick={() => setOpen((value) => !value)}>
                {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                <span>{open ? 'Hide evaluation details' : `Show evaluation details (${rest.length})`}</span>
              </button>
              {open ? (
                <div id="evidence-more" className="rf2-file__ev-list">
                  {rest.map((item) => (
                    <div key={`${item.by}-${item.text}`} className="rf2-file__ev-tile">
                      <p className="rf2-file__ev-text">{item.text}</p>
                      <p className="rf2-file__ev-by"><UserCheck aria-hidden="true" /> <span>{item.by}</span></p>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

type TimelineEntry =
  | { kind: 'row'; row: ActivityRow; key: string }
  | { kind: 'group'; title: string; rows: ActivityRow[]; key: string; id: string };

function groupSystemAlerts(rows: ActivityRow[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index]!;
    const system = row.system === true || row.title.startsWith('System activity');
    if (system) {
      let end = index + 1;
      while (end < rows.length && rows[end]!.title === row.title && (rows[end]!.system === true || rows[end]!.title.startsWith('System activity'))) end += 1;
      const slice = rows.slice(index, end);
      if (slice.length >= 2) entries.push({ kind: 'group', title: row.title, rows: slice, key: `group-${index}`, id: `system-alerts-${index}` });
      else entries.push({ kind: 'row', row, key: `${row.at}-${index}` });
      index = end;
    } else {
      entries.push({ kind: 'row', row, key: `${row.at}-${index}` });
      index += 1;
    }
  }
  return entries;
}

/** Interviews & scorecards tab: every appointment on the file with its scorecard state and actions. */
function InterviewList({ file, interviewsKnown, scorecardsKnown, writable, onScorecard, onReschedule, onChanged }: {
  file: ApplicationFile;
  interviewsKnown: boolean;
  scorecardsKnown: boolean;
  writable?: boolean;
  onScorecard?: (interviewId: string) => void;
  onReschedule?: (interviewId: string) => void;
  onChanged: () => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolution, setResolution] = useState<'Reschedule' | 'Proceed' | 'Reject'>('Proceed');
  const [decisionNotes, setDecisionNotes] = useState('');
  const [busyResolution, setBusyResolution] = useState(false);
  const markNoShow = async (interview: InterviewItem) => {
    setErr(null);
    try { await updateInterview(interview.id, { status: 'No-show' }); onChanged(); } catch (e) { setErr(errorText(e)); }
  };
  const submitNoShowResolution = async (interviewId: string) => {
    if (!decisionNotes.trim()) { setErr('Write a decision note to resolve this no-show.'); return; }
    setErr(null);
    setBusyResolution(true);
    try {
      await resolveNoShow(interviewId, { resolution, decisionNotes: decisionNotes.trim() });
      setResolvingId(null);
      setDecisionNotes('');
      onChanged();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusyResolution(false);
    }
  };
  const interviews = [...file.interviews].sort((a, b) => b.scheduledStart.localeCompare(a.scheduledStart));
  const nextAppointment = [...file.interviews].filter((i) => i.status === 'Scheduled' || i.status === 'Rescheduled').sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart))[0] ?? null;
  const submitted = Object.values(file.scorecards).flat().filter(isScorecardSubmitted).length;
  return (
    <section className="rf2-card rf2-file__interviews" aria-labelledby="interviews-h">
      <div className="rf2-file__card-head">
        <span className="rf2-file__card-icon" data-tone="info" aria-hidden="true"><CalendarDays /></span>
        <h3 id="interviews-h" className="rf2-card__title">Interviews &amp; scorecards</h3>
        <div className="rf2-file__card-badges">
          {scorecardsKnown ? <span className="rf2-file__mini-code">{submitted} scorecard{submitted === 1 ? '' : 's'} submitted</span> : null}
        </div>
      </div>
      {err ? <p className="rf2-inline-note" role="alert">{err}</p> : null}
      {nextAppointment ? <p className="rf2-file__muted" data-testid="next-appointment">Next appointment: {nextAppointment.title} · {fmt(nextAppointment.scheduledStart, true)}</p> : null}
      {interviews.length === 0 ? (interviewsKnown ? <p className="rf2-file__muted">No interviews on this file.</p> : null) : (
        <ol className="rf2-timeline" aria-label="Interviews">
          {interviews.map((i) => {
            const cards = file.scorecards[i.id] ?? [];
            const submittedForInterview = cards.filter(isScorecardSubmitted).length;
            const draftForInterview = cards.filter((c) => !isScorecardSubmitted(c)).length;
            const open = i.status === 'Scheduled' || i.status === 'Rescheduled';
            const commitment = !i.createdAt && (open ? 'Scheduled commitment' : 'Appointment on the file');
            const outstanding = scorecardsKnown && i.attendees && i.attendees.length > submittedForInterview && i.status !== 'Cancelled' && i.status !== 'No-show'
              ? `${i.attendees.length - submittedForInterview} outstanding`
              : null;
            return (
              <li key={i.id} className="rf2-timeline__row rf2-file__appointment">
                {i.createdAt ? <time dateTime={i.createdAt}>{fmt(i.createdAt)}</time> : <time>On file</time>}
                <div>
                  <p className="rf2-timeline__title">{`${i.title} — ${fmt(i.scheduledStart, true)}${i.status !== 'Scheduled' ? ` (${i.status})` : ''}`}</p>
                  <p className="rf2-timeline__sub">{[commitment, i.locationUrl ? 'Room link' : i.roomName, i.interviewerName, scorecardsKnown ? `${submittedForInterview} scorecard${submittedForInterview === 1 ? '' : 's'} submitted${draftForInterview > 0 ? ` (${draftForInterview} draft)` : ''}` : 'Scorecard could not be checked', outstanding].filter(Boolean).join(' · ')}</p>
                  {resolvingId === i.id ? (
                    <div className="rf2-drawer-form rf2-file__noshow-resolve">
                      <label className="rf2-field">
                        <span className="rf2-field__label">No-show resolution</span>
                        <select className="rf2-input" value={resolution} disabled={busyResolution} onChange={(e) => setResolution(e.target.value as 'Reschedule' | 'Proceed' | 'Reject')}>
                          <option value="Proceed">Proceed with documented note</option>
                          <option value="Reschedule">Reschedule interview</option>
                          <option value="Reject">Reject application</option>
                        </select>
                      </label>
                      <TextareaV2 label="Decision note" required rows={2} value={decisionNotes} disabled={busyResolution} onChange={(e) => setDecisionNotes(e.target.value)} placeholder="Explain how this no-show was resolved." />
                      <div className="rf2-drawer-form__actions">
                        <ButtonV2 kind="secondary" size="sm" loading={busyResolution} onClick={() => void submitNoShowResolution(i.id)}>Save resolution</ButtonV2>
                        <ButtonV2 kind="tertiary" size="sm" disabled={busyResolution} onClick={() => setResolvingId(null)}>Cancel</ButtonV2>
                      </div>
                    </div>
                  ) : null}
                </div>
                <span className="rf2-timeline__actions">
                  {writable && open ? <button type="button" className="rf2-link" onClick={() => void markNoShow(i)}>Mark no-show</button> : null}
                  {writable && open && onReschedule ? <button type="button" className="rf2-link" onClick={() => onReschedule(i.id)}>Reschedule</button> : null}
                  {writable && i.status === 'No-show' ? <button type="button" className="rf2-link" onClick={() => { setResolvingId(i.id); setDecisionNotes(''); }}>Resolve no-show</button> : null}
                  {writable && i.status === 'No-show' && onReschedule ? <button type="button" className="rf2-link" onClick={() => onReschedule('')}>Schedule new interview</button> : null}
                  {i.status !== 'Cancelled' && i.status !== 'No-show' && onScorecard ? (
                    <>
                      <button type="button" className="rf2-link" onClick={() => onScorecard(i.id)}>Scorecards</button>
                      <Link className="rf2-link" to={withInterviewReturnTo(`/interviews/${encodeURIComponent(i.id)}/scorecard`, `/applications/${encodeURIComponent(file.workspace.application.id)}`)}>SGH form</Link>
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Timeline({ file, messages = [], chatterKnown = true }: { file: ApplicationFile; messages?: MessageAttempt[]; chatterKnown?: boolean }) {
  const [chatterFilter, setChatterFilter] = useState<'all' | 'team'>('all');
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  const recorded = recordedRows(file, messages);
  const shown = chatterFilter === 'team' ? recorded.filter((r) => !r.title.startsWith('System activity')) : recorded;
  const entries = groupSystemAlerts(shown);
  const toggleGroup = (key: string) => {
    setOpenGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  return (
    <section className="rf2-card rf2-file__chatter" aria-labelledby="chatter-h">
      <div className="rf2-file__chatter-head">
        <h3 id="chatter-h" className="rf2-card__title">Chatter</h3>
        <div className="rf2-file__chatter-filter" role="group" aria-label="Chatter filter">
          <button type="button" aria-pressed={chatterFilter === 'all'} onClick={() => setChatterFilter('all')}>All</button>
          <button type="button" aria-pressed={chatterFilter === 'team'} onClick={() => setChatterFilter('team')}>Team only</button>
        </div>
      </div>
      {entries.length === 0 ? (chatterKnown ? <p className="rf2-file__muted">{recorded.length === 0 ? 'Nothing recorded yet.' : 'No team events in this list.'}</p> : null) : (
        <ol className="rf2-timeline" aria-label="Chatter">
          {entries.map((entry) => entry.kind === 'row' ? (
            <li key={entry.key} className="rf2-timeline__row" data-system={entry.row.title.startsWith('System activity') ? 'true' : undefined}>
              <time dateTime={entry.row.at}>{fmt(entry.row.at)}</time>
              <div><p className="rf2-timeline__title">{entry.row.title}</p>{entry.row.sub ? <p className="rf2-timeline__sub">{entry.row.sub}</p> : null}</div>
            </li>
          ) : (
            <li key={entry.key} className="rf2-timeline__row" data-system="true">
              <div>
                <p className="rf2-timeline__title">{entry.title}</p>
                <p className="rf2-timeline__sub">{entry.rows.length} similar alerts, newest first</p>
                <button type="button" className="rf2-link" aria-expanded={openGroups.has(entry.key)} aria-controls={openGroups.has(entry.key) ? entry.id : undefined} onClick={() => toggleGroup(entry.key)}>
                  {openGroups.has(entry.key) ? 'Hide system alerts' : `Show full history (${entry.rows.length} system alerts)`}
                </button>
                {openGroups.has(entry.key) ? (
                  <ol id={entry.id}>
                    {entry.rows.map((row, index) => (
                      <li key={`${row.at}-${index}`}>
                        <time dateTime={row.at}>{fmt(row.at)}</time>
                        <p>{row.sub ?? row.title}</p>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const noteDraftKey = (id: string) => `rf2:file-note-draft:${id}`;

function readNoteDraft(id: string): string {
  try { return sessionStorage.getItem(noteDraftKey(id)) ?? ''; } catch { return ''; }
}

function writeNoteDraft(id: string, value: string) {
  try {
    if (value) sessionStorage.setItem(noteDraftKey(id), value);
    else sessionStorage.removeItem(noteDraftKey(id));
  } catch { /* storage can be blocked; the field still keeps the typed value */ }
}

function Notes({ file, signal, onAdded }: { file: ApplicationFile; signal: number; onAdded: () => void }) {
  const id = file.workspace.application.id;
  const [text, setText] = useState(() => readNoteDraft(id));
  const [open, setOpen] = useState(() => readNoteDraft(id).length > 0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const pendingFocus = useRef(false);
  useEffect(() => {
    const draft = readNoteDraft(id);
    setText(draft);
    setErr(undefined);
    setOpen(draft.length > 0);
  }, [id]);
  useEffect(() => {
    if (signal === 0) return;
    pendingFocus.current = true;
    setOpen(true);
  }, [signal]);
  useEffect(() => {
    if (!open || !pendingFocus.current) return;
    pendingFocus.current = false;
    document.getElementById('file-note')?.focus();
  }, [open, signal]);
  const update = (value: string) => {
    setText(value);
    writeNoteDraft(id, value);
  };
  const save = async () => {
    if (!text.trim()) { setErr('Write the note first.'); return; }
    setBusy(true); setErr(undefined);
    try {
      await addNote(id, text.trim());
      writeNoteDraft(id, '');
      setText('');
      onAdded();
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <section className="rf2-card" aria-labelledby="notes-h">
      <h3 id="notes-h" className="rf2-card__title">Notes</h3>
      {open ? (
        <>
          <TextareaV2 id="file-note" label="Add a note" rows={3} value={text} onChange={(e) => update(e.target.value)} error={err} hint="Write with evidence. Notes can't be deleted." />
          <div className="rf2-notes__actions"><ButtonV2 kind="secondary" onClick={save} loading={busy}>Save note</ButtonV2></div>
        </>
      ) : (
        <p className="rf2-file__muted">Open Note when you are ready to write. A saved note stays on this file and cannot be deleted.</p>
      )}
    </section>
  );
}
