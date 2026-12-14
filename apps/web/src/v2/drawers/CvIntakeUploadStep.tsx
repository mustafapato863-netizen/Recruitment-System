import type { RefObject } from 'react';
import { CircleAlert, ClipboardCheck, FileText, ShieldCheck, Star, Target, Upload } from 'lucide-react';
import type { ImportJobSummary } from '@recruitflow/contracts';
import { LANGUAGE_LEVEL_LABELS, type LanguageRating } from '@recruitflow/validation';
import { ButtonV2, StatusChip } from '../../components/v2';
import { RATING_VALUES } from './cvIntakeHelpers';

export function LanguageRatingStars({
  value,
  groupLabel,
  buttonLabelPrefix,
  starSize,
  onSelect,
}: {
  value: LanguageRating | null;
  groupLabel: string;
  buttonLabelPrefix: string;
  starSize: number;
  onSelect: (star: LanguageRating) => void;
}) {
  return (
    <span className="rf2-intake__lang-stars" role="group" aria-label={groupLabel}>
      {RATING_VALUES.map((star) => {
        const filled = value !== null && star <= value;
        return (
          <button
            key={star}
            type="button"
            className="rf2-intake__lang-star"
            data-filled={filled ? 'true' : undefined}
            aria-pressed={value === star}
            aria-label={`${buttonLabelPrefix} ${star} of 5 (${LANGUAGE_LEVEL_LABELS[star]})`}
            title={`${star}/5 — ${LANGUAGE_LEVEL_LABELS[star]}`}
            onClick={() => onSelect(star)}
          >
            <Star size={starSize} aria-hidden="true" />
          </button>
        );
      })}
    </span>
  );
}

interface CvIntakeUploadStepProps {
  isPage: boolean;
  dragging: boolean;
  parsing: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  recentJobs: ImportJobSummary[];
  loadingRecentJobs: boolean;
  onSetDragging: (dragging: boolean) => void;
  onPickFile: (file: File | undefined) => void;
}

export function CvIntakeUploadStep({
  isPage,
  dragging,
  parsing,
  fileInputRef,
  recentJobs,
  loadingRecentJobs,
  onSetDragging,
  onPickFile,
}: CvIntakeUploadStepProps) {
  return (
    <div className={isPage ? 'rf2-intake__upload-layout' : 'rf2-intake__stack'}>
      <div className="rf2-intake__stack">
        <div
          className="rf2-intake__drop"
          data-dragging={dragging ? 'true' : 'false'}
          onDragOver={(e) => {
            e.preventDefault();
            onSetDragging(true);
          }}
          onDragLeave={() => onSetDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            onSetDragging(false);
            onPickFile(e.dataTransfer.files?.[0]);
          }}
        >
          <span className="rf2-intake__drop-icon" aria-hidden="true">
            <Upload />
          </span>
          <h3 className="rf2-intake__drop-title">
            {parsing ? 'Extracting skills, experience & contact details…' : 'Upload a candidate CV'}
          </h3>
          <p className="rf2-intake__drop-sub">
            Drop a searchable PDF or Word document here, or browse for a file. Maximum size: 10 MB.
          </p>
          <input
            ref={fileInputRef}
            type="file"
            className="rf2-sr-only"
            aria-label="Choose CV file for intake engine"
            accept=".pdf,.doc,.docx"
            disabled={parsing}
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = '';
              onPickFile(picked);
            }}
          />
          <div className="rf2-intake__drop-actions">
            <ButtonV2 kind="primary" icon={<Upload />} loading={parsing} onClick={() => fileInputRef.current?.click()}>
              {parsing ? 'Parsing CV…' : 'Browse CV file'}
            </ButtonV2>
          </div>
        </div>

        <div className="rf2-intake__engine-notes">
          <div className="rf2-intake__engine-note">
            <span className="rf2-intake__icon" data-tone="info"><ClipboardCheck aria-hidden="true" /></span>
            <strong>Review extracted details</strong>
            <span>Confirm the candidate’s contact details, experience, and skills.</span>
          </div>
          <div className="rf2-intake__engine-note">
            <span className="rf2-intake__icon" data-tone="success"><ShieldCheck aria-hidden="true" /></span>
            <strong>Check for duplicates</strong>
            <span>Find existing candidates by email or phone.</span>
          </div>
          <div className="rf2-intake__engine-note">
            <span className="rf2-intake__icon" data-tone="warning"><Target aria-hidden="true" /></span>
            <strong>Find relevant jobs</strong>
            <span>Review open jobs against the candidate’s skills and experience.</span>
          </div>
        </div>
      </div>

      {isPage ? (
        <aside className="rf2-intake__upload-aside" aria-label="Intake batches and guidelines">
          <section className="rf2-intake__section">
            <div className="rf2-intake__section-head">
              <h3 className="rf2-intake__section-title">
                <span className="rf2-intake__icon" data-tone="info"><FileText aria-hidden="true" /></span>
                Recent Intake Batches
              </h3>
            </div>
            {loadingRecentJobs ? (
              <p className="rf2-intake__rec-meta">Loading recent batches…</p>
            ) : recentJobs.length === 0 ? (
              <p className="rf2-intake__rec-meta">No bulk intake batches recorded yet.</p>
            ) : (
              <ul className="rf2-intake__batch-list">
                {recentJobs.slice(0, 4).map((job) => (
                  <li key={job.id} className="rf2-intake__batch-item">
                    <div className="rf2-intake__batch-top">
                      <span className="rf2-intake__batch-name">{job.fileName}</span>
                      <StatusChip tone={job.status === 'Completed' ? 'success' : 'info'} label={job.status} />
                    </div>
                    <span className="rf2-intake__rec-meta">
                      {job.validRows || 0} processed · {new Date(job.createdAt).toLocaleDateString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rf2-intake__section">
            <div className="rf2-intake__section-head">
              <h3 className="rf2-intake__section-title">File requirements</h3>
            </div>
            <ul className="rf2-intake__guide-list">
              <li>
                <span className="rf2-intake__icon" data-tone="info"><FileText aria-hidden="true" /></span>
                <span>Searchable PDF (.pdf)</span>
              </li>
              <li>
                <span className="rf2-intake__icon" data-tone="info"><FileText aria-hidden="true" /></span>
                <span>Word document (.docx or .doc)</span>
              </li>
              <li>
                <span className="rf2-intake__icon" data-tone="warning"><CircleAlert aria-hidden="true" /></span>
                <span>Scanned PDFs must have selectable text.</span>
              </li>
            </ul>
          </section>
        </aside>
      ) : null}
    </div>
  );
}
