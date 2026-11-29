import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Briefcase, CircleCheck, Clock, FileSearch, FileText, Info, Play, Plus, Save, Target, Upload, X } from 'lucide-react';
import { ButtonV2, DangerConfirmButton, DiscardChangesDialog, DrawerV2, InputV2, SelectV2, StatusChip, TextareaV2 } from '../../components/v2';
import { getApi, postApi } from '../../api/client';
import { parseJobDescriptionFile } from '../../utils/jdParser';
import { domainError } from '../api/gates';
import { jobReasons, OTHER_REASON } from '../api/jobs';
import {
  activateRequisition, approveRequisition, canActivateDraft, cancelRequisition, createRequisition, declineRequisition, deptOf, draftActivateRefused, dueOf, fetchCancelImpact, fetchNationalities, fetchOpeningReasons, formatDue, isEditable, reqError, requestRequisitionChanges, SALARY_CURRENCIES, SALARY_PERIODS, STATUS_LABEL, STATUS_TONE, submitRequisition,
  TARGET_UPDATE_LIVE, titleOf, updateRequisition, updateTarget, uploadRequisitionJd, EMPLOYMENT_TYPES, OPENING_TYPES, type CancellationImpact, type Grade, type Person, type ReqContext, type ReqFields, type Requisition,
} from '../api/requisitions';

type Errs = Partial<Record<'positionId' | 'branchId' | 'seats' | 'dueDate' | 'plannedOpenDate' | 'targetStartDate' | 'assignee' | 'grade' | 'reason' | 'notes' | 'departmentId' | 'form' | 'openingType' | 'employmentType' | 'openingReason' | 'reasonNote' | 'budgetStatus' | 'budgetMin' | 'budgetMax' | 'budgetCurrency' | 'budgetPeriod' | 'qualifications' | 'approvalManagerMissing', string>>;
/** reqError → drawer errors: inline field messages (#23) plus whatever the banner keeps. */
type ReqForm = {
  positionId: string; branchId: string; seats: string; dueDate: string; recruitmentTiming: 'After Approval' | 'Deferred'; plannedOpenDate: string; targetStartDate: string;
  departmentId: string; gradeId: string; assignee: string; notes: string; qualifications: string;
  openingType: string; employmentType: string; reason: string; reasonNote: string; nationalityPreference: string[];
  budgetStatus: string; budgetMin: string; budgetMax: string; budgetCurrency: string; budgetPeriod: string;
};
const formFromJson = (raw: string): ReqForm => {
  const value: unknown = JSON.parse(raw);
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const text = (key: keyof ReqForm) => typeof record[key] === 'string' ? record[key] : '';
  return {
    positionId: text('positionId'), branchId: text('branchId'), seats: text('seats'), dueDate: text('dueDate'),
    recruitmentTiming: record.recruitmentTiming === 'Deferred' ? 'Deferred' : 'After Approval',
    plannedOpenDate: text('plannedOpenDate'), targetStartDate: text('targetStartDate'),
    departmentId: text('departmentId'), gradeId: text('gradeId'), assignee: text('assignee'), notes: text('notes'),
    qualifications: text('qualifications'),
    openingType: text('openingType') || 'New position', employmentType: text('employmentType'), reason: text('reason'), reasonNote: text('reasonNote'),
    nationalityPreference: Array.isArray(record.nationalityPreference) ? (record.nationalityPreference as unknown[]).filter((v): v is string => typeof v === 'string') : [],
    budgetStatus: text('budgetStatus') || 'Budgeted',
    budgetMin: text('budgetMin'), budgetMax: text('budgetMax'), budgetCurrency: text('budgetCurrency') || 'EGP', budgetPeriod: text('budgetPeriod') || 'Monthly',
  };
};
const toErrs = (r: ReturnType<typeof reqError>, only?: ReadonlyArray<keyof Errs>, rawError?: unknown): Errs => {
  if (domainError(rawError)?.code === 'APPROVAL_MANAGER_MISSING') {
    return { approvalManagerMissing: r.text };
  }
  if (r.inline) {
    const kept = only ? Object.fromEntries(Object.entries(r.inline).filter(([k]) => only.includes(k as keyof Errs))) : r.inline;
    const dropped = Object.keys(r.inline).length > Object.keys(kept).length;
    return { ...kept, ...(r.text || dropped ? { form: r.text || Object.values(r.inline).join(' ') } : {}) };
  }
  return r.field && (!only || only.includes(r.field)) ? { [r.field]: r.text } : { form: r.text };
};
const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export interface ReqDrawerProps {
  req: Requisition | null;
  ctx: ReqContext | null;
  people: Person[] | null;
  grades: Grade[] | null;
  canActivate: boolean;
  /** VACANCY_REQUEST_APPROVE: decide a pending requisition. */
  canDecide?: boolean;
  /** The signed-in Manager (own-draft activation). */
  meId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
  initialExtract?: boolean;
}

function PersonSelect({ people, value, onChange, error, disabled, label = 'Primary recruiter', hint }: { people: Person[] | null; value: string; onChange: (v: string) => void; error?: string; disabled?: boolean; label?: string; hint?: string }) {
  if (!people) return <SelectV2 label={label} disabled hint="Your reports list is not available to you, so the owner cannot be picked here." value=""><option value="">Not available</option></SelectV2>;
  return (
    <SelectV2 label={label} value={value} onChange={(e) => onChange(e.target.value)} error={error} disabled={disabled} hint={hint}>
      <option value="">Choose a person</option>
      {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.detail ? ` — ${p.detail}` : ''}</option>)}
    </SelectV2>
  );
}

/** Requisition: draft activation, resubmit after changes, approval decision, and cancellation once commitments are resolved. */
export function RequisitionDrawer({ req, ctx, people, grades, canActivate, canDecide = false, meId, onClose, onDone, initialExtract = false }: ReqDrawerProps) {
  const editable = !req || isEditable(req.status);
  const [f, setF] = useState<ReqForm>({
    positionId: req?.positionId ?? '', branchId: req?.branchId ?? '', seats: String(req?.requestedHeadcount ?? 1),
    dueDate: req ? dueOf(req) ?? '' : '',
    recruitmentTiming: req?.recruitmentTiming === 'Deferred' ? 'Deferred' : 'After Approval',
    plannedOpenDate: req?.plannedOpenDate ? req.plannedOpenDate.slice(0, 10) : '',
    targetStartDate: req?.targetStartDate ? req.targetStartDate.slice(0, 10) : '',
    departmentId: req?.departmentId ?? '', gradeId: req?.gradeId ?? '', assignee: req?.assignedEmployeeId ?? req?.primaryRecruiter?.id ?? '', notes: req?.justification ?? '',
    qualifications: req?.qualifications ?? '',
    // Tickets 01–03: opening kind (no replaced employee picker), hiring type, reason, optional nationality preference, salary range.
    openingType: req?.openingType ?? 'New position', employmentType: req?.employmentType ?? '',
    reason: req?.reason ?? '', reasonNote: '', nationalityPreference: req?.nationalityPreference ?? [],
    budgetStatus: req?.budgetStatus ?? 'Budgeted',
    budgetMin: req?.budgetMin != null ? String(req.budgetMin) : '',
    budgetMax: req?.budgetMax != null ? String(req.budgetMax) : '',
    budgetCurrency: req?.budgetCurrency ?? 'EGP',
    budgetPeriod: req?.budgetPeriod ?? 'Monthly',
  });
  const initial = useMemo(() => JSON.stringify(f), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState<null | 'save' | 'submit' | 'activate' | 'cancel' | 'approve' | 'changes' | 'decline'>(null);
  const [errs, setErrs] = useState<Errs>({});
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [cancelNote, setCancelNote] = useState('');
  const [decisionNote, setDecisionNote] = useState('');
  const [impact, setImpact] = useState<CancellationImpact | 'unavailable' | null>(null);
  // B2F-6: cancelling uses the close-reasons list ("Other" + note), like closing a job.
  const [closeReasons, setCloseReasons] = useState<string[] | null>(null);
  // Meeting notes 2026-11-25 (items 1–2): opening-reason + nationality catalogs.
  const [openingReasons, setOpeningReasons] = useState<string[] | null>(null);
  const [nationalities, setNationalities] = useState<string[] | null>(null);

  // JD Extraction state
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [uploadedJdFile, setUploadedJdFile] = useState<File | null>(null);
  const [extractedSkills, setExtractedSkills] = useState<string[]>([]);
  const [extractedMeta, setExtractedMeta] = useState<{
    title?: string;
    department?: string;
    location?: string;
    minExp?: number;
    languages?: string[];
  } | null>(null);
  const [newSkillText, setNewSkillText] = useState('');
  const [syncSkillsToMasterData, setSyncSkillsToMasterData] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialExtract && fileInputRef.current) {
      fileInputRef.current.click();
    }
  }, [initialExtract]);

  useEffect(() => { let live = true; jobReasons('close').then((r) => live && setCloseReasons(r.length ? r : null)).catch(() => live && setCloseReasons(null)); return () => { live = false; }; }, []);
  useEffect(() => {
    let live = true;
    fetchOpeningReasons().then((r) => live && setOpeningReasons(r?.length ? r : null)).catch(() => live && setOpeningReasons(null));
    fetchNationalities().then((r) => live && setNationalities(r?.length ? r : null)).catch(() => live && setNationalities(null));
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!req || req.status !== 'Converted to Vacancy') { setImpact(null); return; }
    let live = true;
    fetchCancelImpact(req.id)
      .then((row) => { if (live) setImpact(row); })
      .catch((e: { statusCode?: number }) => { if (live) setImpact(e?.statusCode === 404 ? 'unavailable' : null); });
    return () => { live = false; };
  }, [req]);
  const cancelOther = !!closeReasons && reason === OTHER_REASON;
  const openingOther = !!openingReasons && f.reason === OTHER_REASON;
  const set = (k: keyof typeof f) => (v: string) => { setF((x) => ({ ...x, [k]: v })); setErrs((e) => ({ ...e, [k === 'seats' ? 'seats' : k === 'assignee' ? 'assignee' : k === 'gradeId' ? 'grade' : k === 'reason' ? 'openingReason' : k]: undefined, form: undefined })); };
  /** Meeting notes 2026-11-25 (item 2): toggle one preferred nationality. */
  const toggleNationality = (name: string) => {
    setF((x) => ({ ...x, nationalityPreference: x.nationalityPreference.includes(name) ? x.nationalityPreference.filter((n) => n !== name) : [...x.nationalityPreference, name] }));
  };
  const title = req ? titleOf(req, ctx) : ctx?.positions.find((p) => p.id === f.positionId)?.title ?? 'New requisition';
  const departments = ctx?.departments;
  const seats = Number(f.seats);

  const processJdFile = async (file: File) => {
    setUploadedJdFile(file);
    setExtracting(true);
    setExtractError(null);
    try {
      const parsed = await parseJobDescriptionFile(file);
      const skills = parsed.requiredSkills ?? [];
      setExtractedSkills(skills);
      setExtractedMeta({
        title: parsed.title,
        department: parsed.department,
        location: parsed.location,
        minExp: parsed.minExperienceYears,
        languages: parsed.languages?.length ? parsed.languages : ['English', 'Arabic'],
      });

      // 1. Position Title matching
      if (ctx?.positions) {
        const normTitle = parsed.title.trim().toLowerCase();
        const matched = ctx.positions.find((p) => {
          const t = p.title.toLowerCase();
          return t === normTitle || t.includes(normTitle) || normTitle.includes(t);
        });
        if (matched) {
          set('positionId')(matched.id);
        }
      }

      // 2. Branch / Site matching
      if (ctx?.branches) {
        const normLoc = parsed.location.trim().toLowerCase();
        const matchedBranch = ctx.branches.find((b) => {
          const name = b.name.toLowerCase();
          return normLoc.includes(name) || name.includes(normLoc);
        });
        if (matchedBranch) {
          set('branchId')(matchedBranch.id);
        }
      }

      // 3. Department matching
      if (departments) {
        const normDept = parsed.department.trim().toLowerCase();
        const matchedDept = departments.find((d) => {
          const name = d.name.toLowerCase();
          return normDept.includes(name) || name.includes(normDept);
        });
        if (matchedDept) {
          set('departmentId')(matchedDept.id);
        }
      }

      // 4. Notes / Justification
      const noteSections: string[] = [];
      if (parsed.jobSummary?.trim()) {
        noteSections.push(`Summary: ${parsed.jobSummary.trim()}`);
      }
      if (parsed.responsibilities?.trim()) {
        noteSections.push(`Responsibilities:\n${parsed.responsibilities.trim()}`);
      }
      if (parsed.qualifications?.trim()) {
        noteSections.push(`Qualifications:\n${parsed.qualifications.trim()}`);
      }
      if (skills.length > 0) {
        noteSections.push(`Key Skills: ${skills.join(', ')}`);
      }
      if (noteSections.length > 0) {
        set('notes')(noteSections.join('\n\n').slice(0, 4800));
      }
    } catch (err: unknown) {
      setExtractError(err instanceof Error ? err.message : 'Could not parse JD file. Please check file format.');
    } finally {
      setExtracting(false);
    }
  };

  const removeSkill = (skillToRemove: string) => {
    setExtractedSkills((prev) => prev.filter((s) => s !== skillToRemove));
  };
  const addSkill = () => {
    const s = newSkillText.trim();
    if (!s) return;
    if (!extractedSkills.some((existing) => existing.toLowerCase() === s.toLowerCase())) {
      setExtractedSkills((prev) => [...prev, s]);
    }
    setNewSkillText('');
  };

  const syncSkillsIfRequested = async () => {
    if (syncSkillsToMasterData && extractedSkills.length > 0) {
      try {
        const existingRes = await getApi<Array<{ name: string }>>('/master-data/catalog/skills');
        const existingNames = new Set(
          Array.isArray(existingRes) ? existingRes.map((i) => i.name.toLowerCase()) : [],
        );
        const newSkills = extractedSkills.filter((s) => !existingNames.has(s.toLowerCase()));
        if (newSkills.length > 0) {
          await postApi('/master-data/catalog/skills/batch', {
            rows: newSkills.map((name) => ({ name, status: 'Active' })),
          });
        }
      } catch {
        // Non-blocking sync to master data catalog
      }
    }
  };

  const uploadJdIfAttached = async (targetId: string) => {
    if (uploadedJdFile && targetId) {
      try {
        await uploadRequisitionJd(targetId, uploadedJdFile);
      } catch {
        // Non-blocking JD document upload
      }
    }
  };

  const fields = (mode: 'draft' | 'submit' | 'activate'): ReqFields | null => {
    const e: Errs = {};
    if (!f.positionId) e.positionId = 'Pick a title.';
    if (!f.branchId) e.branchId = 'Pick a site.';
    if (!Number.isInteger(seats) || seats < 1) e.seats = 'At least 1 seat.';
    if (mode !== 'draft' && !f.dueDate) e.dueDate = 'Required — a requisition needs a due date.';
    else if (f.dueDate && f.dueDate < cairoToday()) e.dueDate = 'Pick today or a later day.';
    if (f.recruitmentTiming === 'Deferred') {
      if (!f.plannedOpenDate) e.plannedOpenDate = 'Planned opening date is required for deferred hiring.';
      else if (f.dueDate && f.dueDate < f.plannedOpenDate) e.dueDate = 'Target fill date must be on or after the planned opening date.';
    }
    // Ticket 01: validate salary range whenever entered, and require min/max/currency on submission.
    const rawMin = f.budgetMin.trim();
    const rawMax = f.budgetMax.trim();
    const minVal = rawMin ? Number(rawMin) : null;
    const maxVal = rawMax ? Number(rawMax) : null;
    if (rawMin && (minVal === null || !Number.isFinite(minVal) || minVal <= 0)) {
      e.budgetMin = 'Enter a minimum salary greater than 0.';
    }
    if (rawMax && (maxVal === null || !Number.isFinite(maxVal) || maxVal <= 0)) {
      e.budgetMax = 'Enter a maximum salary greater than 0.';
    }
    if (minVal !== null && maxVal !== null && Number.isFinite(minVal) && Number.isFinite(maxVal) && maxVal < minVal) {
      e.budgetMax = 'Maximum salary must be greater than or equal to minimum salary.';
    }
    if (mode === 'submit' || mode === 'activate') {
      if (minVal === null) e.budgetMin = 'Minimum salary is required before submitting.';
      if (maxVal === null) e.budgetMax = 'Maximum salary is required before submitting.';
      if (!f.budgetCurrency) e.budgetCurrency = 'Select a salary currency.';
    }
    if (f.reason === OTHER_REASON && f.reasonNote.trim().length < 3) e.reasonNote = '"Other" needs a short note (at least 3 characters).';
    setErrs(e);
    if (Object.keys(e).length) return null;
    const hasSalary = minVal !== null || maxVal !== null;
    return {
      ...(departments ? { departmentId: f.departmentId || null } : {}),
      positionId: f.positionId,
      branchId: f.branchId,
      requestedHeadcount: seats,
      dueDate: f.dueDate || null,
      recruitmentTiming: f.recruitmentTiming,
      plannedOpenDate: f.recruitmentTiming === 'Deferred' ? (f.plannedOpenDate || null) : null,
      targetStartDate: f.targetStartDate || null,
      gradeId: f.gradeId || null,
      assignedEmployeeId: f.assignee || null,
      justification: f.notes.trim() || null,
      qualifications: f.qualifications.trim() || null,
      employmentType: f.employmentType || null,
      openingType: f.openingType,
      // Ticket 03: omit replacedEmployeeId for Replacement so existing historical values stay intact on edit.
      ...(f.openingType === 'New position' ? { replacedEmployeeId: null } : {}),
      nationalityPreference: f.nationalityPreference,
      reason: f.reason || null,
      reasonNote: f.reason === OTHER_REASON ? f.reasonNote.trim() || null : null,
      budgetStatus: f.budgetStatus || null,
      ...(hasSalary ? {
        budgetMin: minVal !== null ? Math.round(minVal) : null,
        budgetMax: maxVal !== null ? Math.round(maxVal) : null,
        budgetCurrency: (f.budgetCurrency as ReqFields['budgetCurrency']) || null,
        budgetPeriod: (f.budgetPeriod as ReqFields['budgetPeriod']) || 'Monthly',
      } : req && (req.budgetMin != null || req.budgetMax != null) ? {
        budgetMin: null,
        budgetMax: null,
        budgetCurrency: null,
        budgetPeriod: null,
      } : {}),
    };
  };
  const fail = (e: unknown) => setErrs(toErrs(reqError(e), undefined, e));
  const save = async () => {
    const body = fields('draft'); if (!body) return;
    setBusy('save');
    try {
      await syncSkillsIfRequested();
      const saved = req ? await updateRequisition(req.id, body) : await createRequisition(body);
      const targetId = saved?.id ?? req?.id;
      if (targetId) await uploadJdIfAttached(targetId);
      onDone(`${title} saved as a draft.`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const submitForApproval = async () => {
    const body = fields('submit'); if (!body) return;
    setBusy('submit');
    try {
      await syncSkillsIfRequested();
      const saved = req ? await updateRequisition(req.id, body) : await createRequisition(body);
      const targetId = saved?.id ?? req?.id;
      if (targetId) await uploadJdIfAttached(targetId);
      await submitRequisition(targetId!);
      onDone(`${title} submitted for approval.`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const activate = async () => {
    if (draftActivate) {
      const body = fields('activate'); if (!body) return;
      if (!f.assignee) { setErrs({ assignee: 'Pick the primary recruiter who will own the job.' }); return; }
      setBusy('activate');
      let id = req?.id;
      try {
        await syncSkillsIfRequested();
        const saved = req ? await updateRequisition(req.id, body) : await createRequisition(body);
        id = saved?.id ?? id;
        if (id) await uploadJdIfAttached(id);
        await activateRequisition(id!, f.assignee);
        const who = people?.find((p) => p.id === f.assignee)?.name ?? 'the owner';
        onDone(`Job active — ${title} is now in ${who}’s Open jobs.`);
      } catch (e) {
        if (draftActivateRefused(e)) setErrs({ form: `This requisition could not be activated${id ? ' — your changes are saved as a draft' : ''}. ${(e as { message?: string })?.message ?? ''}`.trim() });
        else fail(e);
      } finally { setBusy(null); }
      return;
    }
    if (!req) return;
    if (!f.assignee) { setErrs({ assignee: 'Pick the primary recruiter who will own the job.' }); return; }
    setBusy('activate');
    try {
      await syncSkillsIfRequested();
      if (req.id) await uploadJdIfAttached(req.id);
      await activateRequisition(req.id, f.assignee);
      const who = people?.find((p) => p.id === f.assignee)?.name ?? 'the owner';
      onDone(`Job active — ${title} is now in ${who}’s Open jobs.`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const cancel = async () => {
    if (!req) return;
    if (impact && impact !== 'unavailable' && !impact.canClose) { setErrs({ form: impact.message }); return; }
    if (closeReasons && !reason) { setErrs({ reason: 'Pick a close reason.' }); return; }
    if (cancelOther && cancelNote.trim().length < 3) { setErrs({ reason: '"Other" needs a short note (at least 3 characters).' }); return; }
    if (!closeReasons && reason.trim().length < 3) { setErrs({ reason: 'A reason is required (at least 3 characters).' }); return; }
    setBusy('cancel');
    try {
      // #23 2d76bdd CancelVacancyRequestDto: list value in `reason`, the "Other" text in `note`.
      const r = await cancelRequisition(req.id, reason.trim(), cancelOther ? cancelNote : undefined);
      onDone(`${req.requestCode} cancelled.${r?.closedJob ? ` Its job was closed${r.rejectedApplications ? ` and ${r.rejectedApplications} open file${r.rejectedApplications === 1 ? '' : 's'} rejected` : ''}.` : ''}`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const resubmit = async () => {
    if (!req) return;
    const body = fields('submit'); if (!body) return;
    setBusy('submit');
    try {
      await updateRequisition(req.id, body);
      await submitRequisition(req.id);
      onDone(`${title} resubmitted for approval.`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const decide = async (kind: 'approve' | 'changes' | 'decline') => {
    if (!req) return;
    if (kind !== 'approve' && decisionNote.trim().length < 3) {
      setErrs({ notes: 'Add a note of at least 3 characters.' });
      return;
    }
    setBusy(kind);
    try {
      const comment = decisionNote.trim();
      if (kind === 'approve') await approveRequisition(req.id, comment || undefined);
      else if (kind === 'changes') await requestRequisitionChanges(req.id, comment);
      else await declineRequisition(req.id, comment);
      const done = kind === 'approve' ? 'approved' : kind === 'changes' ? 'sent back for changes' : 'declined';
      onDone(`${req.requestCode} ${done}.`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };

  const status = req?.status ?? 'Draft';
  const approved = status === 'Approved';
  const changesRequested = status === 'Changes Requested';
  const pending = status === 'Pending Approval';
  const ro = !editable;
  // Ticket 16: nobody can approve/decide their own submitted requisition.
  const isOwnSubmission = Boolean(meId && req && (req.requesterId === meId || req.submittedById === meId));
  const canActOnPending = pending && canDecide && !isOwnSubmission;
  const canCancel = !!req && status !== 'Cancelled' && status !== 'Rejected';
  const isDirty = (editable && (JSON.stringify(f) !== initial || uploadedJdFile !== null))
    || (canActOnPending && decisionNote.trim().length > 0)
    || (canCancel && (Boolean(reason.trim()) || Boolean(cancelNote.trim())));
  const requestClose = () => {
    if (!isDirty) {
      onClose();
      return;
    }
    setConfirmDiscardOpen(true);
  };
  const loadedImpact = impact && impact !== 'unavailable' ? impact : null;
  const blockedClose = !!loadedImpact && !loadedImpact.canClose;
  const cancelDetail = loadedImpact
    ? loadedImpact.message
    : status === 'Converted to Vacancy'
      ? 'Cancelling closes the live job and rejects its open files ("Requisition cancelled"). Joined hires and history stay.'
      : 'Status becomes Cancelled. Nothing is deleted.';
  const cancelHint = `${closeReasons ? 'From the Close reasons list. ' : ''}${cancelDetail}`;
  const checklist = [
    Boolean(f.positionId),
    Boolean(f.branchId),
    Boolean(Number.isInteger(seats) && seats >= 1),
    Boolean(f.dueDate),
    Boolean(f.budgetMin.trim() && f.budgetMax.trim() && Number(f.budgetMin) > 0 && Number(f.budgetMax) >= Number(f.budgetMin)),
    Boolean(f.assignee),
  ];
  const doneCount = checklist.filter(Boolean).length;
  // A Draft with a due date activates directly for managers with VACANCY_MANAGE; employees submit for manager approval.
  const draftActivate = editable && canActivate && canActivateDraft(req, meId, f.dueDate || null);
  const primary = canActOnPending
    ? <ButtonV2 icon={<CircleCheck />} loading={busy === 'approve'} disabled={!!busy} onClick={() => void decide('approve')}>Approve</ButtonV2>
    : changesRequested
      ? <ButtonV2 loading={busy === 'submit'} disabled={!!busy || !f.dueDate} onClick={() => void resubmit()}>Resubmit</ButtonV2>
      : editable && !canActivate
        ? <ButtonV2 loading={busy === 'submit'} disabled={!!busy} onClick={() => void submitForApproval()}>Submit for approval</ButtonV2>
        : editable
          ? <ButtonV2 icon={<Play />} loading={busy === 'activate'} disabled={!!busy || !f.dueDate} onClick={() => void activate()} aria-describedby={!f.dueDate ? 'req-due-why' : undefined}>Activate job</ButtonV2>
          : approved && canActivate
            ? <ButtonV2 icon={<Play />} loading={busy === 'activate'} disabled={!!busy} onClick={() => void activate()}>Activate job</ButtonV2>
            : <ButtonV2 onClick={onClose}>Close</ButtonV2>;
  const secondary = editable
    ? <ButtonV2 kind="secondary" icon={<Save />} loading={busy === 'save'} disabled={!!busy} onClick={() => void save()}>Save draft</ButtonV2>
    : approved || canActOnPending ? <ButtonV2 kind="secondary" onClick={onClose}>Close</ButtonV2> : null;

  return (
    <>
    <DrawerV2 open onClose={requestClose} kicker={`Requisition${req ? ` · ${req.requestCode}` : ''} · ${STATUS_LABEL[status]}`} title={title}
      primaryAction={primary} secondaryAction={secondary}>
      <div className="rf2-drawer-form rf2-req">
        {errs.approvalManagerMissing ? (
          <div className="rf2-form-error" role="alert">
            <p>{errs.approvalManagerMissing}</p>
            <p><Link className="rf2-link" to="/users">Assign reporting manager in Users &amp; Access</Link></p>
          </div>
        ) : null}
        {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
        <p className="rf2-jtable__sub">One record for the request and its hiring goal. Seats, salary range, due date, and owner save on this requisition.</p>
        {req ? <p className="rf2-jtable__sub"><Link className="rf2-link" to={`/vacancy-requests?req=${encodeURIComponent(req.id)}&drawer=detail`}>Open full requisition details</Link></p> : null}
        {!req ? (
          <section className="rf2-req__progress" aria-label="Requisition progress">
            <div className="rf2-req__progress-head">
              <h3 className="rf2-field__label">Requisition progress & policy checklist</h3>
              <StatusChip tone={doneCount === checklist.length ? 'success' : 'neutral'} label={`${doneCount} of ${checklist.length} requirements ready`} />
            </div>
            <p className="rf2-req__workflow-line">Draft → Pending approval → Approved / Changes requested / Declined → Job active (or direct activation when policy allows)</p>
            <ul>
              <li data-state={f.positionId ? 'done' : 'needed'}>{f.positionId ? 'Done' : 'Needed'} — Title selected</li>
              <li data-state={f.branchId ? 'done' : 'needed'}>{f.branchId ? 'Done' : 'Needed'} — Site selected</li>
              <li data-state={Number.isInteger(seats) && seats >= 1 ? 'done' : 'needed'}>{Number.isInteger(seats) && seats >= 1 ? 'Done' : 'Needed'} — Seats {'>='} 1</li>
              <li data-state={f.dueDate ? 'done' : 'needed'}>{f.dueDate ? 'Done' : 'Needed'} — Due date set</li>
              <li data-state={f.budgetMin.trim() && f.budgetMax.trim() && Number(f.budgetMin) > 0 && Number(f.budgetMax) >= Number(f.budgetMin) ? 'done' : 'needed'}>
                {f.budgetMin.trim() && f.budgetMax.trim() && Number(f.budgetMin) > 0 && Number(f.budgetMax) >= Number(f.budgetMin) ? 'Done' : 'Needed'} — Salary range
              </li>
              <li data-state={f.assignee ? 'done' : 'needed'}>{f.assignee ? 'Done' : 'Needed'} — Primary recruiter selected</li>
            </ul>
            {JSON.stringify(f) !== initial ? <ButtonV2 kind="tertiary" size="sm" onClick={() => { setF(formFromJson(initial)); setErrs({}); }}>Reset form</ButtonV2> : null}
          </section>
        ) : null}
        {editable ? (
          <section className="rf2-req__extract" aria-label="Extract requirements from JD">
            <div className="rf2-req__extract-head">
              <div className="rf2-req__extract-title-group">
                <span className="rf2-req__extract-icon-badge" aria-hidden="true">
                  <FileSearch size={14} />
                </span>
                <h3 className="rf2-req__extract-title">Extract requirements from JD</h3>
              </div>
              <span className="rf2-req__extract-badge">Word (.docx) · PDF (.pdf) · Text</span>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".docx,.pdf,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
              className="rf2-sr-only"
              id="req-jd-file-input"
              aria-label="Upload Job Description document"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void processJdFile(file);
              }}
            />

            {extracting ? (
              <div className="rf2-req__extract-loading" role="status">
                <span className="rf2-req__extract-loading-spinner" aria-hidden="true" />
                <span>Extracting clinical &amp; technical competencies from document...</span>
              </div>
            ) : extractError ? (
              <div className="rf2-req__extract-error" role="alert">
                <span>{extractError}</span>
                <ButtonV2 kind="secondary" size="sm" onClick={() => fileInputRef.current?.click()}>
                  Try another file
                </ButtonV2>
              </div>
            ) : extractedMeta && uploadedJdFile ? (
              <div className="rf2-req__extract-results">
                <div className="rf2-req__extract-source">
                  <span className="rf2-req__extract-source-name">
                    <CircleCheck size={14} aria-hidden="true" /> Extracted from: {uploadedJdFile.name}
                  </span>
                  <ButtonV2
                    kind="secondary"
                    size="sm"
                    onClick={() => {
                      if (fileInputRef.current) fileInputRef.current.value = '';
                      fileInputRef.current?.click();
                    }}
                  >
                    Change document
                  </ButtonV2>
                </div>

                {extractedMeta.title && (
                  <p className="rf2-req__extract-matched-note">
                    {f.positionId ? (
                      <>
                        Matched Master Data title: <strong>{ctx?.positions.find((p) => p.id === f.positionId)?.title}</strong>
                      </>
                    ) : (
                      <>
                        Extracted title: <strong>{extractedMeta.title}</strong> (Choose the matching title in the dropdown below)
                      </>
                    )}
                  </p>
                )}

                {extractedSkills.length > 0 && (
                  <div className="rf2-req__extract-skills-block">
                    <p className="rf2-req__extract-skills-label">
                      Extracted competencies &amp; skills ({extractedSkills.length}):
                    </p>
                    <div className="rf2-req__extract-skills-list" aria-label="Extracted skills">
                      {extractedSkills.map((skill) => (
                        <span key={skill} className="rf2-req__extract-chip">
                          {skill}
                          <button
                            type="button"
                            className="rf2-req__extract-chip-del"
                            onClick={() => removeSkill(skill)}
                            aria-label={`Remove skill ${skill}`}
                          >
                            <X size={11} aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                    </div>
                    <div className="rf2-req__extract-add-row">
                      <input
                        type="text"
                        placeholder="Add competency / skill…"
                        className="rf2-req__extract-add-input"
                        aria-label="Add competency or skill"
                        value={newSkillText}
                        onChange={(e) => setNewSkillText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addSkill();
                          }
                        }}
                      />
                      <ButtonV2 kind="secondary" size="sm" icon={<Plus size={12} />} onClick={addSkill}>
                        Add
                      </ButtonV2>
                    </div>
                    <label className="rf2-req__extract-sync-label">
                      <input
                        type="checkbox"
                        checked={syncSkillsToMasterData}
                        onChange={(e) => setSyncSkillsToMasterData(e.target.checked)}
                      />
                      <span>Sync extracted skills to Master Data Skills catalog for reuse</span>
                    </label>
                  </div>
                )}
              </div>
            ) : (
              <div
                className={`rf2-req__dropzone ${dragOver ? 'rf2-req__dropzone--active' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void processJdFile(file);
                }}
              >
                <div className="rf2-req__dropzone-left">
                  <Upload size={20} className="rf2-req__dropzone-icon" aria-hidden="true" />
                  <p className="rf2-req__dropzone-copy">
                    Drag &amp; drop Job Description Word (.docx) or PDF (.pdf) file here, or browse from computer.
                  </p>
                </div>
                <ButtonV2
                  type="button"
                  kind="secondary"
                  size="sm"
                  icon={<FileText size={13} />}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Upload JD document
                </ButtonV2>
              </div>
            )}
          </section>
        ) : null}
        {req?.targetChip ? (
          <div className="rf2-req__chip">
            <Target aria-hidden="true" />
            <div>
              <p className="rf2-jtable__name">Hiring goal</p>
              <p className="rf2-req__chip-n">{req.targetChip.label}{req.targetChip.dueDate ? ` · due ${formatDue(req.targetChip.dueDate)}` : ''}</p>
            </div>
          </div>
        ) : null}
        <div className="rf2-req__section-title">Position &amp; Site Details</div>
        {ctx ? (
          <SelectV2 label="Title" required value={f.positionId} onChange={(e) => set('positionId')(e.target.value)} error={errs.positionId} disabled={ro} hint="From the Titles list in Master data.">
            <option value="">Choose a title</option>
            {ctx.positions.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </SelectV2>
        ) : <p className="rf2-inline-note"><Info aria-hidden="true" /> Titles and sites are not available to you (needs requisition create access). {req ? 'Showing the saved values.' : ''}</p>}
        <div className="rf2-req__row">
          {ctx ? (
            <SelectV2 label="Site" required value={f.branchId} onChange={(e) => set('branchId')(e.target.value)} error={errs.branchId} disabled={ro}>
              <option value="">Choose a site</option>
              {ctx.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </SelectV2>
          ) : null}
          {departments ? (
            <SelectV2 label="Department" value={f.departmentId} onChange={(e) => set('departmentId')(e.target.value)} disabled={ro} error={errs.departmentId}>
              <option value="">No department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </SelectV2>
          ) : req && deptOf(req, ctx) ? <p className="rf2-jtable__sub">Department: {deptOf(req, ctx)}</p> : null}
          <SelectV2 label="Grade" value={f.gradeId} onChange={(e) => set('gradeId')(e.target.value)} disabled={ro || !grades} error={errs.grade} hint={grades ? undefined : 'Grades list not available.'}>
            <option value="">No grade</option>
            {(grades ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </SelectV2>
        </div>
        <div className="rf2-req__section-title">Headcount, Seats &amp; Timing</div>
        <div className="rf2-req__row">
          <InputV2 label="Seats" required type="number" min={1} value={f.seats} onChange={(e) => set('seats')(e.target.value)} error={errs.seats} disabled={ro} />
          <InputV2 label="Due date" required type="date" min={cairoToday()} value={f.dueDate} onChange={(e) => set('dueDate')(e.target.value)} error={errs.dueDate} disabled={ro}
            hint={!f.dueDate && !ro ? 'Required before submitting or activating. Incomplete drafts can still be saved.' : undefined} id="req-due" />
        </div>
        <div className="rf2-req__row">
          <SelectV2 label="Recruitment timing" value={f.recruitmentTiming} onChange={(e) => setF((x) => ({ ...x, recruitmentTiming: e.target.value as 'After Approval' | 'Deferred', plannedOpenDate: e.target.value === 'Deferred' ? x.plannedOpenDate : '' }))} disabled={ro}>
            <option value="After Approval">Open immediately after approval</option>
            <option value="Deferred">Deferred planned opening date</option>
          </SelectV2>
          {f.recruitmentTiming === 'Deferred' ? (
            <InputV2 label="Planned opening date" required type="date" min={cairoToday()} value={f.plannedOpenDate} onChange={(e) => set('plannedOpenDate')(e.target.value)} error={errs.plannedOpenDate} disabled={ro} />
          ) : (
            <InputV2 label="Target start date (optional)" type="date" value={f.targetStartDate} onChange={(e) => set('targetStartDate')(e.target.value)} error={errs.targetStartDate} disabled={ro} />
          )}
        </div>
        <span id="req-due-why" className="rf2-sr-only">Activation is disabled until a due date is set.</span>
        {/* Tickets 01–03: opening type (no replaced employee picker), employment type, reason, optional nationality preference. */}
        <div className="rf2-req__section-title">Opening type &amp; hiring details</div>
        <div className="rf2-req__row">
          <SelectV2 label="Opening type" value={f.openingType} onChange={(e) => set('openingType')(e.target.value)} error={errs.openingType} disabled={ro}
            hint="A replacement follows the same approval path and does not increase headcount.">
            {OPENING_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </SelectV2>
          <SelectV2 label="Employment type" value={f.employmentType} onChange={(e) => set('employmentType')(e.target.value)} error={errs.employmentType} disabled={ro}>
            <option value="">Choose a type</option>
            {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </SelectV2>
        </div>
        <div className="rf2-req__row">
          {openingReasons ? (
            <SelectV2 label="Opening reason" value={f.reason} onChange={(e) => set('reason')(e.target.value)} error={errs.openingReason} disabled={ro}>
              <option value="">Choose a reason</option>
              {openingReasons.map((r) => <option key={r} value={r}>{r}</option>)}
            </SelectV2>
          ) : (
            <InputV2 label="Opening reason" value={f.reason} onChange={(e) => set('reason')(e.target.value)} error={errs.openingReason} disabled={ro} hint="Reason list not available." />
          )}
          {openingOther ? (
            <InputV2 label="Reason note" value={f.reasonNote} onChange={(e) => set('reasonNote')(e.target.value)} error={errs.reasonNote} disabled={ro} hint="Required when the reason is “Other”." />
          ) : null}
        </div>
        {nationalities ? (
          <fieldset className="rf2-req__nationalities" disabled={ro}>
            <legend className="rf2-field__label">Nationality preference <span className="rf2-jtable__sub">(optional soft signal — never enters automated scoring)</span></legend>
            <div className="rf2-req__nationalities-list">
              {nationalities.map((n) => (
                <label key={n} className="rf2-req__nationality">
                  <input type="checkbox" checked={f.nationalityPreference.includes(n)} onChange={() => toggleNationality(n)} disabled={ro} />
                  <span>{n}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div className="rf2-req__section-title">Compensation (Salary Range)</div>
        <div className="rf2-req__row">
          <SelectV2 label="Budget status" value={f.budgetStatus} onChange={(e) => set('budgetStatus')(e.target.value)} error={errs.budgetStatus} disabled={ro}
            hint={f.budgetStatus === 'Unbudgeted' ? 'Unbudgeted roles route through executive offer approval.' : undefined}>
            <option value="Budgeted">Budgeted</option>
            <option value="Unbudgeted">Unbudgeted</option>
          </SelectV2>
        </div>
        <div className="rf2-req__row">
          <InputV2 label="Minimum salary" type="number" min={1} value={f.budgetMin} onChange={(e) => set('budgetMin')(e.target.value)} error={errs.budgetMin} disabled={ro}
            hint={!ro ? 'Required on submission.' : undefined} />
          <InputV2 label="Maximum salary" type="number" min={1} value={f.budgetMax} onChange={(e) => set('budgetMax')(e.target.value)} error={errs.budgetMax} disabled={ro}
            hint={!ro ? 'Must be >= minimum salary.' : undefined} />
        </div>
        <div className="rf2-req__row">
          <SelectV2 label="Currency" value={f.budgetCurrency} onChange={(e) => set('budgetCurrency')(e.target.value)} error={errs.budgetCurrency} disabled={ro}>
            {SALARY_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </SelectV2>
          <SelectV2 label="Salary period" value={f.budgetPeriod} onChange={(e) => set('budgetPeriod')(e.target.value)} error={errs.budgetPeriod} disabled={ro}>
            {SALARY_PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}
          </SelectV2>
        </div>
        <PersonSelect people={people} value={f.assignee} onChange={set('assignee')} error={errs.assignee} disabled={!(editable || approved)}
          hint={approved ? 'Activate job makes this person the owner.' : undefined} />
        <div className="rf2-req__section-title">Requirements &amp; Justification</div>
        <TextareaV2 label="Requirements / qualifications" rows={2} value={f.qualifications} onChange={(e) => set('qualifications')(e.target.value)} disabled={ro} error={errs.qualifications} placeholder="Key certifications, degree, and minimum clinical/technical experience." />
        <TextareaV2 label="Notes / business justification" rows={3} value={f.notes} onChange={(e) => set('notes')(e.target.value)} disabled={ro} error={pending ? undefined : errs.notes} />
        <section className="rf2-req__status" aria-labelledby="req-status-h">
          <div className="rf2-row-between"><h3 id="req-status-h" className="rf2-field__label">Status</h3><StatusChip tone={STATUS_TONE[status]} label={STATUS_LABEL[status]} /></div>
          <p className="rf2-jtable__sub">{
            changesRequested ? 'Changes were requested. Save the updates, then resubmit. Activation waits until the requisition is approved.'
            : pending ? (
              isOwnSubmission
                ? 'Submitted by you — awaiting independent approval from your reporting manager.'
                : canActOnPending
                  ? 'This requisition is waiting for your decision. Approve, request changes, or decline.'
                  : 'Waiting on approval. Activate job is available once it is approved.'
            )
            : editable ? (
              !canActivate
                ? 'Save draft anytime or submit for your manager’s approval once the due date and salary range are complete.'
                : f.dueDate ? 'Activate job creates the job, assigns the owner and shows it in their Open jobs. A draft with a due date and an eligible owner activates directly.' : 'Add a due date to activate it, or save an incomplete draft.'
            )
            : approved ? (canActivate ? 'Approved. Activate job creates the job and assigns the owner in one step.' : 'Approved. Activating needs job management access.')
            : status === 'Converted to Vacancy' ? `Job active${req?.activatedAt ? ` since ${formatDue(req.activatedAt)}` : ''}.`
            : status === 'Cancelled' ? `Cancelled${req?.cancelReason ? `: ${req.cancelReason}` : ''}. Nothing is deleted.`
            : 'Declined by the approver. Nothing is deleted.'
          }</p>
          {canActOnPending ? (
            <div className="rf2-req__cancel">
              <TextareaV2 label="Decision note" rows={2} value={decisionNote} onChange={(e) => { setDecisionNote(e.target.value); setErrs((x) => ({ ...x, notes: undefined })); }} error={errs.notes}
                hint="Required to request changes or decline (at least 3 characters). Approve can be without a note." />
              <div className="rf2-row-between">
                <ButtonV2 kind="secondary" size="sm" loading={busy === 'changes'} disabled={!!busy} onClick={() => void decide('changes')}>Request changes</ButtonV2>
                <ButtonV2 kind="danger-outline" size="sm" loading={busy === 'decline'} disabled={!!busy} onClick={() => void decide('decline')}>Decline</ButtonV2>
              </div>
            </div>
          ) : null}
          {canCancel ? (
            <div className="rf2-req__cancel">
              {closeReasons ? (
                <SelectV2 label="Reason to cancel" value={reason} onChange={(e) => { setReason(e.target.value); setErrs((x) => ({ ...x, reason: undefined })); }} error={cancelOther ? undefined : errs.reason} hint={cancelHint}>
                  <option value="">Choose a reason</option>
                  {closeReasons.map((r) => <option key={r} value={r}>{r}</option>)}
                </SelectV2>
              ) : (
                <TextareaV2 label="Reason to cancel" rows={2} value={reason} onChange={(e) => { setReason(e.target.value); setErrs((x) => ({ ...x, reason: undefined })); }} error={errs.reason} hint={cancelHint} />
              )}
              {cancelOther ? <TextareaV2 label="Say why" rows={2} value={cancelNote} onChange={(e) => { setCancelNote(e.target.value); setErrs((x) => ({ ...x, reason: undefined })); }} error={errs.reason} /> : null}
              {blockedClose && loadedImpact ? (
                <ul className="rf2-jtable__sub">
                  {loadedImpact.commitments.map((row) => (
                    <li key={row.id}><Link className="rf2-link" to={`/applications/${row.applicationId}`}>{row.label}</Link> · {row.kind} · {row.status}</li>
                  ))}
                </ul>
              ) : null}
              <DangerConfirmButton size="sm" confirmLabel="Confirm cancel — final" loading={busy === 'cancel'} disabled={!!busy || blockedClose} onConfirm={() => void cancel()}>Cancel requisition</DangerConfirmButton>
            </div>
          ) : null}
        </section>
      </div>
    </DrawerV2>
    <DiscardChangesDialog
      open={confirmDiscardOpen}
      onKeepEditing={() => setConfirmDiscardOpen(false)}
      onDiscard={() => {
        setConfirmDiscardOpen(false);
        onClose();
      }}
    />
    </>
  );
}

/** M04 Add target: seats + due date + owner on the requisition; previews the chip the owner sees on My Work. */
export function TargetDrawer({ req, people, canActivate, targetUpdate = TARGET_UPDATE_LIVE, onClose, onDone }: Omit<ReqDrawerProps, 'ctx' | 'grades'> & { req: Requisition; targetUpdate?: boolean }) {
  const live = req.status === 'Converted to Vacancy';
  /** Live job + the target-update endpoint (hidden until Backend ships it). */
  const liveEdit = live && targetUpdate;
  const editable = isEditable(req.status) || liveEdit;
  const [why, setWhy] = useState('');
  const [milestoneNote, setMilestoneNote] = useState('');
  const approved = req.status === 'Approved';
  const [seats, setSeats] = useState(String(req.requestedHeadcount));
  const [due, setDue] = useState(dueOf(req) ?? '');
  const [assignee, setAssignee] = useState(req.assignedEmployeeId ?? req.primaryRecruiter?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [errs, setErrs] = useState<Errs>({});
  const title = titleOf(req, null);
  const who = people?.find((p) => p.id === assignee)?.name ?? (req.primaryRecruiter?.id === assignee ? req.primaryRecruiter.name : undefined);
  const n = Number(seats);
  const filled = req.targetChip?.filled ?? 0;

  const save = async () => {
    const e: Errs = {};
    if (!Number.isInteger(n) || n < 1) e.seats = 'At least 1 seat.';
    else if (liveEdit && n < filled) e.seats = `Approved capacity cannot drop below ${filled} already joined. Open applications stay on the job.`;
    if (!due) e.dueDate = 'Required — a target needs a due date.';
    if (!assignee && !liveEdit) e.assignee = 'Pick who the target is for.';
    if (liveEdit && why.trim().length < 3) e.reason = 'Say why the target changes (at least 3 characters).';
    setErrs(e); if (Object.keys(e).length) return;
    setBusy(true);
    try {
      if (liveEdit) {
        await updateTarget(req.id, { seats: n, dueDate: due, reason: why.trim() });
        onDone(`Target updated — ${who ?? 'the owner'}’s My Work now shows “${filled} of ${n} · due ${formatDue(due).replace(/ \d{4}$/, '')}”.`);
      } else if (editable) {
        await updateRequisition(req.id, { requestedHeadcount: n, dueDate: due, assignedEmployeeId: assignee });
        onDone(`Target saved — it appears on ${who ?? 'the owner'}’s My Work as “${filled} of ${n} · due ${formatDue(due).replace(/ \d{4}$/, '')}” once the job is active.`);
      } else {
        await activateRequisition(req.id, assignee);
        onDone(`Job active — target appears on ${who ?? 'the owner'}’s My Work as “${filled} of ${n} · due ${formatDue(due).replace(/ \d{4}$/, '')}”.`);
      }
    } catch (x) { setErrs(toErrs(reqError(x), ['seats', 'dueDate', 'assignee', 'reason'])); } finally { setBusy(false); }
  };

  const locked = !editable && !approved;
  const targetDirty = editable && (
    seats !== String(req.requestedHeadcount) ||
    due !== (dueOf(req) ?? '') ||
    assignee !== (req.assignedEmployeeId ?? req.primaryRecruiter?.id ?? '') ||
    Boolean(why.trim()) ||
    Boolean(milestoneNote.trim())
  );
  return (
    <DrawerV2 open onClose={onClose} dirty={targetDirty} discardBody="Discard your unsaved target edits?" kicker={`Target · ${req.requestCode}`} title={`${req.targetChip && dueOf(req) ? 'Edit' : 'Add'} target — ${title}`}
      primaryAction={locked ? <ButtonV2 onClick={onClose}>Close</ButtonV2>
        : approved ? (canActivate ? <ButtonV2 icon={<Play />} loading={busy} disabled={!due} onClick={() => void save()}>Save target and activate</ButtonV2> : <ButtonV2 onClick={onClose}>Close</ButtonV2>)
        : <ButtonV2 icon={<Target />} loading={busy} disabled={!due} onClick={() => void save()}>Save target</ButtonV2>}
      secondaryAction={locked ? null : <ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      <div className="rf2-drawer-form rf2-req">
        {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
        <p className="rf2-jtable__sub">{title} · {req.requestCode} · {req.requestedHeadcount} requested seats · {filled} filled</p>
        <p>Current target: {dueOf(req) ? `${filled} of ${req.requestedHeadcount} by ${formatDue(dueOf(req))}` : 'Not set'}</p>
        {dueOf(req) ? (
          <ButtonV2 kind="tertiary" onClick={() => { setSeats(String(req.requestedHeadcount)); setDue(dueOf(req) ?? ''); setAssignee(req.assignedEmployeeId ?? req.primaryRecruiter?.id ?? ''); setErrs({}); }}>Reset</ButtonV2>
        ) : null}
        <InputV2 label="Seats" required type="number" min={1} value={seats} onChange={(e) => { setSeats(e.target.value); setErrs({}); }} error={errs.seats} disabled={!editable} />
        <InputV2 label="Due date" required type="date" value={due} onChange={(e) => { setDue(e.target.value); setErrs({}); }} error={errs.dueDate} disabled={!editable}
          hint={!due && editable ? 'Required — a target needs a due date. Save target stays disabled while it is empty.' : undefined} />
        <PersonSelect label="Assign to" people={people} value={assignee} onChange={(v) => { setAssignee(v); setErrs({}); }} error={errs.assignee} disabled={locked || liveEdit} />
        {liveEdit ? <TextareaV2 label="Reason for the change" required rows={2} value={why} onChange={(e) => { setWhy(e.target.value); setErrs({}); }} error={errs.reason} hint="Kept on the job’s history." /> : null}
        <InputV2 label="Milestone note" value={milestoneNote} onChange={(e) => setMilestoneNote(e.target.value)} hint="Optional. Shown in the preview only." />
        {liveEdit && Number.isInteger(n) && n < filled ? <p className="rf2-inline-note" data-tone="warning" role="status">Approved capacity cannot drop below {filled} already joined. Joined hires stay. Open applications stay on the job.</p> : null}
        {locked ? <p className="rf2-inline-note"><Info aria-hidden="true" /> {req.status === 'Converted to Vacancy' ? 'The job is active. Seats and the due date stay as saved in this view.' : req.status === 'Pending Approval' ? 'Waiting on approval: the target is locked until it comes back.' : 'This requisition is closed.'}</p> : null}
        {approved ? <p className="rf2-inline-note"><Info aria-hidden="true" /> Approved: seats and due date are locked. Pick the owner and activate.</p> : null}
        <section className="rf2-req__preview" aria-label={`Preview — ${who ?? 'owner'}’s My Work`}>
          <p className="rf2-req__preview-k">Preview — {who ? `${who}’s` : 'the owner’s'} My Work</p>
          <div className="rf2-req__chip">
            <Briefcase aria-hidden="true" />
            <div><p className="rf2-jtable__name">{title}</p><p className="rf2-jtable__sub">{who ? `Owner: ${who}` : 'No owner yet'}</p></div>
            <p className="rf2-req__chip-n" data-tone={due ? 'success' : undefined}>{filled} of {Number.isInteger(n) && n > 0 ? n : '—'}{due ? ` · due ${formatDue(due).replace(/ \d{4}$/, '')}` : ''}</p>
          </div>
          {milestoneNote.trim() ? <p className="rf2-jtable__sub">Milestone: {milestoneNote.trim()}</p> : null}
        </section>
        {dueOf(req) ? <p className="rf2-jtable__sub">Target updates are recorded in the requisition audit trail.</p> : null}
        {req.status === 'Converted to Vacancy' ? <p className="rf2-inline-note" data-tone="success"><CircleCheck aria-hidden="true" /> Live chip: {req.targetChip?.label ?? `${filled} of ${req.requestedHeadcount}`}{dueOf(req) ? ` · due ${formatDue(dueOf(req))}` : ''}.</p> : null}
        {req.status === 'Pending Approval' ? <p className="rf2-jtable__sub"><Clock aria-hidden="true" /> Pending approval.</p> : null}
      </div>
    </DrawerV2>
  );
}
