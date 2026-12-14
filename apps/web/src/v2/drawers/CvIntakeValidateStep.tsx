import type { ReactNode } from 'react';
import {
  ArrowRight,
  Briefcase,
  CircleCheck,
  ClipboardCheck,
  FileText,
  Languages,
  Plus,
  RotateCcw,
  Sparkles,
  Tags,
  TriangleAlert,
  X,
} from 'lucide-react';
import { LANGUAGE_LEVEL_LABELS, parseLanguageRating, type LanguageRating } from '@recruitflow/validation';
import { ButtonV2, InputV2, SelectV2, StatusChip, TextareaV2 } from '../../components/v2';
import { NationalitySelect } from '../../components/v2/NationalitySelect';
import { isReferralSource, parserSourceLabel, type ExtractedCv } from '../api/cvImport';
import { getInitials } from '../userIdentity';
import type { ScoredOpenJob } from './cvIntakeHelpers';
import { LanguageRatingStars } from './CvIntakeUploadStep';

interface DomainDetectionSummary {
  domain: string;
  subspecialties?: string[];
  keyHighlights?: string[];
  confidence?: number;
}

export interface CvIntakeValidateStepProps {
  isPage: boolean;
  file: File | null;
  profile: ExtractedCv;
  initialProfile: ExtractedCv | null;
  fullCandidateName: string;
  confidencePct: number;
  liveDomainDetection: DomainDetectionSummary | null;
  nameValid: boolean;
  contactValid: boolean;
  scoredJobs: ScoredOpenJob[];
  loadingVacancies: boolean;
  nationality: string;
  nationalityOptions: string[];
  source: string;
  sourceOptions: string[];
  referrerName: string;
  newSkill: string;
  newCert: string;
  newLanguage: string;
  newLanguageLevel: LanguageRating | null;
  summaryFeedback: string | null;
  secondaryAction: ReactNode;
  onResetToParsed: () => void;
  onProceedToMatch: () => void;
  onUpdateProfile: (patch: Partial<ExtractedCv>) => void;
  onSetNationality: (value: string) => void;
  onSetSource: (value: string) => void;
  onSetReferrerName: (value: string) => void;
  onSetNewSkill: (value: string) => void;
  onAddSkill: () => void;
  onRemoveSkill: (skill: string) => void;
  onSetNewCert: (value: string) => void;
  onAddCert: () => void;
  onRemoveCert: (cert: string) => void;
  onSetNewLanguage: (value: string) => void;
  onSetNewLanguageLevel: (updater: (prev: LanguageRating | null) => LanguageRating | null) => void;
  onAddLanguage: () => void;
  onRateLanguage: (entry: string, rating: LanguageRating) => void;
  onRemoveLanguage: (lang: string) => void;
  onRefreshDomainAndSummary: () => void;
}

export function CvIntakeValidateStep({
  isPage,
  file,
  profile,
  initialProfile,
  fullCandidateName,
  confidencePct,
  liveDomainDetection,
  nameValid,
  contactValid,
  scoredJobs,
  loadingVacancies,
  nationality,
  nationalityOptions,
  source,
  sourceOptions,
  referrerName,
  newSkill,
  newCert,
  newLanguage,
  newLanguageLevel,
  summaryFeedback,
  secondaryAction,
  onResetToParsed,
  onProceedToMatch,
  onUpdateProfile,
  onSetNationality,
  onSetSource,
  onSetReferrerName,
  onSetNewSkill,
  onAddSkill,
  onRemoveSkill,
  onSetNewCert,
  onAddCert,
  onRemoveCert,
  onSetNewLanguage,
  onSetNewLanguageLevel,
  onAddLanguage,
  onRateLanguage,
  onRemoveLanguage,
  onRefreshDomainAndSummary,
}: CvIntakeValidateStepProps) {
  return (
    <>
      {isPage ? (
        <div className="rf2-intake__profile-bar">
          <div className="rf2-intake__profile-id">
            <span className="rf2-intake__avatar" aria-hidden="true">{getInitials(fullCandidateName)}</span>
            <div className="rf2-intake__profile-copy">
              <div className="rf2-intake__profile-badges">
                <h2 className="rf2-intake__profile-name">{fullCandidateName}</h2>
                {profile.title ? <StatusChip tone="info" label={profile.title} /> : null}
                <StatusChip tone="success" label={file ? 'Parsed from ' + file.name : 'Manual entry'} />
                {profile.parserSource ? (
                  <StatusChip
                    tone={profile.parserSource === 'legacy' ? 'warning' : 'info'}
                    label={`${parserSourceLabel(profile.parserSource)}${profile.parsingQuality ? ` · ${profile.parsingQuality.toUpperCase()}` : ''}`}
                  />
                ) : null}
              </div>
              <p className="rf2-intake__rec-meta">
                Stage 2 of 4: Validate and adjust extracted fields before duplicate resolution and vacancy matching.
              </p>
            </div>
          </div>
          <div className="rf2-intake__profile-actions">
            {initialProfile ? (
              <ButtonV2 kind="secondary" size="sm" icon={<RotateCcw />} onClick={onResetToParsed}>
                Reset to parsed
              </ButtonV2>
            ) : null}
            {secondaryAction}
            <ButtonV2 kind="primary" size="sm" icon={<ArrowRight />} onClick={onProceedToMatch}>
              Next: Resolve &amp; Match
            </ButtonV2>
          </div>
        </div>
      ) : (
        <div className="rf2-intake__meta-bar">
          <div className="rf2-intake__file-info">
            <FileText aria-hidden="true" />
            <span>{file?.name || 'Manual candidate intake'}</span>
            {profile.parsingQuality ? (
              <StatusChip
                tone={profile.parsingQuality === 'high' ? 'success' : profile.parsingQuality === 'medium' ? 'info' : 'warning'}
                label={`${profile.parsingQuality} quality${profile.parserSource ? ` · ${parserSourceLabel(profile.parserSource, true)}` : ''}`}
              />
            ) : null}
          </div>
          {initialProfile ? (
            <ButtonV2 kind="secondary" size="sm" icon={<RotateCcw />} onClick={onResetToParsed}>
              Reset to parsed
            </ButtonV2>
          ) : null}
        </div>
      )}

      {/* Live validation checklist */}
      <ul className="rf2-intake__checklist" aria-label="Validation checks">
        <li className="rf2-intake__check-item" data-ok={nameValid ? 'true' : 'false'}>
          {nameValid ? <CircleCheck aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
          <span>{nameValid ? 'Name validated' : 'First & Last Name required'}</span>
        </li>
        <li className="rf2-intake__check-item" data-ok={contactValid ? 'true' : 'false'}>
          {contactValid ? <CircleCheck aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
          <span>{contactValid ? 'Contact ready for duplicate check' : 'Email or Phone required'}</span>
        </li>
        <li className="rf2-intake__check-item" data-ok={(profile.skills?.length ?? 0) > 0 ? 'true' : 'false'}>
          <Tags aria-hidden="true" />
          <span>{`${profile.skills?.length ?? 0} skill${(profile.skills?.length ?? 0) === 1 ? '' : 's'} detected`}</span>
        </li>
      </ul>

      <div className={isPage ? 'rf2-intake__editor-layout' : 'rf2-intake__stack'}>
        {isPage ? (
          <aside className="rf2-intake__intel-col" aria-label="AI Clinical Extraction Intelligence">
            <section className="rf2-intake__section rf2-intake__intel-card">
              <div className="rf2-intake__domain-box">
                <div className="rf2-intake__section-head">
                  <span className="rf2-intake__eyebrow">AI Clinical Domain</span>
                  <StatusChip tone="info" label="SGH Model" />
                </div>
                <strong className="rf2-intake__domain-name">
                  <Sparkles size={14} aria-hidden="true" />
                  <span>{liveDomainDetection?.domain || profile.clinicalDomain || 'Unclassified'}</span>
                </strong>
              </div>

              <div className="rf2-intake__fidelity">
                <div className="rf2-intake__section-head">
                  <span className="rf2-intake__eyebrow">Parsing Fidelity</span>
                  <strong className="rf2-intake__fidelity-val">
                    {profile.aiSummaryConfidence === undefined
                      ? `${confidencePct}% Detected`
                      : `${confidencePct}% ${confidencePct >= 80 ? 'High Match' : 'Review evidence'}`}
                  </strong>
                </div>
                <div className="rf2-intake__bar" role="progressbar" aria-valuenow={confidencePct} aria-valuemin={0} aria-valuemax={100}>
                  <div className="rf2-intake__bar-fill" style={{ width: `${confidencePct}%` }} />
                </div>
              </div>

              {liveDomainDetection?.subspecialties && liveDomainDetection.subspecialties.length > 0 ? (
                <div className="rf2-intake__intel-block">
                  <span className="rf2-intake__eyebrow">Extracted Subspecialties</span>
                  <div className="rf2-intake__tags">
                    {liveDomainDetection.subspecialties.map((sub) => (
                      <span key={sub} className="rf2-jimp__req-chip">{sub}</span>
                    ))}
                  </div>
                </div>
              ) : null}

              {liveDomainDetection?.keyHighlights && liveDomainDetection.keyHighlights.length > 0 ? (
                <div className="rf2-intake__intel-block">
                  <span className="rf2-intake__eyebrow">Key Credentials &amp; Highlights</span>
                  <div className="rf2-intake__tags">
                    {liveDomainDetection.keyHighlights.map((hl) => (
                      <span key={hl} className="rf2-intake__kw" data-kind="match">✓ {hl}</span>
                    ))}
                  </div>
                </div>
              ) : null}

              {scoredJobs.length > 0 && scoredJobs[0].fit.score >= 35 ? (
                <div className="rf2-intake__intel-block">
                  <div className="rf2-intake__section-head">
                    <span className="rf2-intake__eyebrow">Top AI Position Match</span>
                    <span className="rf2-intake__score" data-level={scoredJobs[0].fit.matchLevel}>
                      {Math.round(scoredJobs[0].fit.score)}% Fit
                    </span>
                  </div>
                  <button
                    type="button"
                    className="rf2-intake__top-match"
                    onClick={onProceedToMatch}
                  >
                    <span className="rf2-intake__rec-meta">[{scoredJobs[0].vacancy.vacancyCode}]</span>
                    <strong className="rf2-intake__rec-title">{scoredJobs[0].title}</strong>
                    <span className="rf2-intake__rec-meta">
                      {scoredJobs[0].vacancy.branch?.name || scoredJobs[0].vacancy.location || 'Location not set'}
                      {scoredJobs[0].fit.breakdown.skills.matched.length > 0
                        ? ` · ${scoredJobs[0].fit.breakdown.skills.matched.length} skills aligned`
                        : ''}
                    </span>
                  </button>
                </div>
              ) : null}
            </section>
          </aside>
        ) : null}

        <div className="rf2-intake__stack">
          <section className="rf2-intake__section" aria-label="Detected identity and contact">
            <div className="rf2-intake__section-head">
              <h3 className="rf2-intake__section-title">
                <span className="rf2-intake__icon" data-tone="info"><ClipboardCheck aria-hidden="true" /></span>
                Candidate profile
              </h3>
            </div>
            <div className="rf2-intake__grid">
              <InputV2
                label="First name"
                required
                value={profile.firstName ?? ''}
                onChange={(e) => onUpdateProfile({ firstName: e.target.value })}
                placeholder="First name"
              />
              <InputV2
                label="Last name"
                required
                value={profile.lastName ?? ''}
                onChange={(e) => onUpdateProfile({ lastName: e.target.value })}
                placeholder="Last name"
              />
              <InputV2
                label="Email"
                type="email"
                value={profile.email ?? ''}
                onChange={(e) => onUpdateProfile({ email: e.target.value })}
                placeholder="candidate@example.com"
              />
              <InputV2
                label="Phone"
                type="tel"
                value={profile.phone ?? ''}
                onChange={(e) => onUpdateProfile({ phone: e.target.value })}
                placeholder="+966 50 123 4567"
              />
              <InputV2
                label="Current title"
                value={profile.title ?? ''}
                onChange={(e) => onUpdateProfile({ title: e.target.value })}
                placeholder="e.g. Senior ICU Nurse"
              />
              <InputV2
                label="Current company"
                value={profile.currentCompany ?? ''}
                onChange={(e) => onUpdateProfile({ currentCompany: e.target.value })}
                placeholder="Hospital or organization"
              />
              <InputV2
                label="Experience (years)"
                type="number"
                min={0}
                max={60}
                value={profile.experienceYears ?? ''}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  onUpdateProfile({ experienceYears: raw === '' ? undefined : Math.max(0, Number(raw)) });
                }}
                placeholder="e.g. 5"
              />
              <InputV2
                label="Location"
                value={profile.location ?? ''}
                onChange={(e) => onUpdateProfile({ location: e.target.value })}
                placeholder="e.g. Riyadh, Jeddah, Dubai"
              />
              <NationalitySelect label="Nationality (optional)" value={nationality} onChange={onSetNationality} configured={nationalityOptions} />
              {isPage ? (
                <>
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
                  {isReferralSource(source) ? (
                    <InputV2
                      label="Referrer name"
                      required
                      value={referrerName}
                      onChange={(e) => onSetReferrerName(e.target.value)}
                      placeholder="Who referred this candidate?"
                    />
                  ) : null}
                </>
              ) : null}
            </div>
          </section>

          <section className="rf2-intake__section" aria-label="Detected skills and credentials">
            <div className="rf2-intake__section-head">
              <h3 className="rf2-intake__section-title">
                <span className="rf2-intake__icon" data-tone="success"><Tags aria-hidden="true" /></span>
                <span>Detected skills</span>
              </h3>
              {profile.clinicalDomain ? (
                <StatusChip tone="info" label={profile.clinicalDomain} />
              ) : null}
            </div>

            <div className="rf2-skills-box__well" aria-label="Candidate skills list">
              {profile.skills && profile.skills.length > 0 ? (
                profile.skills.map((skill) => (
                  <span key={skill} className="rf2-intake__tag">
                    <span>{skill}</span>
                    <button
                      type="button"
                      className="rf2-intake__tag-remove"
                      aria-label={`Remove skill ${skill}`}
                      onClick={() => onRemoveSkill(skill)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))
              ) : (
                <p className="rf2-skills-box__empty">
                  No skills detected yet. Add key skills below to improve open-job matching.
                </p>
              )}
            </div>

            <div className="rf2-intake__tag-add">
              <InputV2
                label="Add skill"
                value={newSkill}
                onChange={(e) => onSetNewSkill(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onAddSkill();
                  }
                }}
                placeholder="Add skill (e.g. ICU, ACLS, PACS, React)"
              />
              <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={onAddSkill}>
                Add
              </ButtonV2>
            </div>

            <div className="rf2-intake__tag-add">
              <InputV2
                label="Add certification or license"
                value={newCert}
                onChange={(e) => onSetNewCert(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onAddCert();
                  }
                }}
                placeholder="e.g. DHA License, BLS, ACLS, SCFHS"
              />
              <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={onAddCert}>
                Add
              </ButtonV2>
            </div>
            {profile.certifications && profile.certifications.length > 0 ? (
              <div className="rf2-intake__tags" aria-label="Candidate certifications list">
                {profile.certifications.map((cert) => (
                  <span key={cert} className="rf2-intake__tag">
                    <span>{cert}</span>
                    <button
                      type="button"
                      className="rf2-intake__tag-remove"
                      aria-label={`Remove certification ${cert}`}
                      onClick={() => onRemoveCert(cert)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            <div className="rf2-intake__lang-add">
              <div className="rf2-intake__tag-add">
                <InputV2
                  label="Add spoken language"
                  value={newLanguage}
                  onChange={(e) => onSetNewLanguage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onAddLanguage();
                    }
                  }}
                  placeholder="e.g. Arabic, English"
                />
                <ButtonV2 kind="secondary" size="sm" icon={<Languages />} onClick={onAddLanguage}>
                  Add language
                </ButtonV2>
              </div>
              <div className="rf2-intake__lang-picker">
                <span className="rf2-intake__lang-picker-label">Level</span>
                <LanguageRatingStars
                  value={newLanguageLevel}
                  groupLabel="New language level rating"
                  buttonLabelPrefix="New language"
                  starSize={14}
                  onSelect={(star) => onSetNewLanguageLevel((prev) => (prev === star ? null : star))}
                />
                <span className="rf2-intake__lang-level" data-rated={newLanguageLevel ? 'true' : undefined}>
                  {newLanguageLevel ? `${newLanguageLevel}/5 · ${LANGUAGE_LEVEL_LABELS[newLanguageLevel]}` : 'Optional rating'}
                </span>
              </div>
            </div>
            {profile.languages && profile.languages.length > 0 ? (
              <div className="rf2-intake__tags" aria-label="Spoken languages list">
                {profile.languages.map((lang) => {
                  const parsed = parseLanguageRating(lang);
                  return (
                    <span key={lang} className="rf2-intake__tag rf2-intake__lang-chip">
                      <span className="rf2-intake__lang-name">{parsed.name}</span>
                      <LanguageRatingStars
                        value={parsed.rating}
                        groupLabel={`Proficiency rating for ${parsed.name}`}
                        buttonLabelPrefix={`Rate ${parsed.name}`}
                        starSize={13}
                        onSelect={(star) => onRateLanguage(lang, star)}
                      />
                      {parsed.rating ? (
                        <span className="rf2-intake__lang-level" data-rated="true">
                          {parsed.rating}/5 · {LANGUAGE_LEVEL_LABELS[parsed.rating]}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="rf2-intake__tag-remove"
                        aria-label={`Remove language ${lang}`}
                        onClick={() => onRemoveLanguage(lang)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : null}

            <div className="rf2-intake__section-head">
              <span className="rf2-intake__rec-reason">Summary &amp; clinical domain</span>
              <ButtonV2 kind="secondary" size="sm" icon={<RotateCcw />} onClick={onRefreshDomainAndSummary}>
                Refresh domain &amp; summary
              </ButtonV2>
            </div>
            {summaryFeedback ? (
              <div className="rf2-intake__alert" data-tone="success" role="status">
                <CircleCheck aria-hidden="true" />
                <span>{summaryFeedback}</span>
              </div>
            ) : null}
            <TextareaV2
              label="Candidate summary"
              rows={3}
              value={profile.summary ?? ''}
              onChange={(e) => onUpdateProfile({ summary: e.target.value })}
              placeholder="Clinical or professional summary extracted from the CV"
            />
          </section>

          <section className="rf2-intake__section" aria-label="Live open-job fit preview">
            <div className="rf2-intake__section-head">
              <h3 className="rf2-intake__section-title">
                <Briefcase aria-hidden="true" />
                <span>Live Open-Job Fit Preview ({scoredJobs.length} open jobs evaluated)</span>
              </h3>
            </div>
            {loadingVacancies ? (
              <p className="rf2-intake__rec-reason">Loading active open jobs…</p>
            ) : scoredJobs.length === 0 ? (
              <p className="rf2-intake__rec-reason">No active open jobs in your scope right now. You can still save the candidate to the CV Bank.</p>
            ) : (
              <ul className="rf2-intake__recs">
                {scoredJobs.slice(0, 3).map((item, idx) => (
                  <li key={item.vacancy.id} className="rf2-intake__rec">
                    <div className="rf2-intake__rec-top">
                      <div>
                        <p className="rf2-intake__rec-title">{item.title}</p>
                        <p className="rf2-intake__rec-meta">
                          {[item.vacancy.vacancyCode, item.vacancy.department, item.vacancy.branch?.name].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <div className="rf2-intake__rec-badges">
                        {idx === 0 && item.fit.score >= 50 ? <StatusChip tone="success" label="Best fit" /> : null}
                        <span className="rf2-intake__score" data-level={item.fit.matchLevel}>
                          {Math.round(item.fit.score)}% Fit
                        </span>
                      </div>
                    </div>
                    {item.fit.breakdown.skills.matched.length > 0 ? (
                      <div className="rf2-intake__kw-row">
                        {item.fit.breakdown.skills.matched.slice(0, 5).map((kw) => (
                          <span key={kw} className="rf2-intake__kw" data-kind="match">✓ {kw}</span>
                        ))}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
