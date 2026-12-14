import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Upload } from 'lucide-react';
import { ApiError, getApi, postApi, postFormDataApi } from '../api/client';
import { ButtonV2, InputV2, SelectV2, SkeletonV2, StatusChip, TextareaV2 } from '../components/v2';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { PublicSiteLayout } from './PublicSiteLayout';
import { parsePortalToken } from './portal-link';

interface PortalDocument {
  id: string;
  documentType: string;
  fileName: string;
  scanStatus: string;
  awaitingVerification: boolean;
}

interface PortalView {
  applicationCode: string;
  stage: string;
  positionTitle: string;
  vacancyCode: string;
  vacancyStatus: string;
  organizationCode: string;
  organizationName: string;
  candidateFirstName: string;
  requests: Array<{ id: string; documentType: string; at: string }>;
  documents: PortalDocument[];
}

interface UploadResult {
  fileName: string;
  scanStatus: string;
  awaitingVerification: boolean;
  joiningCheckCompleted: boolean;
  licenceCheckCompleted: boolean;
}

function verificationLabel(status: string): string {
  if (status === 'AwaitingVerification') return 'Awaiting verification';
  return status;
}

export function CandidatePortalPage() {
  const navigate = useNavigate();
  const { token: tokenParam = '' } = useParams<{ token?: string }>();
  const [searchParams] = useSearchParams();
  const token = tokenParam || searchParams.get('token') || '';
  const [linkDraft, setLinkDraft] = useState('');
  const [linkError, setLinkError] = useState('');
  const [view, setView] = useState<PortalView | null>(null);
  const [status, setStatus] = useState<'entry' | 'loading' | 'ready' | 'unusable'>('entry');
  const [error, setError] = useState('');
  const [documentType, setDocumentType] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [uploadResult, setUploadResult] = useState<UploadResult | null>(null);
  const [uploading, setUploading] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [contactResult, setContactResult] = useState('');
  const [contactError, setContactError] = useState('');

  useDocumentMeta(
    view ? `Application ${view.applicationCode} • ${view.organizationName}` : 'Candidate Application Portal',
    'Track your application status and upload requested documents.',
  );

  const load = useCallback(async (quiet = false) => {
    if (!token) {
      setStatus('entry');
      setView(null);
      return;
    }
    if (!quiet) setStatus('loading');
    setError('');
    try {
      const next = await getApi<PortalView>(`/public/portal/${encodeURIComponent(token)}`);
      setView(next);
      setDocumentType((current) => current || next.requests[0]?.documentType || '');
      setStatus('ready');
    } catch (reason) {
      setView(null);
      setStatus('unusable');
      setError(reason instanceof ApiError || reason instanceof Error ? reason.message : 'This link is no longer available.');
    }
  }, [token]);

  useEffect(() => {
    void load(false);
  }, [load]);

  const openLink = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parsePortalToken(linkDraft);
    if (!parsed) {
      setLinkError('A reference number does not open an application. Paste the link from your receipt.');
      return;
    }
    navigate(`/portal/applications/${encodeURIComponent(parsed)}`);
  };

  const upload = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || !documentType) {
      setUploadError('Choose the requested document and a file.');
      return;
    }
    setUploading(true);
    setUploadError('');
    try {
      const body = new FormData();
      body.append('documentType', documentType);
      body.append('file', file);
      const result = await postFormDataApi<UploadResult>(`/public/portal/${encodeURIComponent(token)}/documents`, body);
      setUploadResult(result);
      setFile(null);
      await load(true);
    } catch (reason) {
      setUploadError(reason instanceof Error ? reason.message : 'The file could not be uploaded.');
    } finally {
      setUploading(false);
    }
  };

  const sendContact = async (event: FormEvent) => {
    event.preventDefault();
    setContactError('');
    setContactResult('');
    try {
      const result = await postApi<{ message: string }>('/public/portal/contact', {
        name: contactName,
        message: contactMessage,
      });
      setContactResult(result.message);
      setContactName('');
      setContactMessage('');
    } catch (reason) {
      setContactError(reason instanceof Error ? reason.message : 'The note could not be sent.');
    }
  };

  const organizationCode = view?.organizationCode ?? '';

  return (
    <PublicSiteLayout
      organizationCode={organizationCode || undefined}
      organizationName={view?.organizationName}
      subtitle="Candidate portal"
    >
      <main className="rf2-pub__main rf2-pub__main--compact">
        {status === 'loading' ? <SkeletonV2 lines={6} label="Opening your application…" /> : null}

        {status === 'entry' ? (
          <section className="rf2-pub__card">
            <p className="rf2-pub__eyebrow">Your applications</p>
            <h1 className="rf2-pub__title">Open your application</h1>
            <p className="rf2-pub__lead">
              Paste the link from the receipt on your application screen. This page lists only that application.
            </p>
            <form onSubmit={openLink} style={{ display: 'flex', flexDirection: 'column', gap: 16 }} noValidate>
              {linkError ? <p className="rf2-form-error" role="alert">{linkError}</p> : null}
              <InputV2
                id="portal-link"
                label="Receipt link"
                required
                autoComplete="off"
                value={linkDraft}
                onChange={(event) => {
                  setLinkDraft(event.target.value);
                  setLinkError('');
                }}
              />
              <div className="rf2-pub__actions">
                <ButtonV2 type="submit">Open application</ButtonV2>
              </div>
            </form>
          </section>
        ) : null}

        {status === 'unusable' ? (
          <section className="rf2-pub__card">
            <h1 className="rf2-pub__title">This link is no longer available</h1>
            <p className="rf2-pub__prose" role="alert">{error}</p>
            <form onSubmit={(event) => void sendContact(event)} className="rf2-pub__divider-section" noValidate>
              <h2 className="rf2-pub__section-title">Contact the hiring team</h2>
              <p className="rf2-pub__prose">This note does not open an application.</p>
              {contactError ? <p className="rf2-form-error" role="alert">{contactError}</p> : null}
              {contactResult ? (
                <p className="rf2-inline-note" data-tone="success" role="status">
                  <CheckCircle2 aria-hidden="true" /> {contactResult}
                </p>
              ) : null}
              <InputV2
                id="portal-contact-name"
                label="Your name"
                required
                autoComplete="name"
                value={contactName}
                onChange={(event) => setContactName(event.target.value)}
              />
              <TextareaV2
                id="portal-contact-message"
                label="Message"
                required
                rows={4}
                minLength={2}
                maxLength={500}
                value={contactMessage}
                onChange={(event) => setContactMessage(event.target.value)}
              />
              <div className="rf2-pub__actions">
                <ButtonV2 type="submit">Send note</ButtonV2>
              </div>
            </form>
          </section>
        ) : null}

        {status === 'ready' && view ? (
          <>
            <header className="rf2-pub__hero">
              <p className="rf2-pub__eyebrow">Your application</p>
              <h1 className="rf2-pub__title">{view.positionTitle}</h1>
              <p className="rf2-pub__lead">Hello {view.candidateFirstName}. This page shows this application only.</p>
            </header>

            <section className="rf2-pub__card">
              <dl className="rf2-pub__dl">
                <div>
                  <dt>Reference</dt>
                  <dd>{view.applicationCode}</dd>
                </div>
                <div>
                  <dt>Stage</dt>
                  <dd><StatusChip tone="info" label={view.stage} /></dd>
                </div>
                <div>
                  <dt>Job</dt>
                  <dd>{view.vacancyCode}</dd>
                </div>
                <div>
                  <dt>Job status</dt>
                  <dd>{view.vacancyStatus}</dd>
                </div>
              </dl>
            </section>

            <section className="rf2-pub__card">
              <h2 className="rf2-pub__section-title">Requested documents</h2>
              {view.requests.length === 0 ? (
                <p className="rf2-pub__prose">No document has been requested yet.</p>
              ) : (
                <ul className="rf2-pub__list">
                  {view.requests.map((request) => (
                    <li key={request.id} className="rf2-pub__list-item">{request.documentType}</li>
                  ))}
                </ul>
              )}

              {view.documents.length > 0 ? (
                <ul className="rf2-pub__list" aria-label="Your files">
                  {view.documents.map((doc) => (
                    <li key={doc.id} className="rf2-pub__list-item">
                      <span>{doc.fileName}</span>
                      <StatusChip tone="neutral" label={verificationLabel(doc.scanStatus)} />
                    </li>
                  ))}
                </ul>
              ) : null}

              {view.requests.length > 0 ? (
                <form onSubmit={(event) => void upload(event)} className="rf2-pub__divider-section" noValidate>
                  {uploadError ? <p className="rf2-form-error" role="alert">{uploadError}</p> : null}
                  {uploadResult?.awaitingVerification ? (
                    <p className="rf2-inline-note" data-tone="success" role="status">
                      <CheckCircle2 aria-hidden="true" /> {uploadResult.fileName} is awaiting verification. It does not complete a joining check or a licence check.
                    </p>
                  ) : null}
                  <SelectV2
                    id="portal-document-type"
                    label="Requested document"
                    value={documentType}
                    onChange={(event) => setDocumentType(event.target.value)}
                  >
                    {view.requests.map((request) => (
                      <option key={request.id} value={request.documentType}>{request.documentType}</option>
                    ))}
                  </SelectV2>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <label htmlFor="portal-file" className="rf2-field__label">File</label>
                    <input
                      id="portal-file"
                      type="file"
                      accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                      onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                      className="rf2-pub__file-input"
                    />
                    <span className="rf2-field__hint">PDF, DOC, or DOCX. Maximum 2 MB. ZIP archives are not accepted.</span>
                  </div>
                  <div className="rf2-pub__actions">
                    <ButtonV2 type="submit" icon={<Upload />} loading={uploading}>Upload</ButtonV2>
                  </div>
                </form>
              ) : null}
            </section>

            <p className="rf2-pub__prose">
              <Link className="rf2-pub__back" to="/my-applications">Use a different receipt link</Link>
            </p>
          </>
        ) : null}
      </main>
    </PublicSiteLayout>
  );
}
