import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Briefcase, CircleCheck, AlertCircle, ArrowUpRight } from 'lucide-react';
import { ButtonV2, DrawerV2, EmptyStateV2, SkeletonV2, StatusChip } from '../../components/v2';
import type { CandidateJobRecommendation } from '@recruitflow/contracts';
import { fetchCandidateJobRecommendations } from '../api/ats';
import { usePermissions } from '../../hooks/usePermissions';
import { postApi } from '../../api/client';

interface SuggestJobsDrawerProps {
  open?: boolean;
  isOpen?: boolean;
  candidateId: string;
  candidateName: string;
  onClose: () => void;
  onApplied?: () => void;
}

export function SuggestJobsDrawer({
  open = true,
  isOpen,
  candidateId,
  candidateName,
  onClose,
  onApplied,
}: SuggestJobsDrawerProps) {
  const { hasPermission, hasAnyPermission } = usePermissions();
  const canView = hasPermission('CANDIDATE_VIEW');
  const canApply = hasPermission('APPLICATION_CREATE');
  const canOpenFile = hasAnyPermission(['APPLICATION_VIEW', 'FINAL_HIRING_APPROVAL', 'LICENSE_CHECK']);
  const isDrawerOpen = isOpen !== undefined ? isOpen : open;
  const [loading, setLoading] = useState(true);
  const [recommendations, setRecommendations] = useState<CandidateJobRecommendation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState<Record<string, boolean>>({});
  const [appliedJobs, setAppliedJobs] = useState<Record<string, string>>({}); // vacancyId -> applicationId

  useEffect(() => {
    if (!isDrawerOpen || !canView) return;
    let active = true;
    setLoading(true);
    setError(null);
    fetchCandidateJobRecommendations(candidateId)
      .then((data) => {
        if (!active) return;
        setRecommendations(data);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Could not fetch job recommendations.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [candidateId, isDrawerOpen, canView]);

  const handleApply = async (rec: CandidateJobRecommendation) => {
    if (!canView || !canApply || applying[rec.vacancyId]) return;
    setApplying((prev) => ({ ...prev, [rec.vacancyId]: true }));
    try {
      const res = await postApi<{ id: string }>('/applications', {
        vacancyId: rec.vacancyId,
        candidateId,
        source: 'Recruiter ATS Suggestion',
      });
      setAppliedJobs((prev) => ({ ...prev, [rec.vacancyId]: res.id }));
      onApplied?.();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Failed to apply candidate to role.');
    } finally {
      setApplying((prev) => ({ ...prev, [rec.vacancyId]: false }));
    }
  };

  if (!isDrawerOpen) return null;

  return (
    <DrawerV2
      open={isDrawerOpen}
      onClose={onClose}
      status={canView ? 'ready' : 'forbidden'}
      title="Suggest Active Roles"
      subtitle={`ATS recommended opportunities for ${candidateName}`}
    >
      {loading ? (
        <div className="space-y-3 p-4">
          <SkeletonV2 lines={3} />
        </div>
      ) : error ? (
        <div className="p-4 text-xs font-semibold text-[var(--rf2-danger)] bg-[var(--rf2-danger-tint)] rounded-xl m-4">
          {error}
        </div>
      ) : recommendations.length === 0 ? (
        <EmptyStateV2
          icon={<Briefcase />}
          title="No open opportunities match"
          body="There are currently no active open requisitions matching this candidate's skills and experience."
        />
      ) : (
        <ul className="divide-y divide-[var(--rf2-divider)] p-0 m-0 list-none">
          {recommendations.map((rec) => {
            const hasApplied = rec.alreadyApplied || Boolean(appliedJobs[rec.vacancyId]);
            const targetAppId = appliedJobs[rec.vacancyId] || rec.existingApplicationId;

            return (
              <li key={rec.vacancyId} className="p-3 sm:p-4 rounded-xl hover:bg-[var(--rf2-well)] transition">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                      <h4 className="m-0 min-w-0 break-words [overflow-wrap:anywhere] text-sm font-bold leading-snug text-[var(--rf2-ink)]">
                        {rec.title}
                      </h4>
                      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--rf2-action-soft)] px-2 py-0.5 text-[11px] font-extrabold text-[var(--rf2-action)]">
                        {rec.atsScore}% Match
                      </span>
                    </div>

                    <p className="m-0 break-words [overflow-wrap:anywhere] text-xs leading-relaxed text-[var(--rf2-muted)]">
                      {rec.vacancyCode} · {rec.department || 'Clinical Specialty'} · {rec.branchName || 'Cairo'}
                    </p>

                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
                      <span className="flex items-center gap-1 text-[var(--rf2-muted)]">
                        {rec.mustHaveMatched ? (
                          <CircleCheck size={13} className="shrink-0 text-[var(--rf2-success)]" />
                        ) : (
                          <AlertCircle size={13} className="shrink-0 text-[var(--rf2-warning)]" />
                        )}
                        <span>
                          {rec.matchedSkillsCount}/{rec.totalRequiredSkillsCount} skills matched
                        </span>
                      </span>
                    </div>

                    {rec.matchedKeywords && rec.matchedKeywords.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Matched main keywords">
                        {rec.matchedKeywords.slice(0, 6).map((keyword) => (
                          <span
                            key={keyword}
                            className="inline-flex max-w-full items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70"
                          >
                            <CircleCheck size={10} className="shrink-0" aria-hidden="true" />
                            <span className="min-w-0 break-words [overflow-wrap:anywhere]">{keyword}</span>
                          </span>
                        ))}
                        {rec.matchedKeywords.length > 6 ? (
                          <span className="text-[11px] font-medium text-[var(--rf2-muted)] self-center">
                            +{rec.matchedKeywords.length - 6} more
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {rec.missingKeywords && rec.missingKeywords.length > 0 ? (
                      <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Missing keywords">
                        {rec.missingKeywords.slice(0, 4).map((keyword) => (
                          <span
                            key={keyword}
                            className="inline-flex max-w-full items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800/60"
                          >
                            <span className="min-w-0 break-words [overflow-wrap:anywhere]">− {keyword}</span>
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {rec.fitReasons && rec.fitReasons.length > 0 ? (
                      <ul className="mt-2 mb-0 pl-4 space-y-0.5 text-[11px] text-[var(--rf2-muted)]">
                        {rec.fitReasons.slice(0, 3).map((reason) => (
                          <li key={reason} className="break-words [overflow-wrap:anywhere]">{reason}</li>
                        ))}
                      </ul>
                    ) : null}

                    {rec.keywordEvidence && rec.keywordEvidence.some((ev) => ev.snippet) ? (
                      <details className="mt-2 text-[11px] text-[var(--rf2-muted)]">
                        <summary className="cursor-pointer font-semibold hover:text-[var(--rf2-ink)]">
                          Keyword evidence in CV
                        </summary>
                        <ul className="mt-1 mb-0 pl-4 space-y-1">
                          {rec.keywordEvidence
                            .filter((ev) => ev.snippet)
                            .slice(0, 4)
                            .map((ev) => (
                              <li key={ev.keyword} className="break-words [overflow-wrap:anywhere]">
                                <strong className="text-[var(--rf2-ink)]">{ev.keyword}:</strong> {ev.snippet}
                              </li>
                            ))}
                        </ul>
                      </details>
                    ) : null}
                  </div>

                  <div className="shrink-0 sm:pt-0.5">
                    {hasApplied ? (
                      targetAppId && canOpenFile ? (
                        <Link
                          to={`/applications/${encodeURIComponent(targetAppId)}`}
                          className="inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-0 items-center justify-center gap-1 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--rf2-well)] text-[var(--rf2-ink)] hover:text-[var(--rf2-action)] transition no-underline border border-[var(--rf2-divider)]"
                        >
                          <span>Open File</span>
                          <ArrowUpRight size={13} className="shrink-0" />
                        </Link>
                      ) : (
                        <StatusChip tone="info" label="Applied" />
                      )
                    ) : canApply ? (
                      <ButtonV2
                        kind="primary"
                        size="sm"
                        className="w-full sm:w-auto"
                        loading={applying[rec.vacancyId]}
                        onClick={() => void handleApply(rec)}
                      >
                        Apply Candidate
                      </ButtonV2>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </DrawerV2>
  );
}
