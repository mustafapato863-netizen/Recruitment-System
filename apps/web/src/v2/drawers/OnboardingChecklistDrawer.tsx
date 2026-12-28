import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarCheck, CheckCircle2, ClipboardCheck, Clock, ShieldCheck } from 'lucide-react';
import { ButtonV2, DrawerV2, StatusChip } from '../../components/v2';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { StageFormSection } from './StageFormSection';
import { patchApi, postApi, ApiError } from '../../api/client';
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
}

interface Props {
  hiringCase: OnboardingCase;
  onClose: () => void;
  onUpdated: () => void;
}

export function OnboardingChecklistDrawer({ hiringCase, onClose, onUpdated }: Props) {
  const [status, setStatus] = useState<'Joined' | 'Postponed' | 'No-show'>('Joined');
  const [actualJoiningDate, setActualJoiningDate] = useState(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
  );
  // Meeting notes 2026-11-25 (item 4): the expected joining date is editable here;
  // it is pre-filled from the accepted offer's start date.
  const [plannedJoiningDate, setPlannedJoiningDate] = useState(hiringCase.plannedJoiningDate?.slice(0, 10) ?? '');
  const [postponeReason, setPostponeReason] = useState('');
  const [savingDate, setSavingDate] = useState(false);
  const [dateSaved, setDateSaved] = useState(false);
  const isJoined = hiringCase.status === 'Joined';
  const plannedDateChanged = plannedJoiningDate !== (hiringCase.plannedJoiningDate?.slice(0, 10) ?? '');

  /** Meeting notes 2026-11-25 (item 4): save only the expected date, without recording a joining status. */
  const handleSavePlannedDate = async () => {
    if (isJoined) return;
    setSavingDate(true);
    setError(null);
    setDateSaved(false);
    try {
      await patchApi(`/hiring/${encodeURIComponent(hiringCase.id)}/planned-joining-date`, {
        plannedJoiningDate: plannedJoiningDate || null,
      });
      setDateSaved(true);
      onUpdated();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the expected joining date.');
    } finally {
      setSavingDate(false);
    }
  };
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requirements, setRequirements] = useState<LicenceFact[]>(hiringCase.complianceRequirements ?? []);
  useEffect(() => {
    setRequirements(hiringCase.complianceRequirements ?? []);
  }, [hiringCase.id, hiringCase.complianceRequirements]);
  const [toggling, setToggling] = useState<string | null>(null);

  const blockers = joiningBlockerSentences({
    approvedHeadcount: hiringCase.approvedHeadcount,
    joinedHeadcount: hiringCase.joinedHeadcount,
    requirements,
  });

  const handleToggleRequirement = async (req: LicenceFact, index: number) => {
    const reqId = (req as { id?: string }).id ?? String(index);
    const nextStatus = req.status === 'Verified' ? 'Pending' : 'Verified';
    setToggling(reqId);
    setError(null);
    try {
      await patchApi(`/hiring/${encodeURIComponent(hiringCase.id)}/compliance/${encodeURIComponent(reqId)}`, {
        status: nextStatus,
      });
      setRequirements((prev) =>
        prev.map((item, idx) => (idx === index ? { ...item, status: nextStatus } : item)),
      );
      onUpdated();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not update checklist requirement.');
    } finally {
      setToggling(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isJoined) return;
    if (status === 'Joined' && blockers.length > 0) {
      setError('Cannot confirm joining while requirements are blocked.');
      return;
    }
    if (status === 'Postponed' && !postponeReason.trim()) {
      setError('A reason is required when postponing the joining date.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await postApi(`/hiring/${encodeURIComponent(hiringCase.id)}/joining`, {
        status,
        ...(status === 'Joined' && actualJoiningDate ? { actualJoiningDate } : {}),
        ...(postponeReason.trim() ? { reason: postponeReason.trim() } : {}),
        // Meeting notes 2026-11-25 (item 4): send the expected date when it changed
        // (it is also saved standalone via "Save expected date" above).
        ...(plannedDateChanged ? { plannedJoiningDate: plannedJoiningDate || null } : {}),
      });
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to record joining status.');
    } finally {
      setSubmitting(false);
    }
  };

  const clearedCount = requirements.filter((r) => requirementCleared(r)).length;
  const totalCount = requirements.length;

  return (
    <DrawerV2
      open
      presentation="page"
      closeLabel="Back to joining"
      confirmClose={() => !submitting}
      title={`Onboarding & Joining: ${hiringCase.candidateName}`}
      subtitle={`${hiringCase.positionTitle} · ${hiringCase.branchName}`}
      onClose={onClose}
      >
      <form onSubmit={handleSubmit} className="rf2-stage-form" noValidate>
        <ol className="rf2-decide__steps" aria-label="Onboarding steps">
          <li data-state={clearedCount === totalCount && totalCount > 0 ? 'done' : 'current'}>
            <ClipboardCheck aria-hidden="true" /> 1. Checklist ({clearedCount}/{totalCount})
          </li>
          <li data-state={blockers.length === 0 ? 'done' : 'later'}>
            <ShieldCheck aria-hidden="true" /> 2. Readiness gate
          </li>
          <li data-state={hiringCase.status === 'Joined' ? 'done' : 'current'}>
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
              {blockers.map((b, idx) => (
                <li key={idx}>{b}</li>
              ))}
            </ul>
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
                const cleared = requirementCleared(req);
                const expired = isExpiredRequiredLicence(req);
                return (
                  <li key={idx} className="rf2-stage-form__check-row">
                    <div className="rf2-stage-form__check-label">
                      <span className="rf2-stage-form__check-name">
                        {cleared ? <CheckCircle2 size={15} aria-hidden="true" /> : <Clock size={15} aria-hidden="true" />}
                        {' '}
                        {req.name || req.label || req.type || 'Requirement'}
                      </span>
                      {req.expiryDate ? (
                        <span className="rf2-stage-form__check-expiry">
                          Expires: {new Date(req.expiryDate).toLocaleDateString('en-GB')}
                        </span>
                      ) : null}
                    </div>
                    <div className="rf2-stage-form__check-actions">
                      <StatusChip
                        tone={cleared ? 'success' : expired ? 'danger' : 'warning'}
                        label={expired ? 'Expired' : req.status ?? 'Pending'}
                      />
                      <ButtonV2
                        kind="tertiary"
                        size="sm"
                        disabled={isJoined || toggling !== null}
                        onClick={() => handleToggleRequirement(req, idx)}
                      >
                        {cleared ? 'Mark Pending' : 'Verify'}
                      </ButtonV2>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </StageFormSection>

        <StageFormSection headingLevel={3} title="Record Day-One Show Status" icon={CalendarCheck} tone="neutral">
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
          ) : (
            <>
              <div className="rf2-stage-form__row">
                <InputV2
                  label="Expected Joining Date"
                  type="date"
                  value={plannedJoiningDate}
                  onChange={(e) => { setPlannedJoiningDate(e.target.value); setDateSaved(false); }}
                />
                <ButtonV2
                  kind="secondary"
                  size="sm"
                  disabled={!plannedDateChanged || savingDate}
                  onClick={handleSavePlannedDate}
                >
                  {savingDate ? 'Saving…' : dateSaved ? 'Saved' : 'Save expected date'}
                </ButtonV2>
              </div>
              <div className="rf2-stage-form__row">
                <SelectV2
                  label="Joining Outcome"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as 'Joined' | 'Postponed' | 'No-show')}
                >
                  <option value="Joined">Joined (Showed on Day One)</option>
                  <option value="Postponed">Postponed (Start date delayed)</option>
                  <option value="No-show">No-show (Failed to report)</option>
                </SelectV2>

                {status === 'Joined' ? (
                  <InputV2
                    label="Actual Joining Date (Africa/Cairo)"
                    type="date"
                    value={actualJoiningDate}
                    onChange={(e) => setActualJoiningDate(e.target.value)}
                    required
                  />
                ) : null}
              </div>
              {status === 'Postponed' ? (
                <TextareaV2
                  label="Reason for postponement"
                  required
                  rows={2}
                  value={postponeReason}
                  onChange={(e) => setPostponeReason(e.target.value)}
                  placeholder="Write why the expected start date moved."
                />
              ) : null}
            </>
          )}
        </StageFormSection>

        <div className="rf2-stage-form__footer">
          <ButtonV2 kind="secondary" onClick={onClose} disabled={submitting}>
            {isJoined ? 'Close' : 'Cancel'}
          </ButtonV2>
          {!isJoined ? (
            <ButtonV2
              type="submit"
              kind="primary"
              disabled={submitting || (status === 'Joined' && blockers.length > 0)}
            >
              {submitting ? 'Recording…' : 'Record Joining Status'}
            </ButtonV2>
          ) : null}
        </div>
      </form>
    </DrawerV2>
  );
}
