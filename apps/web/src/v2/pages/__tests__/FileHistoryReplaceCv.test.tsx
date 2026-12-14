import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getApi: vi.fn(),
  postApi: vi.fn(),
  postFormDataApi: vi.fn(),
  downloadFileApi: vi.fn(),
}));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));

import { DocumentHistory } from '../FileHistory';

const history = {
  documents: [
    { id: 'd2', type: 'CV', name: 'sara-cv-v2.pdf', uploadedAt: '2026-12-10T10:00:00.000Z', uploadedBy: null, hasFile: true, scanStatus: 'Clean', fileSize: 2048, version: 2, downloads: [] },
    { id: 'd1', type: 'CV', name: 'sara-cv-v1.pdf', uploadedAt: '2026-12-01T10:00:00.000Z', uploadedBy: null, hasFile: true, scanStatus: 'Clean', fileSize: 1024, version: 1, downloads: [{ at: '2026-12-02T10:00:00.000Z' }] },
  ],
  requests: [],
  portalLink: { status: 'none', expiresAt: null, portalPath: null },
};

function cvFile(name = 'sara-cv-v3.pdf') {
  return new File(['%PDF-1.4 candidate cv'], name, { type: 'application/pdf' });
}

function renderHistory(props: { canReplaceCv?: boolean; onToast?: (message: string) => void } = {}) {
  return render(
    <DocumentHistory
      applicationId="a1"
      candidateId="c1"
      canReplaceCv={props.canReplaceCv ?? true}
      fallback={[]}
      onToast={props.onToast ?? (() => undefined)}
    />,
  );
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getApi.mockResolvedValue(structuredClone(history));
  api.postApi.mockResolvedValue({ filled: [], conflicts: [], compared: true });
  api.postFormDataApi.mockImplementation(async (path: string) => {
    if (path === '/resume/parse') return { rawText: 'Sara Demo — SQL, React, ICU' };
    return { id: 'd3' };
  });
});

describe('staff CV replacement on the candidate file', () => {
  it('shows the current CV version with a Replace CV action', async () => {
    renderHistory();
    expect(await screen.findByText(/Current CV: sara-cv-v2\.pdf \(version 2\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace CV' })).toBeTruthy();
    // The previous version stays visible in the history.
    expect(screen.getByText('sara-cv-v1.pdf')).toBeTruthy();
  });

  it('hides the replace control from staff without CANDIDATE_EDIT', async () => {
    renderHistory({ canReplaceCv: false });
    await screen.findByText('sara-cv-v2.pdf');
    expect(screen.queryByRole('button', { name: 'Replace CV' })).toBeNull();
  });

  it('replaces the CV in place and keeps the previous version', async () => {
    const onToast = vi.fn();
    const user = userEvent.setup();
    renderHistory({ onToast });

    await user.click(await screen.findByRole('button', { name: 'Replace CV' }));
    await user.upload(screen.getByLabelText('New CV file'), cvFile());
    await user.click(screen.getByRole('button', { name: 'Save new version' }));

    await waitFor(() => expect(api.postFormDataApi).toHaveBeenCalledWith('/documents/upload', expect.any(FormData)));
    const upload = api.postFormDataApi.mock.calls.find(([path]) => path === '/documents/upload');
    const body = upload?.[1] as FormData;
    expect(body.get('candidateId')).toBe('c1');
    expect(body.get('documentType')).toBe('CV');
    expect(body.get('extractionText')).toBe('Sara Demo — SQL, React, ICU');
    expect(api.postApi).toHaveBeenCalledWith('/candidates/c1/fill-from-cv', { documentId: 'd3' });
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('CV replaced. The previous version stays in the history.'));
    // Reloads the document history so the new version and the old one both show.
    await waitFor(() => expect(api.getApi.mock.calls.length).toBeGreaterThan(1));
  });

  it('still uploads when parsing the new CV fails, and reports the fill problem', async () => {
    const onToast = vi.fn();
    const user = userEvent.setup();
    api.postFormDataApi.mockImplementation(async (path: string) => {
      if (path === '/resume/parse') throw new Error('parser unavailable');
      return { id: 'd3' };
    });
    api.postApi.mockRejectedValue(new Error('fill unavailable'));
    renderHistory({ onToast });

    await user.click(await screen.findByRole('button', { name: 'Replace CV' }));
    await user.upload(screen.getByLabelText('New CV file'), cvFile());
    await user.click(screen.getByRole('button', { name: 'Save new version' }));

    await waitFor(() => expect(api.postFormDataApi).toHaveBeenCalledWith('/documents/upload', expect.any(FormData)));
    const upload = api.postFormDataApi.mock.calls.find(([path]) => path === '/documents/upload');
    expect((upload?.[1] as FormData).get('extractionText')).toBeNull();
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining('Filling empty profile fields failed')));
  });

  it('refuses a CV over 10 MB before uploading', async () => {
    const user = userEvent.setup();
    renderHistory();

    await user.click(await screen.findByRole('button', { name: 'Replace CV' }));
    await user.upload(screen.getByLabelText('New CV file'), new File([new Uint8Array(11 * 1024 * 1024)], 'big-cv.pdf', { type: 'application/pdf' }));
    await user.click(screen.getByRole('button', { name: 'Save new version' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a PDF, DOC or DOCX file up to 10 MB.');
    expect(api.postFormDataApi).not.toHaveBeenCalled();
  });
});
