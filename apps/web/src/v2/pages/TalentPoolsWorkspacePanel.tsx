import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight, FolderPlus, Layers, Plus, RotateCw, Search, Target, Trash2, UserPlus, Users,
} from 'lucide-react';
import type { TalentPoolItem } from '@recruitflow/contracts';
import { ApiError } from '../../api/client';
import { ButtonV2, EmptyStateV2, ForbiddenStateV2, InputV2, SkeletonV2, StatusChip, TextareaV2 } from '../../components/v2';
import { Modal } from '../../components/Modal';
import {
  addPoolMember, createPool, fetchPool, fetchPools, removePoolMember, searchPoolPeople,
  type PoolDetail, type PoolPerson,
} from '../api/talentPools';
import { getInitials } from '../userIdentity';

type Failure = { kind: 'forbidden' } | { kind: 'error'; message: string };
type DetailState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ready'; detail: PoolDetail } | Failure;
type PeopleState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ready'; rows: PoolPerson[] } | Failure;

export function isValidPoolItem(value: unknown): value is TalentPoolItem {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<TalentPoolItem>;
  return typeof v.id === 'string' && typeof v.name === 'string' && typeof v.status === 'string' && typeof v.candidateCount === 'number';
}

function parseTags(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of value.split(',')) {
    const tag = part.trim();
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

function formatWhen(value: string): string {
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Cairo' }).format(dt);
}

function failureOf(error: unknown): Failure {
  if (error instanceof ApiError && error.statusCode === 403) return { kind: 'forbidden' };
  const message = error instanceof Error && error.message ? error.message : 'Something went wrong.';
  return { kind: 'error', message };
}

export function TalentPoolsWorkspacePanel({
  pools,
  loadingPools,
  poolsError,
  openJobsCount,
  selectedPoolId,
  onSelectPool,
  onRefreshPools,
  onMatchPoolToJob,
}: {
  pools: TalentPoolItem[];
  loadingPools: boolean;
  poolsError: string | null;
  openJobsCount: number;
  selectedPoolId: string;
  onSelectPool: (poolId: string) => void;
  onRefreshPools: () => void;
  onMatchPoolToJob: (poolId: string) => void;
}) {
  const [poolSearch, setPoolSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [detailState, setDetailState] = useState<DetailState>({ kind: 'idle' });
  const [detailTick, setDetailTick] = useState(0);
  const [personQuery, setPersonQuery] = useState('');
  const [personError, setPersonError] = useState<string | undefined>();
  const [people, setPeople] = useState<PeopleState>({ kind: 'idle' });
  const [chosenPerson, setChosenPerson] = useState('');
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const filteredPools = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    if (!q) return pools;
    return pools.filter((p) => {
      const tagText = (p.tags ?? []).join(' ').toLowerCase();
      return p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q) || tagText.includes(q);
    });
  }, [pools, poolSearch]);

  const activePoolId = useMemo(() => {
    if (selectedPoolId && pools.some((p) => p.id === selectedPoolId)) return selectedPoolId;
    return filteredPools[0]?.id ?? pools[0]?.id ?? '';
  }, [selectedPoolId, pools, filteredPools]);

  useEffect(() => {
    if (!activePoolId) {
      setDetailState({ kind: 'idle' });
      return;
    }
    let live = true;
    setDetailState({ kind: 'loading' });
    fetchPool(activePoolId)
      .then((detail) => {
        if (live) setDetailState({ kind: 'ready', detail });
      })
      .catch((error: unknown) => {
        if (live) setDetailState(failureOf(error));
      });
    return () => {
      live = false;
    };
  }, [activePoolId, detailTick]);

  const totalMembers = useMemo(
    () => pools.reduce((acc, p) => acc + (typeof p.candidateCount === 'number' ? p.candidateCount : 0), 0),
    [pools],
  );
  const activePoolCount = useMemo(() => pools.filter((p) => p.status === 'Active').length, [pools]);

  const handleCreatePool = async (event: FormEvent) => {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setNameError('A pool name is required.');
      return;
    }
    setNameError(undefined);
    setCreateError(null);
    setCreating(true);
    try {
      const created = await createPool({
        name: cleanName,
        description: description.trim() || null,
        tags: parseTags(tags),
      });
      setName('');
      setDescription('');
      setTags('');
      setShowCreate(false);
      setNotice(`Created talent pool "${created.name}".`);
      onRefreshPools();
      if (created?.id) onSelectPool(created.id);
    } catch (error: unknown) {
      setCreateError(error instanceof Error && error.message ? error.message : 'Could not create this pool.');
    } finally {
      setCreating(false);
    }
  };

  const handleSearchPeople = async (event: FormEvent) => {
    event.preventDefault();
    const term = personQuery.trim();
    if (!term) {
      setPersonError('Enter a candidate name.');
      return;
    }
    setPersonError(undefined);
    setPeople({ kind: 'loading' });
    setChosenPerson('');
    try {
      setPeople({ kind: 'ready', rows: await searchPoolPeople(term) });
    } catch (error: unknown) {
      setPeople(failureOf(error));
    }
  };

  const handleAddMember = async (event: FormEvent) => {
    event.preventDefault();
    if (!activePoolId || !chosenPerson) return;
    setAdding(true);
    setActionError(null);
    try {
      await addPoolMember(activePoolId, chosenPerson);
      setChosenPerson('');
      setPeople({ kind: 'idle' });
      setPersonQuery('');
      setNotice('Candidate added to talent pool.');
      setDetailTick((n) => n + 1);
      onRefreshPools();
    } catch (error: unknown) {
      setActionError(error instanceof Error && error.message ? error.message : 'Could not add this candidate.');
    } finally {
      setAdding(false);
    }
  };

  const handleRemoveMember = async (candidateId: string) => {
    if (!activePoolId) return;
    setRemovingId(candidateId);
    setActionError(null);
    try {
      await removePoolMember(activePoolId, candidateId);
      setNotice('Removed from this pool.');
      setDetailTick((n) => n + 1);
      onRefreshPools();
    } catch (error: unknown) {
      setActionError(error instanceof Error && error.message ? error.message : 'Could not remove this candidate.');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="rf2-intake__stack" aria-label="Talent pools workspace">
      {/* KPI Summary Strip */}
      <div className="rf2-ms__pool-kpis">
        <div className="rf2-ms__pool-kpi">
          <span className="rf2-ms__pool-kpi-label">Active Talent Pools</span>
          <span className="rf2-ms__pool-kpi-val">{loadingPools ? '—' : activePoolCount}</span>
        </div>
        <div className="rf2-ms__pool-kpi">
          <span className="rf2-ms__pool-kpi-label">Pooled Bench Candidates</span>
          <span className="rf2-ms__pool-kpi-val">{loadingPools ? '—' : totalMembers}</span>
        </div>
        <div className="rf2-ms__pool-kpi">
          <span className="rf2-ms__pool-kpi-label">Open Jobs Ready to Match</span>
          <span className="rf2-ms__pool-kpi-val">{openJobsCount}</span>
        </div>
      </div>

      {/* Pool Search + Create Bar */}
      <div className="rf2-ms__toolbar">
        <div className="rf2-ms__filters-left">
          <div className="rf2-ms__search-wrap">
            <Search aria-hidden="true" />
            <input
              type="text"
              value={poolSearch}
              onChange={(e) => setPoolSearch(e.target.value)}
              placeholder="Search talent pools by name, description, or tag…"
              aria-label="Search talent pools"
              className="rf2-ms__search-input"
            />
          </div>
        </div>
        <div className="rf2-ms__sort-right">
          <ButtonV2 kind="primary" icon={<FolderPlus />} onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? 'Close form' : 'New talent pool'}
          </ButtonV2>
        </div>
      </div>

      {notice ? (
        <div className="rf2-intake__alert" data-tone="success" role="status">
          <span>{notice}</span>
        </div>
      ) : null}

      {poolsError ? (
        <div className="rf2-ms__match-alert" role="alert">
          <p>{poolsError}</p>
          <button type="button" className="rf2-ms__retry-btn" onClick={onRefreshPools}>Retry</button>
        </div>
      ) : null}

      {showCreate ? (
        <form className="rf2-ms__pool-create" onSubmit={(e) => void handleCreatePool(e)}>
          <div className="rf2-ms__pool-create-grid">
            <InputV2
              label="Pool name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={nameError}
              placeholder="e.g. ICU Critical Care Bench"
              autoComplete="off"
            />
            <TextareaV2
              label="Description"
              rows={1}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Target specialties, branch focus, or shift readiness"
            />
            <InputV2
              label="Tags"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="ICU, SCFHS, Bilingual"
              hint="Comma-separated"
              autoComplete="off"
            />
          </div>
          {createError ? <p className="rf2-ms__match-alert" role="alert">{createError}</p> : null}
          <div className="rf2-ms__header-actions">
            <ButtonV2 type="submit" loading={creating} icon={<Plus />}>Create talent pool</ButtonV2>
            <ButtonV2 type="button" kind="secondary" onClick={() => setShowCreate(false)}>Cancel</ButtonV2>
          </div>
        </form>
      ) : null}

      {loadingPools ? (
        <SkeletonV2 lines={5} label="Loading talent pools…" />
      ) : filteredPools.length === 0 ? (
        <EmptyStateV2
          title={pools.length === 0 ? 'No talent pools yet' : 'No matching talent pools'}
          body={pools.length === 0
            ? 'Create curated bench pools (for example ICU Nurses, Radiology, or Saudi Nationals) to organize passive talent and rank them against open jobs.'
            : 'Try a different search keyword or clear your pool search.'}
          action={
            pools.length === 0 ? (
              <ButtonV2 kind="primary" icon={<FolderPlus />} onClick={() => setShowCreate(true)}>
                Create first talent pool
              </ButtonV2>
            ) : (
              <ButtonV2 kind="secondary" onClick={() => setPoolSearch('')}>Clear search</ButtonV2>
            )
          }
        />
      ) : (
        <div className="rf2-ms__pool-grid">
          {/* Left: Pool Cards Directory */}
          <ul className="rf2-ms__pool-list" aria-label="Talent pool directory">
            {filteredPools.map((pool) => {
              const isSelected = pool.id === activePoolId;
              return (
                <li key={pool.id}>
                  <button
                    type="button"
                    className="rf2-ms__pool-item"
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => onSelectPool(pool.id)}
                  >
                    <div className="rf2-ms__pool-item-top">
                      <span className="rf2-ms__pool-item-name">{pool.name}</span>
                      <span className="rf2-ms__count-pill">{pool.candidateCount} active</span>
                    </div>
                    {pool.description ? <p className="rf2-ms__pool-item-desc">{pool.description}</p> : null}
                    <div className="rf2-ms__pool-item-top">
                      <div className="rf2-ms__pool-tags">
                        {(pool.tags ?? []).map((t) => (
                          <span key={t} className="rf2-ms__pool-tag">{t}</span>
                        ))}
                      </div>
                      <StatusChip tone={pool.status === 'Active' ? 'success' : 'neutral'} label={pool.status} />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>

          {/* Right: Selected Pool Bench Detail */}
          <section className="rf2-ms__pool-detail" aria-label="Selected talent pool members">
            {detailState.kind === 'loading' ? (
              <SkeletonV2 lines={4} label="Loading pool members…" />
            ) : detailState.kind === 'forbidden' ? (
              <ForbiddenStateV2 body="Your role does not include talent pool details." />
            ) : detailState.kind === 'error' ? (
              <EmptyStateV2
                title="Could not load pool"
                body={detailState.message}
                action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setDetailTick((n) => n + 1)}>Try again</ButtonV2>}
              />
            ) : detailState.kind === 'ready' ? (
              <>
                <div className="rf2-ms__pool-detail-head">
                  <div>
                    <div className="rf2-ms__header-actions">
                      <h2 className="rf2-intake__profile-name">{detailState.detail.pool.name}</h2>
                      <StatusChip tone={detailState.detail.pool.status === 'Active' ? 'success' : 'neutral'} label={detailState.detail.pool.status} />
                    </div>
                    {detailState.detail.pool.description ? (
                      <p className="rf2-ms__subtitle">{detailState.detail.pool.description}</p>
                    ) : null}
                    <p className="rf2-intake__rec-meta">
                      {detailState.detail.total} active {detailState.detail.total === 1 ? 'member' : 'members'} · Updated {formatWhen(detailState.detail.pool.updatedAt)}
                    </p>
                  </div>
                  <ButtonV2
                    kind="primary"
                    size="sm"
                    icon={<Target />}
                    onClick={() => onMatchPoolToJob(detailState.detail.pool.id)}
                  >
                    Match pool to job
                  </ButtonV2>
                </div>

                {actionError ? (
                  <div className="rf2-ms__match-alert" role="alert">
                    <p>{actionError}</p>
                  </div>
                ) : null}

                {/* Add Candidate to Pool Search */}
                <form className="rf2-ms__pool-add-row" onSubmit={(e) => void handleSearchPeople(e)}>
                  <InputV2
                    label="Add candidate to pool"
                    value={personQuery}
                    onChange={(e) => setPersonQuery(e.target.value)}
                    error={personError}
                    placeholder="Search active bank candidates by name…"
                    autoComplete="off"
                  />
                  <ButtonV2 kind="secondary" size="sm" type="submit" icon={<Search />}>Find candidate</ButtonV2>
                </form>

                {people.kind === 'loading' ? <SkeletonV2 lines={2} label="Searching candidates…" /> : null}
                {people.kind === 'forbidden' ? <ForbiddenStateV2 body="Your role does not include candidate search." /> : null}
                {people.kind === 'error' ? <p className="rf2-ms__match-alert" role="alert">{people.message}</p> : null}
                {people.kind === 'ready' && people.rows.length === 0 ? (
                  <p className="rf2-intake__rec-meta">No active candidates matched "{personQuery}".</p>
                ) : null}
                {people.kind === 'ready' && people.rows.length > 0 ? (
                  <form className="rf2-intake__stack" onSubmit={(e) => void handleAddMember(e)}>
                    <ul className="rf2-ms__pool-people" aria-label="Candidates to add">
                      {people.rows.map((person) => (
                        <li key={person.id}>
                          <label>
                            <input
                              type="radio"
                              name="rf2-pool-add-person"
                              value={person.id}
                              checked={chosenPerson === person.id}
                              onChange={() => setChosenPerson(person.id)}
                            />
                            <strong>{person.name}</strong>
                            {person.code ? <span className="rf2-intake__rec-meta">({person.code})</span> : null}
                          </label>
                        </li>
                      ))}
                    </ul>
                    <div>
                      <ButtonV2 type="submit" size="sm" icon={<UserPlus />} loading={adding} disabled={!chosenPerson}>
                        Add selected to pool
                      </ButtonV2>
                    </div>
                  </form>
                ) : null}

                {/* Pool Members */}
                {detailState.detail.candidates.length === 0 ? (
                  <EmptyStateV2
                    headingLevel={3}
                    title="No candidates in this pool yet"
                    body="Search for active bank candidates above or save top matches directly from the Skill Match Bench."
                  />
                ) : (
                  <ul className="rf2-ms__pool-members" aria-label="Pool bench members">
                    {detailState.detail.candidates.map((member) => (
                      <li key={member.id} className="rf2-ms__pool-member">
                        <div className="rf2-ms__pool-member-id">
                          <span className="rf2-ms__avatar" data-tone="blue" aria-hidden="true">
                            {getInitials(member.candidateName)}
                          </span>
                          <div>
                            <strong className="rf2-intake__rec-title">{member.candidateName}</strong>
                            <p className="rf2-intake__rec-meta">
                              {[member.source || 'Candidate Bank', `Added ${formatWhen(member.addedAt)}`].join(' · ')}
                            </p>
                          </div>
                        </div>
                        <div className="rf2-ms__pool-member-actions">
                          <Link
                            className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                            to={`/candidates/${encodeURIComponent(member.candidateId)}`}
                          >
                            View profile <ArrowUpRight size={13} aria-hidden="true" />
                          </Link>
                          <ButtonV2
                            kind="danger-outline"
                            size="sm"
                            icon={<Trash2 />}
                            loading={removingId === member.candidateId}
                            aria-label={`Remove ${member.candidateName}`}
                            onClick={() => void handleRemoveMember(member.candidateId)}
                          >
                            Remove
                          </ButtonV2>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}

export function SaveToPoolModal({
  open,
  candidateIds,
  candidateLabel,
  pools,
  onClose,
  onSaved,
}: {
  open: boolean;
  candidateIds: string[];
  candidateLabel: string;
  pools: TalentPoolItem[];
  onClose: () => void;
  onSaved: (poolName: string, count: number) => void;
}) {
  const [selectedPoolId, setSelectedPoolId] = useState<string>(pools[0]?.id ?? '__new__');
  const [newPoolName, setNewPoolName] = useState('');
  const [newPoolTags, setNewPoolTags] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedPoolId(pools[0]?.id ?? '__new__');
    setNewPoolName('');
    setNewPoolTags('');
    setError(null);
  }, [open, pools]);

  const handleSave = async () => {
    if (candidateIds.length === 0) return;
    setError(null);
    setSaving(true);
    try {
      let targetPoolId = selectedPoolId;
      let targetPoolName = pools.find((p) => p.id === targetPoolId)?.name ?? 'Talent Pool';
      if (selectedPoolId === '__new__') {
        const cleanName = newPoolName.trim();
        if (!cleanName) {
          setError('Enter a name for the new talent pool.');
          setSaving(false);
          return;
        }
        const created = await createPool({
          name: cleanName,
          tags: parseTags(newPoolTags),
        });
        targetPoolId = created.id;
        targetPoolName = created.name;
      }

      for (const cid of candidateIds) {
        await addPoolMember(targetPoolId, cid);
      }
      onSaved(targetPoolName, candidateIds.length);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save candidate(s) to talent pool.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={onClose} title="Save to Talent Pool" maxWidthClass="max-w-lg">
      <div className="space-y-4 py-2">
        <div className="rf2-intake__parsed-snap">
          <span className="rf2-intake__eyebrow">Selected talent</span>
          <strong className="rf2-intake__rec-title">{candidateLabel}</strong>
        </div>

        {pools.length > 0 ? (
          <div className="space-y-2" role="radiogroup" aria-label="Choose talent pool">
            {pools.map((pool) => (
              <label key={pool.id} className="rf2-intake__dup-opt" data-selected={selectedPoolId === pool.id ? 'true' : 'false'}>
                <input
                  type="radio"
                  name="save-to-pool-choice"
                  checked={selectedPoolId === pool.id}
                  onChange={() => setSelectedPoolId(pool.id)}
                />
                <div>
                  <p className="rf2-intake__rec-title">{pool.name}</p>
                  <p className="rf2-intake__rec-meta">{pool.candidateCount} active members</p>
                </div>
              </label>
            ))}
            <label className="rf2-intake__dup-opt" data-selected={selectedPoolId === '__new__' ? 'true' : 'false'}>
              <input
                type="radio"
                name="save-to-pool-choice"
                checked={selectedPoolId === '__new__'}
                onChange={() => setSelectedPoolId('__new__')}
              />
              <div>
                <p className="rf2-intake__rec-title">+ Create new talent pool</p>
                <p className="rf2-intake__rec-meta">Group these candidates into a fresh bench pool</p>
              </div>
            </label>
          </div>
        ) : null}

        {selectedPoolId === '__new__' ? (
          <div className="space-y-3">
            <InputV2
              label="New pool name"
              required
              value={newPoolName}
              onChange={(e) => setNewPoolName(e.target.value)}
              placeholder="e.g. ICU Nurses Bench"
            />
            <InputV2
              label="Tags (optional)"
              value={newPoolTags}
              onChange={(e) => setNewPoolTags(e.target.value)}
              placeholder="ICU, ACLS, Riyadh"
            />
          </div>
        ) : null}

        {error ? (
          <div className="rf2-ms__match-alert" role="alert">
            <p>{error}</p>
          </div>
        ) : null}

        <div className="rf2-ms__header-actions" style={{ justifyContent: 'flex-end' }}>
          <ButtonV2 kind="secondary" disabled={saving} onClick={onClose}>Cancel</ButtonV2>
          <ButtonV2 kind="primary" icon={<Layers />} loading={saving} onClick={() => void handleSave()}>
            Save to pool
          </ButtonV2>
        </div>
      </div>
    </Modal>
  );
}

export async function fetchPoolsSafe(): Promise<{ pools: TalentPoolItem[]; error: string | null }> {
  try {
    const res = await fetchPools('');
    const rawList = Array.isArray(res?.data) ? res.data : [];
    const valid = rawList.filter(isValidPoolItem);
    return { pools: valid, error: null };
  } catch (err: unknown) {
    return { pools: [], error: err instanceof Error && err.message ? err.message : 'Could not load talent pools.' };
  }
}

export async function fetchPoolMemberIdsSafe(poolId: string): Promise<Set<string> | null> {
  if (!poolId) return null;
  try {
    const detail = await fetchPool(poolId);
    const ids = new Set<string>();
    for (const m of detail?.candidates ?? []) {
      if (typeof m?.candidateId === 'string') ids.add(m.candidateId);
    }
    return ids;
  } catch {
    return null;
  }
}

export { Users };
