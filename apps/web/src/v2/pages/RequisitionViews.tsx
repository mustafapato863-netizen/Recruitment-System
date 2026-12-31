import { useEffect, useState } from 'react';
import { hiringPriority, type HiringPriority } from '@recruitflow/contracts';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Briefcase, Building2, CalendarDays, CheckCircle2, CircleDollarSign, ClipboardList, Clock, Copy, FileText, Globe2, MapPin, ShieldCheck, Target, Users, XCircle } from 'lucide-react';
import { ButtonV2, DiscardChangesDialog, InputV2, SelectV2, StatusChip, TabsV2, TextareaV2 } from '../../components/v2';
import { invalidateViewCache } from '../api/viewCache';
import { RequisitionDepartments } from '../components/RequisitionDepartments';
import { RequisitionNationalities } from '../drawers/RequisitionNationalities';
import {
  canEditRequisitionTarget, deptOf, dueOf, EMPLOYMENT_TYPES, fetchNationalities, formatDue, isClosedJobRequisition, isEditable, isFilledJobRequisition, isLiveEditable, isOnHoldJobRequisition, OPENING_TYPES, openingTypeLabel, ownerIdOf, ownerOf, reqError, requisitionStatusText, requisitionStatusTone, SALARY_CURRENCIES, SALARY_PERIODS, siteOf, STATUS_LABEL, titleOf, updateRequisition,
  type Person, type ReqContext, type ReqFields, type Requisition,
} from '../api/requisitions';

const FIELDS = ['Title', 'Site', 'Departments', 'Priority', 'Seats', 'Due date & timing', 'Opening & nationality', 'Salary range', 'Requirements', 'Primary recruiter', 'Notes'] as const;
const LIVE_FIELDS = ['Title', 'Departments', 'Priority', 'Target start date', 'Nationality preference', 'Requirements / qualifications', 'Notes'] as const;
const LIVE_LOCKED_FIELDS = ['Site', 'Seats & due date', 'Recruitment timing', 'Opening & employment type', 'Salary range', 'Primary recruiter'] as const;
const STAGES = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-hire', 'Joined'] as const;
const OWNERSHIP_WARNING = 'Editing primary recruiter on a requisition changes job ownership only. Open candidate application files remain with their current primary recruiter until reassigned in Team work (M04).';
type DetailTab = 'overview' | 'progress' | 'ownership' | 'activity';
type EditForm = {
  positionId: string; branchId: string; departmentId: string; sharedDepartmentIds: string[]; priority: HiringPriority; gradeId: string;
  seats: string; dueDate: string; recruitmentTiming: 'After Approval' | 'Deferred'; plannedOpenDate: string; targetStartDate: string;
  openingType: string; replacedEmployeeName: string; employmentType: string; nationalityPreference: string[];
  budgetStatus: string; budgetMin: string; budgetMax: string; budgetCurrency: string; budgetPeriod: string;
  assignee: string; qualifications: string; notes: string;
};
type EditErrs = Partial<Record<
  'positionId' | 'branchId' | 'departmentId' | 'sharedDepartmentIds' | 'priority' | 'gradeId' | 'seats' | 'dueDate' | 'plannedOpenDate' | 'targetStartDate' | 'openingType' | 'replacedEmployeeName' | 'employmentType' | 'budgetMin' | 'budgetMax' | 'budgetCurrency' | 'assignee' | 'qualifications' | 'notes' | 'form',
  string
>>;

const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const isTab = (key: string): key is DetailTab => key === 'overview' || key === 'progress' || key === 'ownership' || key === 'activity';

export function formatStamp(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return formatDue(value);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(date);
}

function draftFrom(req: Requisition): EditForm {
  return {
    positionId: req.positionId,
    branchId: req.branchId,
    departmentId: req.departmentId ?? '',
    sharedDepartmentIds: req.sharedDepartmentIds ?? [],
    priority: hiringPriority(req.criticality),
    gradeId: req.gradeId ?? '',
    seats: String(req.requestedHeadcount ?? 1),
    dueDate: dueOf(req) ?? '',
    recruitmentTiming: req.recruitmentTiming === 'Deferred' ? 'Deferred' : 'After Approval',
    plannedOpenDate: req.plannedOpenDate ? req.plannedOpenDate.slice(0, 10) : '',
    targetStartDate: req.targetStartDate ? req.targetStartDate.slice(0, 10) : '',
    openingType: req.openingType ?? 'New position',
    replacedEmployeeName: req.replacedEmployeeName ?? req.replacedEmployee?.name ?? '',
    employmentType: req.employmentType ?? '',
    nationalityPreference: req.nationalityPreference ?? [],
    budgetStatus: req.budgetStatus ?? 'Budgeted',
    budgetMin: req.budgetMin != null ? String(req.budgetMin) : '',
    budgetMax: req.budgetMax != null ? String(req.budgetMax) : '',
    budgetCurrency: req.budgetCurrency ?? 'EGP',
    budgetPeriod: req.budgetPeriod ?? 'Monthly',
    assignee: req.assignedEmployeeId ?? req.primaryRecruiter?.id ?? '',
    qualifications: req.qualifications ?? '',
    notes: req.justification ?? '',
  };
}

function formatSalaryRange(req: Requisition): string {
  if (req.budgetMin == null && req.budgetMax == null) return 'Not set';
  const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const range = req.budgetMin != null && req.budgetMax != null
    ? `${fmt.format(req.budgetMin)} – ${fmt.format(req.budgetMax)}`
    : req.budgetMin != null
      ? `From ${fmt.format(req.budgetMin)}`
      : `Up to ${fmt.format(req.budgetMax!)}`;
  const currency = req.budgetCurrency ?? '';
  const period = req.budgetPeriod ? ` / ${req.budgetPeriod}` : '';
  return `${range}${currency ? ` ${currency}` : ''}${period}`.trim();
}

function lockCopy(req: Pick<Requisition, 'status' | 'vacancyStatus'>): string {
  if (isClosedJobRequisition(req)) {
    return 'This job is closed. Requisition details are locked.';
  }
  if (req.status === 'Converted to Vacancy') {
    return 'Editing is available while the job is open or on hold.';
  }
  return `This requisition is ${STATUS_LABEL[req.status].toLowerCase()}. Title, site, seats, due date, primary recruiter, and notes are locked.`;
}

function requesterOf(req: Requisition, people: Person[] | null, me: { id: string; name: string } | null): string {
  if (req.requesterName?.trim()) return req.requesterName.trim();
  if (me && req.requesterId === me.id && me.name.trim()) return me.name.trim();
  return people?.find((person) => person.id === req.requesterId)?.name ?? '—';
}

export interface RequisitionViewProps {
  current: Requisition;
  ctx: ReqContext | null;
  people: Person[] | null;
  canEdit: boolean;
  go: (req: string | null, drawer?: string) => void;
}

/** Requisition details editor for draft and live jobs. */
export function EditRequisitionView({ current, ctx, people, canEdit, go, onDone }: RequisitionViewProps & { onDone: (message: string) => void }) {
  const live = isLiveEditable(current);
  const editable = canEdit && (isEditable(current.status) || live);
  const [saved] = useState(() => draftFrom(current));
  const [savedVersion] = useState(current.updatedAt);
  const [f, setF] = useState(() => draftFrom(current));
  const [nationalities, setNationalities] = useState<string[] | null>();
  useEffect(() => {
    let live = true;
    fetchNationalities().then((n) => live && setNationalities(n)).catch(() => live && setNationalities(null));
    return () => { live = false; };
  }, []);
  const [errs, setErrs] = useState<EditErrs>({});
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<null | { kind: 'restore' } | { kind: 'leave'; req: string | null; drawer?: string }>(null);
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const title = titleOf(current, ctx);
  const set = (key: keyof EditForm) => (value: string) => {
    setF((form) => ({ ...form, [key]: value }));
    const errKey = key as keyof EditErrs;
    setErrs((prev) => ({ ...prev, [errKey]: undefined, form: undefined }));
  };
  const toggleNationality = (name: string) => {
    setF((form) => ({
      ...form,
      nationalityPreference: form.nationalityPreference.includes(name)
        ? form.nationalityPreference.filter((item) => item !== name)
        : [...form.nationalityPreference, name],
    }));
  };
  const guardedGo = (reqId: string | null, drawer?: string) => {
    if (!editable || !dirty) {
      go(reqId, drawer);
      return;
    }
    setPendingAction({ kind: 'leave', req: reqId, drawer });
  };

  const nameFor = (id: string) => {
    if (!id) return '—';
    if (id === (current.primaryRecruiter?.id ?? '') && current.primaryRecruiter?.name) return current.primaryRecruiter.name;
    if (id === (current.assignedEmployeeId ?? '') && current.assignedEmployeeName) return current.assignedEmployeeName;
    if (id === ownerIdOf(current)) return ownerOf(current, people);
    return people?.find((person) => person.id === id)?.name ?? 'Assigned';
  };
  const titleFor = (id: string) => {
    if (!id) return '—';
    if (id === current.positionId) return title;
    return ctx?.positions.find((position) => position.id === id)?.title ?? 'Selected title';
  };
  const siteFor = (id: string) => {
    if (!id) return '—';
    if (id === current.branchId) return siteOf(current, ctx);
    return ctx?.branches.find((branch) => branch.id === id)?.name ?? 'Selected site';
  };

  const changes: string[] = [];
  if (f.positionId !== saved.positionId) changes.push(`Title: ${titleFor(saved.positionId)} → ${titleFor(f.positionId)}`);
  if (f.branchId !== saved.branchId) changes.push(`Site: ${siteFor(saved.branchId)} → ${siteFor(f.branchId)}`);
  if (f.seats !== saved.seats) changes.push(`Seats: ${saved.seats} → ${f.seats}`);
  if ((f.dueDate || null) !== (saved.dueDate || null)) changes.push(`Due date: ${formatDue(saved.dueDate || null)} → ${formatDue(f.dueDate || null)}`);
  if (f.assignee !== saved.assignee) changes.push(`Primary recruiter: ${nameFor(saved.assignee)} → ${nameFor(f.assignee)}`);
  if (f.notes.trim() !== saved.notes.trim()) changes.push('Notes: updated');
  const sharedDepartmentsChanged = JSON.stringify(f.sharedDepartmentIds) !== JSON.stringify(saved.sharedDepartmentIds);
  const nationalityChanged = JSON.stringify(f.nationalityPreference) !== JSON.stringify(saved.nationalityPreference);
  if (f.departmentId !== saved.departmentId || sharedDepartmentsChanged) changes.push('Departments updated');
  if (f.priority !== saved.priority) changes.push(`Priority: ${saved.priority} → ${f.priority}`);
  if (f.targetStartDate !== saved.targetStartDate) changes.push('Target start date updated');
  if (nationalityChanged) changes.push('Nationality preference updated');
  if (f.qualifications !== saved.qualifications) changes.push('Qualifications updated');


  const positions = ctx?.positions ?? [];
  const branches = ctx?.branches ?? [];
  const positionOptions = !current.positionId || positions.some((position) => position.id === current.positionId)
    ? positions
    : [{ id: current.positionId, title }, ...positions];
  const branchOptions = !current.branchId || branches.some((branch) => branch.id === current.branchId)
    ? branches
    : [{ id: current.branchId, name: siteOf(current, ctx) }, ...branches];
  const savedAssignee = current.assignedEmployeeId ?? current.primaryRecruiter?.id ?? '';
  const roster = !people ? null : savedAssignee && !people.some((person) => person.id === savedAssignee)
    ? [{ id: savedAssignee, name: nameFor(savedAssignee) } satisfies Person, ...people]
    : people;

  const save = async () => {
    if (!editable || busy || !dirty) return;
    if (live) {
      if (!f.positionId) {
        setErrs({ positionId: 'Pick a title.' });
        return;
      }
      await saveChanges({
        expectedUpdatedAt: savedVersion,
        ...(f.positionId !== saved.positionId ? { positionId: f.positionId } : {}),
        ...(f.departmentId !== saved.departmentId ? { departmentId: f.departmentId || null } : {}),
        ...(sharedDepartmentsChanged ? { sharedDepartmentIds: f.sharedDepartmentIds } : {}),
        ...(f.priority !== saved.priority ? { criticality: f.priority } : {}),
        ...(nationalityChanged ? { nationalityPreference: f.nationalityPreference } : {}),
        ...(f.targetStartDate !== saved.targetStartDate ? { targetStartDate: f.targetStartDate || null } : {}),
        ...(f.qualifications !== saved.qualifications ? { qualifications: f.qualifications.trim() || null } : {}),
        ...(f.notes !== saved.notes ? { justification: f.notes.trim() || null } : {}),
      });
      return;
    }
    const seats = Number(f.seats);
    const next: EditErrs = {};
    if (!f.positionId) next.positionId = 'Pick a title.';
    if (!f.branchId) next.branchId = 'Pick a site.';
    if (!Number.isInteger(seats) || seats < 1) next.seats = 'At least 1 seat.';
    if (f.dueDate && f.dueDate < cairoToday()) next.dueDate = 'Pick today or a later day.';
    if (f.recruitmentTiming === 'Deferred' && !f.plannedOpenDate) next.plannedOpenDate = 'Planned opening date is required for deferred hiring.';
    if (f.recruitmentTiming === 'Deferred' && f.plannedOpenDate && f.dueDate && f.dueDate < f.plannedOpenDate) {
      next.dueDate = 'Target fill date must be on or after the planned opening date.';
    }
    const rawMin = f.budgetMin.trim();
    const rawMax = f.budgetMax.trim();
    const minVal = rawMin ? Number(rawMin) : null;
    const maxVal = rawMax ? Number(rawMax) : null;
    if (rawMin && (minVal === null || !Number.isFinite(minVal) || minVal <= 0)) next.budgetMin = 'Enter a minimum salary greater than 0.';
    if (rawMax && (maxVal === null || !Number.isFinite(maxVal) || maxVal <= 0)) next.budgetMax = 'Enter a maximum salary greater than 0.';
    if (minVal !== null && maxVal !== null && maxVal < minVal) next.budgetMax = 'Maximum salary must be greater than or equal to minimum salary.';
    setErrs(next);
    if (Object.keys(next).length) return;
    const hasSalary = minVal !== null || maxVal !== null;
    const body: Partial<ReqFields> = {
      ...(f.departmentId !== saved.departmentId ? { departmentId: f.departmentId || null } : {}),
      ...(sharedDepartmentsChanged ? { sharedDepartmentIds: f.sharedDepartmentIds } : {}),
      ...(f.priority !== saved.priority ? { criticality: f.priority } : {}),
      gradeId: f.gradeId || null,
      positionId: f.positionId,
      branchId: f.branchId,
      requestedHeadcount: seats,
      dueDate: f.dueDate || null,
      recruitmentTiming: f.recruitmentTiming,
      plannedOpenDate: f.recruitmentTiming === 'Deferred' ? (f.plannedOpenDate || null) : null,
      targetStartDate: f.targetStartDate || null,
      openingType: f.openingType,
      ...(f.openingType === 'New position'
        ? { replacedEmployeeId: null, replacedEmployeeName: null }
        : { replacedEmployeeName: f.replacedEmployeeName.trim() || null }),
      employmentType: f.employmentType || null,
      nationalityPreference: f.nationalityPreference,
      budgetStatus: f.budgetStatus || null,
      assignedEmployeeId: f.assignee || null,
      qualifications: f.qualifications.trim() || null,
      justification: f.notes.trim() || null,
      ...(hasSalary ? {
        budgetMin: minVal !== null ? Math.round(minVal) : null,
        budgetMax: maxVal !== null ? Math.round(maxVal) : null,
        budgetCurrency: (f.budgetCurrency as ReqFields['budgetCurrency']) || null,
        budgetPeriod: (f.budgetPeriod as ReqFields['budgetPeriod']) || 'Monthly',
      } : (current.budgetMin != null || current.budgetMax != null) ? {
        budgetMin: null,
        budgetMax: null,
        budgetCurrency: null,
        budgetPeriod: null,
      } : {}),
    };
    await saveChanges(body);
  };

  const saveChanges = async (body: Parameters<typeof updateRequisition>[1]) => {
    setErrs({});
    setBusy(true);
    try {
      await updateRequisition(current.id, body);
      if (live) invalidateViewCache('open-jobs');
      onDone(`${titleFor(f.positionId)} changes saved.`);
    } catch (error) {
      const parsed = reqError(error);
      const next: EditErrs = {};
      const inline = parsed.inline ?? {};
      if (inline.positionId) next.positionId = inline.positionId;
      if (inline.branchId) next.branchId = inline.branchId;
      if (inline.departmentId) next.departmentId = inline.departmentId;
      if (inline.sharedDepartmentIds) next.sharedDepartmentIds = inline.sharedDepartmentIds;
      if (inline.priority) next.priority = inline.priority;
      if (inline.targetStartDate) next.targetStartDate = inline.targetStartDate;
      if (inline.qualifications) next.qualifications = inline.qualifications;
      if (inline.seats) next.seats = inline.seats;
      if (inline.dueDate) next.dueDate = inline.dueDate;
      if (inline.budgetMin) next.budgetMin = inline.budgetMin;
      if (inline.budgetMax) next.budgetMax = inline.budgetMax;
      if (inline.budgetCurrency) next.budgetCurrency = inline.budgetCurrency;
      if (inline.assignee) next.assignee = inline.assignee;
      if (inline.notes) next.notes = inline.notes;
      if (parsed.field === 'seats' || parsed.field === 'dueDate' || parsed.field === 'assignee' || parsed.field === 'budgetMin' || parsed.field === 'budgetMax' || parsed.field === 'budgetCurrency') next[parsed.field] = parsed.text;
      else if (parsed.text) next.form = parsed.text;
      setErrs(next);
    } finally {
      setBusy(false);
    }
  };

  const restore = () => {
    if (!dirty) return;
    setPendingAction({ kind: 'restore' });
  };

  return (
    <section className="rf2-req__view" aria-label={`Edit requisition ${current.requestCode}`}>
      <p className="rf2-crumbs">
        <button type="button" className="rf2-link" onClick={() => guardedGo(null)}>Requisitions</button>
        {' / '}
        <button type="button" className="rf2-link" onClick={() => guardedGo(current.id, 'detail')}>{current.requestCode}</button>
        {' / '}
        <span aria-current="page">Edit</span>
      </p>
      <div className="rf2-req__actions">
        <ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => guardedGo(current.id, 'detail')}>Back to requisition</ButtonV2>
        <ButtonV2 kind="tertiary" onClick={() => guardedGo(null)}>Cancel</ButtonV2>
        {editable && !live ? <ButtonV2 kind="secondary" onClick={() => guardedGo(current.id, 'requirements')}>Edit job requirements</ButtonV2> : null}
        {editable && live ? <ButtonV2 kind="secondary" icon={<Target />} onClick={() => guardedGo(current.id, 'target')}>Update hiring target</ButtonV2> : null}
      </div>
      <div className="rf2-req__who">
        <h2>Edit {title}</h2>
        <StatusChip tone={requisitionStatusTone(current)} label={requisitionStatusText(current)} />
        <p className="rf2-jtable__sub">Last saved {formatDue(current.updatedAt)}</p>
      </div>
      <div className="rf2-req__split">
        <div className="rf2-req__panel">
          <h3>Requisition</h3>
          {editable && live ? <p className="rf2-inline-note">Changes appear on the live job after saving.</p> : null}
          {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
          {editable ? (
            <>
              {ctx ? (
                <SelectV2 label="Title" required value={f.positionId} onChange={(event) => set('positionId')(event.target.value)} error={errs.positionId}>
                  <option value="">Choose a title</option>
                  {positionOptions.map((position) => <option key={position.id} value={position.id}>{position.title}</option>)}
                </SelectV2>
              ) : <p className="rf2-inline-note">The title catalog is unavailable. Current title: {title}.</p>}
              {live ? <p className="rf2-jtable__sub">Site: {siteOf(current, ctx)}</p> : <>
                {ctx ? (
                  <SelectV2 label="Site" required value={f.branchId} onChange={(event) => set('branchId')(event.target.value)} error={errs.branchId}>
                    <option value="">Choose a site</option>
                    {branchOptions.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </SelectV2>
                ) : null}
                <div className="rf2-req__row">
                  <InputV2 label="Seats" required type="number" min={1} value={f.seats} onChange={(event) => set('seats')(event.target.value)} error={errs.seats} />
                  <InputV2 label="Due date" type="date" min={cairoToday()} value={f.dueDate} onChange={(event) => set('dueDate')(event.target.value)} error={errs.dueDate} />
                </div>
              </>}
              <RequisitionDepartments options={ctx?.departments} primary={f.departmentId} primaryName={deptOf(current, ctx)}
                shared={f.sharedDepartmentIds} savedShared={current.sharedDepartments}
                primaryError={errs.departmentId} sharedError={errs.sharedDepartmentIds}
                onPrimaryChange={(id) => {
                  setF((form) => ({ ...form, departmentId: id, sharedDepartmentIds: form.sharedDepartmentIds.filter((other) => other !== id) }));
                  setErrs((errors) => ({ ...errors, departmentId: undefined, sharedDepartmentIds: undefined, form: undefined }));
                }}
                onSharedChange={(ids) => {
                  setF((form) => ({ ...form, sharedDepartmentIds: ids }));
                  setErrs((errors) => ({ ...errors, sharedDepartmentIds: undefined, form: undefined }));
                }} />
              <SelectV2 label="Priority" value={f.priority} error={errs.priority} onChange={(event) => setF((form) => ({ ...form, priority: hiringPriority(event.target.value) }))}>
                <option value="Normal">Normal</option>
                <option value="Critical">Critical</option>
              </SelectV2>
              {live ? (
                <InputV2 label="Target start date (optional)" type="date" value={f.targetStartDate}
                  onChange={(event) => set('targetStartDate')(event.target.value)} error={errs.targetStartDate} />
              ) : <>
                <div className="rf2-req__row">
                  <SelectV2 label="Recruitment timing" value={f.recruitmentTiming} onChange={(event) => setF((form) => ({ ...form, recruitmentTiming: event.target.value as 'After Approval' | 'Deferred', plannedOpenDate: event.target.value === 'Deferred' ? form.plannedOpenDate : '' }))}>
                    <option value="After Approval">Open immediately after approval</option>
                    <option value="Deferred">Deferred planned opening date</option>
                  </SelectV2>
                  {f.recruitmentTiming === 'Deferred' ? (
                    <InputV2 label="Planned opening date" required type="date" min={cairoToday()} value={f.plannedOpenDate} onChange={(event) => set('plannedOpenDate')(event.target.value)} error={errs.plannedOpenDate} />
                  ) : (
                    <InputV2 label="Target start date (optional)" type="date" value={f.targetStartDate} onChange={(event) => set('targetStartDate')(event.target.value)} />
                  )}
                </div>
                <div className="rf2-req__row">
                  <SelectV2 label="Opening type" value={f.openingType} onChange={(event) => set('openingType')(event.target.value)}>
                    {OPENING_TYPES.map((t) => <option key={t} value={t}>{openingTypeLabel(t)}</option>)}
                  </SelectV2>
                  <SelectV2 label="Employment type" value={f.employmentType} onChange={(event) => set('employmentType')(event.target.value)}>
                    <option value="">Choose a type</option>
                    {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </SelectV2>
                </div>
                {f.openingType === 'Replacement' ? (
                  <InputV2
                    label="Replacement person name"
                    value={f.replacedEmployeeName}
                    onChange={(event) => set('replacedEmployeeName')(event.target.value)}
                    error={errs.replacedEmployeeName}
                    maxLength={160}
                    placeholder="Enter the name of the person being replaced"
                  />
                ) : null}
              </>}
              <RequisitionNationalities options={nationalities} selected={f.nationalityPreference} onToggle={toggleNationality} />
              {!live ? <>
                <div className="rf2-req__row">
                  <SelectV2 label="Budget status" value={f.budgetStatus} onChange={(event) => set('budgetStatus')(event.target.value)}>
                    <option value="Budgeted">Budgeted</option>
                    <option value="Unbudgeted">Unbudgeted</option>
                  </SelectV2>
                </div>
                <div className="rf2-req__row">
                  <InputV2 label="Minimum salary" type="number" min={1} value={f.budgetMin} onChange={(event) => set('budgetMin')(event.target.value)} error={errs.budgetMin} />
                  <InputV2 label="Maximum salary" type="number" min={1} value={f.budgetMax} onChange={(event) => set('budgetMax')(event.target.value)} error={errs.budgetMax} />
                </div>
                <div className="rf2-req__row">
                  <SelectV2 label="Currency" value={f.budgetCurrency} onChange={(event) => set('budgetCurrency')(event.target.value)} error={errs.budgetCurrency}>
                    {SALARY_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </SelectV2>
                  <SelectV2 label="Salary period" value={f.budgetPeriod} onChange={(event) => set('budgetPeriod')(event.target.value)}>
                    {SALARY_PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}
                  </SelectV2>
                </div>
                {roster ? (
                  <SelectV2 label="Primary recruiter" value={f.assignee} onChange={(event) => set('assignee')(event.target.value)} error={errs.assignee}>
                    <option value="">Choose a person</option>
                    {roster.map((person) => <option key={person.id} value={person.id}>{person.name}{person.detail ? ` — ${person.detail}` : ''}</option>)}
                  </SelectV2>
                ) : (
                  <div>
                    <p className="rf2-field__label">Primary recruiter</p>
                    <p>{ownerOf(current, people)}</p>
                    <p className="rf2-jtable__sub">Your reports list is not available to you, so the owner cannot be picked here.</p>
                  </div>
                )}
              </> : null}
              <TextareaV2 label="Requirements / qualifications" rows={2} value={f.qualifications} onChange={(event) => set('qualifications')(event.target.value)} error={errs.qualifications} />
              <TextareaV2 label="Notes" rows={4} value={f.notes} onChange={(event) => set('notes')(event.target.value)} error={errs.notes} />
            </>
          ) : (
            <>
              <p className="rf2-inline-note" role="status">{canEdit ? lockCopy(current) : 'Your role does not have permission to edit this requisition.'}</p>
              <dl className="rf2-req__facts">
                <div><dt>Title</dt><dd>{title}</dd></div>
                <div><dt>Site</dt><dd>{siteOf(current, ctx)}</dd></div>
                <div><dt>Seats</dt><dd>{current.requestedHeadcount}</dd></div>
                <div><dt>Due date</dt><dd>{formatDue(dueOf(current))}</dd></div>
                <div><dt>Primary recruiter</dt><dd>{ownerOf(current, people)}</dd></div>
                <div><dt>Notes</dt><dd>{current.justification?.trim() || '—'}</dd></div>
              </dl>
            </>
          )}
        </div>
        <section className="rf2-req__panel" aria-label="Change impact">
          <h3>Change impact</h3>
          <div>
            <h4 className="rf2-field__label">Editable</h4>
            {editable ? (
              <ul>{(live ? LIVE_FIELDS : FIELDS).map((name) => <li key={name}>{name}</li>)}</ul>
            ) : <p>No fields are editable while the status is {requisitionStatusText(current)}.</p>}
          </div>
          <div>
            <h4 className="rf2-field__label">Locked</h4>
            <ul>
              {(editable ? [...(live ? LIVE_LOCKED_FIELDS : []), 'Requisition ID', 'Status'] : [...FIELDS, 'Requisition ID', 'Status']).map((name) => <li key={name}>{name}</li>)}
            </ul>
          </div>
          <div aria-live="polite">
            <h4 className="rf2-field__label">Changes summary</h4>
            {changes.length === 0 ? <p>No unsaved changes.</p> : <ul>{changes.map((line) => <li key={line}>{line}</li>)}</ul>}
          </div>
          <p>{live ? 'Change seats and the due date in the hiring target. Manage recruiter assignments in Team work.' : OWNERSHIP_WARNING}</p>
        </section>
      </div>
      <div className="rf2-req__foot">
        <ButtonV2 kind="secondary" onClick={() => guardedGo(null)}>Cancel</ButtonV2>
        <ButtonV2 kind="tertiary" disabled={!editable || !dirty || busy} onClick={restore}>Reset to last saved</ButtonV2>
        <ButtonV2 loading={busy} disabled={!editable || !dirty || busy} onClick={() => void save()}>Save changes</ButtonV2>
      </div>
      <DiscardChangesDialog
        open={pendingAction !== null}
        onKeepEditing={() => setPendingAction(null)}
        onDiscard={() => {
          const action = pendingAction;
          setPendingAction(null);
          if (action?.kind === 'restore') {
            setF({ ...saved });
            setErrs({});
          } else if (action?.kind === 'leave') {
            go(action.req, action.drawer);
          }
        }}
      />
    </section>
  );
}

/** M08 — progress, ownership, and the audit for one requisition. */
export function RequisitionDetailView({ current, ctx, people, canEdit, canActivate = false, me = null, go }: RequisitionViewProps & { canActivate?: boolean; me?: { id: string; name: string } | null }) {
  const [dtab, setDtab] = useState<DetailTab>('overview');
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const title = titleOf(current, ctx);
  const due = dueOf(current);
  const filled = current.targetChip?.filled ?? 0;
  const total = current.requestedHeadcount;
  const targetLabel = due ? (current.targetChip?.label ?? `0 of ${total}`) : 'Not set';
  const canClose = current.status !== 'Cancelled' && current.status !== 'Rejected';
  const canTarget = canEditRequisitionTarget(current, canActivate);
  const closedJob = isClosedJobRequisition(current);
  const filledJob = isFilledJobRequisition(current);
  const onHoldJob = isOnHoldJobRequisition(current);
  const fillLabel = `${filled} of ${total} filled`;
  const meterMax = Math.max(total, 1);
  const meterNow = Math.min(Math.max(filled, 0), meterMax);
  const fillWidth = total > 0 ? Math.min(100, Math.round((filled / total) * 100)) : 0;
  const milestone = closedJob
    ? 'This job is closed. Its target can no longer be changed.'
    : current.status === 'Cancelled'
      ? 'This requisition is cancelled.'
      : current.status === 'Rejected'
        ? 'This requisition was declined.'
        : !due
          ? 'Next milestone: set a hiring target.'
          : filled >= total && total > 0
            ? `Next milestone: the ${total} requested seats are filled.`
            : `Next milestone: fill ${total} seats by ${formatDue(due)}.`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopyNote('Link copied.');
    } catch {
      setCopyNote('Could not copy the link.');
    }
  };

  const approvalDecisions = (current.approvals ?? []).filter((a) => a.status !== 'Pending' || a.comment);
  const latestDecision = [...approvalDecisions].reverse()[0] ?? null;

  const events: Array<{ key: string; label: string; at: string | null; detail?: string }> = [
    { key: 'created', label: 'Created', at: current.createdAt },
    { key: 'updated', label: 'Updated', at: current.updatedAt },
    ...(current.approvals ?? []).map((a) => ({
      key: `approval-${a.id}`,
      label: `Step ${a.step} (${a.roleCode}) · ${a.status}`,
      at: a.decidedAt ?? a.createdAt,
      detail: a.comment?.trim() || undefined,
    })),
    { key: 'activated', label: 'Activated', at: current.activatedAt ?? null },
  ];
  if (current.status === 'Cancelled' || current.cancelledAt) {
    events.push({ key: 'cancelled', label: 'Cancelled', at: current.cancelledAt ?? null, detail: current.cancelReason?.trim() || undefined });
  }
  const ordered = [...events].sort((a, b) => {
    if (a.at === b.at) return 0;
    if (!a.at) return 1;
    if (!b.at) return -1;
    return a.at.localeCompare(b.at);
  });

  return (
    <section className="rf2-req__view" aria-label={`Requisition ${current.requestCode}`}>
      <div className="rf2-req__nav">
        <p className="rf2-crumbs">
          <button type="button" className="rf2-link" onClick={() => go(null)}>Requisitions</button>
          {' / '}
          <span aria-current="page">{current.requestCode}</span>
        </p>
        <ButtonV2 kind="secondary" size="sm" icon={<ArrowLeft />} onClick={() => go(null)}>Back to requisitions</ButtonV2>
      </div>
      <div className="rf2-req__hero">
        <div className="rf2-req__hero-top">
          <div className="rf2-req__hero-title">
            <span className="rf2-reqs__tile" data-tone="info" aria-hidden="true"><ClipboardList /></span>
            <div>
              <h2>{title}</h2>
              <p className="rf2-jtable__sub">{current.requestCode} · {siteOf(current, ctx)}</p>
            </div>
            <StatusChip tone={requisitionStatusTone(current)} label={requisitionStatusText(current)} />
          </div>
          <div className="rf2-req__actions">
            {current.status === 'Pending Approval' && (!me || (current.requesterId !== me.id && current.submittedById !== me.id)) ? (
              <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={`/my-work?tab=waiting&approval=${encodeURIComponent(current.id)}`}>Review approval</Link>
            ) : null}
            {canEdit && (isEditable(current.status) || isLiveEditable(current)) ? <ButtonV2 kind="secondary" onClick={() => go(current.id, 'edit')}>Edit requisition</ButtonV2> : null}
            {canTarget ? <ButtonV2 kind="secondary" onClick={() => go(current.id, 'target')}>{due ? 'Edit target' : 'Add target'}</ButtonV2> : null}
            <ButtonV2 kind="tertiary" icon={<Copy />} onClick={() => void copyLink()}>Copy link</ButtonV2>
            {canClose ? <ButtonV2 kind="danger-outline" onClick={() => go(current.id)}>Close / cancel requisition</ButtonV2> : null}
          </div>
        </div>
        <ol className="rf2-decide__steps rf2-decide__steps--4 rf2-req__stepper" aria-label="Requisition lifecycle">
          <li data-state={current.status === 'Draft' ? 'current' : 'done'}><FileText aria-hidden="true" /> 1. Draft</li>
          <li
            data-state={
              current.status === 'Pending Approval' ? 'current'
                : current.status === 'Rejected' ? 'danger'
                : current.status === 'Changes Requested' ? 'warning'
                : current.status === 'Draft' ? 'later'
                : 'done'
            }
          >
            {current.status === 'Rejected' ? <XCircle aria-hidden="true" /> : current.status === 'Changes Requested' ? <AlertCircle aria-hidden="true" /> : <Clock aria-hidden="true" />}
            {current.status === 'Rejected' ? '2. Declined' : current.status === 'Changes Requested' ? '2. Changes requested' : '2. Approval'}
          </li>
          <li data-state={current.status === 'Approved' || current.status === 'Converted to Vacancy' ? 'done' : 'later'}><ShieldCheck aria-hidden="true" /> 3. Approved</li>
          <li
            data-state={
              closedJob ? 'done'
                : onHoldJob ? 'warning'
                : current.status === 'Converted to Vacancy' ? 'done'
                : 'later'
            }
          >
            <CheckCircle2 aria-hidden="true" />{' '}
            {closedJob ? '4. Job closed' : filledJob ? '4. Filled' : onHoldJob ? '4. Job on hold' : '4. Live job'}
          </li>
        </ol>
        <dl className="rf2-req__facts">
          <div><dt><FileText aria-hidden="true" /> ID</dt><dd>{current.requestCode}</dd></div>
          <div><dt><MapPin aria-hidden="true" /> Site</dt><dd>{siteOf(current, ctx)}</dd></div>
          <div><dt><Users aria-hidden="true" /> Requested seats</dt><dd>{total} requested seats</dd></div>
          <div><dt><Target aria-hidden="true" /> Fill progress</dt><dd>{fillLabel}</dd></div>
          <div><dt><CalendarDays aria-hidden="true" /> Due</dt><dd>{formatDue(due)}</dd></div>
          <div><dt><Users aria-hidden="true" /> Primary recruiter</dt><dd>{ownerOf(current, people)}</dd></div>
          <div><dt><CheckCircle2 aria-hidden="true" /> Target</dt><dd>{targetLabel}</dd></div>
          {/* Meeting notes 2026-11-25 (items 1–2): approvers see the opening kind, hiring type, reason and preference. */}
          <div><dt><Briefcase aria-hidden="true" /> Opening type</dt><dd>{openingTypeLabel(current.openingType)}</dd></div>
          {current.openingType === 'Replacement' && (current.replacedEmployeeName?.trim() || current.replacedEmployee?.name) ? (
            <div><dt><Users aria-hidden="true" /> Replacing</dt><dd>{current.replacedEmployeeName?.trim() || current.replacedEmployee?.name}</dd></div>
          ) : null}
          <div><dt><Building2 aria-hidden="true" /> Employment type</dt><dd>{current.employmentType ?? '—'}</dd></div>
          {current.reason ? <div><dt><ClipboardList aria-hidden="true" /> Opening reason</dt><dd>{current.reason}</dd></div> : null}
          <div><dt>Priority</dt><dd><StatusChip tone={hiringPriority(current.criticality) === 'Critical' ? 'danger' : 'neutral'} label={hiringPriority(current.criticality)} /></dd></div>
          {deptOf(current, ctx) ? <div><dt>Department</dt><dd>{deptOf(current, ctx)}</dd></div> : null}
          {current.sharedDepartments?.length ? <div><dt>Shared departments</dt><dd>{current.sharedDepartments.map(({ name }) => name).join(', ')}</dd></div> : null}
          <div><dt><CircleDollarSign aria-hidden="true" /> Salary range</dt><dd>{formatSalaryRange(current)}</dd></div>
          <div><dt><Globe2 aria-hidden="true" /> Nationality preference</dt><dd>{(current.nationalityPreference ?? []).length ? current.nationalityPreference!.join(', ') : 'None — soft preference only'}</dd></div>
        </dl>
      </div>
      {copyNote ? <p className="rf2-jtable__sub" role="status">{copyNote}</p> : null}
      {(current.status === 'Changes Requested' || current.status === 'Rejected') ? (
        <div className="rf2-req__callout" data-tone={current.status === 'Rejected' ? 'danger' : 'warning'} role="status">
          <span className="rf2-req__callout-icon" aria-hidden="true">
            {current.status === 'Rejected' ? <XCircle /> : <AlertCircle />}
          </span>
          <div className="rf2-req__callout-body">
            <p className="rf2-req__callout-title">
              <strong>{current.status === 'Changes Requested' ? 'Changes requested by approver' : 'Requisition declined by approver'}</strong>
              {latestDecision?.comment ? `: ${latestDecision.comment}` : ''}
            </p>
            <p className="rf2-req__callout-next">
              {current.status === 'Changes Requested'
                ? 'Next action: update the requisition fields and resubmit for approval.'
                : 'Next action: review the reason and create a new requisition if needed.'}
            </p>
          </div>
        </div>
      ) : null}
      <TabsV2
        ariaLabel="Requisition details"
        activeKey={dtab}
        onChange={(key) => { if (isTab(key)) setDtab(key); }}
        items={[
          { key: 'overview', label: 'Overview', controls: 'req-detail-panel' },
          { key: 'progress', label: 'Hiring progress', controls: 'req-detail-panel' },
          { key: 'ownership', label: 'Team & ownership', controls: 'req-detail-panel' },
          { key: 'activity', label: 'Activity & approvals', controls: 'req-detail-panel' },
        ]}
      />
      <div role="tabpanel" id="req-detail-panel" aria-labelledby={`rf2-tab-${dtab}`}>
        {dtab === 'overview' ? (
          <div className="rf2-req__split">
            <section className="rf2-req__panel" aria-labelledby="req-details-h">
              <h3 id="req-details-h">Details</h3>
              <dl className="rf2-req__facts rf2-req__facts--compact">
                <div><dt>Title</dt><dd>{title}</dd></div>
                <div><dt>ID</dt><dd>{current.requestCode}</dd></div>
                <div><dt>Site</dt><dd>{siteOf(current, ctx)}</dd></div>

                <div><dt>Seats</dt><dd>{total} requested seats</dd></div>
                <div><dt>Due</dt><dd>{formatDue(due)}</dd></div>
                <div><dt>Status</dt><dd>{requisitionStatusText(current)}</dd></div>
                <div><dt>Primary recruiter</dt><dd>{ownerOf(current, people)}</dd></div>
                <div className="rf2-req__fact--wide"><dt>Notes</dt><dd>{current.justification?.trim() || '—'}</dd></div>
              </dl>
            </section>
            <section className="rf2-req__panel rf2-req__target-panel" aria-labelledby="req-target-h">
              <div className="rf2-req__target-head">
                <h3 id="req-target-h">Target</h3>
                <StatusChip tone={due ? 'info' : 'neutral'} label={due ? formatDue(due) : 'Not set'} />
              </div>
              <p className="rf2-req__target-line">Current target: <strong>{due ? `${filled} of ${total} by ${formatDue(due)}` : 'Not set'}</strong></p>
              <p id="req-fill-label" className="rf2-req__target-meta">{fillLabel}</p>
              <div className="rf2-req__meter" role="meter" aria-valuemin={0} aria-valuemax={meterMax} aria-valuenow={meterNow} aria-labelledby="req-fill-label">
                <span aria-hidden="true" style={{ width: `${fillWidth}%` }} />
              </div>
              <p className="rf2-req__target-meta">{milestone}</p>
              {canTarget ? (
                <div className="rf2-req__target-act">
                  <ButtonV2 kind="secondary" size="sm" icon={<Target />} onClick={() => go(current.id, 'target')}>{due ? 'Edit target' : 'Add target'}</ButtonV2>
                </div>
              ) : null}
            </section>
          </div>
        ) : null}
        {dtab === 'progress' ? (
          <div className="rf2-req__panel">
            <h3>Hiring progress</h3>
            <p>{fillLabel}</p>
            <ul className="rf2-req__stages" aria-label="Stage counts">
              {STAGES.map((stage) => (
                <li key={stage}>
                  <span className="rf2-req__stage-n">0</span>
                  <span>{stage}</span>
                </li>
              ))}
            </ul>
            <p>No stage breakdown is loaded. These counts are 0. Percentages are not estimated.</p>
          </div>
        ) : null}
        {dtab === 'ownership' ? (
          <div className="rf2-req__panel">
            <h3>Team & ownership</h3>
            <dl className="rf2-req__facts">
              <div><dt>Requisition / Job owner</dt><dd>{ownerOf(current, people)}</dd></div>
              <div><dt>Requester</dt><dd>{requesterOf(current, people, me)}</dd></div>
            </dl>
            <p>The requisition and job owner is who Open jobs and the hiring target follow. Each open candidate application file keeps its own primary recruiter. Changing the owner here updates the job. Move an open file from Team work when its primary recruiter should change.</p>
            <p><Link className="rf2-link" to="/my-work">Team work</Link></p>
          </div>
        ) : null}
        {dtab === 'activity' ? (
          <div className="rf2-req__panel">
            <h3>Activity & approvals</h3>
            <ol className="rf2-req__audit" aria-label="Activity and approvals">
              {ordered.map((event) => (
                <li key={event.key}>
                  <span>{event.label}</span>
                  <span>
                    {event.at ? <time dateTime={event.at}>{formatStamp(event.at)}</time> : event.key === 'activated' ? 'Not activated' : '—'}
                    {event.detail ? ` · ${event.detail}` : ''}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </div>
    </section>
  );
}
