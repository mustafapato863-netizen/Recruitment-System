import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  BriefcaseBusiness, Check, ChevronDown, ChevronLeft, ChevronRight,
  CloudUpload, FolderOpen, Layers, RotateCcw, Search, Tags,
} from 'lucide-react';
import { getApi, postApi } from '../../api/client';
import { fetchVacancyList } from '../../utils/vacancyAccess';
import { ButtonV2, TabsV2, WorkspaceHeaderV2 } from '../../components/v2';
import { PageState } from '../../components/ui/PageState';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/ui/ToastContext';
import { EditPositionRequirementsModal } from '../../components/vacancy/EditPositionRequirementsModal';
import type { Candidate, TalentPoolItem, Vacancy } from '@recruitflow/contracts';
import {
  fetchPoolMemberIdsSafe, fetchPoolsSafe, SaveToPoolModal, TalentPoolsWorkspacePanel,
} from './TalentPoolsWorkspacePanel';
import {
  ACCEPTING_APPLICATION_STATUSES,
  CANDIDATE_FETCH_PAGE_SIZE,
  EMPTY_SERVER_FIELDS,
  PAGE_SIZE,
  SUGGESTIONS_CACHE_TTL_MS,
  applyLocalPipeline,
  applyServerMatch,
  buildPageWindow,
  classifyAvailability,
  isApplicationExists,
  parsePage,
  parseSort,
  parseSuggestions,
  parseTier,
  readStatusCode,
  sameQuery,
  type LocalPipelineMembership,
  type MatchSkillsVacancy,
  type MatchTier,
  type ScoredBenchCandidate,
  type ServerJobMatch,
} from './matchSkillsModel';
import { MatchJobSpecCard } from './MatchJobSpecCard';
import { MatchCandidateCard } from './MatchCandidateCard';
import '../styles/v2-layout.css';
import './match-skills.css';

export function TalentPoolPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { show } = useToast();
  const suppressVacancyReload = useRef<string | null>(null);

  const [vacancies, setVacancies] = useState<MatchSkillsVacancy[]>([]);
  const [selectedVacancyId, setSelectedVacancyId] = useState<string>('');
  const [benchCandidates, setBenchCandidates] = useState<Candidate[]>([]);
  const [candidateServerTotal, setCandidateServerTotal] = useState<number | null>(null);
  const [isPrefetchingMore, setIsPrefetchingMore] = useState(false);
  const [serverJobMatch, setServerJobMatch] = useState<ServerJobMatch | null>(null);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  const [suggestionsRetryTick, setSuggestionsRetryTick] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pipelineMembership, setPipelineMembership] = useState<Record<string, LocalPipelineMembership>>({});
  const loadGeneration = useRef(0);
  const suggestionGeneration = useRef(0);
  const suggestionsCacheRef = useRef<Map<string, { data: ServerJobMatch; cachedAt: number }>>(new Map());
  const prefetchedServerPagesRef = useRef<Set<number>>(new Set([1]));
  const nextPageSliceCacheRef = useRef<{ source: ScoredBenchCandidate[]; page: number; rows: ScoredBenchCandidate[] } | null>(null);
  const listTopRef = useRef<HTMLDivElement | null>(null);
  const internalSearchWritesRef = useRef<Set<string>>(new Set());
  const prevFilterStateRef = useRef<{
    selectedVacancyId: string;
    benchSearch: string;
    locationFilter: string;
    expFilter: string;
    availFilter: string;
    tierFilter: MatchTier;
    sortBy: 'best' | 'exp' | 'name';
  } | null>(null);

  const [workspaceTab, setWorkspaceTab] = useState<'match' | 'pools'>(() =>
    searchParams.get('tab') === 'pools' ? 'pools' : 'match',
  );
  const [pools, setPools] = useState<TalentPoolItem[]>([]);
  const [loadingPools, setLoadingPools] = useState(false);
  const [poolsError, setPoolsError] = useState<string | null>(null);
  const [poolsTick, setPoolsTick] = useState(0);
  const [selectedPoolId, setSelectedPoolId] = useState<string>(() => searchParams.get('pool') ?? '');
  const [poolFilterId, setPoolFilterId] = useState<string>('');
  const [poolMemberIds, setPoolMemberIds] = useState<Set<string> | null>(null);
  const [poolModalTarget, setPoolModalTarget] = useState<{ ids: string[]; label: string } | null>(null);

  const [benchSearch, setBenchSearch] = useState(() => searchParams.get('q') ?? '');
  const [locationFilter, setLocationFilter] = useState('');
  const [expFilter, setExpFilter] = useState('');
  const [availFilter, setAvailFilter] = useState('');
  const [sortBy, setSortBy] = useState<'best' | 'exp' | 'name'>(() => parseSort(searchParams.get('sort')));
  const [tierFilter, setTierFilter] = useState<MatchTier>(() => parseTier(searchParams.get('tier')));
  const [currentPage, setCurrentPage] = useState<number>(() => parsePage(searchParams.get('page')));
  const [expandedCandidateId, setExpandedCandidateId] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoadingPools(true);
    void fetchPoolsSafe().then(({ pools: list, error: err }) => {
      if (!live) return;
      setPools(list);
      setPoolsError(err);
      setLoadingPools(false);
    });
    return () => {
      live = false;
    };
  }, [poolsTick]);

  useEffect(() => {
    if (!poolFilterId) {
      setPoolMemberIds(null);
      return;
    }
    let live = true;
    void fetchPoolMemberIdsSafe(poolFilterId).then((ids) => {
      if (live) setPoolMemberIds(ids);
    });
    return () => {
      live = false;
    };
  }, [poolFilterId, poolsTick]);

  const [isEditRequirementsOpen, setIsEditRequirementsOpen] = useState(false);

  const [fastTrackTarget, setFastTrackTarget] = useState<{
    candidate: Candidate;
    evidenceLabel: string;
  } | null>(null);
  const [fastTrackNote, setFastTrackNote] = useState('');
  const [isFastTracking, setIsFastTracking] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = async (vacancyQuery: string, positionQuery: string) => {
    const generation = ++loadGeneration.current;
    setLoading(true);
    setError(null);

    try {
      const [vacsRes, candsRes] = await Promise.all([
        fetchVacancyList().then(({ full, redacted }) => {
          const fullIds = new Set(full.map((v) => v.id));
          const fullRows: MatchSkillsVacancy[] = full.map((v: Vacancy) => ({
            ...v,
            redacted: false,
          }));
          const extra: MatchSkillsVacancy[] = (redacted || [])
            .filter((r) => !fullIds.has(r.id))
            .map((r) => ({
              id: r.id,
              title: r.title || 'Restricted job',
              vacancyCode: 'Restricted',
              status: 'Restricted',
              department: '',
              location: r.site?.name || 'Restricted location',
              openings: r.seats?.target ?? null,
              requiredSkills: [],
              redacted: true,
              siteName: r.site?.name ?? null,
              targetSeats: r.seats?.target ?? null,
            }));
          return [...fullRows, ...extra];
        }),
        getApi<{ data?: Candidate[]; total?: number } | Candidate[]>(`/candidates?pageSize=${CANDIDATE_FETCH_PAGE_SIZE}`),
      ]);

      if (generation !== loadGeneration.current) return;

      const vacList = vacsRes;
      const candList = Array.isArray(candsRes) ? candsRes : candsRes?.data || [];
      const totalFromServer = !Array.isArray(candsRes) && typeof candsRes?.total === 'number'
        ? candsRes.total
        : null;

      prefetchedServerPagesRef.current = new Set([1]);
      setCandidateServerTotal(totalFromServer);
      setVacancies(vacList);
      setBenchCandidates(candList);

      if (vacancyQuery && vacList.some((v) => v.id === vacancyQuery)) {
        setSelectedVacancyId(vacancyQuery);
      } else if (positionQuery && vacList.some((v) => v.positionId === positionQuery)) {
        const found = vacList.find((v) => v.positionId === positionQuery);
        if (found) setSelectedVacancyId(found.id);
      } else if (vacList.length > 0) {
        const defaultOpen =
          vacList.find((v) => !v.redacted && v.status === 'Open') ||
          vacList.find((v) => !v.redacted) ||
          vacList[0];
        setSelectedVacancyId(defaultOpen.id);
      }
    } catch (err: unknown) {
      if (generation !== loadGeneration.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load sourcing data.');
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  };

  const vacancyQuery = searchParams.get('vacancyId') ?? '';
  const positionQuery = searchParams.get('positionId') ?? '';

  useEffect(() => {
    if (suppressVacancyReload.current && suppressVacancyReload.current === vacancyQuery) {
      suppressVacancyReload.current = null;
      return;
    }
    void loadData(vacancyQuery, positionQuery);
  }, [vacancyQuery, positionQuery]);

  useEffect(() => {
    setSelectedIds([]);
  }, [selectedVacancyId]);

  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    if (workspaceTab === 'pools') next.set('tab', 'pools');
    else next.delete('tab');
    if (selectedVacancyId) next.set('vacancyId', selectedVacancyId);
    if (benchSearch) next.set('q', benchSearch);
    else next.delete('q');
    if (tierFilter !== 'all') next.set('tier', tierFilter);
    else next.delete('tier');
    if (sortBy !== 'best') next.set('sort', sortBy);
    else next.delete('sort');
    if (currentPage > 1) next.set('page', String(currentPage));
    else next.delete('page');
    if (sameQuery(next, searchParams)) return;
    if (selectedVacancyId && selectedVacancyId !== vacancyQuery) {
      suppressVacancyReload.current = selectedVacancyId;
    }
    const serialized = next.toString();
    internalSearchWritesRef.current.add(serialized);
    if (internalSearchWritesRef.current.size > 12) {
      const oldest = internalSearchWritesRef.current.values().next().value;
      if (oldest !== undefined) internalSearchWritesRef.current.delete(oldest);
    }
    setSearchParams(next, { replace: true });
  }, [workspaceTab, selectedVacancyId, benchSearch, tierFilter, sortBy, currentPage, searchParams, setSearchParams, vacancyQuery]);

  useEffect(() => {
    const raw = searchParams.toString();
    if (internalSearchWritesRef.current.has(raw)) {
      internalSearchWritesRef.current.delete(raw);
      return;
    }
    if (document.activeElement?.id === 'rf2-ms-candidate-search') return;
    const nextTab = searchParams.get('tab') === 'pools' ? 'pools' : 'match';
    const nextQuery = searchParams.get('q') ?? '';
    const nextTier = parseTier(searchParams.get('tier'));
    const nextSort = parseSort(searchParams.get('sort'));
    const nextPage = parsePage(searchParams.get('page'));
    setWorkspaceTab((current) => (current === nextTab ? current : nextTab));
    setBenchSearch((current) => (current === nextQuery ? current : nextQuery));
    setTierFilter((current) => (current === nextTier ? current : nextTier));
    setSortBy((current) => (current === nextSort ? current : nextSort));
    setCurrentPage((current) => (current === nextPage ? current : nextPage));
  }, [searchParams]);

  useEffect(() => {
    const prev = prevFilterStateRef.current;
    prevFilterStateRef.current = {
      selectedVacancyId,
      benchSearch,
      locationFilter,
      expFilter,
      availFilter,
      tierFilter,
      sortBy,
    };
    if (!prev) return;
    const onlyInitialVacancyAutoSelected =
      !prev.selectedVacancyId &&
      Boolean(selectedVacancyId) &&
      prev.benchSearch === benchSearch &&
      prev.locationFilter === locationFilter &&
      prev.expFilter === expFilter &&
      prev.availFilter === availFilter &&
      prev.tierFilter === tierFilter &&
      prev.sortBy === sortBy;
    if (onlyInitialVacancyAutoSelected) return;
    setCurrentPage(1);
    setExpandedCandidateId(null);
  }, [selectedVacancyId, benchSearch, locationFilter, expFilter, availFilter, tierFilter, sortBy]);

  useEffect(() => {
    const vacancy = vacancies.find((item) => item.id === selectedVacancyId) ?? null;
    if (!selectedVacancyId || !vacancy || vacancy.redacted) {
      suggestionGeneration.current += 1;
      setServerJobMatch(null);
      setSuggestionsError(null);
      return;
    }
    const vacancyId = selectedVacancyId;
    const cached = suggestionsRetryTick === 0 ? suggestionsCacheRef.current.get(vacancyId) : undefined;
    if (cached && Date.now() - cached.cachedAt < SUGGESTIONS_CACHE_TTL_MS) {
      suggestionGeneration.current += 1;
      setServerJobMatch(cached.data);
      setSuggestionsError(null);
      return;
    }

    const generation = ++suggestionGeneration.current;
    let active = true;
    setSuggestionsError(null);
    setServerJobMatch((current) => (current?.vacancyId === vacancyId ? current : null));
    void (async () => {
      try {
        const raw: unknown = await getApi<unknown>(`/vacancies/${encodeURIComponent(vacancyId)}/suggestions`);
        if (!active || generation !== suggestionGeneration.current) return;
        const parsed = parseSuggestions(raw, vacancyId);
        if (!parsed) throw new Error('Could not read skill matches for this job.');
        suggestionsCacheRef.current.set(vacancyId, { data: parsed, cachedAt: Date.now() });
        setServerJobMatch(parsed);
        setSuggestionsError(null);
      } catch (err: unknown) {
        if (!active || generation !== suggestionGeneration.current) return;
        const status = readStatusCode(err);
        setServerJobMatch(null);
        setSuggestionsError(status === 403
          ? 'You do not have permission to match candidates for this job.'
          : err instanceof Error ? err.message : 'Could not load server skill matches for this job.');
      }
    })();
    return () => {
      active = false;
    };
  }, [selectedVacancyId, vacancies, suggestionsRetryTick]);

  const selectedVacancy = useMemo(() => {
    return vacancies.find((v) => v.id === selectedVacancyId) || null;
  }, [vacancies, selectedVacancyId]);

  const activeRequiredSkills = useMemo(() => {
    if (serverJobMatch?.vacancyId === selectedVacancyId) {
      const names = [...serverJobMatch.requiredSkills, ...serverJobMatch.unmappedRequiredSkills];
      return [...new Set(names)];
    }
    return (selectedVacancy?.requiredSkills ?? []).map((skill) => skill.trim()).filter(Boolean);
  }, [selectedVacancy, selectedVacancyId, serverJobMatch]);

  const scoredCandidates = useMemo(() => benchCandidates
    .map((candidate) => {
      const row: ScoredBenchCandidate = {
        candidate,
        matchedSkills: [],
        profileOnlySkills: [],
        missingSkills: [],
        displayScore: 0,
        availability: classifyAvailability(candidate),
        ...EMPTY_SERVER_FIELDS,
        scoreState: suggestionsError ? 'unavailable' : activeRequiredSkills.length ? 'not-evaluated' : 'needs-requirements',
      };
      const evaluated = suggestionsError ? row : applyServerMatch(row, serverJobMatch, selectedVacancyId, activeRequiredSkills);
      return applyLocalPipeline(evaluated, pipelineMembership, selectedVacancyId);
    })
    .sort((a, b) => Number(Boolean(a.scoreState)) - Number(Boolean(b.scoreState)) || b.displayScore - a.displayScore),
  [benchCandidates, activeRequiredSkills, serverJobMatch, selectedVacancyId, pipelineMembership, suggestionsError]);

  const distinctLocations = useMemo(() => {
    return Array.from(new Set(benchCandidates.map((c) => c.location).filter((loc): loc is string => Boolean(loc))));
  }, [benchCandidates]);

  const tierCounts = useMemo(() => {
    const scored = scoredCandidates.filter((i) => !i.scoreState);
    const best = scored.filter((i) => i.displayScore >= 85).length;
    const good = scored.filter((i) => i.displayScore >= 75 && i.displayScore < 85).length;
    const potential = scored.filter((i) => i.displayScore >= 60 && i.displayScore < 75).length;
    const low = scored.filter((i) => i.displayScore < 60).length;
    return { all: scoredCandidates.length, best, good, potential, low };
  }, [scoredCandidates]);

  const filteredCandidates = useMemo(() => {
    const list = scoredCandidates.filter((item) => {
      const c = item.candidate;
      const fullName = `${c.firstName || ''} ${c.lastName || ''}`.toLowerCase();
      const title = (c.currentTitle || '').toLowerCase();
      const loc = (c.location || '').toLowerCase();
      const skillsText = [...(c.skills || []), ...item.matchedSkills].join(' ').toLowerCase();
      const q = benchSearch.toLowerCase().trim();

      const matchesSearch = !q || fullName.includes(q) || title.includes(q) || loc.includes(q) || skillsText.includes(q);
      const matchesLoc = !locationFilter || c.location === locationFilter;
      const exp = c.experienceYears;
      const matchesExp =
        !expFilter ||
        (typeof exp === 'number' && (
          (expFilter === '0-3' && exp <= 3) ||
          (expFilter === '4-6' && exp >= 4 && exp <= 6) ||
          (expFilter === '7+' && exp >= 7)
        ));
      const matchesAvail = !availFilter || item.availability === availFilter;

      const matchesTier =
        tierFilter === 'all' ||
        (!item.scoreState && (
          (tierFilter === 'best' && item.displayScore >= 85) ||
          (tierFilter === 'good' && item.displayScore >= 75 && item.displayScore < 85) ||
          (tierFilter === 'potential' && item.displayScore >= 60 && item.displayScore < 75) ||
          (tierFilter === 'low' && item.displayScore < 60)
        ));
      const matchesPool = !poolFilterId || !poolMemberIds || poolMemberIds.has(c.id);

      return matchesSearch && matchesLoc && matchesExp && matchesAvail && matchesTier && matchesPool;
    });

    if (sortBy === 'exp') {
      return [...list].sort((a, b) => (b.candidate.experienceYears ?? 0) - (a.candidate.experienceYears ?? 0));
    }
    if (sortBy === 'name') {
      return [...list].sort((a, b) =>
        `${a.candidate.firstName} ${a.candidate.lastName}`.localeCompare(`${b.candidate.firstName} ${b.candidate.lastName}`),
      );
    }
    return list;
  }, [scoredCandidates, benchSearch, locationFilter, expFilter, availFilter, tierFilter, sortBy, poolFilterId, poolMemberIds]);

  const totalPages = Math.max(1, Math.ceil(filteredCandidates.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (safePage - 1) * PAGE_SIZE;

  const paginatedCandidates = useMemo(() => {
    const cached = nextPageSliceCacheRef.current;
    if (cached && cached.source === filteredCandidates && cached.page === safePage) {
      return cached.rows;
    }
    return filteredCandidates.slice(pageStartIndex, pageStartIndex + PAGE_SIZE);
  }, [filteredCandidates, safePage, pageStartIndex]);

  useEffect(() => {
    if (safePage < totalPages) {
      const nextStart = safePage * PAGE_SIZE;
      nextPageSliceCacheRef.current = {
        source: filteredCandidates,
        page: safePage + 1,
        rows: filteredCandidates.slice(nextStart, nextStart + PAGE_SIZE),
      };
    } else {
      nextPageSliceCacheRef.current = null;
    }

    if (
      candidateServerTotal === null ||
      benchCandidates.length >= candidateServerTotal ||
      benchCandidates.length === 0
    ) {
      return;
    }
    const nearLoadedEnd = (safePage + 1) * PAGE_SIZE >= benchCandidates.length;
    if (!nearLoadedEnd) return;

    const nextServerPage = Math.floor(benchCandidates.length / CANDIDATE_FETCH_PAGE_SIZE) + 1;
    if (prefetchedServerPagesRef.current.has(nextServerPage)) return;
    prefetchedServerPagesRef.current.add(nextServerPage);

    const activeLoadGen = loadGeneration.current;
    let alive = true;
    setIsPrefetchingMore(true);
    void (async () => {
      try {
        const res = await getApi<{ data?: Candidate[]; total?: number } | Candidate[]>(
          `/candidates?pageSize=${CANDIDATE_FETCH_PAGE_SIZE}&page=${nextServerPage}`,
        );
        if (!alive || activeLoadGen !== loadGeneration.current) return;
        const incoming = Array.isArray(res) ? res : res?.data || [];
        if (!Array.isArray(res) && typeof res?.total === 'number') {
          setCandidateServerTotal(res.total);
        }
        if (incoming.length > 0) {
          setBenchCandidates((prev) => {
            const seen = new Set(prev.map((c) => c.id));
            const fresh = incoming.filter((c) => !seen.has(c.id));
            return fresh.length > 0 ? [...prev, ...fresh] : prev;
          });
        }
      } catch {
        prefetchedServerPagesRef.current.delete(nextServerPage);
      } finally {
        if (alive) setIsPrefetchingMore(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [filteredCandidates, safePage, totalPages, candidateServerTotal, benchCandidates.length]);

  const pageWindow = useMemo(() => buildPageWindow(safePage, totalPages), [safePage, totalPages]);

  const goToPage = (targetPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, targetPage));
    if (clamped === safePage) return;
    setCurrentPage(clamped);
    setExpandedCandidateId(null);
    if (typeof listTopRef.current?.scrollIntoView === 'function') {
      listTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const resetFilters = () => {
    setBenchSearch('');
    setLocationFilter('');
    setExpFilter('');
    setAvailFilter('');
    setPoolFilterId('');
    setTierFilter('all');
    setSortBy('best');
    setCurrentPage(1);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const rememberInPipeline = (candidateId: string, vacancyId: string, applicationId: string | null) => {
    suggestionsCacheRef.current.delete(vacancyId);
    setPipelineMembership((current) => ({
      ...current,
      [`${vacancyId}:${candidateId}`]: { applicationId, stage: 'Applied' },
    }));
  };

  const handleFastTrackSubmit = async () => {
    if (!fastTrackTarget || !selectedVacancy) return;
    const candidateId = fastTrackTarget.candidate.id;
    const vacancyId = selectedVacancy.id;
    const note = fastTrackNote.trim();
    const personName = `${fastTrackTarget.candidate.firstName} ${fastTrackTarget.candidate.lastName}`.trim();
    setIsFastTracking(true);
    try {
      const created = await postApi<{ id?: string }>('/applications', { candidateId, vacancyId });
      const applicationId = created?.id ?? null;
      if (note && applicationId) {
        await postApi(`/applications/${encodeURIComponent(applicationId)}/notes`, { content: note }).catch(() => {});
      }
      rememberInPipeline(candidateId, vacancyId, applicationId);
      show({
        tone: 'success',
        title: 'Added to job',
        message: `${personName} is now on ${selectedVacancy.title || 'this job'} at Applied.`,
      });
      setFastTrackTarget(null);
      setFastTrackNote('');
    } catch (err: unknown) {
      if (isApplicationExists(err)) {
        rememberInPipeline(candidateId, vacancyId, null);
        show({
          tone: 'info',
          title: 'Already in pipeline',
          message: `${personName} is already on ${selectedVacancy.title || 'this job'}.`,
        });
        setFastTrackTarget(null);
        setFastTrackNote('');
        return;
      }
      show({
        tone: 'error',
        title: 'Could not add candidate',
        message: err instanceof Error ? err.message : 'Could not add this person to the job.',
      });
    } finally {
      setIsFastTracking(false);
    }
  };

  const handlePositionRequirementsSaved = (updated: {
    requiredSkills: string[];
    minExperienceYears: number | null;
    location: string;
    department: string;
    qualifications?: string | null;
    jobSummary?: string | null;
  }) => {
    if (selectedVacancyId) {
      suggestionsCacheRef.current.delete(selectedVacancyId);
    }
    setVacancies((prev) =>
      prev.map((v) =>
        v.id === selectedVacancyId
          ? {
              ...v,
              requiredSkills: updated.requiredSkills,
              minExperienceYears: updated.minExperienceYears,
              location: updated.location,
              department: updated.department,
              qualifications: updated.qualifications ?? v.qualifications,
              jobSummary: updated.jobSummary ?? v.jobSummary,
            }
          : v,
      ),
    );
    show({
      tone: 'success',
      title: 'Requirements saved',
      message: 'Job requirements updated. Evidence matches will refresh.',
    });
  };

  const unmappedRequiredSkills = serverJobMatch?.vacancyId === selectedVacancyId ? serverJobMatch.unmappedRequiredSkills : [];
  const jobIsRedacted = Boolean(selectedVacancy?.redacted);
  const pipelineBlocked = !selectedVacancy || jobIsRedacted || activeRequiredSkills.length === 0 || Boolean(suggestionsError);
  const jobNotAccepting = Boolean(selectedVacancy) && !ACCEPTING_APPLICATION_STATUSES.has(selectedVacancy?.status ?? '');
  const compareCountOk = selectedIds.length >= 2 && selectedIds.length <= 4;
  const compareReady = compareCountOk && Boolean(selectedVacancy) && !jobIsRedacted;
  const compareHref = selectedVacancy
    ? `/candidates/compare?job=${encodeURIComponent(selectedVacancy.id)}&ids=${selectedIds.map((id) => encodeURIComponent(id)).join(',')}`
    : '/candidates/compare';

  return (
    <div className="rf2-ms">
      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · Sourcing & matching"
        title="Match Skills"
        icon={<Tags />}
        description="Compare candidates against job requirements and save them to talent pools."
        actions={
          <>
            <Link className="rf2-btn rf2-btn--primary rf2-btn--md" to="/candidates/upload-cv">
              <CloudUpload aria-hidden="true" /> Upload CVs
            </Link>
            <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to="/cv-bank">
              <FolderOpen aria-hidden="true" /> CV Bank
            </Link>
          </>
        }
      >
        <TabsV2
          workspace
          ariaLabel="Sourcing workspace"
          activeKey={`sourcing-${workspaceTab}`}
          items={[
            { key: 'sourcing-match', label: 'Skill Match Bench', icon: <BriefcaseBusiness />, controls: workspaceTab === 'match' ? 'sourcing-panel' : undefined },
            { key: 'sourcing-pools', label: 'Talent Pools', icon: <Layers />, count: pools.length, controls: workspaceTab === 'pools' ? 'sourcing-panel' : undefined },
          ]}
          onChange={(key) => setWorkspaceTab(key === 'sourcing-pools' ? 'pools' : 'match')}
        />
      </WorkspaceHeaderV2>

      <div className="rf2-ms__workspace-panel" id="sourcing-panel" role="tabpanel" aria-labelledby={`rf2-tab-sourcing-${workspaceTab}`}>
        {workspaceTab === 'pools' ? (
          <TalentPoolsWorkspacePanel
            pools={pools}
            loadingPools={loadingPools}
            poolsError={poolsError}
            openJobsCount={vacancies.filter((v) => !v.redacted && ACCEPTING_APPLICATION_STATUSES.has(v.status ?? '')).length}
            selectedPoolId={selectedPoolId}
            onSelectPool={setSelectedPoolId}
            onRefreshPools={() => setPoolsTick((n) => n + 1)}
            onMatchPoolToJob={(poolId) => {
              setPoolFilterId(poolId);
              setWorkspaceTab('match');
            }}
          />
        ) : (
          <>
            {error ? (
              <div className="rf2-ms__error-alert" role="alert">
                {error}
              </div>
            ) : null}

            {suggestionsError ? (
              <div className="rf2-ms__match-alert" role="alert">
                <p>{suggestionsError}</p>
                <button type="button" className="rf2-ms__retry-btn" onClick={() => setSuggestionsRetryTick((tick) => tick + 1)}>
                  Retry matching
                </button>
              </div>
            ) : null}

            <MatchJobSpecCard
              vacancies={vacancies}
              selectedVacancyId={selectedVacancyId}
              selectedVacancy={selectedVacancy}
              activeRequiredSkills={activeRequiredSkills}
              unmappedRequiredSkills={unmappedRequiredSkills}
              onSelectVacancy={setSelectedVacancyId}
              onEditRequirements={() => setIsEditRequirementsOpen(true)}
            />

            {/* Filter & Sort Toolbar */}
            <div className="rf2-ms__toolbar">
              <div className="rf2-ms__filters-left">
                <div className="rf2-ms__search-wrap">
                  <Search aria-hidden="true" />
                  <input
                    id="rf2-ms-candidate-search"
                    type="text"
                    value={benchSearch}
                    onChange={(e) => setBenchSearch(e.target.value)}
                    placeholder="Search candidates by name, skill, or keyword..."
                    aria-label="Search candidates by name, skill, or keyword"
                    className="rf2-ms__search-input"
                  />
                </div>
                <div className="rf2-ms__filter-box" data-active={locationFilter ? 'true' : undefined}>
                  <span className="rf2-ms__filter-label" aria-hidden="true">
                    {locationFilter || 'All locations'}
                  </span>
                  <ChevronDown className="rf2-ms__filter-chevron" aria-hidden="true" />
                  <select
                    aria-label="Filter by location"
                    value={locationFilter}
                    onChange={(e) => setLocationFilter(e.target.value)}
                    className="rf2-ms__native-select"
                  >
                    <option value="">All locations</option>
                    {distinctLocations.map((loc) => (
                      <option key={loc} value={loc}>{loc}</option>
                    ))}
                  </select>
                </div>
                <div className="rf2-ms__filter-box" data-active={expFilter ? 'true' : undefined}>
                  <span className="rf2-ms__filter-label" aria-hidden="true">
                    {expFilter === '0-3' ? '0–3 years' : expFilter === '4-6' ? '4–6 years' : expFilter === '7+' ? '7+ years' : 'All experience'}
                  </span>
                  <ChevronDown className="rf2-ms__filter-chevron" aria-hidden="true" />
                  <select
                    aria-label="Filter by experience"
                    value={expFilter}
                    onChange={(e) => setExpFilter(e.target.value)}
                    className="rf2-ms__native-select"
                  >
                    <option value="">All experience</option>
                    <option value="0-3">0–3 years</option>
                    <option value="4-6">4–6 years</option>
                    <option value="7+">7+ years</option>
                  </select>
                </div>
                <div className="rf2-ms__filter-box" data-active={availFilter ? 'true' : undefined}>
                  <span className="rf2-ms__filter-label" aria-hidden="true">
                    {availFilter === 'available' ? 'Available' : availFilter === 'notice' ? 'Notice period' : 'All availability'}
                  </span>
                  <ChevronDown className="rf2-ms__filter-chevron" aria-hidden="true" />
                  <select
                    aria-label="Filter by availability"
                    value={availFilter}
                    onChange={(e) => setAvailFilter(e.target.value)}
                    className="rf2-ms__native-select"
                  >
                    <option value="">All availability</option>
                    <option value="available">Available</option>
                    <option value="notice">Notice period</option>
                  </select>
                </div>
                {pools.length > 0 ? (
                  <div className="rf2-ms__filter-box" data-active={poolFilterId ? 'true' : undefined}>
                    <span className="rf2-ms__filter-label" aria-hidden="true">
                      {pools.find((p) => p.id === poolFilterId)?.name || 'All talent pools'}
                    </span>
                    <ChevronDown className="rf2-ms__filter-chevron" aria-hidden="true" />
                    <select
                      aria-label="Filter by talent pool"
                      value={poolFilterId}
                      onChange={(e) => setPoolFilterId(e.target.value)}
                      className="rf2-ms__native-select"
                    >
                      <option value="">All talent pools</option>
                      {pools.map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.candidateCount})</option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <button type="button" className="rf2-ms__reset-btn" onClick={resetFilters}>
                  <RotateCcw aria-hidden="true" />
                  <span>Reset</span>
                </button>
              </div>

              <div className="rf2-ms__sort-right">
                <span className="rf2-ms__sort-label">Sort by</span>
                <div className="rf2-ms__filter-box">
                  <span className="rf2-ms__filter-label" aria-hidden="true">
                    {sortBy === 'exp' ? 'Experience: High to low' : sortBy === 'name' ? 'Name: A–Z' : 'Best match'}
                  </span>
                  <ChevronDown className="rf2-ms__filter-chevron" aria-hidden="true" />
                  <select
                    aria-label="Sort candidates"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'best' | 'exp' | 'name')}
                    className="rf2-ms__native-select"
                  >
                    <option value="best">Best match</option>
                    <option value="exp">Experience: High to low</option>
                    <option value="name">Name: A–Z</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Match Tier Tabs */}
            <div ref={listTopRef} className="rf2-ms__tabs" role="tablist" aria-label="Candidate match tiers">
              {([
                ['all', `All candidates (${tierCounts.all})`],
                ['best', `Best match (${tierCounts.best})`],
                ['good', `Good match (${tierCounts.good})`],
                ['potential', `Potential match (${tierCounts.potential})`],
                ['low', `Low match (${tierCounts.low})`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tierFilter === key}
                  className="rf2-ms__tab"
                  onClick={() => setTierFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {selectedIds.length > 0 ? (
              <div className="rf2-ms__toolbar" role="region" aria-label="Selected candidates">
                <div className="rf2-ms__filters-left">
                  <span className="rf2-ms__sort-label">{selectedIds.length} selected</span>
                  {compareReady ? (
                    <Link className="rf2-ms__btn-primary rf2-ms__touch-action" to={compareHref}>
                      Compare selected ({selectedIds.length})
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="rf2-ms__btn-secondary rf2-ms__touch-action"
                      disabled
                      aria-describedby={compareCountOk ? undefined : 'compare-selection-hint'}
                      title={compareCountOk ? 'Choose an open job before comparing' : 'Select 2 to 4 candidates to compare'}
                    >
                      Compare selected ({selectedIds.length})
                    </button>
                  )}
                  {compareCountOk ? null : (
                    <span id="compare-selection-hint">Select 2 to 4 candidates to compare</span>
                  )}
                  <button
                    type="button"
                    className="rf2-ms__btn-secondary rf2-ms__touch-action"
                    onClick={() => setPoolModalTarget({ ids: selectedIds, label: `${selectedIds.length} selected candidate${selectedIds.length === 1 ? '' : 's'}` })}
                  >
                    <Layers aria-hidden="true" />
                    <span>Save selected to pool</span>
                  </button>
                  <button type="button" className="rf2-ms__reset-btn rf2-ms__touch-action" onClick={() => setSelectedIds([])}>
                    Clear selection
                  </button>
                </div>
              </div>
            ) : null}

            {/* Candidate Match Cards List */}
            {loading ? (
              <PageState kind="loading" title="Loading skill matches" />
            ) : filteredCandidates.length === 0 ? (
              <div className="rf2-ms__empty" role="status">
                <div className="rf2-ms__empty-icon">
                  <Search size={20} aria-hidden="true" />
                </div>
                <h3 className="rf2-ms__empty-title">No matching candidates</h3>
                <p className="rf2-ms__empty-sub">
                  Try resetting filters or choosing another match tier.
                </p>
              </div>
            ) : (
              <>
                <div className="rf2-ms__list">
                  {paginatedCandidates.map((row, index) => (
                    <MatchCandidateCard
                      key={row.candidate.id}
                      row={row}
                      rowIndex={pageStartIndex + index}
                      selected={selectedIds.includes(row.candidate.id)}
                      expanded={expandedCandidateId === row.candidate.id}
                      selectedVacancy={selectedVacancy}
                      totalSkillsCount={activeRequiredSkills.length}
                      pipelineBlocked={pipelineBlocked}
                      jobNotAccepting={jobNotAccepting}
                      onToggleSelect={toggleSelect}
                      onToggleExpand={(id) => setExpandedCandidateId((curr) => (curr === id ? null : id))}
                      onFastTrack={setFastTrackTarget}
                      onSaveToPool={setPoolModalTarget}
                    />
                  ))}
                </div>

                <div className="rf2-ms__pager">
                  <div className="rf2-ms__pager-meta">
                    <span className="rf2-ms__pager-count">
                      Showing <strong>{pageStartIndex + 1}–{Math.min(pageStartIndex + PAGE_SIZE, filteredCandidates.length)}</strong> of <strong>{filteredCandidates.length}</strong> candidates
                    </span>
                    <span className="rf2-ms__pager-pill">{PAGE_SIZE} per page</span>
                    {isPrefetchingMore ? (
                      <span className="rf2-ms__pager-cache">Caching more…</span>
                    ) : safePage < totalPages ? (
                      <span className="rf2-ms__pager-cache">Next page cached</span>
                    ) : null}
                  </div>

                  {totalPages > 1 ? (
                    <nav className="rf2-ms__pager-nav" aria-label="Candidate pagination">
                      <button
                        type="button"
                        className="rf2-ms__page-btn rf2-ms__page-btn--step"
                        disabled={safePage <= 1}
                        onClick={() => goToPage(safePage - 1)}
                        aria-label="Previous page"
                      >
                        <ChevronLeft aria-hidden="true" />
                        <span>Previous</span>
                      </button>
                      {pageWindow.map((item, idx) =>
                        item === 'ellipsis' ? (
                          <span key={`e-${idx}`} className="rf2-ms__page-ellipsis" aria-hidden="true">…</span>
                        ) : (
                          <button
                            key={item}
                            type="button"
                            className="rf2-ms__page-btn"
                            data-active={item === safePage ? 'true' : undefined}
                            aria-current={item === safePage ? 'page' : undefined}
                            aria-label={`Page ${item}`}
                            onClick={() => goToPage(item)}
                          >
                            {item}
                          </button>
                        ),
                      )}
                      <button
                        type="button"
                        className="rf2-ms__page-btn rf2-ms__page-btn--step"
                        disabled={safePage >= totalPages}
                        onClick={() => goToPage(safePage + 1)}
                        aria-label="Next page"
                      >
                        <span>Next</span>
                        <ChevronRight aria-hidden="true" />
                      </button>
                    </nav>
                  ) : null}
                </div>
              </>
            )}

            {/* Add to Pipeline Modal */}
            {fastTrackTarget && selectedVacancy ? (
              <Modal
                isOpen={Boolean(fastTrackTarget)}
                onClose={() => setFastTrackTarget(null)}
                title="Add to pipeline"
                maxWidthClass="max-w-lg"
              >
                <div className="rf2-ms__modal-stack">
                  <div className="rf2-ms__modal-summary">
                    <div>
                      <h4 className="rf2-ms__modal-name">
                        {fastTrackTarget.candidate.firstName} {fastTrackTarget.candidate.lastName}
                      </h4>
                      <p className="rf2-ms__modal-sub">
                        {selectedVacancy.title || 'Job'} · {selectedVacancy.vacancyCode}
                      </p>
                    </div>
                    <span className="rf2-jtable__sub">
                      {fastTrackTarget.evidenceLabel}
                    </span>
                  </div>

                  <p className="rf2-ms__modal-stage">
                    Entry stage: Applied
                  </p>

                  <div className="rf2-ms__modal-field">
                    <label htmlFor="fast-track-note" className="rf2-ms__modal-label">
                      Note
                    </label>
                    <textarea
                      id="fast-track-note"
                      rows={2}
                      value={fastTrackNote}
                      onChange={(e) => setFastTrackNote(e.target.value)}
                      placeholder="Optional note for the recruiter"
                      className="rf2-ms__modal-textarea"
                    />
                  </div>

                  <div className="rf2-ms__modal-foot">
                    <ButtonV2
                      kind="secondary"
                      size="sm"
                      onClick={() => setFastTrackTarget(null)}
                      disabled={isFastTracking}
                    >
                      Cancel
                    </ButtonV2>
                    <ButtonV2
                      kind="primary"
                      size="sm"
                      icon={<Check />}
                      loading={isFastTracking}
                      onClick={() => void handleFastTrackSubmit()}
                    >
                      {isFastTracking ? 'Adding...' : 'Add to job'}
                    </ButtonV2>
                  </div>
                </div>
              </Modal>
            ) : null}

            {/* Edit Position Requirements Modal */}
            {selectedVacancy && !selectedVacancy.redacted ? (
              <EditPositionRequirementsModal
                isOpen={isEditRequirementsOpen}
                onClose={() => setIsEditRequirementsOpen(false)}
                vacancyId={selectedVacancy.id}
                positionTitle={selectedVacancy.title || selectedVacancy.position?.title || 'Position'}
                positionCode={selectedVacancy.vacancyCode}
                initialSkills={selectedVacancy.requiredSkills || []}
                initialMinExp={selectedVacancy.minExperienceYears ?? null}
                initialLocation={selectedVacancy.location || ''}
                initialDepartment={selectedVacancy.department || ''}
                initialQualifications={selectedVacancy.qualifications}
                initialJobSummary={selectedVacancy.jobSummary}
                onSaved={handlePositionRequirementsSaved}
              />
            ) : null}
          </>
        )}
      </div>

      <SaveToPoolModal
        open={Boolean(poolModalTarget)}
        candidateIds={poolModalTarget?.ids ?? []}
        candidateLabel={poolModalTarget?.label ?? ''}
        pools={pools}
        onClose={() => setPoolModalTarget(null)}
        onSaved={(poolName, count) => {
          setPoolsTick((n) => n + 1);
          show({
            tone: 'success',
            title: 'Saved to talent pool',
            message: `${count} candidate${count === 1 ? '' : 's'} added to ${poolName}.`,
          });
        }}
      />
    </div>
  );
}

export const SmartSourcingMatchPage = TalentPoolPage;

export { TalentPoolPage as MatchSkillsV2 };
