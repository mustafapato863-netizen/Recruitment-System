import { Link } from 'react-router-dom';
import {
  AlertCircle, BriefcaseBusiness, Building2, Calendar, Check, ChevronDown,
  ExternalLink, FileText, MapPin, Pencil, Tags, Users,
} from 'lucide-react';
import { formatSkillLabel } from '../drawers/skillFormat';
import type { MatchSkillsVacancy } from './matchSkillsModel';

export interface MatchJobSpecCardProps {
  vacancies: MatchSkillsVacancy[];
  selectedVacancyId: string;
  selectedVacancy: MatchSkillsVacancy | null;
  activeRequiredSkills: string[];
  unmappedRequiredSkills: string[];
  onSelectVacancy: (id: string) => void;
  onEditRequirements: () => void;
}

export function MatchJobSpecCard({
  vacancies,
  selectedVacancyId,
  selectedVacancy,
  activeRequiredSkills,
  unmappedRequiredSkills,
  onSelectVacancy,
  onEditRequirements,
}: MatchJobSpecCardProps) {
  const jobIsRedacted = Boolean(selectedVacancy?.redacted);
  const skillMatchReady = Boolean(selectedVacancy) && !jobIsRedacted && activeRequiredSkills.length > 0;
  const jobTitle = selectedVacancy?.title || selectedVacancy?.position?.title || (jobIsRedacted ? 'Restricted job' : 'No job selected');
  const jobCode = selectedVacancy?.vacancyCode || '—';
  const jobLocation = jobIsRedacted
    ? (selectedVacancy?.location || 'Restricted location')
    : (selectedVacancy?.location || 'Location not specified');
  const jobDept = jobIsRedacted
    ? 'Restricted access'
    : (selectedVacancy?.department || 'Department not specified');
  const jobSeats = selectedVacancy?.openings ?? null;
  const jobSummary = jobIsRedacted
    ? 'Restricted access'
    : (selectedVacancy?.jobSummary || 'No job description provided.');
  const openedAt = selectedVacancy?.openedAt ? new Date(selectedVacancy.openedAt) : null;
  const postedLabel = jobIsRedacted
    ? 'Restricted access'
    : openedAt && !Number.isNaN(openedAt.getTime())
      ? `Posted ${openedAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
      : 'Posted date not specified';
  const seatsLabel = jobSeats != null ? `${jobSeats} seats` : 'Seats not specified';

  return (
    <section className="rf2-ms__job-card" aria-label="Target job specification">
      <div className="rf2-ms__job-head">
        <div className="rf2-ms__job-select-col">
          <div className="rf2-ms__job-label-row">
            <label htmlFor="rf2-ms-job-select" className="rf2-ms__field-label">
              <BriefcaseBusiness aria-hidden="true" />
              <span>Select a job<span className="rf2-ms__field-req">*</span></span>
            </label>
            {selectedVacancy ? (
              <span
                className="rf2-ms__readiness-pill"
                data-tone={skillMatchReady ? 'ready' : jobIsRedacted ? 'neutral' : 'warning'}
              >
                {skillMatchReady ? (
                  <>
                    <Check aria-hidden="true" />
                    <span>Match ready · {activeRequiredSkills.length} {activeRequiredSkills.length === 1 ? 'skill' : 'skills'}</span>
                  </>
                ) : jobIsRedacted ? (
                  <span>Restricted view</span>
                ) : (
                  <>
                    <AlertCircle aria-hidden="true" />
                    <span>Requirements needed</span>
                  </>
                )}
              </span>
            ) : null}
          </div>

          <div className="rf2-ms__select-box">
            <div className="rf2-ms__select-display">
              <span className="rf2-ms__select-icon" aria-hidden="true">
                <BriefcaseBusiness />
              </span>
              <span className="rf2-ms__select-title">
                {jobTitle} <span className="rf2-ms__select-code">({jobCode})</span>
              </span>
              {selectedVacancy ? (
                <span
                  className={`rf2-ms__open-badge${
                    selectedVacancy.status === 'Open' || selectedVacancy.status === 'Partially Filled'
                      ? ''
                      : ' rf2-ms__open-badge--neutral'
                  }`}
                >
                  <Check aria-hidden="true" />
                  <span>{selectedVacancy.status || 'Open'}</span>
                </span>
              ) : (
                <span className="rf2-ms__open-badge rf2-ms__open-badge--neutral">
                  <span>Choose a job</span>
                </span>
              )}
            </div>
            <span className="rf2-ms__select-chevron" aria-hidden="true"><ChevronDown /></span>
            <select
              id="rf2-ms-job-select"
              aria-label="Job to match against"
              value={selectedVacancyId}
              onChange={(e) => onSelectVacancy(e.target.value)}
              className="rf2-ms__native-select"
            >
              {vacancies.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title || v.position?.title || (v.redacted ? 'Restricted job' : 'Untitled job')} ({v.vacancyCode || '—'})
                </option>
              ))}
            </select>
          </div>

          <div className="rf2-ms__job-meta">
            <span
              className="rf2-ms__job-meta-item"
              data-empty={!selectedVacancy?.location || jobIsRedacted ? 'true' : undefined}
            >
              <MapPin aria-hidden="true" />
              <span>{jobLocation}</span>
            </span>
            <span
              className="rf2-ms__job-meta-item"
              data-empty={!selectedVacancy?.department || jobIsRedacted ? 'true' : undefined}
            >
              <Building2 aria-hidden="true" />
              <span>{jobDept}</span>
            </span>
            <span
              className="rf2-ms__job-meta-item"
              data-empty={jobSeats == null ? 'true' : undefined}
            >
              <Users aria-hidden="true" />
              <span>{seatsLabel}</span>
            </span>
            <span
              className="rf2-ms__job-meta-item"
              data-empty={!openedAt || jobIsRedacted ? 'true' : undefined}
            >
              <Calendar aria-hidden="true" />
              <span>{postedLabel}</span>
            </span>
            {!jobIsRedacted && typeof selectedVacancy?.minExperienceYears === 'number' && selectedVacancy.minExperienceYears > 0 ? (
              <span className="rf2-ms__job-meta-item">
                <BriefcaseBusiness aria-hidden="true" />
                <span>{selectedVacancy.minExperienceYears}+ yrs experience</span>
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="rf2-ms__spec-grid">
        <div className="rf2-ms__skills-panel">
          <div className="rf2-ms__skills-head">
            <span className="rf2-ms__skills-title">
              <Tags aria-hidden="true" />
              <span>Required skills for this job</span>
              <span className="rf2-ms__skills-count">{activeRequiredSkills.length}</span>
            </span>
            {selectedVacancy ? (
              <button
                type="button"
                className="rf2-ms__edit-skills-btn"
                data-emphasis={activeRequiredSkills.length === 0 && !jobIsRedacted ? 'primary' : undefined}
                onClick={onEditRequirements}
                disabled={jobIsRedacted}
              >
                <Pencil aria-hidden="true" />
                <span>Add / Edit skills</span>
              </button>
            ) : null}
          </div>

          {activeRequiredSkills.length === 0 ? (
            <div className="rf2-ms__skills-empty">
              <AlertCircle aria-hidden="true" />
              <div className="rf2-ms__skills-empty-copy">
                <p className="rf2-ms__skills-empty-text">
                  No required skills defined for this job yet. Finish job requirements to calculate skill matches.
                </p>
              </div>
            </div>
          ) : (
            <div className="rf2-ms__req-well">
              <div className="rf2-ms__req-pills">
                {activeRequiredSkills.map((skill) => (
                  <span key={skill} className="rf2-ms__req-pill">{formatSkillLabel(skill)}</span>
                ))}
              </div>
            </div>
          )}

          {unmappedRequiredSkills.length > 0 ? (
            <div className="rf2-ms__unmapped-note" role="note">
              <AlertCircle aria-hidden="true" />
              <p>
                Not in the active skill library: {unmappedRequiredSkills.join(', ')}. These skills can be reviewed in Compare. Add them to the library to track linked evidence.
              </p>
            </div>
          ) : null}
        </div>

        <div className="rf2-ms__desc-panel">
          <div className="rf2-ms__desc-head">
            <span className="rf2-ms__desc-heading">
              <FileText aria-hidden="true" />
              <span>Job description</span>
            </span>
            {selectedVacancy ? (
              <Link className="rf2-ms__desc-link" to={`/vacancies/${encodeURIComponent(selectedVacancy.id)}`}>
                <span>View full description</span>
                <ExternalLink className="rf2-ms__desc-icon" aria-hidden="true" />
              </Link>
            ) : (
              <Link className="rf2-ms__desc-link" to="/vacancies">
                <span>View full description</span>
                <ExternalLink className="rf2-ms__desc-icon" aria-hidden="true" />
              </Link>
            )}
          </div>
          <p
            className="rf2-ms__desc-text"
            data-empty={!selectedVacancy?.jobSummary || jobIsRedacted ? 'true' : undefined}
          >
            {jobSummary}
          </p>
        </div>
      </div>
    </section>
  );
}
