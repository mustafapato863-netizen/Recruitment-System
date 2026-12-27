import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fileResponses } from '../../api/__fixtures__/applicationFile';
import { loadApplicationFile, type ApplicationFile } from '../../api/applicationFile';

const api = vi.hoisted(() => ({
  getApi: vi.fn(),
  postApi: vi.fn(),
  patchApi: vi.fn(),
  putApi: vi.fn(),
  postFormDataApi: vi.fn(),
}));

vi.mock('../../../api/client', async () => ({
  ...(await vi.importActual<object>('../../../api/client')),
  ...api,
}));

vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'u-mariam',
      displayName: 'Mariam Farag',
      permissions: ['APPLICATION_VIEW', 'INTERVIEW_MANAGE', 'CANDIDATE_VIEW'],
      roles: [{ code: 'RECRUITER' }],
    },
  }),
}));

import * as deviceTime from '../../utils/deviceTime';
import { ScheduleDrawer } from '../InterviewStageDrawers';
import { InterviewScheduleDrawerV2 } from '../InterviewScheduleDrawerV2';
import { ScreenDrawer } from '../ScreenStageDrawer';
import { CvIntakeEngineDrawer } from '../CvIntakeEngineDrawer';

function makeFile(scenario: 'applied' | 'interview' = 'interview'): ApplicationFile {
  const fx = fileResponses(scenario);
  return {
    workspace: fx['/applications/a1/workspace'] as ApplicationFile['workspace'],
    history: fx['/applications/a1/history'] as ApplicationFile['history'],
    notes: fx['/applications/a1/notes'] as ApplicationFile['notes'],
    screening: fx['/screening/application/a1'] as ApplicationFile['screening'],
    interviews: fx['/interviews'] as ApplicationFile['interviews'],
    scorecards: { iv1: fx['/interviews/iv1/scorecard'] as ApplicationFile['scorecards']['iv1'] },
    offer: null,
    hiring: null,
    joiningChecks: fx['/applications/a1/joining-checks'] as ApplicationFile['joiningChecks'],
    documents: fx['/applications/a1/documents'] as ApplicationFile['documents'],
  };
}

describe('Master Data reflection across Interview Types, Screening, and CV Intake', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.setAttribute('data-ui', 'v2');
  });

  it('ScheduleDrawer reads active interview-types from Master Data, adapts defaults when Technical is inactive, and uses defaultDuration', async () => {
    vi.spyOn(deviceTime, 'deviceTimeZone').mockReturnValue('Africa/Cairo');
    const user = userEvent.setup();
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/master-data/catalog/interview-types') {
        return [
          { id: 'it-arch', code: 'TECHNICAL', name: 'Technical', status: 'Archived', metadata: { defaultDuration: 60 } },
          { id: 'it-1', code: 'CLIN_PANEL', name: 'Clinical Panel', status: 'Active', metadata: { defaultDuration: 45 } },
          { id: 'it-2', code: null, name: 'Case Study', status: 'Active', metadata: { defaultDuration: 90 } },
        ];
      }
      if (path === '/users/interviewers') {
        return [{ id: 'u-karim', displayName: 'Karim Hassan', email: 'k@sgh.test', jobTitle: 'Lead', roles: [] }];
      }
      return [];
    });
    api.postApi.mockResolvedValue({ id: 'iv-new' });

    const onDone = vi.fn();
    render(
      <MemoryRouter>
        <ScheduleDrawer file={makeFile('interview')} onClose={vi.fn()} onDone={onDone} />
      </MemoryRouter>,
    );

    const typeSelect = screen.getByLabelText('Interview type') as HTMLSelectElement;
    await waitFor(() => {
      expect(within(typeSelect).getByRole('option', { name: 'Clinical Panel' })).toBeInTheDocument();
      expect(typeSelect.value).toBe('Clinical Panel');
      expect((screen.getByLabelText('Length') as HTMLSelectElement).value).toBe('45');
    });
    expect(within(typeSelect).queryByRole('option', { name: 'Technical' })).toBeNull();

    // Picking Case Study applies its 90 min default duration
    await user.selectOptions(typeSelect, 'Case Study');
    expect((screen.getByLabelText('Length') as HTMLSelectElement).value).toBe('90');

    await user.type(screen.getByLabelText(/^Date/), '2026-10-13');
    await user.click(screen.getByRole('combobox', { name: /Interviewers/ }));
    await user.click(await screen.findByRole('option', { name: /Karim Hassan/ }));
    await user.click(screen.getByRole('button', { name: 'Schedule interview' }));

    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith(
        '/interviews',
        expect.objectContaining({
          applicationId: 'a1',
          interviewType: 'Case Study',
          title: 'Case Study interview: Ahmed Embaby',
          scheduledStart: '2026-10-13T07:00:00.000Z',
          scheduledEnd: '2026-10-13T08:30:00.000Z',
        }),
      ),
    );
  });

  it('InterviewScheduleDrawerV2 loads active Master Data interview types on create and preserves archived historical types on edit', async () => {
    const user = userEvent.setup();
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/master-data/catalog/interview-types') {
        return [
          { id: 'it-1', code: null, name: 'Clinical Panel', status: 'Active', metadata: { defaultDuration: 45 } },
          { id: 'it-2', code: 'OLD', name: 'Legacy Screen', status: 'Archived', metadata: { defaultDuration: 30 } },
        ];
      }
      if (path === '/users/interviewers') {
        return [{ id: 'u-karim', displayName: 'Karim Hassan', email: 'k@sgh.test', jobTitle: 'Lead', roles: [] }];
      }
      return [];
    });
    api.patchApi.mockResolvedValue({ id: 'iv-1' });

    const onSaved = vi.fn();
    render(
      <MemoryRouter>
        <InterviewScheduleDrawerV2
          open
          mode="edit"
          initialValues={{
            interviewId: 'iv-1',
            applicationId: 'a1',
            candidateName: 'Ahmed Embaby',
            positionTitle: 'HRIS Developer',
            interviewType: 'Legacy Screen',
            date: '2026-10-13',
            time: '10:00',
            duration: '30',
            interviewers: [{ id: 'u-karim', name: 'Karim Hassan' }],
          }}
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </MemoryRouter>,
    );

    const typeSelect = screen.getByLabelText('Interview type') as HTMLSelectElement;
    await waitFor(() => expect(within(typeSelect).getByRole('option', { name: 'Clinical Panel' })).toBeInTheDocument());
    // Historical archived interview type remains selected and selectable on edit
    expect(typeSelect.value).toBe('Legacy Screen');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.patchApi).toHaveBeenCalledWith(
        '/interviews/iv-1',
        expect.objectContaining({ interviewType: 'Legacy Screen' }),
      ),
    );
  });

  it('blocks skipped device-local time before scheduling and accepts a valid time after the change', async () => {
    vi.spyOn(deviceTime, 'deviceTimeZone').mockReturnValue('Europe/Berlin');
    const user = userEvent.setup();
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/master-data/catalog/interview-types') return [
        { id: 'it-1', code: null, name: 'Technical', status: 'Active', metadata: { defaultDuration: 60 } },
      ];
      if (path === '/users/interviewers') return [{ id: 'u-karim', displayName: 'Karim Hassan', email: 'k@sgh.test', jobTitle: 'Lead', roles: [] }];
      return [];
    });
    api.postApi.mockResolvedValue({ id: 'iv-new' });
    render(<MemoryRouter><ScheduleDrawer file={makeFile('interview')} onClose={vi.fn()} onDone={vi.fn()} /></MemoryRouter>);
    await user.type(screen.getByLabelText(/^Date/), '2027-03-28');
    const start = screen.getByLabelText(/Start \(Berlin\)/);
    await user.clear(start);
    await user.type(start, '02:30');
    await user.click(screen.getByRole('combobox', { name: /Interviewers/ }));
    await user.click(await screen.findByRole('option', { name: /Karim Hassan/ }));
    await user.click(screen.getByRole('button', { name: 'Schedule interview' }));
    expect(await screen.findByText(/start time does not exist/)).toBeInTheDocument();
    expect(api.postApi).not.toHaveBeenCalled();
    expect(api.patchApi).not.toHaveBeenCalled();

    await user.clear(start);
    await user.type(start, '03:30');
    await user.click(screen.getByRole('button', { name: 'Schedule interview' }));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith(
      '/interviews',
      expect.objectContaining({ scheduledStart: '2027-03-28T01:30:00.000Z', scheduledEnd: '2027-03-28T02:30:00.000Z', timezone: 'Europe/Berlin' }),
    ));
  });

  it('blocks an ambiguous device-local edit without changing the saved interview', async () => {
    vi.spyOn(deviceTime, 'deviceTimeZone').mockReturnValue('Europe/Berlin');
    const user = userEvent.setup();
    api.getApi.mockResolvedValue([]);
    const onSaved = vi.fn();
    render(<MemoryRouter><InterviewScheduleDrawerV2
      open mode="edit"
      initialValues={{ interviewId: 'iv-1', applicationId: 'a1', candidateName: 'Example Candidate', positionTitle: 'Example Role',
        date: '2027-10-31', time: '02:30', duration: '30', interviewers: [{ id: 'u-karim', name: 'Karim Hassan' }] }}
      onClose={vi.fn()} onSaved={onSaved}
    /></MemoryRouter>);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/start time occurs twice/)).toBeInTheDocument();
    expect(api.patchApi).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('ScreenDrawer and loadApplicationFile support custom Master Data screening outcomes and sync deactivated defaults', async () => {
    const user = userEvent.setup();
    const fx = fileResponses('applied');
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/master-data/catalog/screening-methods') return [{ name: 'WhatsApp', status: 'Active' }];
      if (p === '/master-data/catalog/screening-outcomes') return [{ name: 'Needs Manager Review', status: 'Active' }];
      if (p === '/master-data/catalog/screening-next-actions') return [{ name: 'Keep in screening', status: 'Active' }];
      if (p === '/master-data/catalog/rejection-reasons') return [{ name: 'Other', status: 'Active' }];
      if (p === '/screening/application/a1/draft') return null;
      if (p === '/screening/application/a1/context') {
        return {
          applicationId: 'a1',
          stage: 'Applied',
          candidateName: 'Ahmed Embaby',
          positionTitle: 'HRIS Developer',
          vacancySalaryRange: null,
          latestExpectedSalary: null,
          salaryFit: 'not-recorded',
        };
      }
      if (p === '/screening/application/a1') {
        return [{
          id: 'scr-custom-1',
          outcome: 'Needs Manager Review',
          notes: 'Escalated to clinical head.',
          screenedAt: '2026-10-02T10:00:00.000Z',
        }];
      }
      if (p in fx) return structuredClone(fx[p]);
      return [];
    });
    api.postApi.mockResolvedValue({ id: 'scr-2' });

    // Application File loader must accept custom Master Data screening outcomes without failing the Screening section
    const loadedFile = await loadApplicationFile('a1');
    expect(loadedFile.sections?.screening.status).toBe('ready');
    expect(loadedFile.screening[0]?.outcome).toBe('Needs Manager Review');

    render(
      <MemoryRouter>
        <ScreenDrawer file={makeFile('applied')} onClose={vi.fn()} onDone={vi.fn()} />
      </MemoryRouter>,
    );

    const outcomeSelect = screen.getByLabelText('Outcome') as HTMLSelectElement;
    const methodSelect = screen.getByLabelText(/^Method/) as HTMLSelectElement;
    await waitFor(() => {
      expect(outcomeSelect.value).toBe('Needs Manager Review');
      expect(methodSelect.value).toBe('WhatsApp');
    });

    await user.type(screen.getByLabelText(/^Evidence source/), 'WhatsApp voice call');
    await user.type(screen.getByLabelText(/^Screen note/), 'Waiting for department head review.');
    await user.selectOptions(screen.getByLabelText(/^Next step/), 'Keep in screening');
    await user.click(screen.getByRole('button', { name: 'Save screen' }));

    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith(
        '/screening',
        expect.objectContaining({
          applicationId: 'a1',
          outcome: 'Needs Manager Review',
          method: 'WhatsApp',
        }),
      ),
    );
  });

  it('CvIntakeEngineDrawer loads Master Data candidate-sources even in drawer mode', async () => {
    const user = userEvent.setup();
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/vacancies')) return { data: [] };
      if (path === '/master-data/catalog/nationalities') return [];
      if (path === '/master-data/catalog/candidate-sources') {
        return [
          { id: 'cs-1', name: 'Hospital Career Fair', status: 'Active' },
          { id: 'cs-2', name: 'Retired Board', status: 'Archived' },
        ];
      }
      if (path === '/master-data/catalog/rejection-reasons') return [];
      return [];
    });
    api.postFormDataApi.mockResolvedValue({
      firstName: 'Lina',
      lastName: 'Adel',
      email: 'lina@sgh.test',
      title: 'Nurse',
      experienceYears: 3,
      skills: ['ICU'],
      rawText: 'Lina Adel ICU Nurse',
      parsingQuality: 'high',
      parserSource: 'nvidia',
    });
    api.postApi.mockResolvedValue({ normalized: { email: 'lina@sgh.test', phone: null }, isDuplicate: false, matches: [] });

    render(
      <MemoryRouter>
        <CvIntakeEngineDrawer open onClose={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(api.getApi).toHaveBeenCalledWith('/master-data/catalog/candidate-sources'));

    await user.upload(
      screen.getByLabelText('Choose CV file for intake engine'),
      new File(['%PDF-1.4 lina'], 'lina.pdf', { type: 'application/pdf' }),
    );
    await screen.findByRole('heading', { name: 'Validate & Edit Detected Data' });
    await user.click(screen.getByRole('button', { name: /Validate & View Job Fit/i }));
    await screen.findByRole('heading', { name: 'Duplicate Check & Open-Job Recommendations' });

    const sourceSelect = screen.getByLabelText('Candidate source');
    expect(within(sourceSelect).getByRole('option', { name: 'Hospital Career Fair' })).toBeInTheDocument();
    expect(within(sourceSelect).queryByRole('option', { name: 'Retired Board' })).toBeNull();
  });
});
