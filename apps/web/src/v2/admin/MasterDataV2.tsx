import { useEffect, useMemo, useState } from 'react';
import { CircleCheck, Info, PencilLine, Plus, RotateCw, Search, Trash2, Undo2 } from 'lucide-react';
import { ButtonV2, DrawerV2, InputV2, PaginationBarV2, SelectV2, SkeletonV2, StatusChip } from '../../components/v2';
import { toFormErrs } from './formErrors';
import {
  CATALOGS, addValue, canSeeBandAmounts, catalogKey, deactivatedStatus, createBand, fetchBands, fetchCatalog, fetchOptions, normalizeCatalogText, setValueStatus, updateBand, updateCatalogValue,
  type Band, type CatalogDef, type CatalogValue,
} from './configApi';
import { useAuth } from '../../auth/AuthContext';
import { AdminWorkspaceHeader } from './AdminWorkspaceHeader';
import { useCachedResource } from '../api/useCachedResource';
import { DEFAULT_PAGE_SIZE, usePaginatedView } from '../api/usePaginatedView';
import '../styles/v2-layout.css';
import './admin.css';

export const MASTER_DATA_PAGE_SIZE = DEFAULT_PAGE_SIZE;
const MASTER_DATA_STALE_MS = 5 * 60_000;

const fmt = (n: number | null | undefined) => (typeof n === 'number' ? n.toLocaleString('en-GB') : '—');

/** A06 Master data (Admin seat): skills, departments, reason lists and grade bands. Entries are deactivated, never deleted. */
export function MasterDataV2() {
  const [filterText, setFilterText] = useState('');
  const normalized = filterText.trim().toLowerCase();
  const visibleCatalogs = normalized
    ? CATALOGS.filter((c) => `${c.title} ${c.hint} ${c.category}`.toLowerCase().includes(normalized))
    : CATALOGS;

  return (
    <div className="rf2-jobs rf2-admin">
      <AdminWorkspaceHeader
        group="Organization"
        title="Master data"
        subtitle="Configure active catalogs, reason lists and site grade bands."
      />
      <div className="rf2-admin-filterbar">
        <InputV2
          label="Filter catalogs"
          fieldClassName="rf2-sr-label rf2-jobs__search"
          placeholder="Filter catalogs…"
          leadingIcon={<Search />}
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
        />
        <nav className="rf2-admin-catalog-jumps" aria-label="Catalog sections">
          {CATALOGS.map((c) => (
            <a key={c.category} href={`#md-${c.category}`} className="rf2-admin-catalog-jump">{c.title}</a>
          ))}
          <a href="#md-bands" className="rf2-admin-catalog-jump">Grade bands</a>
        </nav>
      </div>
      <div className="rf2-admin__grid">
        {visibleCatalogs.map((c) => <CatalogCard key={c.category} def={c} />)}
      </div>
      <BandsCard />
    </div>
  );
}

function branchTimezoneOf(v: CatalogValue): string | null {
  if (typeof v.timezone === 'string' && v.timezone.trim()) return v.timezone.trim();
  if (typeof v.metadata?.timezone === 'string' && v.metadata.timezone.trim()) return v.metadata.timezone.trim();
  return null;
}

function interviewDurationOf(v: CatalogValue): number | null {
  const raw = v.metadata?.defaultDuration;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 15 && raw <= 240 ? Math.round(raw) : null;
}

function parseOptionalDuration(raw: string): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 15 || parsed > 240) {
    return { value: null, error: 'Enter a whole number of minutes between 15 and 240.' };
  }
  return { value: parsed };
}

function CatalogCard({ def }: { def: CatalogDef }) {
  const isBranches = def.category === 'branches';
  const isInterviewTypes = def.category === 'interview-types';
  const isScreeningOutcomes = def.category === 'screening-outcomes';
  const [attempt, setAttempt] = useState(0);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('');
  const [defaultDuration, setDefaultDuration] = useState('');
  const [outcomeBehavior, setOutcomeBehavior] = useState('PASSED');
  const [editingItem, setEditingItem] = useState<CatalogValue | null>(null);
  const [nameErr, setNameErr] = useState<string | undefined>();
  const [durationErr, setDurationErr] = useState<string | undefined>();
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [page, setPage] = useState(1);
  const res = useCachedResource<CatalogValue[] | null>({
    key: `admin:master-data:${def.category}`,
    staleMs: MASTER_DATA_STALE_MS,
    attempt,
    fetcher: () => fetchCatalog(def.category),
  });
  const rows = res.kind === 'ready' ? res.data : undefined;
  const error = res.kind === 'error' ? ((res.error as { message?: string })?.message || 'Could not load.') : null;
  const add = async () => {
    const n = normalizeCatalogText(name);
    if (!n) return setMsg({ tone: 'error', text: 'Enter a name.' });
    const existingDup = rows?.find((r) => catalogKey(r.name) === catalogKey(n));
    if (existingDup) return setMsg({ tone: 'error', text: `“${n}” is already on the list${existingDup.status !== 'Active' ? ' (inactive — reactivate it)' : ''}.` });
    const parsedDuration = isInterviewTypes ? parseOptionalDuration(defaultDuration) : { value: null };
    if (parsedDuration.error) {
      setDurationErr(parsedDuration.error);
      return;
    }
    setBusy('add');
    try {
      await addValue(
        def.category,
        n,
        isBranches
          ? { timezone }
          : isInterviewTypes && parsedDuration.value !== null
            ? { defaultDuration: parsedDuration.value }
            : isScreeningOutcomes
              ? { code: outcomeBehavior, metadata: { behaviorCode: outcomeBehavior } }
              : undefined,
      );
      setName(''); setTimezone(''); setDefaultDuration(''); setOutcomeBehavior('PASSED'); setDurationErr(undefined); setAdding(false);
      setMsg({ tone: 'success', text: `“${n}” added.` });
      setAttempt((x) => x + 1);
    }
    catch (e) {
      const fe = toFormErrs(e, { rows: 'name', name: 'name' }, 'Could not add.');
      setNameErr(fe.name);
      if (fe.form) setMsg({ tone: 'error', text: fe.form });
    } finally { setBusy(null); }
  };
  const flip = async (v: CatalogValue) => {
    const to = v.status === 'Active' ? 'Inactive' : 'Active';
    setBusy(v.id); setMsg(null);
    try {
      await setValueStatus(def.category, v, to);
      setMsg({ tone: 'success', text: `“${v.name}” ${to === 'Inactive' ? (deactivatedStatus(def.category) === 'Archived' ? 'deactivated (archived)' : 'deactivated') : 'reactivated'}.` });
      setAttempt((x) => x + 1);
      return true;
    } catch (e) {
      setMsg({ tone: 'error', text: (e as { message?: string })?.message || 'Could not save.' });
      return false;
    } finally { setBusy(null); }
  };
  const activeCount = rows?.filter((r) => r.status === 'Active').length ?? 0;
  const inactive = rows?.filter((r) => r.status !== 'Active').length ?? 0;
  const shown = useMemo(
    () =>
      (rows ?? [])
        .filter((r) => showAll || r.status === 'Active')
        .sort((a, b) => Number(b.status === 'Active') - Number(a.status === 'Active') || a.name.localeCompare(b.name)),
    [rows, showAll],
  );
  const { pageRows, safePage, pageCount, total, start, end } = usePaginatedView({
    items: shown,
    page,
    pageSize: MASTER_DATA_PAGE_SIZE,
    cacheKeyPrefix: `admin:master-data:${def.category}:all=${showAll ? 1 : 0}`,
    staleMs: MASTER_DATA_STALE_MS,
  });
  const id = `md-${def.category}`;
  return (
    <section className="rf2-panel rf2-admin__card" aria-labelledby={id}>
      <div className="rf2-row-between rf2-admin__head">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 id={id} className="rf2-jtable__name">{def.title}</h2>
            {rows ? <span className="rf2-chip rf2-chip--neutral">{activeCount} active</span> : null}
          </div>
          <p className="rf2-jtable__sub">{def.hint}</p>
        </div>
        {rows ? <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={() => { setAdding(true); setMsg(null); }} aria-label={`Add to ${def.title}`}>Add</ButtonV2> : null}
      </div>
      {rows === undefined && !error ? <SkeletonV2 lines={3} label={`Loading ${def.title}…`} /> : null}
      {error ? <p className="rf2-form-error rf2-admin__pad" role="alert">{error} <ButtonV2 kind="tertiary" size="sm" icon={<RotateCw />} onClick={() => setAttempt((x) => x + 1)}>Retry</ButtonV2></p> : null}
      {rows === null ? <p className="rf2-inline-note rf2-admin__pad" data-tone="warning"><Info aria-hidden="true" /> This list is not on this server yet.</p> : null}
      {msg ? <p className={msg.tone === 'error' ? 'rf2-form-error rf2-admin__pad' : 'rf2-inline-note rf2-admin__pad'} role={msg.tone === 'error' ? 'alert' : 'status'} data-tone={msg.tone}>{msg.text}</p> : null}
      {adding ? (
        <div className="rf2-admin__add">
          <InputV2 label={`New ${def.title.toLowerCase().replace(/s$/, '')}`} value={name} autoFocus onChange={(e) => { setName(e.target.value); setMsg(null); setNameErr(undefined); }} onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} error={nameErr} />
          {isBranches ? (
            <InputV2 label="Timezone (IANA)" placeholder="e.g. Africa/Cairo" value={timezone} onChange={(e) => { setTimezone(e.target.value); setMsg(null); }} onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} />
          ) : null}
          {isInterviewTypes ? (
            <InputV2 label="Default duration (min)" type="number" min={15} max={240} placeholder="e.g. 45" value={defaultDuration} onChange={(e) => { setDefaultDuration(e.target.value); setDurationErr(undefined); setMsg(null); }} onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} error={durationErr} />
          ) : null}
          {isScreeningOutcomes ? (
            <SelectV2 label="Semantic behavior" value={outcomeBehavior} onChange={(e) => setOutcomeBehavior(e.target.value)}>
              <option value="PASSED">PASSED (eligible for Interview)</option>
              <option value="HOLD">HOLD</option>
              <option value="INFO_REQUESTED">INFO_REQUESTED</option>
              <option value="FAILED">FAILED</option>
            </SelectV2>
          ) : null}
          <ButtonV2 size="sm" loading={busy === 'add'} onClick={() => void add()}>Save</ButtonV2>
          <ButtonV2 kind="tertiary" size="sm" onClick={() => { setAdding(false); setName(''); setTimezone(''); setDefaultDuration(''); setDurationErr(undefined); }}>Cancel</ButtonV2>
        </div>
      ) : null}
      {rows ? (
        <ul className="rf2-admin__values" aria-label={def.title}>
          {pageRows.map((v) => {
            const branchTz = branchTimezoneOf(v);
            const duration = isInterviewTypes ? interviewDurationOf(v) : null;
            const behavior = isScreeningOutcomes ? ((v.metadata?.behaviorCode as string | undefined) ?? v.code ?? null) : null;
            return (
              <li key={v.id} data-inactive={v.status !== 'Active' || undefined}>
                <span className="rf2-admin__value-name">
                  {v.name}
                  {isBranches && branchTz ? ` · ${branchTz}` : ''}
                  {isInterviewTypes && duration ? ` · ${duration} min` : ''}
                  {isScreeningOutcomes && behavior ? ` · ${behavior}` : ''}
                </span>
                <span className="rf2-admin__value-actions">
                  <StatusChip tone={v.status === 'Active' ? 'success' : 'neutral'} label={v.status === 'Active' ? 'Active' : v.status === 'Archived' ? 'Archived' : 'Inactive'} />
                  <ButtonV2
                    kind="tertiary"
                    size="sm"
                    icon={<PencilLine />}
                    disabled={busy !== null}
                    onClick={() => { setEditingItem(v); setMsg(null); }}
                    aria-label={`Edit ${v.name}`}
                  >
                    Edit
                  </ButtonV2>
                  <ButtonV2
                    kind="tertiary"
                    size="sm"
                    icon={v.status === 'Active' ? <Trash2 /> : <Undo2 />}
                    loading={busy === v.id}
                    disabled={busy !== null}
                    onClick={() => void flip(v)}
                    aria-label={`${v.status === 'Active' ? 'Deactivate' : 'Reactivate'} ${v.name}`}
                    title={v.status === 'Active' ? `Remove ${v.name}` : `Reactivate ${v.name}`}
                  />
                </span>
              </li>
            );
          })}
          {rows.length === 0 ? <li className="rf2-jtable__sub">Empty — add the first entry.</li> : null}
        </ul>
      ) : null}
      {inactive || pageCount > 1 ? (
        <div className="rf2-admin__card-foot">
          {inactive ? (
            <ButtonV2 kind="tertiary" size="sm" className="rf2-admin__more" onClick={() => { setShowAll((s) => !s); setPage(1); }}>
              {showAll ? 'Hide inactive' : `Show ${inactive} inactive`}
            </ButtonV2>
          ) : <span />}
          <PaginationBarV2
            compact
            ariaLabel={`${def.title} pagination`}
            page={safePage}
            pageCount={pageCount}
            start={start}
            end={end}
            total={total}
            prevAriaLabel={`Previous ${def.title} page`}
            nextAriaLabel={`Next ${def.title} page`}
            onPageChange={setPage}
          />
        </div>
      ) : null}
      {editingItem ? (
        <CatalogItemDrawer
          def={def}
          item={editingItem}
          existingRows={rows ?? []}
          onClose={() => setEditingItem(null)}
          onUpdated={(m) => { setEditingItem(null); setMsg({ tone: 'success', text: m }); setAttempt((x) => x + 1); }}
          onToggleStatus={async () => {
            const ok = await flip(editingItem);
            if (ok) setEditingItem(null);
          }}
        />
      ) : null}
    </section>
  );
}

function CatalogItemDrawer({
  def,
  item,
  existingRows,
  onClose,
  onUpdated,
  onToggleStatus,
}: {
  def: CatalogDef;
  item: CatalogValue;
  existingRows: readonly CatalogValue[];
  onClose: () => void;
  onUpdated: (message: string) => void;
  onToggleStatus: () => Promise<void>;
}) {
  const isBranches = def.category === 'branches';
  const isInterviewTypes = def.category === 'interview-types';
  const isScreeningOutcomes = def.category === 'screening-outcomes';
  const initialTz = branchTimezoneOf(item) ?? '';
  const initialDuration = interviewDurationOf(item)?.toString() ?? '';
  const initialBehavior = ((item.metadata?.behaviorCode as string | undefined) ?? item.code ?? '') || '';
  const [name, setName] = useState(item.name);
  const [timezone, setTimezone] = useState(initialTz);
  const [defaultDuration, setDefaultDuration] = useState(initialDuration);
  const [outcomeBehavior, setOutcomeBehavior] = useState(initialBehavior || 'PASSED');
  const [errs, setErrs] = useState<{ name?: string; duration?: string; form?: string }>({});
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);

  const dirty =
    normalizeCatalogText(name) !== item.name ||
    (isBranches && timezone.trim() !== initialTz) ||
    (isInterviewTypes && defaultDuration.trim() !== initialDuration) ||
    (isScreeningOutcomes && outcomeBehavior !== initialBehavior);

  const save = async () => {
    const trimmed = normalizeCatalogText(name);
    if (!trimmed) return setErrs({ name: 'Enter a name.' });
    const dup = existingRows.find((r) => r.id !== item.id && catalogKey(r.name) === catalogKey(trimmed));
    if (dup) return setErrs({ name: `“${trimmed}” already exists in ${def.title}.` });
    const parsedDuration = isInterviewTypes ? parseOptionalDuration(defaultDuration) : { value: null };
    if (parsedDuration.error) return setErrs({ duration: parsedDuration.error });

    setBusy('save');
    setErrs({});
    try {
      await updateCatalogValue(def.category, item, {
        name: trimmed,
        ...(isBranches ? { timezone } : {}),
        ...(isInterviewTypes ? { defaultDuration: parsedDuration.value } : {}),
        ...(isScreeningOutcomes ? { code: outcomeBehavior, metadata: { ...(item.metadata ?? {}), behaviorCode: outcomeBehavior } } : {}),
      });
      onUpdated(`“${trimmed}” updated.`);
    } catch (e) {
      const fe = toFormErrs(e, { rows: 'name', name: 'name' }, 'Could not save changes.');
      setErrs({ name: fe.name, form: fe.form });
    } finally {
      setBusy(null);
    }
  };

  const toggleStatus = async () => {
    setBusy('remove');
    setErrs({});
    try {
      await onToggleStatus();
    } finally {
      setBusy(null);
    }
  };

  return (
    <DrawerV2
      open
      onClose={onClose}
      confirmClose={() => busy === null}
      kicker={def.title}
      title={`Edit ${item.name}`}
      primaryAction={
        <ButtonV2 icon={<CircleCheck />} loading={busy === 'save'} disabled={!dirty || busy !== null} onClick={() => void save()}>
          Save changes
        </ButtonV2>
      }
      secondaryAction={
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <ButtonV2
            kind="secondary"
            icon={item.status === 'Active' ? <Trash2 /> : <Undo2 />}
            loading={busy === 'remove'}
            disabled={busy !== null}
            onClick={() => void toggleStatus()}
          >
            {item.status === 'Active' ? 'Remove' : 'Reactivate'}
          </ButtonV2>
          <ButtonV2 kind="tertiary" disabled={busy !== null} onClick={onClose}>
            Cancel
          </ButtonV2>
        </div>
      }
    >
      <div className="rf2-admin__rules">
        <InputV2
          label="Name"
          required
          value={name}
          disabled={busy !== null}
          onChange={(e) => { setName(e.target.value); setErrs({}); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && dirty) void save(); }}
          error={errs.name}
        />
        {isBranches ? (
          <InputV2
            label="Timezone (IANA)"
            placeholder="e.g. Africa/Cairo"
            value={timezone}
            disabled={busy !== null}
            onChange={(e) => { setTimezone(e.target.value); setErrs({}); }}
            hint="Used for interview scheduling and reporting cutoffs at this branch."
          />
        ) : null}
        {isInterviewTypes ? (
          <InputV2
            label="Default duration (min)"
            type="number"
            min={15}
            max={240}
            placeholder="e.g. 45"
            value={defaultDuration}
            disabled={busy !== null}
            onChange={(e) => { setDefaultDuration(e.target.value); setErrs({}); }}
            error={errs.duration}
            hint="Suggested interview length when scheduling this round."
          />
        ) : null}
        {isScreeningOutcomes ? (
          <SelectV2
            label="Semantic behavior"
            value={outcomeBehavior}
            disabled={busy !== null}
            onChange={(e) => { setOutcomeBehavior(e.target.value); setErrs({}); }}
            hint="Controls whether this outcome permits advancing to Interview."
          >
            <option value="PASSED">PASSED (eligible for Interview)</option>
            <option value="HOLD">HOLD</option>
            <option value="INFO_REQUESTED">INFO_REQUESTED</option>
            <option value="FAILED">FAILED</option>
          </SelectV2>
        ) : null}
        {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
      </div>
    </DrawerV2>
  );
}

function BandsCard() {
  const { user } = useAuth();
  const mayManage = canSeeBandAmounts(user?.permissions, (user?.roles ?? []).some((r) => r.code === 'ADMINISTRATOR'));
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<Band | 'new' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const bandsRes = useCachedResource<Band[] | null>({
    key: 'admin:bands',
    staleMs: MASTER_DATA_STALE_MS,
    attempt,
    userId: user?.id ?? null,
    fetcher: fetchBands,
  });
  const bands = bandsRes.kind === 'ready' ? bandsRes.data : undefined;
  const error = bandsRes.kind === 'error' ? ((bandsRes.error as { message?: string })?.message || 'Could not load.') : null;
  const hidden = !!bands?.length && bands.every((b) => b.minMonthlyBase == null);
  const { pageRows: bandRows, safePage, pageCount, total, start, end } = usePaginatedView({
    items: bands ?? [],
    page,
    pageSize: MASTER_DATA_PAGE_SIZE,
    cacheKeyPrefix: 'admin:bands',
    staleMs: MASTER_DATA_STALE_MS,
  });
  return (
    <section className="rf2-panel rf2-admin__card" aria-labelledby="md-bands">
      <div className="rf2-row-between rf2-admin__head">
        <div><h2 id="md-bands" className="rf2-jtable__name">Grade bands</h2><p className="rf2-jtable__sub">Monthly basic pay range per grade and site; Approve is refused outside it</p></div>
        {bands ? <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={() => setEdit('new')}>Add band</ButtonV2> : null}
      </div>
      {bands === undefined && !error ? <SkeletonV2 lines={3} label="Loading grade bands…" /> : null}
      {error ? <p className="rf2-form-error rf2-admin__pad" role="alert">{error}</p> : null}
      {bands === null ? <p className="rf2-inline-note rf2-admin__pad" data-tone="warning"><Info aria-hidden="true" /> Grade bands are not on this server yet (B7).</p> : null}
      {msg ? <p className="rf2-inline-note rf2-admin__pad" data-tone="success" role="status"><CircleCheck aria-hidden="true" /> {msg}</p> : null}
      {hidden ? <p className="rf2-inline-note rf2-admin__pad"><Info aria-hidden="true" /> {mayManage ? 'Amounts are not returned by this server yet (Admins with MASTER_DATA_MANAGE will see them). You can still add bands, replace amounts and change status.' : 'Amounts are hidden: you need MASTER_DATA_MANAGE to see them. You can still change a band’s status.'}</p> : null}
      {bands?.length ? (
        <>
          <table className="rf2-jtable" aria-label="Grade bands">
            <thead><tr><th scope="col">Grade</th><th scope="col">Site</th><th scope="col">Currency</th><th scope="col" className="rf2-num">Min</th><th scope="col" className="rf2-num">Max</th><th scope="col">Status</th><th scope="col"><span className="rf2-sr-only">Actions</span></th></tr></thead>
            <tbody>{bandRows.map((b) => (
              <tr key={b.id} data-inactive={b.status !== 'Active' || undefined}>
                <th scope="row">{b.grade?.name ?? '—'}</th><td>{b.site?.name ?? '—'}</td><td>{b.currency}</td>
                <td className="rf2-num">{fmt(b.minMonthlyBase)}</td><td className="rf2-num">{fmt(b.maxMonthlyBase)}</td>
                <td><StatusChip tone={b.status === 'Active' ? 'success' : 'neutral'} label={b.status} /></td>
                <td><ButtonV2 kind="tertiary" size="sm" onClick={() => setEdit(b)} aria-label={`Edit ${b.grade?.name ?? 'band'} ${b.site?.name ?? ''}`}>Edit</ButtonV2></td>
              </tr>
            ))}</tbody>
          </table>
          {pageCount > 1 ? (
            <div className="rf2-admin__card-foot">
              <span />
              <PaginationBarV2
                compact
                ariaLabel="Grade bands pagination"
                page={safePage}
                pageCount={pageCount}
                start={start}
                end={end}
                total={total}
                prevAriaLabel="Previous Grade bands page"
                nextAriaLabel="Next Grade bands page"
                onPageChange={setPage}
              />
            </div>
          ) : null}
        </>
      ) : bands ? <p className="rf2-jtable__sub rf2-admin__pad">No bands yet. Offer approval checks the requisition salary budget when no active band applies.</p> : null}
      {edit ? <BandDrawer band={edit === 'new' ? null : edit} amountsHidden={hidden} onClose={() => setEdit(null)} onDone={(m) => { setEdit(null); setMsg(m); setAttempt((x) => x + 1); }} /> : null}
    </section>
  );
}

function BandDrawer({ band, amountsHidden, onClose, onDone }: { band: Band | null; amountsHidden: boolean; onClose: () => void; onDone: (m: string) => void }) {
  const [opts, setOpts] = useState<{ grades: CatalogValue[]; branches: CatalogValue[] } | null>(null);
  const [f, setF] = useState({ gradeId: band?.grade?.id ?? '', branchId: band?.site?.id ?? '', currency: band?.currency ?? 'EGP', min: band?.minMonthlyBase?.toString() ?? '', max: band?.maxMonthlyBase?.toString() ?? '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { void Promise.all([fetchOptions('grades'), fetchOptions('branches')]).then(([grades, branches]) => setOpts({ grades, branches })).catch(() => setOpts({ grades: [], branches: [] })); }, []);
  const amountsTouched = f.min !== (band?.minMonthlyBase?.toString() ?? '') || f.max !== (band?.maxMonthlyBase?.toString() ?? '');
  const save = async () => {
    const e: Record<string, string> = {};
    if (!band && !f.gradeId) e.gradeId = 'Pick a grade.';
    if (!band && !f.branchId) e.branchId = 'Pick a site.';
    const min = Number(f.min), max = Number(f.max);
    if (!band || amountsTouched) {
      if (!(f.min.trim() && min > 0)) e.min = 'Enter the minimum (above 0).';
      if (!(f.max.trim() && max > 0)) e.max = 'Enter the maximum (above 0).';
      else if (max < min) e.max = 'Maximum must be at least the minimum.';
    }
    setErrs(e); if (Object.keys(e).length) return;
    setBusy('save');
    try {
      if (band) await updateBand(band.id, { currency: f.currency, ...(amountsTouched ? { minMonthlyBase: min, maxMonthlyBase: max } : {}) });
      else await createBand({ gradeId: f.gradeId, branchId: f.branchId, currency: f.currency, minMonthlyBase: min, maxMonthlyBase: max });
      onDone(band ? 'Band updated.' : 'Band added.');
    } catch (x) { setErrs(toFormErrs(x, { gradeId: 'gradeId', branchId: 'branchId', siteId: 'branchId', currency: 'currency', minMonthlyBase: 'min', maxMonthlyBase: 'max' }, 'Could not save.')); } finally { setBusy(null); }
  };
  const flip = async () => {
    if (!band) return;
    setBusy('status');
    try { await updateBand(band.id, { status: band.status === 'Active' ? 'Inactive' : 'Active' }); onDone(band.status === 'Active' ? 'Band deactivated.' : 'Band reactivated.'); }
    catch (x) { setErrs({ form: (x as { message?: string })?.message || 'Could not save.' }); } finally { setBusy(null); }
  };
  return (
    <DrawerV2 open onClose={onClose} kicker="Grade band" title={band ? `${band.grade?.name ?? 'Band'} · ${band.site?.name ?? ''}` : 'Add grade band'}
      primaryAction={<ButtonV2 loading={busy === 'save'} disabled={busy !== null} onClick={() => void save()}>{band ? 'Save band' : 'Add band'}</ButtonV2>}
      secondaryAction={band ? <ButtonV2 kind="secondary" loading={busy === 'status'} disabled={busy !== null} onClick={() => void flip()}>{band.status === 'Active' ? 'Deactivate' : 'Reactivate'}</ButtonV2> : <ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      {!band ? (
        <div className="rf2-req__row">
          <SelectV2 label="Grade" required value={f.gradeId} onChange={(e) => setF({ ...f, gradeId: e.target.value })} error={errs.gradeId} disabled={!opts}>
            <option value="">Choose</option>{(opts?.grades ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </SelectV2>
          <SelectV2 label="Site" required value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })} error={errs.branchId} disabled={!opts}>
            <option value="">Choose</option>{(opts?.branches ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </SelectV2>
        </div>
      ) : null}
      <SelectV2 label="Currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} error={errs.currency}>
        {[...new Set([f.currency, 'EGP', 'AED', 'SAR'])].map((c) => <option key={c} value={c}>{c}</option>)}
      </SelectV2>
      <div className="rf2-req__row">
        <InputV2 label="Min monthly basic" type="number" min={0} required={!band} value={f.min} placeholder={amountsHidden ? 'Hidden' : undefined} onChange={(e) => setF({ ...f, min: e.target.value })} error={errs.min} />
        <InputV2 label="Max monthly basic" type="number" min={0} required={!band} value={f.max} placeholder={amountsHidden ? 'Hidden' : undefined} onChange={(e) => setF({ ...f, max: e.target.value })} error={errs.max} />
      </div>
      {band && amountsHidden ? <p className="rf2-jtable__sub">Leave the amounts empty to keep them; type both to replace them.</p> : null}
      {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
    </DrawerV2>
  );
}
