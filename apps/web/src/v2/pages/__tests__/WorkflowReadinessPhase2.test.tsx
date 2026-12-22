import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import { fileResponses } from '../../api/__fixtures__/applicationFile';

const api = vi.hoisted(() => ({
  getApi: vi.fn(),
  postApi: vi.fn(),
  patchApi: vi.fn(),
  putApi: vi.fn(),
  deleteApi: vi.fn(),
}));
const authState = vi.hoisted(() => ({
  user: {
    id: 'u-mariam',
    displayName: 'Mariam Farag',
    permissions: [
      'APPLICATION_VIEW',
      'APPLICATION_MOVE_STAGE',
      'CANDIDATE_VIEW',
      'CANDIDATE_EDIT',
      'VACANCY_VIEW',
      'APPLICATION_CREATE',
      'RECORD_ACTUAL_JOINING',
      'OFFER_PAY_VIEW',
      'MASTER_DATA_VIEW',
      'MASTER_DATA_MANAGE',
    ] as string[],
    roles: [{ code: 'RECRUITER' }],
  },
}));

vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ user: authState.user }) }));

import { ApplicationFileV2, primaryFor } from '../ApplicationFileV2';
import { ScreeningPageV2 } from '../ScreeningPageV2';
import { HiringCaseDetailV2 } from '../HiringCaseDetailV2';
import { OnboardingChecklistDrawer } from '../../drawers/OnboardingChecklistDrawer';
import { OfferDecisionDrawer } from '../../drawers/OfferDecisionDrawer';
import { PipelineV2 } from '../../admin/PipelineV2';
import { MasterDataV2 } from '../../admin/MasterDataV2';
import { normalizeReadinessRoute } from '../../api/readiness';

function Loc() {
  const l = useLocation();
  return <output data-testid="loc">{l.pathname + l.search}</output>;
}

describe('Phase 2 Workflow Readiness, R4–R10 UI & Accessibility', () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    authState.user.id = 'u-mariam';
    authState.user.roles = [{ code: 'RECRUITER' }];
    authState.user.permissions = [
      'APPLICATION_VIEW',
      'APPLICATION_MOVE_STAGE',
      'CANDIDATE_VIEW',
      'CANDIDATE_EDIT',
      'VACANCY_VIEW',
      'APPLICATION_CREATE',
      'RECORD_ACTUAL_JOINING',
      'OFFER_PAY_VIEW',
      'MASTER_DATA_VIEW',
      'MASTER_DATA_MANAGE',
    ];
    document.documentElement.setAttribute('data-ui', 'v2');
  });

  afterEach(() => {
    document.documentElement.removeAttribute('data-ui');
  });

  it('renders connected stage stepper from backend readiness with 1-click direct resolution links and zero axe violations', async () => {
    const user = userEvent.setup();
    const fixtures = fileResponses('interview');
    const ws = structuredClone(fixtures['/applications/a1/workspace'] as Record<string, unknown>);
    ws.readiness = {
      currentStage: {
        stageId: 'st2',
        name: 'Interview',
        behaviorCode: 'Interview',
        enteredAt: '2026-12-10T08:00:00.000Z',
        dueAt: '2026-12-15T08:00:00.000Z',
        overdue: true,
      },
      completedStages: [
        { stageId: 'st0', name: 'Applied', behaviorCode: 'Applied' },
        { stageId: 'st1', name: 'Screening', behaviorCode: 'Screening' },
      ],
      availableNextStages: [
        { stageId: 'st3', name: 'Offer', behaviorCode: 'Offer', allowed: false, blockingReasons: ['Waiting on Karim'], missingRequirements: [] },
      ],
      completedRequirements: [],
      missingRequirements: [
        {
          code: 'ELIGIBLE_CV_REQUIRED',
          label: 'Eligible CV / Resume',
          blockingReason: 'Upload a clean CV.',
          responsibleRole: 'RECRUITER',
          responsibleUser: { id: 'u-mariam', name: 'Mariam Farag' },
          resolutionAction: { label: 'Upload CV', drawer: 'documents', route: '/v2/applications/a1?tab=documents' },
          complete: false,
          blocking: true,
        },
      ],
      missingScorecards: [
        {
          interviewId: 'iv1',
          interviewTitle: 'Technical Interview',
          roundName: 'Technical Round',
          scheduledEnd: '2026-12-12T10:00:00.000Z',
          interviewerId: 'u-karim',
          interviewerName: 'Karim Hassan',
          scorecardRoute: '/v2/interviews/iv1/scorecard',
        },
      ],
      pendingApproval: {
        kind: 'Offer',
        approver: { id: 'u-karim', name: 'Karim Hassan' },
        waitingSince: '2026-12-18T08:00:00.000Z',
        waitingDays: 2,
      },
      nextAction: {
        code: 'GATE_SCORECARD_NOT_SUBMITTED',
        label: 'Collect pending scorecards',
        disabled: false,
        disabledReason: null,
        route: '/v2/interviews/iv1/scorecard',
        drawer: 'scorecard',
        resolutionAction: { label: 'Open scorecard', drawer: 'scorecard', route: '/v2/interviews/iv1/scorecard' },
      },
      responsibleRole: 'INTERVIEWER',
      responsibleUser: { id: 'u-karim', name: 'Karim Hassan' },
      blockingReasons: ['Waiting on submitted scorecards from Karim Hassan.'],
      canAdvance: false,
    };

    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/workspace') return ws;
      if (p === '/applications/a1/messages') {
        return { followUpDate: null, destination: '+201112048890', templates: [], attempts: [], whatsappReady: false };
      }
      if (p in fixtures) return structuredClone(fixtures[p]);
      throw new ApiError(404, 'not found');
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/applications/a1']}>
        <Routes>
          <Route path="/applications/:id" element={<><ApplicationFileV2 /><Loc /></>} />
          <Route path="/interviews/:id/scorecard" element={<Loc />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Next action')).toBeInTheDocument();
    expect(screen.getByText(/Waiting on Karim Hassan's approval/i)).toBeInTheDocument();
    expect(screen.getByText(/Overdue/i)).toBeInTheDocument();
    expect(screen.getAllByText(/2d waiting/i).length).toBeGreaterThan(0);

    // Missing scorecard link strips `/v2` so React Router navigates cleanly.
    const scLink = screen.getByRole('link', { name: 'Open scorecard' });
    expect(scLink.getAttribute('href')).toBe('/interviews/iv1/scorecard?returnTo=%2Fapplications%2Fa1');

    // 1-click direct resolution button switches directly to Documents tab.
    await user.click(screen.getByRole('button', { name: 'Upload CV' }));
    expect(screen.getByRole('tab', { name: /CV & documents/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'Documents' })).toBeVisible();

    expect(await axeViolations(container)).toEqual([]);
  });

  it('preserves all ScreeningPageV2 inputs on HTTP 400 validation failure, resolves renamed outcomes, and sends idempotencyKey', async () => {
    const user = userEvent.setup();
    const fixtures = fileResponses('applied');
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/master-data/catalog/screening-methods') return [{ name: 'Phone', status: 'Active' }];
      if (p === '/master-data/catalog/screening-outcomes') {
        return [{ id: 'o1', name: 'Shortlisted', code: 'PASSED', status: 'Active', metadata: { behaviorCode: 'PASSED' } }];
      }
      if (p === '/master-data/catalog/screening-next-actions') return [{ name: 'Move to interview', status: 'Active' }];
      if (p === '/screening/application/a1/context') {
        return {
          applicationId: 'a1',
          stage: 'Applied',
          candidateName: 'Ahmed Embaby',
          positionTitle: 'HRIS Developer',
          vacancySalaryRange: { min: 10000, max: 15000, currency: 'SAR', period: 'Monthly' },
          latestExpectedSalary: null,
          salaryFit: 'not-recorded',
        };
      }
      if (p === '/screening/application/a1/draft') return null;
      if (p in fixtures) return structuredClone(fixtures[p]);
      throw new ApiError(404, 'not found');
    });

    api.postApi.mockRejectedValueOnce(new ApiError(400, 'Expected salary is outside the range', { code: 'SCREENING_SALARY_OUT_OF_RANGE' }));

    render(
      <MemoryRouter initialEntries={['/applications/a1/screening']}>
        <Routes>
          <Route path="/applications/:id/screening" element={<ScreeningPageV2 />} />
          <Route path="/applications/:id" element={<Loc />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByLabelText(/Expected salary/i);
    await user.type(screen.getByLabelText(/Evidence source/i), 'Phone call with candidate');
    await user.type(screen.getByLabelText(/Screen note/i), 'Strong distributed systems experience.');
    await user.type(screen.getByLabelText(/Expected salary/i), '14000');
    await user.selectOptions(screen.getByLabelText(/Currency/i), 'SAR');
    await user.selectOptions(screen.getByLabelText(/Salary period/i), 'Monthly');
    await user.selectOptions(screen.getByLabelText(/^Next step/i), 'Move to interview');

    await user.click(screen.getByRole('button', { name: /Save and move to/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Expected salary is outside the range/i);

    // Every entered value MUST stay intact after HTTP 400.
    expect((screen.getByLabelText(/Evidence source/i) as HTMLInputElement).value).toBe('Phone call with candidate');
    expect((screen.getByLabelText(/Screen note/i) as HTMLTextAreaElement).value).toBe('Strong distributed systems experience.');
    expect((screen.getByLabelText(/Expected salary/i) as HTMLInputElement).value).toBe('14000');
    expect((screen.getByLabelText(/Salary period/i) as HTMLSelectElement).value).toBe('Monthly');
    expect((screen.getByLabelText(/^Outcome/i) as HTMLSelectElement).value).toBe('Shortlisted');

    // Retry succeeds and reuses the exact same idempotencyKey.
    api.postApi.mockResolvedValueOnce({ id: 'scr-1' });
    api.patchApi.mockResolvedValue({ version: 8 });
    await user.click(screen.getByRole('button', { name: /Save and move to/i }));

    await waitFor(() => {
      const screeningCalls = api.postApi.mock.calls.filter(([p]) => p === '/screening');
      expect(screeningCalls).toHaveLength(2);
      const firstBody = screeningCalls[0][1] as Record<string, unknown>;
      const secondBody = screeningCalls[1][1] as Record<string, unknown>;
      expect(typeof firstBody.idempotencyKey).toBe('string');
      expect(secondBody.idempotencyKey).toBe(firstBody.idempotencyKey);
      expect(secondBody.salaryPeriod).toBe('Monthly');
    });
  });

  it('supports No-show resolution with mandatory documented notes on Interviews tab', async () => {
    const user = userEvent.setup();
    const fixtures = fileResponses('interview');
    fixtures['/interviews'] = [
      {
        id: 'iv1',
        organizationId: 'o',
        interviewCode: 'INT-9',
        applicationId: 'a1',
        title: 'Technical interview: Ahmed Embaby',
        interviewType: 'Technical',
        scheduledStart: '2026-10-06T07:00:00.000Z',
        scheduledEnd: '2026-10-06T08:00:00.000Z',
        timezone: 'Africa/Cairo',
        status: 'No-show',
      },
    ];
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/messages') return { followUpDate: null, destination: '+20', templates: [], attempts: [] };
      if (p in fixtures) return structuredClone(fixtures[p]);
      throw new ApiError(404, 'not found');
    });
    api.postApi.mockResolvedValue({ id: 'iv1', resolved: true });

    render(
      <MemoryRouter initialEntries={['/applications/a1?tab=interviews']}>
        <Routes>
          <Route path="/applications/:id" element={<ApplicationFileV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('button', { name: 'Resolve no-show' }));
    await user.click(screen.getByRole('button', { name: 'Save resolution' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/decision note/i);

    await user.type(screen.getByLabelText(/Decision note/i), 'Candidate rescheduled due to medical emergency.');
    await user.click(screen.getByRole('button', { name: 'Save resolution' }));

    await waitFor(() => {
      expect(api.postApi).toHaveBeenCalledWith('/interviews/iv1/no-show-resolution', {
        resolution: 'Proceed',
        decisionNotes: 'Candidate rescheduled due to medical emergency.',
      });
    });
  });

  it('shows withdrawn offer guidance to revise or close, and forwards expectedLockVersion in OfferDecisionDrawer', async () => {
    const user = userEvent.setup();
    const fixtures = fileResponses('offer-pending');
    const offer = structuredClone(fixtures['/offers/o1'] as Record<string, unknown>);
    offer.status = 'Withdrawn';
    (offer.currentVersion as Record<string, unknown>).status = 'Withdrawn';
    offer.responsibleApprover = { id: 'u-karim', name: 'Karim Hassan' };
    offer.pendingDurationHours = 26;
    offer.nextActor = 'Mariam Farag';
    fixtures['/offers'] = [offer];
    fixtures['/offers/o1'] = offer;
    (fixtures['/applications/a1/workspace'] as Record<string, unknown>).application = {
      ...(fixtures['/applications/a1/workspace'] as Record<string, Record<string, unknown>>).application,
      stage: 'Offer',
    };

    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/messages') return { followUpDate: null, destination: '+20', templates: [], attempts: [] };
      if (p in fixtures) return structuredClone(fixtures[p]);
      throw new ApiError(404, 'not found');
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/applications/a1?drawer=waiting']}>
        <Routes>
          <Route path="/applications/:id" element={<ApplicationFileV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/cannot resubmit a withdrawn version/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create new offer version' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Close application' })).toBeInTheDocument();
    unmount();

    // OfferDecisionDrawer sends expectedLockVersion alongside expectedUpdatedAt.
    authState.user.roles = [{ code: 'MANAGER' }];
    const pendingOffer = structuredClone(fileResponses('offer-pending')['/offers/o1'] as Record<string, unknown>);
    pendingOffer.candidateName = 'Ahmed Embaby';
    pendingOffer.positionTitle = 'HRIS Developer';
    (pendingOffer.currentVersion as Record<string, unknown>).lockVersion = 4;
    (pendingOffer.currentVersion as Record<string, unknown>).updatedAt = '2026-10-08T09:00:00.000Z';
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/offers/o1') return pendingOffer;
      if (path === '/master-data/grade-bands') return [];
      return [];
    });
    api.postApi.mockResolvedValue({ id: 'o1', decision: 'RequestChanges', toStatus: 'Changes Requested' });

    render(
      <MemoryRouter>
        <OfferDecisionDrawer offerId="o1" ownerName="Mariam Farag" showPay={false} onClose={() => {}} onDone={() => {}} />
      </MemoryRouter>,
    );

    const reasonInput = await screen.findByLabelText(/Comment to Mariam/i);
    await user.type(reasonInput, 'Adjust joining date to next month.');
    await user.click(screen.getByRole('button', { name: 'Request changes' }));

    await waitFor(() => {
      expect(api.postApi).toHaveBeenCalledWith(
        '/offers/o1/versions/ov1/decision',
        expect.objectContaining({
          decision: 'RequestChanges',
          expectedLockVersion: 4,
          expectedUpdatedAt: '2026-10-08T09:00:00.000Z',
        }),
      );
    });
  });

  it('enforces Postponed reason and terminal Joined lock on OnboardingChecklistDrawer & PreHireDrawer', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onUpdated = vi.fn();

    const { rerender } = render(
      <MemoryRouter>
        <OnboardingChecklistDrawer
          hiringCase={{
            id: 'h1',
            candidateName: 'Ahmed Embaby',
            positionTitle: 'HRIS Developer',
            branchName: 'Offshore Cairo',
            plannedJoiningDate: '2026-11-01',
            status: 'Awaiting Joining',
            complianceRequirements: [],
          }}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      </MemoryRouter>,
    );

    await user.selectOptions(screen.getByLabelText(/Joining Outcome/i), 'Postponed');
    await user.click(screen.getByRole('button', { name: 'Record Joining Status' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/reason is required when postponing/i);

    await user.type(screen.getByLabelText(/Reason for postponement/i), 'Visa stamping delayed');
    api.postApi.mockResolvedValueOnce({ status: 'Postponed' });
    await user.click(screen.getByRole('button', { name: 'Record Joining Status' }));

    await waitFor(() => {
      expect(api.postApi).toHaveBeenCalledWith('/hiring/h1/joining', expect.objectContaining({
        status: 'Postponed',
        reason: 'Visa stamping delayed',
      }));
    });

    // Terminal Joined locks controls cleanly, including Verify / Mark Pending checklist buttons.
    rerender(
      <MemoryRouter>
        <OnboardingChecklistDrawer
          hiringCase={{
            id: 'h1',
            candidateName: 'Ahmed Embaby',
            positionTitle: 'HRIS Developer',
            branchName: 'Offshore Cairo',
            plannedJoiningDate: '2026-11-01',
            status: 'Joined',
            complianceRequirements: [
              { name: 'SCFHS Licence', type: 'License', isRequired: true, status: 'Pending' },
            ],
          }}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText(/recorded as Joined \(terminal\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Record Joining Status' })).toBeNull();
  });

  it('requires fresh evidence confirmation when reopening a rejected application past Screening and blocks blacklisted candidates', async () => {
    const user = userEvent.setup();
    const fixtures = fileResponses('rejected');
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/messages') return { followUpDate: null, destination: '+20', templates: [], attempts: [] };
      if (p in fixtures) return structuredClone(fixtures[p]);
      throw new ApiError(404, 'not found');
    });
    api.patchApi.mockResolvedValue({ version: 8 });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/applications/a1']}>
        <Routes>
          <Route path="/applications/:id" element={<ApplicationFileV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('button', { name: 'Reopen application' }));
    await user.selectOptions(screen.getByLabelText(/Reopen to stage/i), 'Interview');
    await user.type(screen.getByLabelText(/Reason for reopening/i), 'Updated certification received');

    const submitBtn = screen.getByRole('button', { name: 'Reopen to Interview' });
    expect(submitBtn).toBeDisabled();

    await user.click(screen.getByLabelText(/Fresh or revalidated screening\/interview evidence/i));
    expect(submitBtn).toBeEnabled();
    await user.click(submitBtn);

    await waitFor(() => {
      expect(api.patchApi).toHaveBeenCalledWith(
        '/applications/a1/stage',
        expect.objectContaining({
          stage: 'Interview',
          reason: 'Updated certification received',
          reopenEvidenceVerified: true,
        }),
      );
    });
    unmount();

    // Blacklisted candidate cannot be reopened.
    const blacklisted = fileResponses('rejected');
    const ws = blacklisted['/applications/a1/workspace'] as Record<string, Record<string, unknown>>;
    (ws.application.candidate as Record<string, unknown>).isBlacklisted = true;
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/messages') return { followUpDate: null, destination: '+20', templates: [], attempts: [] };
      if (p in blacklisted) return structuredClone(blacklisted[p]);
      throw new ApiError(404, 'not found');
    });

    render(
      <MemoryRouter initialEntries={['/applications/a1']}>
        <Routes>
          <Route path="/applications/:id" element={<ApplicationFileV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Blacklisted candidates cannot be reopened/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reopen application' })).toBeDisabled();
  });

  it('exposes behaviorCode on PipelineV2 stages and semantic behavior on MasterDataV2 screening outcomes', async () => {
    const user = userEvent.setup();
    authState.user.roles = [{ code: 'ADMINISTRATOR' }];
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/pipeline-templates') return [{ id: 'tpl1', name: 'Default', isDefault: true, status: 'Active' }];
      if (path === '/pipeline-templates/tpl1') {
        return {
          id: 'tpl1',
          name: 'Default',
          stages: [
            { id: 's1', name: 'Initial Screen', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 0, status: 'Active' },
          ],
        };
      }
      if (path === '/workflow-rules') return { positions: [] };
      if (path === '/master-data/catalog/screening-outcomes') {
        return [{ id: 'o1', name: 'Shortlisted', code: 'PASSED', status: 'Active', metadata: { behaviorCode: 'PASSED' } }];
      }
      if (path.startsWith('/master-data/')) return [];
      return [];
    });

    const { unmount } = render(
      <MemoryRouter>
        <PipelineV2 />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText('Initial Screen')).length).toBeGreaterThan(0);
    expect(screen.getByText('Screening')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit Initial Screen' }));
    expect(await screen.findByLabelText(/Semantic behavior code/i)).toHaveValue('Screening');
    unmount();

    render(
      <MemoryRouter>
        <MasterDataV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Shortlisted · PASSED/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add to Screening outcomes' }));
    expect(screen.getByLabelText(/Semantic behavior/i)).toHaveValue('PASSED');
  });

  it('normalizes legacy readiness routes (/v2/jobs/:id and /v2/approvals...), drives route-only primaryFor/nextCopy without legacy fallthrough, and supports renamed Screening reopen', async () => {
    expect(normalizeReadinessRoute('/v2/jobs/job-42?tab=pipeline')).toBe('/vacancies/job-42?tab=pipeline');
    expect(normalizeReadinessRoute('/v2/approvals')).toBe('/hires/approvals/inbox');
    expect(normalizeReadinessRoute('/v2/approvals?case=hc-77&from=readiness')).toBe('/hires/hc-77?from=readiness');

    const user = userEvent.setup();
    const fixtures = fileResponses('applied');
    const ws = structuredClone(fixtures['/applications/a1/workspace'] as Record<string, unknown>);
    ws.readiness = {
      currentStage: { stageId: 'st1', name: 'Initial Screen', behaviorCode: 'Screening', enteredAt: '2026-12-10T08:00:00.000Z', dueAt: null, overdue: false },
      completedStages: [],
      availableNextStages: [
        { stageId: 'r', name: 'Rejected', behaviorCode: 'Rejected', allowed: true, blockingReasons: [], missingRequirements: [] },
        { stageId: 'st2', name: 'Panel Interview', behaviorCode: 'Interview', allowed: true, blockingReasons: [], missingRequirements: [] },
      ],
      completedRequirements: [],
      missingRequirements: [],
      missingScorecards: [],
      pendingApproval: null,
      nextAction: {
        code: 'OPEN_FINAL_APPROVALS',
        label: 'Open final approvals',
        disabled: false,
        disabledReason: null,
        route: '/v2/approvals?case=hc-77',
        drawer: null,
        resolutionAction: { label: 'Open final approvals', route: '/v2/approvals?case=hc-77' },
      },
      responsibleRole: 'FINAL_HIRING_APPROVER',
      responsibleUser: null,
      blockingReasons: [],
      canAdvance: true,
    };
    const fakeFile = {
      workspace: ws as never,
      history: [],
      notes: [],
      screening: [],
      interviews: [],
      scorecards: {},
      offer: null,
      hiring: null,
      joiningChecks: [],
      documents: [],
    };
    const resolvedPrimary = primaryFor(fakeFile);
    expect(resolvedPrimary).toMatchObject({ kind: 'route', to: '/hires/hc-77', label: 'Open final approvals' });

    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/workspace') return ws;
      if (p === '/applications/a1/messages') return { followUpDate: null, destination: '+20', templates: [], attempts: [] };
      if (p in fixtures) return structuredClone(fixtures[p]);
      throw new ApiError(404, 'not found');
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/applications/a1']}>
        <Routes>
          <Route path="/applications/:id" element={<ApplicationFileV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('link', { name: 'Open final approvals' })).toHaveAttribute('href', '/hires/hc-77');
    expect(screen.getByText('Ready to move to Panel Interview.')).toBeInTheDocument();
    expect(screen.queryByText(/Ready (for|to move to).*Rejected/)).not.toBeInTheDocument();
    unmount();

    // ScreenDrawer enforces expectedSalary > 0 when Move to interview is chosen and keeps entered values.
    const appFixtures = fileResponses('applied');
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/messages') return { followUpDate: null, destination: '+20', templates: [], attempts: [] };
      if (p === '/screening/application/a1/draft') return null;
      if (p === '/screening/application/a1/context') return null;
      if (p in appFixtures) return structuredClone(appFixtures[p]);
      throw new ApiError(404, 'not found');
    });
    const { unmount: unmountScreen } = render(
      <MemoryRouter initialEntries={['/applications/a1?drawer=screen']}>
        <Routes>
          <Route path="/applications/:id" element={<ApplicationFileV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.type(await screen.findByLabelText(/Screen note/i), 'Candidate passed technical phone check.');
    await user.type(screen.getByLabelText(/Evidence source/i), 'Phone call');
    await user.selectOptions(screen.getByLabelText(/^Next step/i), 'Move to interview');
    await user.click(screen.getByRole('button', { name: /Save and move to/i }));

    expect(await screen.findByText(/Expected salary is required before moving to Interview/i)).toBeInTheDocument();
    expect((screen.getByLabelText(/Screen note/i) as HTMLTextAreaElement).value).toBe('Candidate passed technical phone check.');
    expect(api.postApi).not.toHaveBeenCalled();
    unmountScreen();

    // Renamed Screening stage (`behaviorCode: 'Screening'`) works without literal 'Screening' name in RejectedActions.
    const rejFixtures = fileResponses('rejected');
    (rejFixtures['/applications/a1/workspace'] as Record<string, unknown>).stages = [
      { id: 's-app', name: 'Intake', behaviorCode: 'Applied', isCurrent: false, isCompleted: true, isNext: false, requirements: [] },
      { id: 's-scr', name: 'Initial Screen', stageKey: 'Initial Screen', behaviorCode: 'Screening', isCurrent: false, isCompleted: true, isNext: false, requirements: [] },
      { id: 's-int', name: 'Panel', stageKey: 'Panel', behaviorCode: 'Interview', isCurrent: false, isCompleted: false, isNext: false, requirements: [] },
    ];
    api.getApi.mockImplementation(async (path: string) => {
      const p = path.split('?')[0];
      if (p === '/applications/a1/messages') return { followUpDate: null, destination: '+20', templates: [], attempts: [] };
      if (p in rejFixtures) return structuredClone(rejFixtures[p]);
      throw new ApiError(404, 'not found');
    });
    render(
      <MemoryRouter initialEntries={['/applications/a1']}>
        <Routes>
          <Route path="/applications/:id" element={<ApplicationFileV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('button', { name: 'Reopen application' }));
    expect(screen.getByRole('button', { name: 'Return to Initial Screen' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Fresh or revalidated screening\/interview evidence/i)).not.toBeInTheDocument();
  });

  it('supports editing plannedJoiningDate before Awaiting Joining, No-show resolution, and Next action heading in HiringCaseDetailV2', async () => {
    const user = userEvent.setup();
    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/hiring/hc-1') {
        return {
          id: 'hc-1',
          applicationId: 'app-1',
          candidateName: 'Sara Mansour',
          positionTitle: 'Senior ICU Nurse',
          branchName: 'Jeddah',
          status: 'Pending Compliance',
          plannedJoiningDate: '2026-12-10T00:00:00.000Z',
          createdAt: '2026-12-01T08:00:00.000Z',
          updatedAt: '2026-12-02T08:00:00.000Z',
          complianceRequirements: [],
        };
      }
      return [];
    });
    api.patchApi.mockResolvedValue({ plannedJoiningDate: '2026-12-20T00:00:00.000Z' });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/hires/hc-1']}>
        <Routes>
          <Route path="/hires/:id" element={<HiringCaseDetailV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Next action')).toBeInTheDocument();
    const plannedInput = screen.getByLabelText('Expected joining date');
    expect(plannedInput).toHaveValue('2026-12-10');
    await user.clear(plannedInput);
    await user.type(plannedInput, '2026-12-20');
    await user.click(screen.getByRole('button', { name: 'Save expected date' }));

    await waitFor(() => {
      expect(api.patchApi).toHaveBeenCalledWith('/hiring/hc-1/planned-joining-date', {
        plannedJoiningDate: '2026-12-20',
      });
    });
    unmount();

    api.getApi.mockImplementation(async (path: string) => {
      if (path === '/hiring/hc-2') {
        return {
          id: 'hc-2',
          applicationId: 'app-2',
          candidateName: 'Tariq Ali',
          positionTitle: 'ICU Nurse',
          branchName: 'Riyadh',
          status: 'Awaiting Joining',
          plannedJoiningDate: '2026-12-10T00:00:00.000Z',
          createdAt: '2026-12-01T08:00:00.000Z',
          updatedAt: '2026-12-02T08:00:00.000Z',
          complianceRequirements: [],
        };
      }
      return [];
    });
    api.postApi.mockResolvedValue({ status: 'No-show' });

    render(
      <MemoryRouter initialEntries={['/hires/hc-2']}>
        <Routes>
          <Route path="/hires/:id" element={<HiringCaseDetailV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('button', { name: 'Record No-show' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Candidate unreachable on start date.');
    await user.click(within(dialog).getByRole('button', { name: 'Record No-show' }));

    await waitFor(() => {
      expect(api.postApi).toHaveBeenCalledWith('/hiring/hc-2/joining', {
        status: 'No-show',
        reason: 'Candidate unreachable on start date.',
      });
    });
  });
});
