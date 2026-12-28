import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarCheck, CheckCircle2, ClipboardCheck, Clock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { ButtonV2, DiscardChangesDialog, DrawerV2, StatusChip, useDiscardGuard } from '../../components/v2';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { StageFormSection } from './StageFormSection';
import { patchApi, postApi, ApiError } from '../../api/client';
import {
  extractReadinessSummary,
  type AnyReadiness,
} from '../api/readiness';
import {
  joiningBlockerSentences,
  requirementCleared,
  isExpiredRequiredLicence,
  type LicenceFact,
} from '../../components/candidate/JoiningChecklist';
import './stage-form.css';

export interface OnboardingCase {
  id: string;
  candidateName: string;
  positionTitle: string;
  branchName: string;
  plannedJoiningDate: string | null;
  status: string;
  /** Meeting notes 2026-11-25 (item 6): reporting cycle recorded at Joined. */
  reportingCycle?: string | null;
  /** Meeting notes 2026-11-25 (item 6): the NewJoinerTargets task status. */
  newJoinerTargetsStatus?: 'Pending' | 'Done' | null;
  complianceRequirements?: LicenceFact[];
  approvedHeadcount?: number | null;
  joinedHeadcount?: number | null;
  readinessSummary?: AnyReadiness | null;
  readiness?: AnyReadiness | null;
}

export interface OnboardingCasePatch {
  plannedJoiningDate?: string | null;
  complianceRequirements?: LicenceFact[];
}

interface Props {
  hiringCase: OnboardingCase;
  onClose: () => void;
  onUpdated: (patch?: OnboardingCasePatch) => void;
}

const cairoToday = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());

const dateInputValue = (value?: string | null): string => {
  if (!value) return '';
  const slice = value.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(slice)) return slice;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
};

const formatDisplayDate = (value?: string | Date | null): string | null => {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('en-GB', { timeZone: 'UTC' });
};

const getReqId = (req: LicenceFact, index: number): string => {
  const id = (req as { id?: string }).id;
  return typeof id === 'string' && id.trim() ? id : String(index);
};

export function OnboardingChecklistDrawer({ hiringCase, onClose, onUpdated }: Props) {
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const canEdit = permissions.includes('CANDIDATE_EDIT');
  const canRecord = permissions.includes('RECORD_ACTUAL_JOINING');
  const canVerify = (req: LicenceFact) =>
    canEdit || (req.type === 'License' && permissions.includes('LICENSE_CHECK'));
  const initialActualDateRef = useRef(cairoToday());
  const activeCaseIdRef = useRef(hiringCase.id);
  activeCaseIdRef.current = hiringCase.id;
  const postponeReasonRef = useRef<HTMLTextAreaElement>(null);
  const actualDateRef = useRef<HTMLInputElement>(null);

  const incomingPlannedDate = dateInputValue(hiringCase.plannedJoiningDate);
  const [status, setStatus] = useState<'Joined' | 'Postponed' | 'No-show'>('Joined');
  const [actualJoiningDate, setActualJoiningDate] = useState(initialActualDateRef.current);
  // Meeting notes 2026-11-25 (item 4): the expected joining date is editable here;
  // it is pre-filled from the accepted offer's start date.
  const [savedPlannedDate, setSavedPlannedDate] = useState(incomingPlannedDate);
  const [plannedJoiningDate, setPlannedJoiningDate] = useState(incomingPlannedDate);
  const [postponeReason, setPostponeReason] = useState('');
  const [savingDate, setSavingDate] = useState(false);
  const [dateSaved, setDateSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [postponeReasonError, setPostponeReasonError] = useState<string | null>(null);
  const [actualDateError, setActualDateError] = useState<string | null>(null);
  const [requirements, setRequirements] = useState<LicenceFact[]>(hiringCase.complianceRequirements ?? []);
  const [toggling, setToggling] = useState<string | null>(null);

  const prevCaseIdRef = useRef(hiringCase.id);
  const prevIncomingPlannedDateRef = useRef(incomingPlannedDate);
  const prevComplianceRef = useRef(hiringCase.complianceRequirements);

  // Reset form state when switching to a different hiring case.
  useEffect(() => {
    if (prevCaseIdRef.current !== hiringCase.id) {
      prevCaseIdRef.current = hiringCase.id;
      prevIncomingPlannedDateRef.current = incomingPlannedDate;
      prevComplianceRef.current = hiringCase.complianceRequirements;
      initialActualDateRef.current = cairoToday();
      setStatus('Joined');
      setActualJoiningDate(initialActualDateRef.current);
      setSavedPlannedDate(incomingPlannedDate);
      setPlannedJoiningDate(incomingPlannedDate);
      setPostponeReason('');
      setSavingDate(false);
      setDateSaved(false);
      setSubmitting(false);
      setError(null);
      setPostponeReasonError(null);
      setActualDateError(null);
      setRequirements(hiringCase.complianceRequirements ?? []);
      setToggling(null);
      return;
    }

    if (prevIncomingPlannedDateRef.current !== incomingPlannedDate) {
      const prevServerDate = prevIncomingPlannedDateRef.current;
      prevIncomingPlannedDateRef.current = incomingPlannedDate;
      setSavedPlannedDate(incomingPlannedDate);
      setPlannedJoiningDate((current) => (current === prevServerDate ? incomingPlannedDate : current));
    }
  }, [hiringCase.id, hiringCase.complianceRequirements, incomingPlannedDate]);

  // Keep requirements synced only when the parent sends a new compliance array and no toggle is in flight.
  useEffect(() => {
    if (toggling !== null) return;
    if (prevComplianceRef.current === hiringCase.complianceRequirements) return;
    prevComplianceRef.current = hiringCase.complianceRequirements;
    setRequirements(hiringCase.complianceRequirements ?? []);
  }, [hiringCase.complianceRequirements, toggling]);

  const isJoined = hiringCase.status === 'Joined';
  const isClosedNonJoined = hiringCase.status === 'No-show' || hiringCase.status === 'Withdrawn';
  const isTerminal = isJoined || isClosedNonJoined;
  const isBusy = submitting || savingDate || toggling !== null;
  const plannedDateChanged = plannedJoiningDate !== savedPlannedDate;
  const isDirty = !isTerminal && (
    plannedDateChanged
    || postponeReason.trim().length > 0
    || status !== 'Joined'
    || actualJoiningDate !== initialActualDateRef.current
  );

  const { requestClose, dialogProps } = useDiscardGuard(
    isDirty, onClose, 'Unsaved changes will be lost. Saved dates and checklist updates will be kept.',
  );

  // Lightweight readiness describes the current workflow stage and planned date.
  // The joining endpoint checks the actual date and the responsible recruiter.
  const { blockers, notices, approvalRequired } = useMemo(() => {
    const readiness = extractReadinessSummary(hiringCase);
    const missing = readiness && 'missingRequirements' in readiness ? readiness.missingRequirements ?? [] : [];
    const pendingApproval = missing.find((item) =>
      item.blocking !== false && ['FINAL_APPROVAL_REQUIRED', 'APPROVAL_STALE'].includes(item.code),
    );
    const approvalRequired = !isTerminal && (
      !['Awaiting Joining', 'Postponed'].includes(hiringCase.status)
      || readiness?.pendingApproval?.kind === 'FinalHiring' || Boolean(pendingApproval)
    );
    const blockers = isTerminal ? [] : joiningBlockerSentences({
      approvedHeadcount: hiringCase.approvedHeadcount,
      joinedHeadcount: hiringCase.joinedHeadcount,
      requirements,
    }, actualJoiningDate ? new Date(actualJoiningDate) : undefined);
    if (approvalRequired) {
      blockers.push(pendingApproval?.blockingReason || 'Final hiring approval is required.');
    }
    const notices = new Set(isTerminal ? [] : readiness?.blockingReasons ?? []);
    for (const item of missing) {
      if (!isTerminal && item.blocking !== false) notices.add(item.blockingReason || item.label);
    }
    for (const message of blockers) notices.delete(message);
    return { blockers, notices: [...notices], approvalRequired };
  }, [hiringCase, requirements, isTerminal, actualJoiningDate]);

  const blocked = status === 'Joined' ? blockers.length > 0 : status === 'Postponed' && approvalRequired;

  /** Meeting notes 2026-11-25 (item 4): save only the expected date, without recording a joining status. */
  const handleSavePlannedDate = async () => {
    if (!canEdit || isTerminal || isBusy || !plannedDateChanged) return;
    const caseId = hiringCase.id;
    const nextValue = plannedJoiningDate;
    setSavingDate(true);
    setError(null);
    setDateSaved(false);
    try {
      await patchApi(`/hiring/${encodeURIComponent(caseId)}/planned-joining-date`, {
        plannedJoiningDate: nextValue || null,
      });
      if (activeCaseIdRef.current !== caseId) return;
      setSavedPlannedDate(nextValue);
      setDateSaved(true);
      onUpdated({ plannedJoiningDate: nextValue || null });
    } catch (e) {
      if (activeCaseIdRef.current !== caseId) return;
      setError(e instanceof ApiError ? e.message : 'Could not save the expected joining date.');
    } finally {
      if (activeCaseIdRef.current === caseId) {
        setSavingDate(false);
      }
    }
  };

  const handleToggleRequirement = async (req: LicenceFact, index: number) => {
    if (!canVerify(req) || isTerminal || isBusy) return;
    const caseId = hiringCase.id;
    const reqId = getReqId(req, index);
    const isCurrentlyStoredCleared = req.status === 'Verified' || req.status === 'Not Required';
    const nextStatus = isCurrentlyStoredCleared ? 'Pending' : 'Verified';
    setToggling(reqId);
    setError(null);
    try {
      await patchApi(`/hiring/${encodeURIComponent(caseId)}/compliance/${encodeURIComponent(reqId)}`, {
        status: nextStatus,
      });
      if (activeCaseIdRef.current !== caseId) return;
      const nextRequirements = requirements.map((item, idx) => (idx === index ? { ...item, status: nextStatus } : item));
      setRequirements(nextRequirements);
      onUpdated({ complianceRequirements: nextRequirements });
    } catch (e) {
      if (activeCaseIdRef.current !== caseId) return;
      setError(e instanceof ApiError ? e.message : 'Could not update checklist requirement.');
    } finally {
      if (activeCaseIdRef.current === caseId) {
        setToggling(null);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canRecord || isTerminal || isBusy) return;
    if (blocked) {
      setError('Cannot confirm joining while requirements are blocked.');
      return;
    }
    if (status === 'Joined' && !actualJoiningDate) {
      const msg = 'An actual joining date is required to confirm joining.';
      setActualDateError(msg);
      setError(null);
      actualDateRef.current?.focus();
      return;
    }
    if (status === 'Postponed' && !postponeReason.trim()) {
      const msg = 'A reason is required when postponing the joining date.';
      setPostponeReasonError(msg);
      setError(null);
      postponeReasonRef.current?.focus();
      return;
    }
    const caseId = hiringCase.id;
    setSubmitting(true);
    setError(null);
    setPostponeReasonError(null);
    setActualDateError(null);
    try {
      await postApi(`/hiring/${encodeURIComponent(caseId)}/joining`, {
        status,
        ...(status === 'Joined' && actualJoiningDate ? { actualJoiningDate } : {}),
        ...(status === 'Postponed' && postponeReason.trim() ? { reason: postponeReason.trim() } : {}),
        // Meeting notes 2026-11-25 (item 4): send the expected date when it has unsaved changes
        // (it is not re-sent if already persisted via "Save expected date").
        ...(canEdit && plannedDateChanged ? { plannedJoiningDate: plannedJoiningDate || null } : {}),
      });
      if (activeCaseIdRef.current !== caseId) return;
      onUpdated(plannedDateChanged ? { plannedJoiningDate: plannedJoiningDate || null } : undefined);
      onClose();
    } catch (err) {
      if (activeCaseIdRef.current !== caseId) return;
      setError(err instanceof ApiError ? err.message : 'Failed to record joining status.');
    } finally {
      if (activeCaseIdRef.current === caseId) {
        setSubmitting(false);
      }
    }
  };

  const clearedCount = requirements.filter((r) => requirementCleared(r)).length;
  const totalCount = requirements.length;

  return (
    <DrawerV2
      open
      presentation="page"
      closeLabel="Back to joining"
      confirmClose={() => !isBusy}
      title={`Onboarding & Joining: ${hiringCase.candidateName}`}
      subtitle={`${hiringCase.positionTitle} · ${hiringCase.branchName}`}
      onClose={requestClose}
    >
      <form onSubmit={handleSubmit} className="rf2-stage-form rf2-onboarding" noValidate>
        <ol className="rf2-decide__steps" aria-label="Onboarding steps">
          <li data-state={clearedCount === totalCount && totalCount > 0 ? 'done' : 'current'}>
            <ClipboardCheck aria-hidden="true" /> 1. Checklist ({clearedCount}/{totalCount})
          </li>
          <li data-state={blockers.length === 0 ? 'done' : 'later'}>
            <ShieldCheck aria-hidden="true" /> 2. Readiness gate
          </li>
          <li data-state={isJoined ? 'done' : 'current'}>
            <CalendarCheck aria-hidden="true" /> 3. Day-One status
          </li>
        </ol>

        {error ? (
          <div className="rf2-stage-form__error" role="alert">
            <AlertTriangle aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        {blockers.length > 0 ? (
          <div className="rf2-stage-form__blockers" role="alert">
            <h4 className="rf2-stage-form__blocker-title">
              <AlertTriangle aria-hidden="true" /> Joining Blockers
            </h4>
            <ul>
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {notices.length > 0 ? (
          <div className="rf2-stage-form__blockers">
            <h4 className="rf2-stage-form__blocker-title">Workflow reminders</h4>
            <ul>{notices.map((note) => <li key={note}>{note}</li>)}</ul>
          </div>
        ) : null}

        <StageFormSection headingLevel={3} title={`Pre-boarding & Licensure Checklist (${clearedCount}/${totalCount})`} icon={ClipboardCheck} tone={clearedCount === totalCount && totalCount > 0 ? 'success' : 'info'}>
          <p className="rf2-stage-form__hint">
            Review compliance and professional practice credentials before confirming day-one show.
          </p>
          {requirements.length === 0 ? (
            <p className="rf2-stage-form__empty">No compliance requirements recorded for this position.</p>
          ) : (
            <ul className="rf2-stage-form__checklist">
              {requirements.map((req, idx) => {
                const reqId = getReqId(req, idx);
                const cleared = requirementCleared(req);
                const expired = isExpiredRequiredLicence(req);
                const isStoredCleared = req.status === 'Verified' || req.status === 'Not Required';
                const formattedExpiry = formatDisplayDate(req.expiryDate);
                const isThisToggling = toggling === reqId;
                return (
                  <li key={reqId} className="rf2-stage-form__check-row">
                    <div className="rf2-stage-form__check-label">
                      <span className="rf2-stage-form__check-name">
                        {cleared ? <CheckCircle2 size={15} aria-hidden="true" /> : <Clock size={15} aria-hidden="true" />}
                        <span>{req.name || req.label || req.type || 'Requirement'}</span>
                      </span>
                      {formattedExpiry ? (
                        <span className="rf2-stage-form__check-expiry">
                          Expires: {formattedExpiry}
                        </span>
                      ) : null}
                    </div>
                    <div className="rf2-stage-form__check-actions">
                      <StatusChip
                        tone={cleared ? 'success' : expired ? 'danger' : 'warning'}
                        label={expired ? 'Expired' : req.status ?? 'Pending'}
                      />
                      {canVerify(req) ? (
                        <ButtonV2
                          kind="tertiary"
                          size="sm"
                          loading={isThisToggling}
                          loadingLabel="Updating requirement…"
                          disabled={isTerminal || isBusy}
                          onClick={() => handleToggleRequirement(req, idx)}
                        >
                          {isStoredCleared ? 'Mark Pending' : 'Verify'}
                        </ButtonV2>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </StageFormSection>

        <StageFormSection headingLevel={3} title={canRecord && !isTerminal ? 'Record Day-One Show Status' : 'Joining details'} icon={CalendarCheck} tone="neutral">
          {/* Meeting notes 2026-11-25 (item 6): reporting cycle + targets status for the joiner. */}
          {hiringCase.reportingCycle ? (
            <p className="rf2-stage-form__hint">
              Reporting cycle: {hiringCase.reportingCycle === 'weekly' ? 'Weekly' : 'Monthly'}
              {' · '}Initial targets: {hiringCase.newJoinerTargetsStatus === 'Done' ? 'Set' : hiringCase.newJoinerTargetsStatus === 'Pending' ? 'Pending — the hiring manager has a task to set them' : 'Not started'}
            </p>
          ) : null}
          {isJoined ? (
            <p className="rf2-stage-form__hint">
              This candidate is recorded as Joined (terminal). Joining and compliance records are locked.
            </p>
          ) : isClosedNonJoined ? (
            <p className="rf2-stage-form__hint">
              This hiring case is recorded as {hiringCase.status} (terminal). Joining status changes are locked.
            </p>
          ) : (
            <>
              {hiringCase.status === 'Postponed' ? (
                <p className="rf2-stage-form__hint">
                  This joining has been postponed.
                </p>
              ) : null}
              {canEdit ? (
                <div className="rf2-stage-form__row rf2-stage-form__row--date-save">
                  <InputV2
                    label="Expected Joining Date"
                    type="date"
                    value={plannedJoiningDate}
                    disabled={isBusy}
                    onChange={(e) => {
                      setPlannedJoiningDate(e.target.value);
                      setDateSaved(false);
                      setError(null);
                    }}
                  />
                  <ButtonV2
                    kind="secondary"
                    size="sm"
                    loading={savingDate}
                    loadingLabel="Saving expected joining date…"
                    disabled={!plannedDateChanged || isBusy}
                    onClick={handleSavePlannedDate}
                  >
                    {savingDate ? 'Saving…' : dateSaved && !plannedDateChanged ? 'Saved' : 'Save expected date'}
                  </ButtonV2>
                </div>
              ) : (
                <p className="rf2-stage-form__hint">Expected joining date: {formatDisplayDate(hiringCase.plannedJoiningDate) ?? 'Not set'}</p>
              )}
              {canRecord ? (
                <>
                  <div className="rf2-stage-form__row">
                    <SelectV2
                      label="Joining Outcome"
                      value={status}
                      disabled={isBusy}
                      onChange={(e) => {
                        setStatus(e.target.value as 'Joined' | 'Postponed' | 'No-show');
                        setError(null);
                        setPostponeReasonError(null);
                        setActualDateError(null);
                      }}
                    >
                      <option value="Joined">Joined (Showed on Day One)</option>
                      <option value="Postponed">Postponed (Start date delayed)</option>
                      <option value="No-show">No-show (Failed to report)</option>
                    </SelectV2>

                    {status === 'Joined' ? (
                      <InputV2
                        ref={actualDateRef}
                        label="Actual Joining Date (Africa/Cairo)"
                        type="date"
                        value={actualJoiningDate}
                        disabled={isBusy}
                        error={actualDateError ?? undefined}
                        onChange={(e) => {
                          setActualJoiningDate(e.target.value);
                          if (actualDateError) setActualDateError(null);
                          if (error) setError(null);
                        }}
                        required
                      />
                    ) : null}
                  </div>
                  {status === 'Postponed' ? (
                    <TextareaV2
                      ref={postponeReasonRef}
                      label="Reason for postponement"
                      required
                      rows={2}
                      disabled={isBusy}
                      value={postponeReason}
                      error={postponeReasonError ?? undefined}
                      hint={canEdit ? 'Required. You can also adjust the expected joining date before saving.' : 'Required.'}
                      onChange={(e) => {
                        setPostponeReason(e.target.value);
                        if (postponeReasonError) setPostponeReasonError(null);
                        if (error) setError(null);
                      }}
                      placeholder="Write why the expected start date moved."
                    />
                  ) : null}
                  {status === 'No-show' ? (
                    <p className="rf2-stage-form__hint">
                      Recording a no-show closes this hiring case and marks the application as Rejected.
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="rf2-stage-form__hint">The responsible recruiter records the Day-One outcome.</p>
              )}
            </>
          )}
        </StageFormSection>

        <div className="rf2-stage-form__footer">
          <ButtonV2 kind="secondary" onClick={requestClose} disabled={isBusy}>
            {isTerminal || (!canEdit && !canRecord) ? 'Close' : 'Cancel'}
          </ButtonV2>
          {canRecord && !isTerminal ? (
            <ButtonV2
              type="submit"
              kind="primary"
              loading={submitting}
              loadingLabel="Recording joining status…"
              disabled={isBusy || blocked}
            >
              {submitting ? 'Recording…' : 'Record Joining Status'}
            </ButtonV2>
          ) : null}
        </div>
      </form>
      <DiscardChangesDialog {...dialogProps} title="Discard unsaved joining changes?" />
    </DrawerV2>
  );
}
