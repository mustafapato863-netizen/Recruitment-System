import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CircleCheck, Info, PencilLine, Plus, RotateCw, Search, Trash2, Undo2 } from 'lucide-react';
import { ButtonV2, DrawerV2, InputV2, SelectV2, SkeletonV2, StatusChip } from '../../components/v2';
import { toFormErrs } from './formErrors';
import {
  CATALOGS, addValue, canSeeBandAmounts, catalogKey, deactivatedStatus, createBand, fetchBands, fetchCatalog, fetchOptions, normalizeCatalogText, setValueStatus, updateBand, updateCatalogValue,
  type Band, type CatalogDef, type CatalogValue,
} from './configApi';
import { useAuth } from '../../auth/AuthContext';
import { AdminWorkspaceHeader } from './AdminWorkspaceHeader';
import { useCachedResource } from '../api/useCachedResource';
import { readViewCache, writeViewCache } from '../api/viewCache';
import '../pages/jobs.css';
import './admin.css';

export const MASTER_DATA_PAGE_SIZE = 10;
const MASTER_DATA_STALE_MS = 5 * 60_000;

function usePaginatedCachedSlice<T>(
  items: readonly T[],
  page: number,
  cacheKeyPrefix: string,
  pageSize = MASTER_DATA_PAGE_SIZE,
) {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const nextSliceCacheRef = useRef<{ source: readonly T[]; page: number; rows: T[] } | null>(null);

  const pageRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    if (
      nextSliceCacheRef.current?.source === items &&
      nextSliceCacheRef.current.page === safePage
    ) {
      return nextSliceCacheRef.current.rows;
    }
    const cacheHit = readViewCache<T[]>(`${cacheKeyPrefix}:p${safePage}`, MASTER_DATA_STALE_MS);
    if (cacheHit?.fresh && Array.isArray(cacheHit.data) && cacheHit.data.length === Math.min(pageSize, Math.max(0, total - start))) {
      const slice = items.slice(start, start + pageSize);
      const sameIds = slice.every((item, idx) => item === cacheHit.data[idx]);
      if (sameIds) return cacheHit.data;
    }
    return items.slice(start, start + pageSize);
  }, [items, safePage, pageSize, cacheKeyPrefix, total]);

  useEffect(() => {
    writeViewCache(`${cacheKeyPrefix}:p${safePage}`, pageRows);
    if (safePage < pageCount) {
      const nextPage = safePage + 1;
      const nextStart = safePage * pageSize;
      const nextRows = items.slice(nextStart, nextStart + pageSize);
      nextSliceCacheRef.current = { source: items, page: nextPage, rows: nextRows };
      writeViewCache(`${cacheKeyPrefix}:p${nextPage}`, nextRows);
    } else {
      nextSliceCacheRef.current = null;
    }
  }, [items, pageRows, safePage, pageCount, pageSize, cacheKeyPrefix]);

  const start = total ? (safePage - 1) * pageSize + 1 : 0;
  const end = Math.min(safePage * pageSize, total);
  return { pageRows, safePage, pageCount, total, start, end };
}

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

function CatalogCard({ def }: { def: CatalogDef }) {
  const isBranches = def.category === 'branches';
  const [attempt, setAttempt] = useState(0);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('');
  const [editingItem, setEditingItem] = useState<CatalogValue | null>(null);
  const [nameErr, setNameErr] = useState<string | undefined>();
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
    setBusy('add');
    try { await addValue(def.category, n, isBranches ? { timezone } : undefined); setName(''); setTimezone(''); setAdding(false); setMsg({ tone: 'success', text: `“${n}” added.` }); setAttempt((x) => x + 1); }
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
  const { pageRows, safePage, pageCount, total, start, end } = usePaginatedCachedSlice(
    shown,
    page,
    `admin:master-data:${def.category}:all=${showAll ? 1 : 0}`,
  );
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
          <ButtonV2 size="sm" loading={busy === 'add'} onClick={() => void add()}>Save</ButtonV2>
          <ButtonV2 kind="tertiary" size="sm" onClick={() => { setAdding(false); setName(''); setTimezone(''); }}>Cancel</ButtonV2>
        </div>
      ) : null}
      {rows ? (
        <ul className="rf2-admin__values" aria-label={def.title}>
          {pageRows.map((v) => {
            const branchTz = branchTimezoneOf(v);
            return (
              <li key={v.id} data-inactive={v.status !== 'Active' || undefined}>
                <span className="rf2-admin__value-name">{v.name}{isBranches && branchTz ? ` · ${branchTz}` : ''}</span>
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
          {pageCount > 1 ? (
            <div className="rf2-admin__pager" role="navigation" aria-label={`${def.title} pagination`}>
              <span className="rf2-jtable__sub" aria-live="polite">{start}–{end} of {total}</span>
              <ButtonV2 kind="secondary" size="sm" icon={<ChevronLeft />} disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} aria-label={`Previous ${def.title} page`}>Previous</ButtonV2>
              <span className="rf2-admin__pager-page">{safePage} / {pageCount}</span>
              <ButtonV2 kind="secondary" size="sm" icon={<ChevronRight />} disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)} aria-label={`Next ${def.title} page`}>Next</ButtonV2>
            </div>
          ) : null}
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
  const initialTz = branchTimezoneOf(item) ?? '';
  const [name, setName] = useState(item.name);
  const [timezone, setTimezone] = useState(initialTz);
  const [errs, setErrs] = useState<{ name?: string; form?: string }>({});
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);

  const dirty = normalizeCatalogText(name) !== item.name || (isBranches && timezone.trim() !== initialTz);

  const save = async () => {
    const trimmed = normalizeCatalogText(name);
    if (!trimmed) return setErrs({ name: 'Enter a name.' });
    const dup = existingRows.find((r) => r.id !== item.id && catalogKey(r.name) === catalogKey(trimmed));
    if (dup) return setErrs({ name: `“${trimmed}” already exists in ${def.title}.` });

    setBusy('save');
    setErrs({});
    try {
      await updateCatalogValue(def.category, item, { name: trimmed, timezone: isBranches ? timezone : undefined });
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
  const { pageRows: bandRows, safePage, pageCount, total, start, end } = usePaginatedCachedSlice(
    bands ?? [],
    page,
    'admin:bands',
  );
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
              <div className="rf2-admin__pager" role="navigation" aria-label="Grade bands pagination">
                <span className="rf2-jtable__sub" aria-live="polite">{start}–{end} of {total}</span>
                <ButtonV2 kind="secondary" size="sm" icon={<ChevronLeft />} disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} aria-label="Previous Grade bands page">Previous</ButtonV2>
                <span className="rf2-admin__pager-page">{safePage} / {pageCount}</span>
                <ButtonV2 kind="secondary" size="sm" icon={<ChevronRight />} disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)} aria-label="Next Grade bands page">Next</ButtonV2>
              </div>
            </div>
          ) : null}
        </>
      ) : bands ? <p className="rf2-jtable__sub rf2-admin__pad">No bands yet. Approve is refused with GRADE_BAND_MISSING until a band exists.</p> : null}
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
