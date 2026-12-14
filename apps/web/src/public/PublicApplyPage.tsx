import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Send } from 'lucide-react';
import type { PublicApplicationResponse, PublicJob } from '@recruitflow/contracts';
import { getApi, postApi, postFormDataApi } from '../api/client';
import { ButtonV2, EmptyStateV2, InputV2, SkeletonV2 } from '../components/v2';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { PublicSiteLayout } from './PublicSiteLayout';
import { applyDraftOwner, clearApplyDraft, readApplyDraft, writeApplyDraft } from './public-apply-draft';

interface ApplicationForm {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  currentTitle: string;
  currentCompany: string;
  location: string;
  skills: string;
  source: string;
  consentAccepted: boolean;
}

const initialForm: ApplicationForm = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  currentTitle: '',
  currentCompany: '',
  location: '',
  skills: '',
  source: 'career-site',
  consentAccepted: false,
};

export function PublicApplyPage() {
  const { organizationCode = '', vacancyCode = '' } = useParams<{ organizationCode: string; vacancyCode: string }>();
  const [searchParams] = useSearchParams();
  const [job, setJob] = useState<PublicJob | null>(null);
  const [form, setForm] = useState<ApplicationForm>(() => ({ ...initialForm, source: searchParams.get('source') || 'career-site' }));
  const [cvFile, setCvFile] = useState<File | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'submitting' | 'success' | 'error'>('loading');
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [confirmation, setConfirmation] = useState<PublicApplicationResponse | null>(null);
  const [draftReady, setDraftReady] = useState(false);

  useDocumentMeta(
    job ? `Apply: ${job.positionTitle} • ${job.organizationName}` : 'Apply • Careers',
    job ? `Submit your application for ${job.positionTitle} at ${job.organizationName}.` : 'Submit your job application online.',
  );

  useEffect(() => {
    const owner = applyDraftOwner(window.sessionStorage);
    const draft = readApplyDraft(window.sessionStorage, owner, organizationCode, vacancyCode);
    if (draft) {
      setForm((current) => ({
        ...current,
        firstName: draft.firstName,
        lastName: draft.lastName,
        email: draft.email,
        phone: draft.phone,
        currentTitle: draft.currentTitle,
        currentCompany: draft.currentCompany,
        location: draft.location,
        skills: draft.skills,
        consentAccepted: draft.consentAccepted,
      }));
    }
    setDraftReady(true);
  }, [organizationCode, vacancyCode]);

  useEffect(() => {
    if (!draftReady || status === 'success') return;
    const owner = applyDraftOwner(window.sessionStorage);
    writeApplyDraft(window.sessionStorage, organizationCode, vacancyCode, { owner, ...form, consentAccepted: form.consentAccepted });
  }, [draftReady, form, organizationCode, status, vacancyCode]);

  const loadJob = useCallback(async () => {
    try {
      setJob(
        await getApi<PublicJob>(
          `/public/organizations/${encodeURIComponent(organizationCode)}/jobs/${encodeURIComponent(vacancyCode)}`,
        ),
      );
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(reason instanceof Error ? reason.message : 'This role is no longer accepting applications.');
    }
  }, [organizationCode, vacancyCode]);

  useEffect(() => {
    void loadJob();
  }, [loadJob]);

  const update = <K extends keyof ApplicationForm>(key: K, value: ApplicationForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setFieldError('');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form.consentAccepted) {
      setFieldError('Please accept the privacy and application consent before submitting.');
      return;
    }
    const email = form.email.trim();
    const phoneDigits = form.phone.replace(/\D/g, '');
    if (!email && phoneDigits.length < 7) {
      setFieldError('Provide a valid email address or phone number so the hiring team can contact you.');
      return;
    }
    setStatus('submitting');
    setError('');
    try {
      let response: PublicApplicationResponse;
      if (cvFile) {
        const formData = new FormData();
        formData.append('firstName', form.firstName);
        formData.append('lastName', form.lastName);
        if (email) formData.append('email', email);
        if (form.phone) formData.append('phone', form.phone);
        if (form.currentTitle) formData.append('currentTitle', form.currentTitle);
        if (form.currentCompany) formData.append('currentCompany', form.currentCompany);
        if (form.location) formData.append('location', form.location);
        if (form.skills) formData.append('skills', form.skills);
        if (form.source) formData.append('source', form.source);
        formData.append('consentAccepted', String(form.consentAccepted));
        formData.append('cv', cvFile);
        response = await postFormDataApi<PublicApplicationResponse>(
          `/public/organizations/${encodeURIComponent(organizationCode)}/jobs/${encodeURIComponent(vacancyCode)}/apply`,
          formData,
        );
      } else {
        response = await postApi<PublicApplicationResponse>(
          `/public/organizations/${encodeURIComponent(organizationCode)}/jobs/${encodeURIComponent(vacancyCode)}/apply`,
          {
            ...form,
            email: email || null,
            skills: form.skills.split(',').map((skill) => skill.trim()).filter(Boolean),
          },
        );
      }
      clearApplyDraft(window.sessionStorage, applyDraftOwner(window.sessionStorage), organizationCode, vacancyCode);
      setConfirmation(response);
      setStatus('success');
    } catch (reason) {
      setStatus('ready');
      setError(reason instanceof Error ? reason.message : 'Your application could not be submitted.');
    }
  };

  return (
    <PublicSiteLayout organizationCode={organizationCode} organizationName={job?.organizationName}>
      <main className="rf2-pub__main rf2-pub__main--narrow">
        {status === 'loading' ? <SkeletonV2 lines={8} label="Preparing application…" /> : null}
        {status === 'error' ? (
          <EmptyStateV2
            title="Application unavailable"
            body={error}
            action={
              <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={`/careers/${encodeURIComponent(organizationCode)}/jobs`}>
                Browse open roles
              </Link>
            }
          />
        ) : null}
        {status === 'success' && confirmation && job ? (
          <section className="rf2-pub__card rf2-pub__center-card">
            <span className="rf2-pub__icon-tile rf2-pub__icon-tile--success" aria-hidden="true">
              <CheckCircle2 size={24} />
            </span>
            <h1 className="rf2-pub__title">Application received</h1>
            <p className="rf2-pub__lead">
              Thanks for applying for <strong>{job.positionTitle}</strong>. The hiring team will review your profile.
            </p>
            <p className="rf2-pub__ref">Reference: {confirmation.applicationCode}</p>
            <p className="rf2-pub__prose">This receipt stays on this screen. Nothing was sent to an email address.</p>
            <div className="rf2-pub__actions">
              {confirmation.portalPath ? (
                <Link className="rf2-btn rf2-btn--primary rf2-btn--md" to={confirmation.portalPath}>
                  Open your application
                </Link>
              ) : null}
              <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={`/careers/${encodeURIComponent(organizationCode)}/jobs`}>
                Browse more roles
              </Link>
            </div>
          </section>
        ) : null}
        {status !== 'loading' && status !== 'error' && status !== 'success' && job ? (
          <>
            <Link to={`/careers/${encodeURIComponent(organizationCode)}/jobs/${encodeURIComponent(vacancyCode)}`} className="rf2-pub__back">
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Back to role</span>
            </Link>
            <header className="rf2-pub__hero">
              <p className="rf2-pub__eyebrow">Apply now</p>
              <h1 className="rf2-pub__title">{job.positionTitle}</h1>
              <p className="rf2-pub__lead">{job.organizationName} · {job.branchName}</p>
            </header>
            <section className="rf2-pub__card">
              <form onSubmit={(event) => void submit(event)} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 'var(--rf2-space-3)' }}>
                {error ? <p className="rf2-form-error" role="alert">Application not submitted: {error}</p> : null}

                <section>
                  <h2 className="rf2-pub__section-title">Your details</h2>
                  <p className="rf2-pub__prose">Share the essentials so the hiring team can contact you.</p>
                  <div className="rf2-pub__fields rf2-pub__fields--2" style={{ marginTop: 16 }}>
                    <InputV2 id="public-first-name" label="First name" required value={form.firstName} onChange={(event) => update('firstName', event.target.value)} autoComplete="given-name" />
                    <InputV2 id="public-last-name" label="Last name" required value={form.lastName} onChange={(event) => update('lastName', event.target.value)} autoComplete="family-name" />
                    <InputV2 id="public-email" label="Email address" type="email" hint="Provide an email or phone number" value={form.email} onChange={(event) => update('email', event.target.value)} autoComplete="email" />
                    <InputV2 id="public-phone" label="Phone number" type="tel" hint="Provide an email or phone number" value={form.phone} onChange={(event) => update('phone', event.target.value)} autoComplete="tel" />
                    <InputV2 id="public-title" label="Current title" value={form.currentTitle} onChange={(event) => update('currentTitle', event.target.value)} autoComplete="organization-title" />
                    <InputV2 id="public-company" label="Current company" value={form.currentCompany} onChange={(event) => update('currentCompany', event.target.value)} autoComplete="organization" />
                    <InputV2 id="public-location" label="Location" value={form.location} onChange={(event) => update('location', event.target.value)} autoComplete="address-level2" />
                    <InputV2 id="public-skills" label="Key skills" hint="Separate skills with commas" placeholder="e.g. stakeholder management, Excel" value={form.skills} onChange={(event) => update('skills', event.target.value)} />
                  </div>
                </section>

                <section className="rf2-pub__divider-section">
                  <h2 className="rf2-pub__section-title">Resume / Curriculum Vitae</h2>
                  <p className="rf2-pub__prose">Attach your CV in PDF, DOC, or DOCX format (maximum 10 MB).</p>
                  <div style={{ maxWidth: 480, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label htmlFor="public-cv" className="rf2-field__label">Attach CV / Resume</label>
                    <input
                      id="public-cv"
                      type="file"
                      accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                      onChange={(e) => {
                        setCvFile(e.target.files?.[0] ?? null);
                        setFieldError('');
                      }}
                      className="rf2-pub__file-input"
                      aria-describedby="public-cv-hint"
                    />
                    <span id="public-cv-hint" className="rf2-field__hint">Supported: .pdf, .doc, .docx (max 10MB)</span>
                    {cvFile ? (
                      <div className="rf2-pub__file-pill">
                        <span>{cvFile.name} ({(cvFile.size / 1024).toFixed(0)} KB)</span>
                        <ButtonV2 kind="tertiary" size="sm" onClick={() => setCvFile(null)}>Remove</ButtonV2>
                      </div>
                    ) : null}
                  </div>
                </section>

                <section className="rf2-pub__divider-section">
                  <h2 className="rf2-pub__section-title">Application source</h2>
                  <div style={{ maxWidth: 420 }}>
                    <InputV2
                      id="public-source"
                      label="How did you hear about this role?"
                      hint="Used only for hiring source analytics."
                      value={form.source}
                      onChange={(event) => update('source', event.target.value)}
                      placeholder="career-site"
                    />
                  </div>
                </section>

                <section className="rf2-pub__divider-section">
                  <label className="rf2-pub__consent">
                    <input
                      type="checkbox"
                      checked={form.consentAccepted}
                      onChange={(event) => update('consentAccepted', event.target.checked)}
                      aria-describedby="public-consent-message"
                    />
                    <span id="public-consent-message">
                      I agree that {job.organizationName} may use the information above to assess my application for this role and contact me about the recruitment process.{' '}
                      <span aria-hidden="true">*</span>
                    </span>
                  </label>
                  {fieldError ? <p className="rf2-form-error" role="alert">{fieldError}</p> : null}
                  {!form.consentAccepted ? (
                    <p id="public-consent-required" className="rf2-field__hint">
                      Accept the privacy consent before submitting. An application without it is not received.
                    </p>
                  ) : null}
                </section>

                <div className="rf2-pub__actions">
                  <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={`/careers/${encodeURIComponent(organizationCode)}/jobs/${encodeURIComponent(vacancyCode)}`}>
                    Cancel
                  </Link>
                  <ButtonV2
                    type="submit"
                    icon={<Send />}
                    disabled={!form.consentAccepted}
                    loading={status === 'submitting'}
                    aria-describedby={form.consentAccepted ? undefined : 'public-consent-required'}
                  >
                    Submit application
                  </ButtonV2>
                </div>
              </form>
            </section>
          </>
        ) : null}
      </main>
    </PublicSiteLayout>
  );
}
