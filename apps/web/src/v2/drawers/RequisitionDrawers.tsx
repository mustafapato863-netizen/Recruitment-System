import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { hiringPriority, type HiringPriority, type ParsedJdPreview } from '@recruitflow/contracts';
import { Link } from 'react-router-dom';
import { BadgeCheck, Briefcase, CalendarDays, ChevronDown, Circle, CircleCheck, ClipboardList, Clock, FileSearch, FileText, Info, MapPin, Play, Plus, RotateCcw, Save, Tags, Target, Upload, UsersRound, Wallet, X } from 'lucide-react';
import { ButtonV2, DangerConfirmButton, DiscardChangesDialog, DrawerV2, InputV2, SelectV2, StatusChip, TextareaV2 } from '../../components/v2';
import { getApi, postApi } from '../../api/client';
import { hasRequirementText, parseJobDescriptionFile } from '../../utils/jdParser';
import { domainError } from '../api/gates';
import { RequisitionDepartments } from '../components/RequisitionDepartments';
import { RequisitionNationalities } from './RequisitionNationalities';
import { jobReasons, OTHER_REASON } from '../api/jobs';
import {
  activateRequisition, approveRequisition, canActivateDraft, cancelRequisition, createRequisition, declineRequisition, deptOf, draftActivateRefused, dueOf, fetchCancelImpact, fetchNationalities, formatDue, isClosedJobRequisition, isEditable, isFilledJobRequisition, isLiveEditable, openingTypeLabel, previewRequisitionJdFile, reqError, requestRequisitionChanges, requisitionStatusText, requisitionStatusTone, SALARY_CURRENCIES, SALARY_PERIODS, STATUS_LABEL, STATUS_TONE, submitRequisition,
  TARGET_UPDATE_LIVE, titleOf, updateRequisition, updateTarget, uploadRequisitionJd, EMPLOYMENT_TYPES, OPENING_TYPES, type CancellationImpact, type Person, type ReqContext, type ReqFields, type Requisition,
} from '../api/requisitions';

type Errs = Partial<Record<'positionId' | 'branchId' | 'seats' | 'dueDate' | 'plannedOpenDate' | 'targetStartDate' | 'assignee' | 'grade' | 'reason' | 'notes' | 'departmentId' | 'sharedDepartmentIds' | 'form' | 'openingType' | 'replacedEmployeeName' | 'employmentType' | 'budgetStatus' | 'budgetMin' | 'budgetMax' | 'budgetCurrency' | 'budgetPeriod' | 'qualifications' | 'minExperience' | 'approvalManagerMissing', string>>;
/** reqError → drawer errors: inline field messages (#23) plus whatever the banner keeps. */
type ReqForm = {
  positionId: string; branchId: string; seats: string; dueDate: string; recruitmentTiming: 'After Approval' | 'Deferred'; plannedOpenDate: string; targetStartDate: string;
  departmentId: string; sharedDepartmentIds: string[]; priority: HiringPriority; gradeId: string; assignee: string; notes: string; qualifications: string; jobSummary: string; responsibilities: string;
  requiredSkills: string[]; requiredCertifications: string[]; minExperience: string; jdLanguages: string;
  openingType: string; replacedEmployeeName: string; employmentType: string; nationalityPreference: string[];
  budgetStatus: string; budgetMin: string; budgetMax: string; budgetCurrency: string; budgetPeriod: string;
};
const formFromJson = (raw: string): ReqForm => {
  const value: unknown = JSON.parse(raw);
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const text = (key: keyof ReqForm) => typeof record[key] === 'string' ? record[key] : '';
  const list = (key: keyof ReqForm) => Array.isArray(record[key]) ? (record[key] as unknown[]).filter((v): v is string => typeof v === 'string') : [];
  return {
    positionId: text('positionId'), branchId: text('branchId'), seats: text('seats'), dueDate: text('dueDate'),
    recruitmentTiming: record.recruitmentTiming === 'Deferred' ? 'Deferred' : 'After Approval',
    plannedOpenDate: text('plannedOpenDate'), targetStartDate: text('targetStartDate'),
    departmentId: text('departmentId'), sharedDepartmentIds: list('sharedDepartmentIds'), priority: hiringPriority(text('priority')), gradeId: text('gradeId'), assignee: text('assignee'), notes: text('notes'),
    qualifications: text('qualifications'), jobSummary: text('jobSummary'), responsibilities: text('responsibilities'),
    requiredSkills: uniqueRequirements(list('requiredSkills')), requiredCertifications: uniqueRequirements(list('requiredCertifications')), minExperience: text('minExperience'), jdLanguages: text('jdLanguages'),
    openingType: text('openingType') || 'New position', replacedEmployeeName: text('replacedEmployeeName'), employmentType: text('employmentType'),
    nationalityPreference: list('nationalityPreference'),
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
  canActivate: boolean;
  /** VACANCY_REQUEST_APPROVE: decide a pending requisition. */
  canDecide?: boolean;
  /** The signed-in Manager (own-draft activation). */
  meId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
  initialExtract?: boolean;
  presentation?: 'page' | 'drawer';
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

function uniqueRequirements(values: string[]) {
  const clean = values.map((value) => value.trim()).filter(hasRequirementText);
  return [...new Map(clean.map((name) => [name.toLowerCase(), name])).values()];
}

function RequisitionSection({ title, heading: Heading, tone, icon, children }: {
  title: string; heading: 'h2' | 'h3'; tone: 'blue' | 'green' | 'amber' | 'neutral'; icon: ReactNode; children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="rf2-req__section" aria-labelledby={id} data-tone={tone}>
      <header className="rf2-req__section-head">
        <span className="rf2-req__section-icon" aria-hidden="true">{icon}</span>
        <Heading className="rf2-req__extract-title" id={id}>{title}</Heading>
      </header>
      {children}
    </section>
  );
}

function RequirementTags({ type, values, onChange, disabled }: { type: 'skill' | 'certification'; values: string[]; onChange: (values: string[]) => void; disabled: boolean }) {
  const [entry, setEntry] = useState('');
  const canAdd = hasRequirementText(entry) && values.length < 100;
  const add = () => {
    if (!canAdd) return;
    onChange(uniqueRequirements([...values, entry]));
    setEntry('');
  };
  const skill = type === 'skill';
  const label = skill ? 'Required skills' : 'Required certifications and licences';
  return (
    <fieldset className="rf2-req__extract-skills-block" data-tone={skill ? 'blue' : 'green'}>
      <legend className="rf2-req__extract-skills-label"><span>{skill ? <Tags size={15} aria-hidden="true" /> : <BadgeCheck size={15} aria-hidden="true" />}{label}</span></legend>
      {values.length ? <ul className="rf2-req__extract-skills-list" aria-label={label}>
        {values.map((value) => (
          <li key={value} className="rf2-req__extract-chip">
            {value}
            {!disabled ? <button type="button" className="rf2-req__extract-chip-del" aria-label={`Remove ${type} ${value}`} onClick={() => onChange(values.filter((item) => item !== value))}><X size={14} aria-hidden="true" /></button> : null}
          </li>
        ))}
      </ul> : <p className="rf2-jtable__sub">None listed.</p>}
      {!disabled ? <div className="rf2-req__extract-add-row">
        <input className="rf2-req__extract-add-input" aria-label={`Add ${type}`} placeholder={`Add ${type}…`} maxLength={120} value={entry} onChange={(event) => setEntry(event.target.value)} onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); add(); }
        }} />
        <ButtonV2 kind="secondary" size="sm" icon={<Plus size={14} />} disabled={!canAdd} onClick={add}>Add {type}</ButtonV2>
      </div> : null}
    </fieldset>
  );
}

/** Requisition: draft activation, resubmit after changes, approval decision, and cancellation once commitments are resolved. */
export function RequisitionDrawer({ req, ctx, people, canActivate, canDecide = false, meId, onClose, onDone, initialExtract = false, presentation = 'drawer' }: ReqDrawerProps) {
  const editable = !req || isEditable(req.status);
  const [f, setF] = useState<ReqForm>({
    positionId: req?.positionId ?? '', branchId: req?.branchId ?? '', seats: String(req?.requestedHeadcount ?? 1),
    dueDate: req ? dueOf(req) ?? '' : '',
    recruitmentTiming: req?.recruitmentTiming === 'Deferred' ? 'Deferred' : 'After Approval',
    plannedOpenDate: req?.plannedOpenDate ? req.plannedOpenDate.slice(0, 10) : '',
    targetStartDate: req?.targetStartDate ? req.targetStartDate.slice(0, 10) : '',
    departmentId: req?.departmentId ?? '', sharedDepartmentIds: req?.sharedDepartmentIds ?? [], priority: hiringPriority(req?.criticality), gradeId: req?.gradeId ?? '', assignee: req?.assignedEmployeeId ?? req?.primaryRecruiter?.id ?? '', notes: req?.justification ?? '',
    qualifications: req?.qualifications ?? '',
    jobSummary: req?.jobSummary ?? '', responsibilities: req?.responsibilities ?? '',
    requiredSkills: uniqueRequirements(req?.jdCriteria?.mustHaveSkills?.map((item) => item.name) ?? []),
    requiredCertifications: uniqueRequirements(req?.jdCriteria?.requiredCertifications ?? []),
    minExperience: req?.jdCriteria?.minExperienceYears != null ? String(req.jdCriteria.minExperienceYears) : '',
    jdLanguages: req?.jdCriteria?.languages?.map((item) => item.language).join(', ') ?? '',
    openingType: req?.openingType ?? 'New position', replacedEmployeeName: req?.replacedEmployeeName ?? req?.replacedEmployee?.name ?? '', employmentType: req?.employmentType ?? '',
    nationalityPreference: req?.nationalityPreference ?? [],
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
  const [nationalities, setNationalities] = useState<string[] | null>();

  // JD Extraction state
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [uploadedJdFile, setUploadedJdFile] = useState<File | null>(null);
  const [reviewingJd, setReviewingJd] = useState(Boolean(req?.jdCriteria || req?.qualifications || req?.jobSummary || req?.responsibilities));
  const [extractedTitle, setExtractedTitle] = useState('');
  const [jdParserSource, setJdParserSource] = useState<'nvidia' | 'local' | null>(
    (req?.jdCriteria as { parserSource?: 'nvidia' | 'local' } | null)?.parserSource ?? null,
  );
  const [syncSkillsToMasterData, setSyncSkillsToMasterData] = useState(false);
  const draftIdRef = useRef(req?.id);
  const attachedFileRef = useRef<File | null>(null);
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
    fetchNationalities().then((r) => live && setNationalities(r)).catch(() => live && setNationalities(null));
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
  const set = (k: Exclude<keyof ReqForm, 'nationalityPreference' | 'requiredSkills' | 'requiredCertifications' | 'priority' | 'sharedDepartmentIds'>) => (v: string) => { setF((x) => ({ ...x, [k]: v })); setErrs((e) => ({ ...e, [k === 'seats' ? 'seats' : k === 'assignee' ? 'assignee' : k === 'gradeId' ? 'grade' : k]: undefined, form: undefined })); };
  /** Meeting notes 2026-11-25 (item 2): toggle one preferred nationality. */
  const toggleNationality = (name: string) => {
    setF((x) => ({ ...x, nationalityPreference: x.nationalityPreference.includes(name) ? x.nationalityPreference.filter((n) => n !== name) : [...x.nationalityPreference, name] }));
  };
  const title = req ? titleOf(req, ctx) : ctx?.positions.find((p) => p.id === f.positionId)?.title ?? 'New requisition';
  const heading = presentation === 'page' ? req ? 'Edit job requirements' : 'New requisition' : title;
  const SectionHeading = presentation === 'page' ? 'h2' : 'h3';
  const departments = ctx?.departments;
  const seats = Number(f.seats);

  const processJdFile = async (file: File) => {
    setExtracting(true);
    setExtractError(null);
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a document up to 10 MB.');
      let parsed: ParsedJdPreview | null = null;
      try {
        const remote = await previewRequisitionJdFile(file);
        if (remote && typeof remote === 'object' && ('requiredSkills' in remote || 'rawText' in remote)) {
          parsed = remote;
        }
      } catch {
        // Fallback to local parser when backend preview is unavailable (e.g. offline tests)
      }
      if (!parsed) {
        parsed = { ...(await parseJobDescriptionFile(file)), parserSource: 'local' };
      }
      setJdParserSource(parsed.parserSource ?? 'local');
      const match = <T extends { id: string },>(items: T[] | undefined, value: string, label: (item: T) => string) => {
        const term = value.trim().toLowerCase();
        if (!term || !items) return '';
        const exact = items.find((item) => label(item).toLowerCase() === term);
        if (exact) return exact.id;
        const partial = items.filter((item) => {
          const name = label(item).toLowerCase();
          return term.includes(name) || name.includes(term);
        });
        return partial.length === 1 ? partial[0].id : '';
      };
      setF((previous) => {
        const departmentId = previous.departmentId || match(departments, parsed.department, (item) => item.name);
        return {
          ...previous,
          positionId: previous.positionId || match(ctx?.positions, parsed.title, (item) => item.title),
          branchId: previous.branchId || match(ctx?.branches, parsed.location, (item) => item.name),
          departmentId,
          sharedDepartmentIds: previous.sharedDepartmentIds.filter((id) => id !== departmentId),
          jobSummary: previous.jobSummary || parsed.jobSummary.trim().slice(0, 500),
          responsibilities: previous.responsibilities || parsed.responsibilities.trim().slice(0, 5000),
          qualifications: previous.qualifications || parsed.qualifications.trim().slice(0, 5000),
          requiredSkills: uniqueRequirements([...previous.requiredSkills, ...parsed.requiredSkills]).slice(0, 100),
          requiredCertifications: uniqueRequirements([...previous.requiredCertifications, ...parsed.requiredCertifications]).slice(0, 100),
          minExperience: previous.minExperience || (parsed.minExperienceYears != null ? String(parsed.minExperienceYears) : ''),
          jdLanguages: previous.jdLanguages || parsed.languages.join(', '),
        };
      });
      setUploadedJdFile(file);
      setExtractedTitle(parsed.title);
      setReviewingJd(true);
    } catch (err: unknown) {
      setExtractError(err instanceof Error ? err.message : 'Could not read the job description.');
    } finally {
      setExtracting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const syncSkillsIfRequested = async () => {
    if (syncSkillsToMasterData && f.requiredSkills.length > 0) {
      try {
        const existingRes = await getApi<Array<{ name: string }>>('/master-data/catalog/skills');
        const existingNames = new Set(
          Array.isArray(existingRes) ? existingRes.map((i) => i.name.toLowerCase()) : [],
        );
        const newSkills = f.requiredSkills.filter((s) => !existingNames.has(s.toLowerCase()));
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

  const saveDraftFields = async (body: ReqFields) => {
    const id = draftIdRef.current;
    const saved = id ? await updateRequisition(id, body) : await createRequisition(body);
    const savedId = saved?.id ?? id;
    if (!savedId) throw new Error('The requisition could not be saved.');
    draftIdRef.current = savedId;
    if (uploadedJdFile && attachedFileRef.current !== uploadedJdFile) {
      try {
        await uploadRequisitionJd(savedId, uploadedJdFile);
        attachedFileRef.current = uploadedJdFile;
      } catch {
        throw new Error('The draft was saved. The JD attachment could not be uploaded. Try again to attach it.');
      }
    }
    await syncSkillsIfRequested();
    return savedId;
  };

  const fields = (mode: 'draft' | 'submit' | 'activate'): ReqFields | null => {
    if (extracting) return null;
    const e: Errs = {};
    const minExperience = f.minExperience.trim() ? Number(f.minExperience) : null;
    if (minExperience !== null && (!Number.isInteger(minExperience) || minExperience < 0 || minExperience > 50)) {
      e.minExperience = 'Enter a whole number from 0 to 50.';
    }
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
    setErrs(e);
    if (Object.keys(e).length) return null;
    const hasSalary = minVal !== null || maxVal !== null;
    return {
      ...(!req || f.departmentId !== (req.departmentId ?? '') ? { departmentId: f.departmentId || null } : {}),
      ...(!req || JSON.stringify(f.sharedDepartmentIds) !== JSON.stringify(req.sharedDepartmentIds ?? []) ? { sharedDepartmentIds: f.sharedDepartmentIds } : {}),
      ...(!req || f.priority !== hiringPriority(req.criticality) ? { criticality: f.priority } : {}),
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
      jobSummary: f.jobSummary.trim() || null,
      responsibilities: f.responsibilities.trim() || null,
      ...(reviewingJd ? { reviewedRequirements: {
        requiredSkills: f.requiredSkills,
        requiredCertifications: f.requiredCertifications,
        minExperienceYears: minExperience,
        languages: uniqueRequirements(f.jdLanguages.split(/[,;\n]/)).slice(0, 30),
      } } : {}),
      employmentType: f.employmentType || null,
      openingType: f.openingType,
      // Ticket 03: omit replacedEmployeeId for Replacement so existing historical values stay intact on edit.
      ...(f.openingType === 'New position'
        ? { replacedEmployeeId: null, replacedEmployeeName: null }
        : { replacedEmployeeName: f.replacedEmployeeName.trim() || null }),
      nationalityPreference: f.nationalityPreference,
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
      await saveDraftFields(body);
      onDone(`${title} saved as a draft.`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const submitForApproval = async () => {
    const body = fields('submit'); if (!body) return;
    setBusy('submit');
    try {
      const targetId = await saveDraftFields(body);
      await submitRequisition(targetId);
      onDone(`${title} submitted for approval.`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const activate = async () => {
    if (draftActivate) {
      const body = fields('activate'); if (!body) return;
      if (!f.assignee) { setErrs({ assignee: 'Pick the primary recruiter who will own the job.' }); return; }
      setBusy('activate');
      let id = draftIdRef.current;
      try {
        id = await saveDraftFields(body);
        await activateRequisition(id, f.assignee);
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
      const rejected = r?.rejectedApplications ?? 0;
      const rejectedCopy = rejected ? `${rejected} open file${rejected === 1 ? '' : 's'} rejected.` : '';
      const detail = r?.closedJob
        ? `Its job was closed${rejected ? ` and ${rejected} open file${rejected === 1 ? '' : 's'} rejected` : ''}.`
        : rejectedCopy;
      onDone(`${req.requestCode} cancelled.${detail ? ` ${detail}` : ''}`);
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const resubmit = async () => {
    if (!req) return;
    const body = fields('submit'); if (!body) return;
    setBusy('submit');
    try {
      await submitRequisition(await saveDraftFields(body));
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
    : req && isClosedJobRequisition(req)
      ? 'This job is already closed. Cancelling rejects any remaining open files ("Requisition cancelled"). Joined hires and history stay.'
      : status === 'Converted to Vacancy'
        ? 'Cancelling closes the live job and rejects its open files ("Requisition cancelled"). Joined hires and history stay.'
        : 'Status becomes Cancelled. Nothing is deleted.';
  const cancelHint = `${closeReasons ? 'From the Close reasons list. ' : ''}${cancelDetail}`;
  const checklist = [
    { label: 'Title selected', done: Boolean(f.positionId) },
    { label: 'Site selected', done: Boolean(f.branchId) },
    { label: 'Seats >= 1', done: Number.isInteger(seats) && seats >= 1 },
    { label: 'Due date set', done: Boolean(f.dueDate) },
    { label: 'Salary range', done: Boolean(f.budgetMin.trim() && f.budgetMax.trim() && Number(f.budgetMin) > 0 && Number(f.budgetMax) >= Number(f.budgetMin)) },
    { label: 'Primary recruiter selected', done: Boolean(f.assignee) },
  ];
  const doneCount = checklist.filter((item) => item.done).length;
  // A Draft with a due date activates directly for managers with VACANCY_MANAGE; employees submit for manager approval.
  const draftActivate = editable && canActivate && canActivateDraft(req, meId, f.dueDate || null);
  const primary = canActOnPending
    ? <ButtonV2 icon={<CircleCheck />} loading={busy === 'approve'} disabled={!!busy} onClick={() => void decide('approve')}>Approve</ButtonV2>
    : changesRequested
      ? <ButtonV2 loading={busy === 'submit'} disabled={!!busy || extracting || !f.dueDate} onClick={() => void resubmit()}>Resubmit</ButtonV2>
      : editable && !canActivate
        ? <ButtonV2 loading={busy === 'submit'} disabled={!!busy || extracting} onClick={() => void submitForApproval()}>Submit for approval</ButtonV2>
        : editable
          ? <ButtonV2 icon={<Play />} loading={busy === 'activate'} disabled={!!busy || extracting || !f.dueDate} onClick={() => void activate()} aria-describedby={!f.dueDate ? 'req-due-why' : undefined}>Activate job</ButtonV2>
          : approved && canActivate
            ? <ButtonV2 icon={<Play />} loading={busy === 'activate'} disabled={!!busy} onClick={() => void activate()}>Activate job</ButtonV2>
            : <ButtonV2 onClick={onClose}>Close</ButtonV2>;
  const secondary = editable
    ? <ButtonV2 kind="secondary" icon={<Save />} loading={busy === 'save'} disabled={!!busy || extracting} onClick={() => void save()}>Save draft</ButtonV2>
    : approved || canActOnPending ? <ButtonV2 kind="secondary" onClick={onClose}>Close</ButtonV2> : null;

  return (
    <>
    <DrawerV2 open presentation={presentation} closeLabel={presentation === 'page' ? 'Back to requisitions' : undefined}
      onClose={requestClose} kicker={`Requisition${req ? ` · ${req.requestCode}` : ''} · ${req ? requisitionStatusText(req) : STATUS_LABEL[status]}`} title={heading}
      titleIcon={presentation === 'page' ? <ClipboardList /> : undefined}
      subtitle={presentation === 'page' ? (req ? title : 'Import a job description or enter the requirements yourself.') : undefined}
      primaryAction={primary} secondaryAction={secondary}>
      <div className={`rf2-drawer-form rf2-req${presentation === 'page' ? ' rf2-requisition-editor' : ''}`}>
        {errs.approvalManagerMissing ? (
          <div className="rf2-form-error" role="alert">
            <p>{errs.approvalManagerMissing}</p>
            <p><Link className="rf2-link" to="/users">Assign reporting manager in Users &amp; Access</Link></p>
          </div>
        ) : null}
        {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
        {presentation === 'drawer' ? <p className="rf2-jtable__sub">One record for the request and its hiring goal.</p> : null}
        {req && presentation === 'drawer' ? <p className="rf2-jtable__sub"><Link className="rf2-link" to={`/vacancy-requests?req=${encodeURIComponent(req.id)}&drawer=detail`}>Open full requisition details</Link></p> : null}
        {!req ? (
          <section className="rf2-req__progress" aria-label="Requisition progress">
            <details>
              <summary className="rf2-req__progress-head">
                <span className="rf2-req__progress-title"><ClipboardList size={18} aria-hidden="true" /><span>Requisition checklist</span></span>
                <StatusChip tone={doneCount === checklist.length ? 'success' : 'info'} label={`${doneCount} of ${checklist.length} requirements ready`} />
                <ChevronDown className="rf2-req__progress-chevron" size={16} aria-hidden="true" />
              </summary>
              <ul>
                {checklist.map(({ label, done }) => <li key={label} data-state={done ? 'done' : 'needed'}>
                  {done ? <CircleCheck size={14} aria-hidden="true" /> : <Circle size={14} aria-hidden="true" />}
                  <span>{done ? 'Done' : 'Needed'} — {label}</span>
                </li>)}
              </ul>
            </details>
            {JSON.stringify(f) !== initial ? <ButtonV2 kind="tertiary" size="sm" icon={<RotateCcw />} onClick={() => { setF(formFromJson(initial)); setUploadedJdFile(null); setExtractedTitle(''); setExtractError(null); setReviewingJd(false); setErrs({}); }}>Reset form</ButtonV2> : null}
            <progress className="rf2-req__progress-meter" aria-label="Requisition requirements completed" max={checklist.length} value={doneCount} data-complete={doneCount === checklist.length ? 'true' : undefined} />
          </section>
        ) : null}
        <div className="rf2-requisition-editor__layout">
        {editable || reviewingJd ? <div className="rf2-requisition-editor__jd">
        {editable ? (
          <section className="rf2-req__extract" aria-label="Import a job description">
            <div className="rf2-req__extract-head">
              <div className="rf2-req__extract-title-group">
                <span className="rf2-req__extract-icon-badge" aria-hidden="true"><FileSearch size={18} /></span>
                <div><SectionHeading className="rf2-req__extract-title">Import a job description</SectionHeading><p className="rf2-jtable__sub">Searchable PDF, Word or text · up to 10 MB</p></div>
              </div>
              <input ref={fileInputRef} type="file" accept=".docx,.pdf,.txt" className="rf2-sr-only" id="req-jd-file-input" aria-label="Upload Job Description document" tabIndex={-1} disabled={extracting || !!busy} onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void processJdFile(file);
              }} />
              <ButtonV2 kind="secondary" icon={<Upload />} loading={extracting} disabled={!!busy} onClick={() => fileInputRef.current?.click()}>
                {uploadedJdFile ? 'Change document' : 'Upload JD'}
              </ButtonV2>
            </div>
            <div className={`rf2-req__dropzone${dragOver ? ' rf2-req__dropzone--active' : ''}`} data-ready={uploadedJdFile && !extracting ? 'true' : undefined}
              onDragOver={(event) => { event.preventDefault(); if (!extracting && !busy) setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragOver(false);
                const file = event.dataTransfer.files?.[0];
                if (file && !extracting && !busy) void processJdFile(file);
              }}>
              {extracting ? <span role="status">Reading job requirements…</span>
                : uploadedJdFile ? <span><CircleCheck size={16} aria-hidden="true" /> {uploadedJdFile.name} ready to review</span>
                  : <span>Drop a file here to fill the job requirements.</span>}
              {!reviewingJd ? <ButtonV2 kind="tertiary" size="sm" disabled={extracting || !!busy} onClick={() => setReviewingJd(true)}>Enter requirements manually</ButtonV2> : null}
            </div>
            {extractError ? <p className="rf2-form-error" role="alert">{extractError}</p> : null}
          </section>
        ) : null}
        {reviewingJd ? (
          <section className="rf2-req__review" aria-labelledby="req-jd-review">
            <div className="rf2-req__extract-title-group">
              <span className="rf2-req__section-icon" aria-hidden="true"><ClipboardList size={18} /></span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <SectionHeading className="rf2-req__extract-title" id="req-jd-review">Job requirements</SectionHeading>
                  {jdParserSource ? (
                    <StatusChip
                      tone={jdParserSource === 'nvidia' ? 'info' : 'warning'}
                      label={jdParserSource === 'nvidia' ? 'NVIDIA AI' : 'Local Extractor'}
                    />
                  ) : null}
                </div>
                {editable ? <p className="rf2-jtable__sub">Review these fields before saving. They carry over to the job when it’s activated.</p> : null}
              </div>
            </div>
            {extractedTitle ? <p className="rf2-req__document-title"><Info size={16} aria-hidden="true" /><span>Title in document <strong>{extractedTitle}</strong>. Confirm it in Position &amp; site.</span></p> : null}
            <RequirementTags type="skill" values={f.requiredSkills} onChange={(values) => setF((previous) => ({ ...previous, requiredSkills: values }))} disabled={ro || !!busy} />
            <RequirementTags type="certification" values={f.requiredCertifications} onChange={(values) => setF((previous) => ({ ...previous, requiredCertifications: values }))} disabled={ro || !!busy} />
            <div className="rf2-req__review-row">
              <InputV2 label="Minimum experience (years)" type="number" min={0} max={50} step={1} value={f.minExperience} onChange={(event) => set('minExperience')(event.target.value)} disabled={ro || !!busy} error={errs.minExperience} />
              <InputV2 label="Languages" placeholder="English, Arabic" maxLength={600} value={f.jdLanguages} onChange={(event) => set('jdLanguages')(event.target.value)} disabled={ro || !!busy} />
            </div>
            <TextareaV2 label="Qualifications / education" rows={2} maxLength={5000} value={f.qualifications} onChange={(event) => set('qualifications')(event.target.value)} disabled={ro || !!busy} error={errs.qualifications} />
            <TextareaV2 label="Job summary" rows={2} maxLength={500} value={f.jobSummary} onChange={(event) => set('jobSummary')(event.target.value)} disabled={ro || !!busy} />
            <TextareaV2 label="Responsibilities" rows={3} maxLength={5000} value={f.responsibilities} onChange={(event) => set('responsibilities')(event.target.value)} disabled={ro || !!busy} />
            {editable && f.requiredSkills.length ? <label className="rf2-req__extract-sync-label"><input type="checkbox" checked={syncSkillsToMasterData} onChange={(event) => setSyncSkillsToMasterData(event.target.checked)} disabled={!!busy} /> Add skills to the shared catalog</label> : null}
          </section>
        ) : null}
        </div> : null}
        <div className="rf2-requisition-editor__planning">
        {req?.targetChip ? (
          <div className="rf2-req__chip">
            <Target aria-hidden="true" />
            <div>
              <p className="rf2-jtable__name">Hiring goal</p>
              <p className="rf2-req__chip-n">{req.targetChip.label}{req.targetChip.dueDate ? ` · due ${formatDue(req.targetChip.dueDate)}` : ''}</p>
            </div>
          </div>
        ) : null}
        <RequisitionSection title="Position & site" heading={SectionHeading} tone="blue" icon={<MapPin />}>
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
            <SelectV2 label="Priority" value={f.priority} disabled={ro}
              onChange={(event) => setF((form) => ({ ...form, priority: hiringPriority(event.target.value) }))}>
              <option value="Normal">Normal</option>
              <option value="Critical">Critical</option>
            </SelectV2>
          </div>
          <RequisitionDepartments options={departments} primary={f.departmentId} primaryName={req ? deptOf(req, ctx) : null}
            shared={f.sharedDepartmentIds} savedShared={req?.sharedDepartments} readOnly={ro}
            primaryError={errs.departmentId} sharedError={errs.sharedDepartmentIds}
            onPrimaryChange={(id) => {
              setF((form) => ({ ...form, departmentId: id, sharedDepartmentIds: form.sharedDepartmentIds.filter((other) => other !== id) }));
              setErrs((errors) => ({ ...errors, departmentId: undefined, sharedDepartmentIds: undefined, form: undefined }));
            }}
            onSharedChange={(ids) => {
              setF((form) => ({ ...form, sharedDepartmentIds: ids }));
              setErrs((errors) => ({ ...errors, sharedDepartmentIds: undefined, form: undefined }));
            }} />
        </RequisitionSection>
        <RequisitionSection title="Headcount & timing" heading={SectionHeading} tone="amber" icon={<CalendarDays />}>
          <div className="rf2-req__row">
            <InputV2 label="Seats" required type="number" min={1} value={f.seats} onChange={(e) => set('seats')(e.target.value)} error={errs.seats} disabled={ro} />
            <InputV2 label="Due date" required type="date" min={cairoToday()} value={f.dueDate} onChange={(e) => set('dueDate')(e.target.value)} error={errs.dueDate} disabled={ro}
              hint={!f.dueDate && !ro ? 'Required before submitting or activating. Incomplete drafts can still be saved.' : undefined} id="req-due" />
          </div>
          <div className="rf2-req__row">
            <SelectV2 label="Recruitment timing" value={f.recruitmentTiming} onChange={(e) => setF((x) => ({ ...x, recruitmentTiming: e.target.value as 'After Approval' | 'Deferred', plannedOpenDate: e.target.value === 'Deferred' ? x.plannedOpenDate : '' }))} disabled={ro}>
              <option value="After Approval">Open after approval</option>
              <option value="Deferred">Open on a planned date</option>
            </SelectV2>
            {f.recruitmentTiming === 'Deferred' ? (
              <InputV2 label="Planned opening date" required type="date" min={cairoToday()} value={f.plannedOpenDate} onChange={(e) => set('plannedOpenDate')(e.target.value)} error={errs.plannedOpenDate} disabled={ro} />
            ) : (
              <InputV2 label="Target start date (optional)" type="date" value={f.targetStartDate} onChange={(e) => set('targetStartDate')(e.target.value)} error={errs.targetStartDate} disabled={ro} />
            )}
          </div>
          <span id="req-due-why" className="rf2-sr-only">Activation is disabled until a due date is set.</span>
        </RequisitionSection>
        <RequisitionSection title="Hiring details" heading={SectionHeading} tone="blue" icon={<UsersRound />}>
          <div className="rf2-req__row">
            <SelectV2 label="Opening type" value={f.openingType} onChange={(e) => set('openingType')(e.target.value)} error={errs.openingType} disabled={ro}
              hint={f.openingType === 'Replacement' ? 'A replacement follows the same approval path and does not increase headcount.' : undefined}>
              {OPENING_TYPES.map((t) => <option key={t} value={t}>{openingTypeLabel(t)}</option>)}
            </SelectV2>
            <SelectV2 label="Employment type" value={f.employmentType} onChange={(e) => set('employmentType')(e.target.value)} error={errs.employmentType} disabled={ro}>
              <option value="">Choose a type</option>
              {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </SelectV2>
          </div>
          {f.openingType === 'Replacement' ? (
            <InputV2
              label="Replacement person name"
              value={f.replacedEmployeeName}
              onChange={(e) => set('replacedEmployeeName')(e.target.value)}
              error={errs.replacedEmployeeName}
              disabled={ro}
              maxLength={160}
              placeholder="Enter the name of the person being replaced"
            />
          ) : null}
          <RequisitionNationalities options={nationalities} selected={f.nationalityPreference} onToggle={toggleNationality} readOnly={ro} />
          <PersonSelect people={people} value={f.assignee} onChange={set('assignee')} error={errs.assignee} disabled={!(editable || approved)}
            hint={approved ? 'Activate job makes this person the owner.' : undefined} />
        </RequisitionSection>
        <RequisitionSection title="Compensation" heading={SectionHeading} tone="green" icon={<Wallet />}>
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
        </RequisitionSection>
        <RequisitionSection title="Business justification" heading={SectionHeading} tone="neutral" icon={<FileText />}>
          <TextareaV2 label="Notes / business justification" rows={3} value={f.notes} onChange={(e) => set('notes')(e.target.value)} disabled={ro} error={pending ? undefined : errs.notes} />
        </RequisitionSection>
        </div>
        </div>
        <section className="rf2-req__status" aria-labelledby="req-status-h">
          <div className="rf2-row-between"><div className="rf2-req__section-head"><span className="rf2-req__section-icon" aria-hidden="true"><Info /></span><SectionHeading id="req-status-h" className="rf2-req__extract-title">Status</SectionHeading></div><StatusChip tone={req ? requisitionStatusTone(req) : STATUS_TONE[status]} label={req ? requisitionStatusText(req) : STATUS_LABEL[status]} /></div>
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
  const closedJob = isClosedJobRequisition(req);
  const filledJob = isFilledJobRequisition(req);
  const live = isLiveEditable(req) && !filledJob;
  /** Live job + the target-update endpoint (hidden until Backend ships it). */
  const liveEdit = live && targetUpdate;
  const editable = isEditable(req.status) || liveEdit;
  const [why, setWhy] = useState('');
  const [milestoneNote, setMilestoneNote] = useState('');
  const approved = req.status === 'Approved';
  const canActivateApproved = approved && canActivate;
  const locked = !editable && !canActivateApproved;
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
    if (locked) return;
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
      } else if (canActivateApproved) {
        await activateRequisition(req.id, assignee);
        onDone(`Job active — target appears on ${who ?? 'the owner'}’s My Work as “${filled} of ${n} · due ${formatDue(due).replace(/ \d{4}$/, '')}”.`);
      }
    } catch (x) { setErrs(toErrs(reqError(x), ['seats', 'dueDate', 'assignee', 'reason'])); } finally { setBusy(false); }
  };

  const lockedMessage = closedJob
    ? 'This job is closed. Its target can no longer be changed.'
    : filledJob
      ? 'This job is filled. Its target can no longer be changed.'
      : req.status === 'Cancelled'
        ? 'This requisition is cancelled. Its target can no longer be changed.'
        : req.status === 'Rejected'
          ? 'This requisition was declined. Its target can no longer be changed.'
          : req.status === 'Converted to Vacancy'
            ? (live
                ? 'The job is active. Seats and the due date stay as saved in this view.'
                : 'This job’s status is unavailable or cannot be edited in this view.')
            : req.status === 'Pending Approval'
              ? 'Waiting on approval: the target is locked until it comes back.'
              : approved
                ? 'Approved: you need activation permission to activate this requisition.'
                : 'This requisition is closed.';
  const targetDirty = editable && (
    seats !== String(req.requestedHeadcount) ||
    due !== (dueOf(req) ?? '') ||
    assignee !== (req.assignedEmployeeId ?? req.primaryRecruiter?.id ?? '') ||
    Boolean(why.trim()) ||
    Boolean(milestoneNote.trim())
  );
  return (
    <DrawerV2 open onClose={onClose} dirty={targetDirty} discardBody="Discard your unsaved target edits?" kicker={`Target · ${req.requestCode}`} title={`${locked ? 'View' : req.targetChip && dueOf(req) ? 'Edit' : 'Add'} target — ${title}`}
      primaryAction={locked ? <ButtonV2 onClick={onClose}>Close</ButtonV2>
        : canActivateApproved ? <ButtonV2 icon={<Play />} loading={busy} disabled={!due} onClick={() => void save()}>Save target and activate</ButtonV2>
        : <ButtonV2 icon={<Target />} loading={busy} disabled={!due} onClick={() => void save()}>Save target</ButtonV2>}
      secondaryAction={locked ? null : <ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      <div className="rf2-drawer-form rf2-req">
        {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
        <p className="rf2-jtable__sub">{title} · {req.requestCode} · {req.requestedHeadcount} requested seats · {filled} filled</p>
        <p>Current target: {dueOf(req) ? `${filled} of ${req.requestedHeadcount} by ${formatDue(dueOf(req))}` : 'Not set'}</p>
        {!locked && dueOf(req) ? (
          <ButtonV2 kind="tertiary" onClick={() => { setSeats(String(req.requestedHeadcount)); setDue(dueOf(req) ?? ''); setAssignee(req.assignedEmployeeId ?? req.primaryRecruiter?.id ?? ''); setErrs({}); }}>Reset</ButtonV2>
        ) : null}
        <InputV2 label="Seats" required type="number" min={1} value={seats} onChange={(e) => { setSeats(e.target.value); setErrs({}); }} error={errs.seats} disabled={!editable} />
        <InputV2 label="Due date" required type="date" value={due} onChange={(e) => { setDue(e.target.value); setErrs({}); }} error={errs.dueDate} disabled={!editable}
          hint={!due && editable ? 'Required — a target needs a due date. Save target stays disabled while it is empty.' : undefined} />
        <PersonSelect label="Assign to" people={people} value={assignee} onChange={(v) => { setAssignee(v); setErrs({}); }} error={errs.assignee} disabled={locked || liveEdit} />
        {liveEdit ? <TextareaV2 label="Reason for the change" required rows={2} value={why} onChange={(e) => { setWhy(e.target.value); setErrs({}); }} error={errs.reason} hint="Kept on the job’s history." /> : null}
        <InputV2 label="Milestone note" value={milestoneNote} onChange={(e) => setMilestoneNote(e.target.value)} disabled={locked} hint="Optional. Shown in the preview only." />
        {liveEdit && Number.isInteger(n) && n < filled ? <p className="rf2-inline-note" data-tone="warning" role="status">Approved capacity cannot drop below {filled} already joined. Joined hires stay. Open applications stay on the job.</p> : null}
        {locked ? <p className="rf2-inline-note"><Info aria-hidden="true" /> {lockedMessage}</p> : null}
        {canActivateApproved ? <p className="rf2-inline-note"><Info aria-hidden="true" /> Approved: seats and due date are locked. Pick the owner and activate.</p> : null}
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
        {live ? <p className="rf2-inline-note" data-tone="success"><CircleCheck aria-hidden="true" /> Live chip: {req.targetChip?.label ?? `${filled} of ${req.requestedHeadcount}`}{dueOf(req) ? ` · due ${formatDue(dueOf(req))}` : ''}.</p> : null}
        {req.status === 'Pending Approval' ? <p className="rf2-jtable__sub"><Clock aria-hidden="true" /> Pending approval.</p> : null}
      </div>
    </DrawerV2>
  );
}
