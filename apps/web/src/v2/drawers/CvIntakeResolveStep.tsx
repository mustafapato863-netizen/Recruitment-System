import { Briefcase, CircleCheck, Link2, Sparkles, Target, TriangleAlert } from 'lucide-react';
import { InputV2, SelectV2, StatusChip } from '../../components/v2';
import {
  isReferralSource,
  type DuplicateCheckResult,
  type ExtractedCv,
  type ImportDecision,
  type RoleFitSummary,
} from '../api/cvImport';
import { needsReasonNote } from '../api/applicationFile';
import {
  buildClientSkillGapFallback,
  gapVerdictLabel,
  type DecisionChoice,
  type ScoredOpenJob,
} from './cvIntakeHelpers';

export interface CvIntakeResolveStepProps {
  isPage: boolean;
  initialCandidateId?: string | null;
  profile: ExtractedCv;
  fullCandidateName: string;
  checkingDup: boolean;
  dupResult: DuplicateCheckResult | null;
  dupError: string | null;
  decision: ImportDecision;
  scoredJobs: ScoredOpenJob[];
  selectedVacancyId: string;
  selectedJob: ScoredOpenJob | null;
  serverRoleFit: RoleFitSummary | null;
  loadingAiGap: boolean;
  source: string;
  sourceOptions: string[];
  referrerName: string;
  decisionChoice: DecisionChoice;
  infoNote: string;
  followUpDate: string;
  rejectionReason: string;
  rejectionNote: string;
  rejectReasonsList: string[];
  onSetDecision: (decision: ImportDecision) => void;
  onSelectVacancy: (vacancyId: string) => void;
  onSetSource: (source: string) => void;
  onSetReferrerName: (name: string) => void;
  onSetDecisionChoice: (choice: DecisionChoice) => void;
  onSetInfoNote: (note: string) => void;
  onSetFollowUpDate: (date: string) => void;
  onSetRejectionReason: (reason: string) => void;
  onSetRejectionNote: (note: string) => void;
}

export function CvIntakeResolveStep({
  isPage,
  initialCandidateId,
  profile,
  fullCandidateName,
  checkingDup,
  dupResult,
  dupError,
  decision,
  scoredJobs,
  selectedVacancyId,
  selectedJob,
  serverRoleFit,
  loadingAiGap,
  source,
  sourceOptions,
  referrerName,
  decisionChoice,
  infoNote,
  followUpDate,
  rejectionReason,
  rejectionNote,
  rejectReasonsList,
  onSetDecision,
  onSelectVacancy,
  onSetSource,
  onSetReferrerName,
  onSetDecisionChoice,
  onSetInfoNote,
  onSetFollowUpDate,
  onSetRejectionReason,
  onSetRejectionNote,
}: CvIntakeResolveStepProps) {
  return (
    <div className={isPage ? 'rf2-intake__resolve-layout' : 'rf2-intake__stack'}>
      {/* Left Card: Duplicate Verification Panel */}
      <section className="rf2-intake__section" aria-label="Duplicate check results">
        <div className="rf2-intake__section-head">
          <h3 className="rf2-intake__section-title">
            <Link2 aria-hidden="true" />
            <span>Identity &amp; Duplicate Verification</span>
          </h3>
          <div className="rf2-intake__rec-badges">
            {dupResult?.aiInsight ? (
              <StatusChip
                tone={dupResult.aiInsight.engine === 'nvidia' ? 'info' : 'neutral'}
                label={dupResult.aiInsight.engine === 'nvidia' ? 'NVIDIA AI Check' : 'Smart Check'}
              />
            ) : null}
            {checkingDup ? (
              <StatusChip tone="neutral" label="Checking…" />
            ) : dupResult?.identityConflict ? (
              <StatusChip tone="danger" label="Identity conflict" />
            ) : dupResult?.isDuplicate ? (
              <StatusChip tone="warning" label="Existing match found" />
            ) : dupResult?.matches.length ? (
              <StatusChip tone="warning" label="Potential match to review" />
            ) : (
              <StatusChip tone="success" label="Verified unique" />
            )}
          </div>
        </div>

        {checkingDup ? (
          <p className="rf2-intake__rec-reason">Checking contact keys and profile identity against existing bank records…</p>
        ) : dupError ? (
          <div className="rf2-intake__alert" data-tone="warning">
            <TriangleAlert aria-hidden="true" />
            <span>{dupError}</span>
          </div>
        ) : dupResult?.identityConflict ? (
          <>
            <div className="rf2-intake__alert" data-tone="danger" role="alert">
              <TriangleAlert aria-hidden="true" />
              <span>
                Email and phone belong to different existing candidates. Return to Validate &amp; Edit to correct contact information before saving.
              </span>
            </div>
            {dupResult.aiInsight ? (
              <div className="rf2-intake__ai-banner" data-engine={dupResult.aiInsight.engine}>
                <Sparkles size={15} aria-hidden="true" />
                <span>{dupResult.aiInsight.summary}</span>
              </div>
            ) : null}
            {dupResult.matches.length > 0 ? (
              <div className="rf2-intake__dup-opts">
                {dupResult.matches.map((m) => (
                  <div key={m.candidateId} className="rf2-intake__dup-opt">
                    <div>
                      <p className="rf2-intake__rec-title">
                        <strong>{m.name}</strong> {m.candidateCode ? `(${m.candidateCode})` : ''}
                      </p>
                      <p className="rf2-intake__rec-meta">
                        Matched by: {m.matchedBy.join(' & ') || 'AI identity check'}
                      </p>
                      {m.aiAnalysis?.reason ? (
                        <p className="rf2-intake__rec-reason">{m.aiAnalysis.reason}</p>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : dupResult && dupResult.matches.length > 0 ? (
          <>
            <div className="rf2-intake__alert" data-tone="warning">
              <TriangleAlert aria-hidden="true" />
              <span>
                {dupResult.isDuplicate
                  ? 'An existing candidate profile closely matches this CV. Link this CV to enrich their empty fields and merge skills without creating a duplicate identity.'
                  : 'No exact contact key matched, but identity signals suggest checking these existing records before creating a new profile.'}
              </span>
            </div>
            {dupResult.aiInsight ? (
              <div className="rf2-intake__ai-banner" data-engine={dupResult.aiInsight.engine}>
                <Sparkles size={15} aria-hidden="true" />
                <span>{dupResult.aiInsight.summary}</span>
              </div>
            ) : null}
            <div className="rf2-intake__dup-opts" role="radiogroup" aria-label="Duplicate resolution">
              {dupResult.matches.map((m) => {
                const selected = decision.kind === 'link' && decision.candidateId === m.candidateId;
                const confidenceLabel = m.aiAnalysis ? `${m.aiAnalysis.confidence} confidence` : null;
                return (
                  <label key={m.candidateId} className="rf2-intake__dup-opt" data-selected={selected ? 'true' : 'false'}>
                    <input
                      type="radio"
                      name="intake-dup"
                      checked={selected}
                      onChange={() => onSetDecision({ kind: 'link', candidateId: m.candidateId })}
                    />
                    <div className="rf2-intake__dup-body">
                      <div className="rf2-intake__dup-head">
                        <p className="rf2-intake__rec-title">
                          Link &amp; enrich <strong>{m.name}</strong> {m.candidateCode ? `(${m.candidateCode})` : ''}
                        </p>
                        {confidenceLabel ? (
                          <StatusChip
                            tone={m.aiAnalysis?.confidence === 'high' ? 'warning' : 'neutral'}
                            label={confidenceLabel}
                          />
                        ) : null}
                      </div>
                      <p className="rf2-intake__rec-meta">
                        {m.matchedBy.length > 0
                          ? `Matched by: ${m.matchedBy.map((k) => `${k === 'email' ? 'same email' : 'same phone'} (${k === 'email' ? dupResult.normalized.email : dupResult.normalized.phone})`).join(' & ')}`
                          : 'Matched via AI name, handle & career overlap'}
                      </p>
                      {m.aiAnalysis?.reason ? (
                        <p className="rf2-intake__rec-reason">{m.aiAnalysis.reason}</p>
                      ) : null}
                      {m.aiAnalysis?.signals.length ? (
                        <div className="rf2-intake__signals">
                          {m.aiAnalysis.signals.map((sig) => (
                            <span key={sig} className="rf2-intake__signal">{sig}</span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </label>
                );
              })}
              {(isPage && !initialCandidateId) || dupResult.matches.every((m) => m.matchKind === 'ai_suspect') ? (
                <label className="rf2-intake__dup-opt" data-selected={decision.kind === 'create' ? 'true' : 'false'}>
                  <input
                    type="radio"
                    name="intake-dup"
                    checked={decision.kind === 'create'}
                    onChange={() => onSetDecision({ kind: 'create' })}
                  />
                  <div>
                    <p className="rf2-intake__rec-title">Create separate candidate profile</p>
                    <p className="rf2-intake__rec-meta">
                      {dupResult.matches.every((m) => m.matchKind === 'ai_suspect')
                        ? 'Choose this if these career overlaps belong to a different person.'
                        : 'Use only if this CV belongs to a distinct person (server rejects duplicate email/phone keys).'}
                    </p>
                  </div>
                </label>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <div className="rf2-intake__alert" data-tone="success">
              <CircleCheck aria-hidden="true" />
              <span>
                No existing candidate matched {profile.email || profile.phone}. A new candidate record will be created for{' '}
                <strong>{profile.firstName} {profile.lastName}</strong>.
              </span>
            </div>
            {dupResult?.aiInsight ? (
              <div className="rf2-intake__ai-banner" data-engine={dupResult.aiInsight.engine}>
                <Sparkles size={15} aria-hidden="true" />
                <span>{dupResult.aiInsight.summary}</span>
              </div>
            ) : null}
          </>
        )}

        <div className="rf2-intake__parsed-snap">
          <span className="rf2-intake__eyebrow">Parsed CV Record</span>
          <strong className="rf2-intake__rec-title">{fullCandidateName}</strong>
          <span className="rf2-intake__rec-meta">
            {profile.title || 'Title not specified'}
            {profile.experienceYears !== undefined ? ` · ${profile.experienceYears} yrs experience` : ''}
            {profile.location ? ` · ${profile.location}` : ''}
          </span>
        </div>
      </section>

      {/* Right Card: Open-Job Recommendations, 4-Criteria Fit & First Decision */}
      <section className="rf2-intake__section" aria-label="Recommended open jobs">
        <div className="rf2-intake__section-head">
          <h3 className="rf2-intake__section-title">
            <Briefcase aria-hidden="true" />
            <span>Recommended Open Jobs (ranked by skills fit)</span>
          </h3>
          <span className="rf2-intake__rec-meta">{scoredJobs.length} open job{scoredJobs.length === 1 ? '' : 's'}</span>
        </div>

        <ul className="rf2-intake__recs" role="radiogroup" aria-label="Choose open job or CV bank">
          {scoredJobs.map((item, idx) => {
            const selected = selectedVacancyId === item.vacancy.id;
            const matched = item.fit.breakdown.skills.matched;
            const missing = item.fit.breakdown.skills.missing;
            const exp = item.fit.breakdown.experience;
            return (
              <li
                key={item.vacancy.id}
                className="rf2-intake__rec"
                data-selected={selected ? 'true' : 'false'}
                onClick={() => onSelectVacancy(item.vacancy.id)}
              >
                <div className="rf2-intake__rec-top">
                  <label className="rf2-intake__rec-pick">
                    <input
                      type="radio"
                      name="intake-target-job"
                      checked={selected}
                      onChange={() => onSelectVacancy(item.vacancy.id)}
                    />
                    <div>
                      <p className="rf2-intake__rec-title">{item.title}</p>
                      <p className="rf2-intake__rec-meta">
                        {[item.vacancy.vacancyCode, item.vacancy.department, item.vacancy.branch?.name].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                  </label>
                  <div className="rf2-intake__rec-badges">
                    {idx === 0 && item.fit.score >= 50 ? <StatusChip tone="success" label="Recommended" /> : null}
                    <span className="rf2-intake__score" data-level={item.fit.matchLevel}>
                      {Math.round(item.fit.score)}% Fit
                    </span>
                  </div>
                </div>

                {matched.length > 0 || missing.length > 0 ? (
                  <div className="rf2-intake__kw-row">
                    {matched.slice(0, 6).map((kw) => (
                      <span key={`m-${kw}`} className="rf2-intake__kw" data-kind="match">✓ {kw}</span>
                    ))}
                    {missing.slice(0, 4).map((kw) => (
                      <span key={`x-${kw}`} className="rf2-intake__kw" data-kind="missing">− {kw}</span>
                    ))}
                  </div>
                ) : null}

                <p className="rf2-intake__rec-reason">
                  {exp.required > 0
                    ? `${exp.met ? 'Experience fits' : 'Experience gap'}: ${exp.actual} yrs vs ${exp.required}+ yrs required · ${item.fit.summaryText}`
                    : item.fit.summaryText}
                </p>
              </li>
            );
          })}

          <li
            className="rf2-intake__rec"
            data-selected={selectedVacancyId === 'pool' ? 'true' : 'false'}
            onClick={() => onSelectVacancy('pool')}
          >
            <div className="rf2-intake__rec-top">
              <label className="rf2-intake__rec-pick">
                <input
                  type="radio"
                  name="intake-target-job"
                  checked={selectedVacancyId === 'pool'}
                  onChange={() => onSelectVacancy('pool')}
                />
                <div>
                  <p className="rf2-intake__rec-title">Save to CV Bank only (no open job yet)</p>
                  <p className="rf2-intake__rec-meta">Store the validated profile and CV file in the talent bank for future matching.</p>
                </div>
              </label>
            </div>
          </li>
        </ul>

        {selectedJob ? (() => {
          const gapAnalysis = serverRoleFit?.aiGapAnalysis ?? buildClientSkillGapFallback(selectedJob, profile);
          const verdictMeta = gapVerdictLabel(gapAnalysis.overallVerdict);
          return (
            <div className="rf2-intake__scorecard">
              <div className="rf2-intake__section-head">
                <span className="rf2-intake__section-title">
                  <Sparkles aria-hidden="true" />
                  <span>{selectedJob.title} — 4-Criteria Fit Breakdown</span>
                </span>
                <span className="rf2-intake__score" data-level={selectedJob.fit.matchLevel}>
                  {Math.round(selectedJob.fit.score)}% Fit
                </span>
              </div>
              <div className="rf2-intake__bar">
                <div className="rf2-intake__bar-fill" style={{ width: `${Math.round(selectedJob.fit.score)}%` }} />
              </div>
              <div className="rf2-intake__criteria-4">
                <div className="rf2-intake__crit-tile">
                  <span className="rf2-intake__eyebrow">Skills</span>
                  <strong>{selectedJob.fit.breakdown.skills.percentage}%</strong>
                  <span className="rf2-intake__rec-meta">{selectedJob.fit.breakdown.skills.matched.length} matched</span>
                </div>
                <div className="rf2-intake__crit-tile">
                  <span className="rf2-intake__eyebrow">Experience</span>
                  <strong>{profile.experienceYears === undefined ? '—' : `${profile.experienceYears} yrs`}</strong>
                  <span className="rf2-intake__rec-meta">
                    {selectedJob.fit.breakdown.experience.met ? 'Req met' : `Req ${selectedJob.fit.breakdown.experience.required}y`}
                  </span>
                </div>
                <div className="rf2-intake__crit-tile">
                  <span className="rf2-intake__eyebrow">Licensure</span>
                  <strong>{profile.certifications?.length || 0} listed</strong>
                  <span className="rf2-intake__rec-meta">
                    {selectedJob.fit.breakdown.certifications.met ? 'Aligned' : 'Review'}
                  </span>
                </div>
                <div className="rf2-intake__crit-tile">
                  <span className="rf2-intake__eyebrow">Location</span>
                  <strong>{selectedJob.vacancy.branch?.name || selectedJob.vacancy.location || '—'}</strong>
                  <span className="rf2-intake__rec-meta">
                    {selectedJob.fit.breakdown.location.met ? 'Matched' : 'Relocation'}
                  </span>
                </div>
              </div>

              <div className="rf2-intake__gap-panel" aria-label="Skills fit and gap vs JD">
                <div className="rf2-intake__section-head">
                  <span className="rf2-intake__section-title">
                    <Target aria-hidden="true" />
                    <span>Skills Fit &amp; Gap vs JD</span>
                  </span>
                  <div className="rf2-intake__rec-badges">
                    <StatusChip
                      tone={gapAnalysis.engine === 'nvidia' ? 'info' : 'neutral'}
                      label={loadingAiGap ? 'Analyzing with NVIDIA AI…' : gapAnalysis.engine === 'nvidia' ? 'NVIDIA AI' : 'Local Analysis'}
                    />
                    <StatusChip tone={verdictMeta.tone} label={verdictMeta.label} />
                  </div>
                </div>

                <p className="rf2-intake__rec-reason">{gapAnalysis.summary}</p>

                {gapAnalysis.directMatches.length > 0 ? (
                  <div className="rf2-intake__gap-group">
                    <span className="rf2-intake__eyebrow">Direct JD matches ({gapAnalysis.directMatches.length})</span>
                    <div className="rf2-intake__kw-row">
                      {gapAnalysis.directMatches.map((skill) => (
                        <span key={`dm-${skill}`} className="rf2-intake__kw" data-kind="match">✓ {skill}</span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {gapAnalysis.transferableMatches.length > 0 ? (
                  <div className="rf2-intake__gap-group">
                    <span className="rf2-intake__eyebrow">Transferable / related capabilities ({gapAnalysis.transferableMatches.length})</span>
                    <ul className="rf2-intake__gap-list">
                      {gapAnalysis.transferableMatches.map((t) => (
                        <li key={`tr-${t.jdSkill}-${t.candidateSkill}`} className="rf2-intake__gap-item" data-kind="transfer">
                          <div className="rf2-intake__gap-item-head">
                            <strong>{t.jdSkill}</strong>
                            <span className="rf2-intake__kw" data-kind="transfer">↔ {t.candidateSkill}</span>
                          </div>
                          {t.rationale ? <p className="rf2-intake__rec-reason">{t.rationale}</p> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {gapAnalysis.criticalGaps.length > 0 ? (
                  <div className="rf2-intake__gap-group">
                    <span className="rf2-intake__eyebrow">Missing skills &amp; JD gaps ({gapAnalysis.criticalGaps.length})</span>
                    <ul className="rf2-intake__gap-list">
                      {gapAnalysis.criticalGaps.map((g) => (
                        <li key={`gap-${g.skill}`} className="rf2-intake__gap-item" data-severity={g.severity}>
                          <div className="rf2-intake__gap-item-head">
                            <strong>− {g.skill}</strong>
                            <StatusChip
                              tone={g.severity === 'critical' ? 'danger' : g.severity === 'moderate' ? 'warning' : 'neutral'}
                              label={g.severity === 'critical' ? 'Core gap' : g.severity === 'moderate' ? 'Moderate gap' : 'Nice-to-have gap'}
                            />
                          </div>
                          {g.reason ? <p className="rf2-intake__rec-reason">{g.reason}</p> : null}
                          {g.interviewProbe ? (
                            <p className="rf2-intake__gap-probe">Screening probe: {g.interviewProbe}</p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {gapAnalysis.languageGaps.length > 0 ? (
                  <div className="rf2-intake__gap-group">
                    <span className="rf2-intake__eyebrow">Language alignment vs JD</span>
                    <div className="rf2-intake__kw-row">
                      {gapAnalysis.languageGaps.map((lg) => (
                        <span
                          key={`lg-${lg.language}`}
                          className="rf2-intake__kw"
                          data-kind={lg.status === 'met' ? 'match' : lg.status === 'unrated' ? 'transfer' : 'missing'}
                          title={lg.note}
                        >
                          {lg.language}: {lg.note}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                <p className="rf2-intake__gap-next">
                  <strong>Recommended next step:</strong> {gapAnalysis.recommendedNextStep}
                </p>
              </div>
            </div>
          );
        })() : null}

        <SelectV2
          label="Candidate source"
          value={source}
          onChange={(e) => {
            onSetSource(e.target.value);
            if (!isReferralSource(e.target.value)) onSetReferrerName('');
          }}
        >
          {sourceOptions.map((opt) => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </SelectV2>

        {isPage && isReferralSource(source) ? (
          <InputV2
            label="Referrer name"
            required
            value={referrerName}
            onChange={(e) => onSetReferrerName(e.target.value)}
            placeholder="Who referred this candidate?"
          />
        ) : null}

        {isPage && selectedJob ? (
          <div className="rf2-intake__decision-box">
            <span className="rf2-intake__eyebrow">First workflow decision</span>
            <div className="rf2-intake__decision-radios" role="radiogroup" aria-label="First workflow decision">
              <label className="rf2-intake__decision-pill" data-selected={decisionChoice === 'proceed_to_screening'}>
                <input
                  type="radio"
                  name="intake-first-decision"
                  checked={decisionChoice === 'proceed_to_screening'}
                  onChange={() => onSetDecisionChoice('proceed_to_screening')}
                />
                <span>Proceed to Screening</span>
              </label>
              <label className="rf2-intake__decision-pill" data-selected={decisionChoice === 'request_information'}>
                <input
                  type="radio"
                  name="intake-first-decision"
                  checked={decisionChoice === 'request_information'}
                  onChange={() => onSetDecisionChoice('request_information')}
                />
                <span>Request Information</span>
              </label>
              <label className="rf2-intake__decision-pill" data-selected={decisionChoice === 'stop_with_reason'}>
                <input
                  type="radio"
                  name="intake-first-decision"
                  checked={decisionChoice === 'stop_with_reason'}
                  onChange={() => onSetDecisionChoice('stop_with_reason')}
                />
                <span>Stop with Reason</span>
              </label>
            </div>

            {decisionChoice === 'request_information' ? (
              <div className="rf2-intake__grid">
                <InputV2
                  label="Information needed"
                  required
                  placeholder="e.g. Updated SCFHS licence or expected salary"
                  value={infoNote}
                  onChange={(e) => onSetInfoNote(e.target.value)}
                />
                <InputV2
                  label="Follow-up date (optional)"
                  type="date"
                  value={followUpDate}
                  onChange={(e) => onSetFollowUpDate(e.target.value)}
                />
              </div>
            ) : null}

            {decisionChoice === 'stop_with_reason' ? (
              <div className="rf2-intake__grid">
                <SelectV2
                  label="Stop reason"
                  required
                  value={rejectionReason}
                  onChange={(e) => onSetRejectionReason(e.target.value)}
                >
                  <option value="">Select reason…</option>
                  {rejectReasonsList.map((reason) => (
                    <option key={reason} value={reason}>{reason}</option>
                  ))}
                </SelectV2>
                {needsReasonNote(rejectionReason) ? (
                  <InputV2
                    label="Reason details"
                    required
                    placeholder="Explain why (min 3 chars)"
                    value={rejectionNote}
                    onChange={(e) => onSetRejectionNote(e.target.value)}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
