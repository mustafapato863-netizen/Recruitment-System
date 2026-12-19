import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { PermissionGate } from '../../../auth/PermissionGate';
import { axeViolations } from '../../../components/v2/__tests__/axe';
import { readViewCache, setViewCacheEnabled } from '../../api/viewCache';
import { TEMPLATE_VIEW_PERMISSIONS } from '../../destinations';

const api = vi.hoisted(() => ({ getApi: vi.fn(), patchApi: vi.fn(), postApi: vi.fn(), deleteApi: vi.fn() }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
const shell = vi.hoisted(() => ({ value: { seat: 'admin' } as null | { seat: string } }));
vi.mock('../../../components/v2/shell/AppShellV2', () => ({ useV2Shell: () => shell.value }));
const auth = vi.hoisted(() => ({ perms: ['MASTER_DATA_VIEW'] as string[], role: '' }));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-admin', displayName: 'Omar Khalil', permissions: auth.perms, roles: auth.role ? [{ code: auth.role }] : [] } }) }));
import { MasterDataRoute, PipelineRoute, TemplatesRoute } from '../AdminRoutes';

const st = (id: string, name: string, stageType: string, sortOrder: number) => ({ id, name, stageType, sortOrder, status: 'Active' });
const stages = [st('s1', 'Applied', 'applied', 1), st('s3', 'Interview', 'interview', 3), st('s2', 'Screening', 'screening', 2), st('s4', 'Offer', 'offer', 4), st('s5', 'Pre-hire', 'pre_hire', 5), st('s6', 'Joined', 'hired', 6), st('s7', 'Rejected', 'rejected', 7), st('s8', 'Withdrawn', 'withdrawn', 8), { ...st('s9', 'Old', 'custom', 9), status: 'Archived' }];
const tpl = { id: 't1', name: 'Default pipeline', isDefault: true, status: 'Active', stageCount: 8 };
const email = [
  { id: 'e1', name: 'Interview invite', category: 'stage_auto', subject: 'Interview for {{positionTitle}}', bodyTemplate: 'Dear {{candidateName}}, see you.', isDefault: true, status: 'Active' },
  { id: 'e2', name: 'Rejection — polite', category: 'notification', subject: 'Your application', bodyTemplate: 'Dear {{candidateName}}', isDefault: false, status: 'Active' },
  { id: 'e3', name: 'Archived one', category: 'misc', subject: 'x', bodyTemplate: 'x', isDefault: false, status: 'Archived' },
];
const wa = [
  { id: 'w1', name: 'Interview reminder', category: 'interview_invite', interviewType: 'any', bodyTemplate: 'Hi {{candidateName}}', isDefault: true, status: 'Active' },
  { id: 'w2', name: 'Document chase', category: 'misc', bodyTemplate: 'Please send documents', isDefault: false, status: 'Active' },
];
const v = (id: string, name: string, status = 'Active') => ({ id, name, status, version: 1 });
let paths: Record<string, unknown> = {};
const serve = (extra: Record<string, unknown> = {}) => {
  paths = {
    '/pipeline-templates': [tpl], '/pipeline-templates/t1': { ...tpl, stages }, '/email-templates': email, '/whatsapp-templates': wa,
    '/master-data/catalog/skills': [v('k1', 'SQL'), v('k2', 'Laravel'), v('k3', 'COBOL', 'Archived')],
    '/master-data/catalog/departments': [v('d1', 'IT — HR Systems')],
    '/master-data/catalog/job-titles': [{ id: 'p1', code: 'POS-0001', name: 'ICU Nurse', status: 'Active', version: 1 }],
    '/master-data/catalog/rejection-reasons': [v('r1', 'Skills gap (write the evidence)'), v('r2', 'Terms not aligned')],
    '/master-data/catalog/hold-reasons': [v('h1', 'Hiring manager on leave')], '/master-data/catalog/close-reasons': [v('c1', 'Filled')],
    '/master-data/catalog/reassign-reasons': new ApiError(404, 'Unknown category'),
    '/master-data/catalog/grades': [v('g8', 'Grade 8')], '/master-data/catalog/branches': [v('b1', 'Offshore Cairo'), v('b2', 'SGH Riyadh')],
    '/master-data/grade-bands': [{ id: 'gb1', grade: { id: 'g8', name: 'Grade 8' }, site: { id: 'b1', name: 'Offshore Cairo' }, currency: 'EGP', status: 'Active', minMonthlyBase: null, maxMonthlyBase: null }],
    ...extra,
  };
  api.getApi.mockImplementation(async (p: string) => { const x = paths[p]; if (x instanceof Error) throw x; if (x === undefined) throw new ApiError(404, `no ${p}`); return x; });
};
const renderAt = (path: string) => {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(<MemoryRouter initialEntries={[path]}><Suspense fallback="…"><Routes>
    <Route path="/pipeline-settings" element={<PipelineRoute />} />
    <Route path="/email-templates" element={<Navigate to="/whatsapp-templates" replace />} />
    <Route path="/whatsapp-templates" element={<PermissionGate requiredAnyPermission={TEMPLATE_VIEW_PERMISSIONS}><TemplatesRoute /></PermissionGate>} />
    <Route path="/master-data" element={<MasterDataRoute />} />
  </Routes></Suspense></MemoryRouter>);
};
beforeEach(() => { vi.clearAllMocks(); auth.role = ''; auth.perms = ['MASTER_DATA_VIEW']; shell.value = { seat: 'admin' }; serve(); });

it('lets a recruiter browse and preview WhatsApp templates with application access', async () => {
  auth.role = 'RECRUITER';
  auth.perms = ['APPLICATION_VIEW'];
  shell.value = { seat: 'employee' };
  const u = userEvent.setup();
  renderAt('/whatsapp-templates');
  await u.click(await screen.findByRole('button', { name: /Interview reminder/ }));
  const selected = screen.getByRole('region', { name: 'Selected template' });
  expect(within(selected).getByText('Hi {{candidateName}}')).toBeInTheDocument();
  expect(within(selected).getByText('Hi Ahmed Embaby')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /New|Save template|Archive/ })).not.toBeInTheDocument();
  expect(api.getApi).toHaveBeenCalledWith('/whatsapp-templates');
  expect(api.patchApi).not.toHaveBeenCalled();
});

describe('A05 Pipeline template (single)', () => {
  it('shows the one template: stages in order with drawers, gates; exits apart; no new/duplicate/delete; axe', async () => {
    const { container } = renderAt('/pipeline-settings');
    const sec = await screen.findByRole('region', { name: 'Stages' });
    const names = within(sec).getAllByRole('listitem').map((li) => li.querySelector('.rf2-jtable__name')!.textContent);
    expect(names).toEqual(['Applied', 'Screening', 'Interview', 'Offer', 'Pre-hire', 'Joined']);
    expect(sec).toHaveTextContent('Gate: scorecard submitted before Offer');
    expect(sec).toHaveTextContent('Gate: this job\'s required checks, then final approval');
    expect(within(screen.getByRole('region', { name: 'Exits' })).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /new template|duplicate|delete/i })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('names the step that actually follows each renamed interview round', async () => {
    // The SGH template: stages renamed in place, so every stage type sits one step behind its stage.
    const shifted = [
      st('p1', 'Screening', 'Applied', 1),
      st('p2', 'HR Interview', 'Screening', 2),
      st('p3', 'Technical Interview', 'Interview', 3),
      st('p4', 'Final Interview', 'Offer', 4),
      st('p5', 'Assessment', 'Pre-Hire', 5),
      st('p6', 'Offer', 'Joined', 6),
      st('p7', 'Pre-hire', 'Pre-Hire', 7),
      st('p8', 'Hired', 'Joined', 8),
    ];
    serve({ '/pipeline-templates/t1': { ...tpl, stageCount: 8, stages: shifted } });
    renderAt('/pipeline-settings');
    const sec = await screen.findByRole('region', { name: 'Stages' });
    const rows = within(sec).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(rows).toHaveLength(8);
    expect(rows[0]).toContain('Move to HR Interview · Reject');
    expect(rows[0]).toContain('Gate: screen note saved before HR Interview');
    expect(rows[1]).toContain('Schedule interview: user-picker interviewer, room link');
    expect(rows[1]).toContain('Scorecard by the interviewer · Move to Technical Interview');
    expect(rows[2]).toContain('Scorecard by the interviewer · Move to Final Interview');
    expect(rows[3]).toContain('Scorecard by the interviewer · Move to Assessment');
    expect(rows[4]).toContain('Gate: scorecard submitted before Offer');
    expect(rows[5]).toContain('Offer draft (no pay)');
    expect(rows.join(' ')).not.toContain('{next}');
  });
  it('rename a stage via PATCH stages/:id', async () => {
    const u = userEvent.setup();
    api.patchApi.mockResolvedValue({});
    renderAt('/pipeline-settings');
    await u.click(await screen.findByRole('button', { name: 'Edit Screening' }));
    const d = screen.getByRole('dialog', { name: 'Edit Screening' });
    const f = within(d).getByLabelText(/Stage name/);
    await u.clear(f); await u.type(f, 'Phone screen');
    await u.click(within(d).getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(api.patchApi).toHaveBeenCalledWith('/pipeline-templates/t1/stages/s2', { name: 'Phone screen' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Stage renamed to “Phone screen”.');
  });
  it('no template → Create; 409 SINGLE_PIPELINE_TEMPLATE says one exists and reloads', async () => {
    const u = userEvent.setup();
    serve({ '/pipeline-templates': [] });
    api.postApi.mockRejectedValue(new ApiError(409, 'There is one pipeline template.', { code: 'SINGLE_PIPELINE_TEMPLATE' }, { code: 'SINGLE_PIPELINE_TEMPLATE' }));
    renderAt('/pipeline-settings');
    await u.click(await screen.findByRole('button', { name: 'Create the template' }));
    expect(api.postApi).toHaveBeenCalledWith('/pipeline-templates', { name: 'Default pipeline', isDefault: true });
    expect(await screen.findByRole('status')).toHaveTextContent('There is already one pipeline template — showing it.');
  });
  it('supports adding Pre-hire and Hired stages via drawer and quick-add when missing', async () => {
    const u = userEvent.setup();
    const sixStages = [
      st('s1', 'Screening', 'screening', 1),
      st('s2', 'HR Interview', 'interview', 2),
      st('s3', 'Technical Interview', 'interview', 3),
      st('s4', 'Final Interview', 'interview', 4),
      st('s5', 'Assessment', 'pre-hire', 5),
      st('s6', 'Offer', 'offer', 6),
    ];
    serve({ '/pipeline-templates/t1': { ...tpl, stageCount: 6, stages: sixStages } });
    api.postApi.mockResolvedValue({ id: 's7', name: 'Pre-hire', stageType: 'Pre-Hire', sortOrder: 7, status: 'Active' });
    const { container } = renderAt('/pipeline-settings');
    const sec = await screen.findByRole('region', { name: 'Stages' });
    expect(within(sec).getByText(/Missing standard final stages/)).toBeInTheDocument();
    await u.click(within(sec).getByRole('button', { name: 'Add Pre-hire & Hired' }));
    await waitFor(() => {
      expect(api.postApi).toHaveBeenNthCalledWith(1, '/pipeline-templates/t1/stages', {
        name: 'Pre-hire',
        stageType: 'Pre-Hire',
        isHiredStage: false,
      });
      expect(api.postApi).toHaveBeenNthCalledWith(2, '/pipeline-templates/t1/stages', {
        name: 'Hired',
        stageType: 'Joined',
        isHiredStage: true,
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Stages “Pre-hire” and “Hired” added.');

    // Also test adding via the Add stage drawer
    api.postApi.mockClear();
    await u.click(within(sec).getByRole('button', { name: 'Add stage' }));
    const drawer = screen.getByRole('dialog', { name: 'Add stage' });
    await u.click(within(drawer).getByRole('button', { name: '+ Hired' }));
    await u.click(within(drawer).getByRole('button', { name: 'Add stage' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/pipeline-templates/t1/stages', {
        name: 'Hired',
        stageType: 'Joined',
        isHiredStage: true,
      }),
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('A07 Template management', () => {
  beforeEach(() => { auth.role = 'ADMINISTRATOR'; });
  it('opens WhatsApp templates from the old email address, with no mail editor or SMTP note', async () => {
    const u = userEvent.setup();
    api.patchApi.mockResolvedValue({ id: 'w2' });
    const { container } = renderAt('/email-templates');
    const nav = await screen.findByRole('navigation', { name: 'WhatsApp templates' });
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual(['New', 'Document chaseOther', 'Interview reminderSchedule interview drawer']);
    expect(screen.getByLabelText('Preview')).toHaveTextContent('Please send documents');
    expect(screen.queryByRole('button', { name: 'Email' })).toBeNull();
    expect(screen.queryByLabelText(/^Subject/)).toBeNull();
    expect(screen.queryByText(/SMTP/)).toBeNull();
    expect(screen.queryByText(/Mail Templates/)).toBeNull();
    expect(screen.queryByText(/Coming soon/i)).toBeNull();
    const body = screen.getByLabelText(/^Body/) as HTMLTextAreaElement;
    body.setSelectionRange(body.value.length, body.value.length);
    await u.click(screen.getByRole('button', { name: '{{organizationName}}' }));
    await u.type(screen.getByLabelText(/^Body/), ' {{{{meet_link}}');
    expect(screen.getByText(/Not filled by the server, sent as typed: \{\{meet_link\}\}/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(api.patchApi).toHaveBeenCalledWith('/whatsapp-templates/w2', { name: 'Document chase', category: 'misc', bodyTemplate: 'Please send documents{{organizationName}} {{meet_link}}' }));
    expect(api.getApi.mock.calls.some((call) => String(call[0]).includes('/email-templates'))).toBe(false);
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('New validates, then POSTs; WhatsApp has no subject', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({ id: 'w2' });
    renderAt('/whatsapp-templates');
    const nav = await screen.findByRole('navigation', { name: 'WhatsApp templates' });
    await u.click(within(nav).getByRole('button', { name: 'New' }));
    expect(screen.queryByLabelText(/^Subject/)).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Create template' }));
    expect(screen.getByText('Enter a name.')).toBeInTheDocument();
    await u.type(screen.getByLabelText(/^Name/), 'Document request');
    await u.type(screen.getByLabelText(/^Body/), 'Hi, please send your ID');
    await u.click(screen.getByRole('button', { name: 'Create template' }));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/whatsapp-templates', { name: 'Document request', category: 'interview_invite', bodyTemplate: 'Hi, please send your ID' }));
  });
  it('B2F-8: Archive (two-step) DELETEs = soft-archive; the template leaves the list; New drafts have no Archive', async () => {
    const u = userEvent.setup();
    api.deleteApi.mockResolvedValue({ id: 'w2', status: 'Archived' });
    renderAt('/whatsapp-templates');
    const nav = await screen.findByRole('navigation', { name: 'WhatsApp templates' });
    await u.click(within(nav).getByRole('button', { name: /Interview reminder/ }));
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.getByTestId('default-no-archive')).toHaveTextContent('Default templates can’t be archived.');
    await u.click(within(nav).getByRole('button', { name: /Document chase/ }));
    await u.click(await screen.findByRole('button', { name: 'Archive' }));
    expect(api.deleteApi).not.toHaveBeenCalled();
    const before = api.getApi.mock.calls.length;
    await u.click(screen.getByRole('button', { name: 'Confirm archive' }));
    await waitFor(() => expect(api.deleteApi).toHaveBeenCalledWith('/whatsapp-templates/w2'));
    expect(await screen.findByRole('status')).toHaveTextContent('“Document chase” archived.');
    await waitFor(() => expect(api.getApi.mock.calls.length).toBeGreaterThan(before));
    await u.click(within(screen.getByRole('navigation', { name: 'WhatsApp templates' })).getByRole('button', { name: 'New' }));
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  });
  it('reads Master Data interview-types for interview_invite templates and saves custom types', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({ id: 'w3' });
    serve({
      '/master-data/catalog/interview-types': [
        { id: 'it1', code: 'TECHNICAL', name: 'Technical', status: 'Active', version: 1, metadata: { defaultDuration: 60 } },
        { id: 'it2', code: null, name: 'Clinical Panel', status: 'Active', version: 1, metadata: { defaultDuration: 45 } },
        { id: 'it3', code: 'LEGACY', name: 'Legacy Screen', status: 'Archived', version: 1 },
      ],
    });
    renderAt('/whatsapp-templates');
    const nav = await screen.findByRole('navigation', { name: 'WhatsApp templates' });
    await u.click(within(nav).getByRole('button', { name: 'New' }));
    const typeSelect = await screen.findByLabelText(/^Interview type/);
    await waitFor(() => expect(within(typeSelect).getByRole('option', { name: 'Clinical Panel' })).toBeInTheDocument());
    expect(within(typeSelect).queryByRole('option', { name: 'Legacy Screen' })).toBeNull();
    await u.selectOptions(typeSelect, 'Clinical Panel');
    await u.type(screen.getByLabelText(/^Name/), 'Clinical panel invite');
    await u.type(screen.getByLabelText(/^Body/), 'Hi {{{{candidateName}}, join your panel.');
    await u.click(screen.getByRole('button', { name: 'Create template' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/whatsapp-templates', {
        name: 'Clinical panel invite',
        category: 'interview_invite',
        interviewType: 'Clinical Panel',
        bodyTemplate: 'Hi {{candidateName}}, join your panel.',
      }),
    );
  });
});

describe('A06 Master data', () => {
  it('cards per list (missing list says so), inactive hidden behind a toggle; axe', async () => {
    const u = userEvent.setup();
    const { container } = renderAt('/master-data');
    const skills = await screen.findByRole('list', { name: 'Skills' });
    expect(within(skills).getAllByRole('listitem').map((li) => li.firstChild!.textContent)).toEqual(['Laravel', 'SQL']);
    await u.click(screen.getByRole('button', { name: 'Show 1 inactive' }));
    expect(within(skills).getAllByRole('listitem')).toHaveLength(3);
    expect(within(screen.getByRole('region', { name: 'Reassign reasons' })).getByText('This list is not on this server yet.')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Rejection reasons' })).toHaveTextContent('Terms not aligned');
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('add via batch; deactivate via PATCH {status:Inactive} (CoS), never DELETE', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({});
    renderAt('/master-data');
    await screen.findByRole('list', { name: 'Skills' });
    await u.click(screen.getByRole('button', { name: 'Add to Skills' }));
    await u.type(screen.getByLabelText('New skill'), 'cobol');
    await u.click(within(screen.getByRole('region', { name: 'Skills' })).getByRole('button', { name: 'Save' }));
    expect(screen.getByText('“cobol” is already on the list (inactive — reactivate it).')).toBeInTheDocument();
    await u.clear(screen.getByLabelText('New skill')); await u.type(screen.getByLabelText('New skill'), 'Power BI{Enter}');
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/skills/batch', { rows: [{ name: 'Power BI' }] }));
    await u.click(screen.getByRole('button', { name: 'Deactivate Terms not aligned' }));
    await waitFor(() => expect(api.patchApi).toHaveBeenCalledWith('/master-data/catalog/rejection-reasons/r2', { status: 'Inactive' }));
    expect(api.deleteApi).not.toHaveBeenCalled();
  });
  it('B2R-7: non-reason lists (departments) archive via DELETE, never PATCH Inactive', async () => {
    const u = userEvent.setup();
    api.deleteApi.mockResolvedValue({ id: 'd1', deactivated: true, status: 'Archived' });
    renderAt('/master-data');
    const region = await screen.findByRole('region', { name: 'Departments' });
    const btn = within(region).getAllByRole('button', { name: /^Deactivate / })[0];
    await u.click(btn);
    await waitFor(() => expect(api.deleteApi).toHaveBeenCalledWith(expect.stringMatching(/^\/master-data\/catalog\/departments\//)));
    expect(api.patchApi).not.toHaveBeenCalledWith(expect.stringContaining('/departments/'), { status: 'Inactive' });
  });
  it('#21 B2-21: a skill deactivates as Archived (DELETE archives it); an archived skill reactivates with PATCH Active', async () => {
    const u = userEvent.setup();
    api.deleteApi.mockResolvedValue({ id: 'k1', deactivated: true, status: 'Archived' });
    renderAt('/master-data');
    const skills = await screen.findByRole('list', { name: 'Skills' });
    await u.click(within(skills).getByRole('button', { name: 'Deactivate SQL' }));
    await waitFor(() => expect(api.deleteApi).toHaveBeenCalledWith('/master-data/catalog/skills/k1'));
    expect(api.patchApi).not.toHaveBeenCalledWith('/master-data/catalog/skills/k1', expect.anything());
    expect(await screen.findByText('“SQL” deactivated (archived).')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Show 1 inactive' }));
    expect(within(skills).getByText('Archived')).toBeInTheDocument();
    await u.click(within(skills).getByRole('button', { name: 'Reactivate COBOL' }));
    await waitFor(() => expect(api.patchApi).toHaveBeenCalledWith('/master-data/catalog/skills/k3', { status: 'Active' }));
  });
  it('#23: a 400 on the grade band lands on Min/Max inline', async () => {
    const u = userEvent.setup();
    auth.perms = ['MASTER_DATA_VIEW', 'MASTER_DATA_MANAGE'];
    const fields = { minMonthlyBase: ['minMonthlyBase must be a positive number'] };
    api.postApi.mockRejectedValue(new ApiError(400, 'x', { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Please correct the highlighted fields.', field: 'minMonthlyBase', fields }, { code: 'VALIDATION_ERROR', fields }));
    renderAt('/master-data');
    const card = await screen.findByRole('region', { name: 'Grade bands' });
    await u.click(await within(card).findByRole('button', { name: 'Add band' }));
    const d = await screen.findByRole('dialog');
    await waitFor(() => expect(within(d).getAllByRole('option').length).toBeGreaterThan(2));
    const grade = within(d).getByLabelText(/^Grade/); const site = within(d).getByLabelText(/^Site/);
    await u.selectOptions(grade, within(grade).getAllByRole('option')[1]);
    await u.selectOptions(site, within(site).getAllByRole('option')[1]);
    await u.type(within(d).getByLabelText(/^Min monthly/), '100');
    await u.type(within(d).getByLabelText(/^Max monthly/), '200');
    await u.click(within(d).getByRole('button', { name: 'Add band' }));
    expect(await within(d).findByText('minMonthlyBase must be a positive number')).toBeInTheDocument();
    expect(within(d).queryByText('Please correct the highlighted fields.')).toBeNull();
  });
  it('grade bands: an Admin with MASTER_DATA_MANAGE is told amounts come once the server returns them', async () => {
    auth.perms = ['MASTER_DATA_VIEW', 'MASTER_DATA_MANAGE'];
    renderAt('/master-data');
    const card = await screen.findByRole('region', { name: 'Grade bands' });
    expect(await within(card).findByText(/Admins with MASTER_DATA_MANAGE will see them/)).toBeInTheDocument();
    auth.perms = ['MASTER_DATA_VIEW'];
  });
  it('grade bands: amounts hidden note for Admin; add band validates and POSTs; deactivate via PATCH status', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({}); api.patchApi.mockResolvedValue({});
    renderAt('/master-data');
    const card = await screen.findByRole('region', { name: 'Grade bands' });
    expect(await within(card).findByText(/Amounts are hidden: you need MASTER_DATA_MANAGE/)).toBeInTheDocument();
    await u.click(within(card).getByRole('button', { name: 'Add band' }));
    const d = screen.getByRole('dialog', { name: 'Add grade band' });
    await u.click(within(d).getByRole('button', { name: 'Add band' }));
    expect(within(d).getByText('Pick a grade.')).toBeInTheDocument();
    await waitFor(() => expect(within(within(d).getByLabelText(/^Site/)).getByRole('option', { name: 'SGH Riyadh' })).toBeInTheDocument());
    await u.selectOptions(within(d).getByLabelText(/^Grade/), 'g8');
    await u.selectOptions(within(d).getByLabelText(/^Site/), 'b2');
    await u.selectOptions(within(d).getByLabelText('Currency'), 'SAR');
    await u.type(within(d).getByLabelText(/^Min monthly/), '14000');
    await u.type(within(d).getByLabelText(/^Max monthly/), '9000');
    await u.click(within(d).getByRole('button', { name: 'Add band' }));
    expect(within(d).getByText('Maximum must be at least the minimum.')).toBeInTheDocument();
    await u.clear(within(d).getByLabelText(/^Min monthly/)); await u.type(within(d).getByLabelText(/^Min monthly/), '9000');
    await u.clear(within(d).getByLabelText(/^Max monthly/)); await u.type(within(d).getByLabelText(/^Max monthly/), '14000');
    await u.click(within(d).getByRole('button', { name: 'Add band' }));
    await waitFor(() => expect(api.postApi).toHaveBeenCalledWith('/master-data/grade-bands', { gradeId: 'g8', branchId: 'b2', currency: 'SAR', minMonthlyBase: 9000, maxMonthlyBase: 14000 }));
    await u.click(within(card).getByRole('button', { name: /Edit Grade 8 Offshore Cairo/ }));
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(api.patchApi).toHaveBeenCalledWith('/master-data/grade-bands/gb1', { status: 'Inactive' }));
  });
  it('shows at most 10 rows per catalog and grade bands card with pagination and caches the next page', async () => {
    setViewCacheEnabled(true);
    try {
      const u = userEvent.setup();
      const manySkills = Array.from({ length: 25 }, (_, i) => v(`sk-${i + 1}`, `Skill ${String(i + 1).padStart(2, '0')}`));
      const manyBands = Array.from({ length: 12 }, (_, i) => ({
        id: `gb-${i + 1}`,
        grade: { id: `g${i + 1}`, name: `Grade ${String(i + 1).padStart(2, '0')}` },
        site: { id: 'b1', name: 'Cairo' },
        currency: 'EGP',
        status: 'Active',
        minMonthlyBase: 5000,
        maxMonthlyBase: 9000,
      }));
      serve({
        '/master-data/catalog/skills': manySkills,
        '/master-data/grade-bands': manyBands,
      });

      renderAt('/master-data');
      const skillsRegion = await screen.findByRole('region', { name: 'Skills' });
      const skillsList = within(skillsRegion).getByRole('list', { name: 'Skills' });
      expect(within(skillsList).getAllByRole('listitem')).toHaveLength(10);
      expect(within(skillsRegion).getByText('1–10 of 25')).toBeInTheDocument();
      expect(within(skillsRegion).getByText('1 / 3')).toBeInTheDocument();

      // Next page (page 2) is pre-cached in viewCache right after page 1 renders
      await waitFor(() => {
        const cachedPage2 = readViewCache<Array<{ name: string }>>('admin:master-data:skills:all=0:p2');
        expect(cachedPage2?.data).toHaveLength(10);
        expect(cachedPage2?.data[0]?.name).toBe('Skill 11');
      });

      await u.click(within(skillsRegion).getByRole('button', { name: 'Next Skills page' }));
      expect(within(skillsList).getAllByRole('listitem')).toHaveLength(10);
      expect(within(skillsRegion).getByText('11–20 of 25')).toBeInTheDocument();
      expect(within(skillsRegion).getByText('Skill 11')).toBeInTheDocument();

      // Page 3 is now pre-cached; navigate to last page (5 rows)
      await u.click(within(skillsRegion).getByRole('button', { name: 'Next Skills page' }));
      expect(within(skillsList).getAllByRole('listitem')).toHaveLength(5);
      expect(within(skillsRegion).getByText('21–25 of 25')).toBeInTheDocument();
      expect(within(skillsRegion).getByRole('button', { name: 'Next Skills page' })).toBeDisabled();

      // Grade bands table also caps at 10 rows per page with pagination and next-page cache
      const bandsCard = await screen.findByRole('region', { name: 'Grade bands' });
      const bandsTable = within(bandsCard).getByRole('table', { name: 'Grade bands' });
      expect(within(bandsTable).getAllByRole('row')).toHaveLength(11); // 1 header + 10 data rows
      expect(within(bandsCard).getByText('1–10 of 12')).toBeInTheDocument();
      expect(readViewCache<unknown[]>('admin:bands:p2')?.data).toHaveLength(2);
      await u.click(within(bandsCard).getByRole('button', { name: 'Next Grade bands page' }));
      expect(within(bandsTable).getAllByRole('row')).toHaveLength(3); // 1 header + 2 remaining rows
      expect(within(bandsCard).getByText('11–12 of 12')).toBeInTheDocument();
    } finally {
      setViewCacheEnabled(false);
    }
  });
  it('supports Edit (name + timezone) and Remove from catalog item drawer and row actions', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({ saved: 1 });
    api.deleteApi.mockResolvedValue({ id: 'b1', deactivated: true, status: 'Archived' });
    serve({
      '/master-data/catalog/branches': [
        { id: 'b1', name: 'Offshore Cairo', status: 'Active', version: 2, timezone: 'Africa/Cairo' },
        { id: 'b2', name: 'SGH Riyadh', status: 'Archived', version: 3, timezone: 'Asia/Riyadh' },
      ],
    });

    const { container } = renderAt('/master-data');
    const branches = await screen.findByRole('region', { name: 'Branches & Sites' });
    await u.click(within(branches).getByRole('button', { name: 'Edit Offshore Cairo' }));

    const drawer = screen.getByRole('dialog', { name: 'Edit Offshore Cairo' });
    const nameInput = within(drawer).getByLabelText(/^Name/);
    const tzInput = within(drawer).getByLabelText(/^Timezone/);
    await u.clear(nameInput);
    await u.type(nameInput, 'Cairo HQ');
    await u.clear(tzInput);
    await u.type(tzInput, 'Africa/Cairo');
    await u.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/branches/batch', {
        rows: [
          {
            id: 'b1',
            name: 'Cairo HQ',
            status: 'Active',
            timezone: 'Africa/Cairo',
            expectedVersion: 2,
          },
        ],
      }),
    );
    expect(await within(branches).findByText('“Cairo HQ” updated.')).toBeInTheDocument();

    // Remove via drawer button calls archive DELETE endpoint
    await u.click(within(branches).getByRole('button', { name: 'Edit Offshore Cairo' }));
    const drawer2 = screen.getByRole('dialog', { name: 'Edit Offshore Cairo' });
    await u.click(within(drawer2).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.deleteApi).toHaveBeenCalledWith('/master-data/catalog/branches/b1'));

    // Reactivating an archived branch uses batch save (since branches reject PATCH /:id)
    api.postApi.mockClear();
    await u.click(within(branches).getByRole('button', { name: 'Show 1 inactive' }));
    await u.click(within(branches).getByRole('button', { name: 'Reactivate SGH Riyadh' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/branches/batch', {
        rows: [{ id: 'b2', name: 'SGH Riyadh', status: 'Active', expectedVersion: 3 }],
      }),
    );
    expect(await axeViolations(container)).toEqual([]);
  });
  it('supports Positions card like Departments: add, edit, archive, and batch reactivate', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({ saved: 1 });
    api.deleteApi.mockResolvedValue({ id: 'p1', deactivated: true, status: 'Archived' });
    serve({
      '/master-data/catalog/job-titles': [
        { id: 'p1', code: 'POS-0001', name: 'ICU Nurse', status: 'Active', version: 2, metadata: { description: 'Critical care', workflowProfile: 'clinical' } },
        { id: 'p2', code: 'POS-0002', name: 'Ward Clerk', status: 'Archived', version: 4 },
      ],
    });

    const { container } = renderAt('/master-data');
    const positions = await screen.findByRole('region', { name: 'Positions' });
    expect(within(positions).getByText('1 active')).toBeInTheDocument();

    // Add Position: blocks space/case duplicates and cleans spaces before POST
    await u.click(within(positions).getByRole('button', { name: 'Add to Positions' }));
    await u.type(within(positions).getByLabelText('New position'), '  icu   nurse  ');
    await u.click(within(positions).getByRole('button', { name: 'Save' }));
    expect(within(positions).getByText('“icu nurse” is already on the list.')).toBeInTheDocument();
    expect(api.postApi).not.toHaveBeenCalled();

    await u.clear(within(positions).getByLabelText('New position'));
    await u.type(within(positions).getByLabelText('New position'), '  ER   Physician  ');
    await u.click(within(positions).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/job-titles/batch', {
        rows: [{ name: 'ER Physician' }],
      }),
    );

    // Edit Position keeps metadata clean (omits synthesized description metadata)
    api.postApi.mockClear();
    await u.click(within(positions).getByRole('button', { name: 'Edit ICU Nurse' }));
    const drawer = screen.getByRole('dialog', { name: 'Edit ICU Nurse' });
    const nameInput = within(drawer).getByLabelText(/^Name/);
    await u.clear(nameInput);
    await u.type(nameInput, 'Senior ICU Nurse');
    await u.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/job-titles/batch', {
        rows: [{ id: 'p1', name: 'Senior ICU Nurse', status: 'Active', code: 'POS-0001', expectedVersion: 2 }],
      }),
    );

    // Archive Position via DELETE
    await u.click(within(positions).getByRole('button', { name: 'Deactivate ICU Nurse' }));
    await waitFor(() => expect(api.deleteApi).toHaveBeenCalledWith('/master-data/catalog/job-titles/p1'));

    // Reactivate Archived Position via batch
    api.postApi.mockClear();
    await u.click(within(positions).getByRole('button', { name: 'Show 1 inactive' }));
    await u.click(within(positions).getByRole('button', { name: 'Reactivate Ward Clerk' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/job-titles/batch', {
        rows: [{ id: 'p2', name: 'Ward Clerk', status: 'Active', code: 'POS-0002', expectedVersion: 4 }],
      }),
    );
    expect(await axeViolations(container)).toEqual([]);
  });
  it('exposes Interview types, Candidate sources, Grades, and deactivates Opening reasons via PATCH Inactive', async () => {
    const u = userEvent.setup();
    api.postApi.mockResolvedValue({ saved: 1 });
    api.patchApi.mockResolvedValue({ id: 'or1', status: 'Inactive' });
    serve({
      '/master-data/catalog/interview-types': [
        { id: 'it1', code: 'TECHNICAL', name: 'Technical', status: 'Active', version: 2, metadata: { defaultDuration: 60 } },
      ],
      '/master-data/catalog/candidate-sources': [v('cs1', 'LinkedIn'), v('cs2', 'Hospital Referral')],
      '/master-data/catalog/opening-reasons': [v('or1', 'New clinic wing')],
    });

    renderAt('/master-data');
    const interviewTypes = await screen.findByRole('region', { name: 'Interview types' });
    expect(within(interviewTypes).getByText('Technical · 60 min')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Candidate sources' })).toHaveTextContent('Hospital Referral');
    expect(await screen.findByRole('region', { name: 'Grades' })).toHaveTextContent('Grade 8');

    // Add Interview type with defaultDuration metadata
    await u.click(within(interviewTypes).getByRole('button', { name: 'Add to Interview types' }));
    await u.type(within(interviewTypes).getByLabelText('New interview type'), 'Clinical Panel');
    await u.type(within(interviewTypes).getByLabelText('Default duration (min)'), '45');
    await u.click(within(interviewTypes).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/interview-types/batch', {
        rows: [{ name: 'Clinical Panel', metadata: { defaultDuration: 45 } }],
      }),
    );

    // Edit Interview type duration via drawer preserves code + updates metadata
    api.postApi.mockClear();
    await u.click(within(interviewTypes).getByRole('button', { name: 'Edit Technical' }));
    const drawer = screen.getByRole('dialog', { name: 'Edit Technical' });
    const durInput = within(drawer).getByLabelText('Default duration (min)');
    await u.clear(durInput);
    await u.type(durInput, '90');
    await u.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.postApi).toHaveBeenCalledWith('/master-data/catalog/interview-types/batch', {
        rows: [{ id: 'it1', name: 'Technical', status: 'Active', code: 'TECHNICAL', metadata: { defaultDuration: 90 }, expectedVersion: 2 }],
      }),
    );

    // Opening reasons is a deactivate-only reason list -> PATCH Inactive, never DELETE
    const openingReasons = await screen.findByRole('region', { name: 'Opening reasons' });
    await u.click(within(openingReasons).getByRole('button', { name: 'Deactivate New clinic wing' }));
    await waitFor(() =>
      expect(api.patchApi).toHaveBeenCalledWith('/master-data/catalog/opening-reasons/or1', { status: 'Inactive' }),
    );
    expect(api.deleteApi).not.toHaveBeenCalledWith('/master-data/catalog/opening-reasons/or1');
  });
});
