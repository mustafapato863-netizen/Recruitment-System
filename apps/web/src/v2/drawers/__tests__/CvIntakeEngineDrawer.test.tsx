import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CvIntakeEngineDrawer } from '../CvIntakeEngineDrawer';

const api = vi.hoisted(() => ({
  getApi: vi.fn(),
  postApi: vi.fn(),
  postFormDataApi: vi.fn(),
}));

vi.mock('../../../api/client', async () => ({
  ...(await vi.importActual<object>('../../../api/client')),
  ...api,
}));

const OPEN_VACANCIES = [
  {
    id: 'vac-icu',
    vacancyCode: 'VAC-ICU-01',
    status: 'Open',
    department: 'Critical Care',
    position: { id: 'p1', title: 'Senior ICU Nurse' },
    branch: { id: 'b1', name: 'SGH Dubai Hospital' },
    requiredSkills: ['ICU', 'ACLS', 'Ventilator Management'],
    minExperienceYears: 4,
    qualifications: 'BSN ICU Critical Care',
  },
  {
    id: 'vac-fin',
    vacancyCode: 'VAC-FIN-02',
    status: 'Open',
    department: 'Finance',
    position: { id: 'p2', title: 'Senior Accountant' },
    branch: { id: 'b1', name: 'SGH Dubai Hospital' },
    requiredSkills: ['IFRS', 'Auditing', 'Taxation'],
    minExperienceYears: 5,
    qualifications: 'CPA Accounting',
  },
];

function renderDrawer(props?: Partial<React.ComponentProps<typeof CvIntakeEngineDrawer>>) {
  document.documentElement.setAttribute('data-ui', 'v2');
  return render(
    <MemoryRouter>
      <CvIntakeEngineDrawer
        open
        onClose={vi.fn()}
        {...props}
      />
    </MemoryRouter>,
  );
}

describe('CvIntakeEngineDrawer (4-Step CV Intake & Job Fit Engine)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/vacancies')) return { data: OPEN_VACANCIES };
      throw new Error(`Unexpected GET ${path}`);
    });
  });

  it('detects data, validates missing contact, recalculates open-job fit when skills change, checks duplicates, and applies to recommended job', async () => {
    const user = userEvent.setup();
    const onCompleted = vi.fn();

    api.postFormDataApi.mockImplementation(async (path: string) => {
      if (path === '/resume/parse') {
        return {
          firstName: 'Nadia',
          lastName: 'Kamel',
          email: '',
          phone: '',
          title: 'ICU Staff Nurse',
          currentCompany: 'Cairo Medical Center',
          experienceYears: 6,
          location: 'Dubai',
          clinicalDomain: 'Critical Care',
          skills: ['ICU', 'ACLS'],
          certifications: ['ACLS'],
          rawText: 'Nadia Kamel ICU Staff Nurse 6 years Critical Care ACLS',
          parsingQuality: 'high',
          parserSource: 'affinda',
        };
      }
      if (path === '/documents/upload') {
        return { id: 'doc-nadia' };
      }
      throw new Error(`Unexpected multipart POST ${path}`);
    });

    api.postApi.mockImplementation(async (path: string, body: unknown) => {
      if (path === '/candidates/duplicate-check') {
        return { normalized: { email: 'nadia.kamel@sgh.test', phone: null }, isDuplicate: false, matches: [] };
      }
      if (path === '/candidates') {
        return { id: 'cand-nadia', candidateCode: 'CAN-901', ...(body as object) };
      }
      if (path === '/applications') {
        return { id: 'app-nadia', ...(body as object) };
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderDrawer({ onCompleted });

    // Step 1: Upload CV
    const fileInput = screen.getByLabelText('Choose CV file for intake engine') as HTMLInputElement;
    const cvFile = new File(['%PDF-1.4 nadia cv'], 'nadia-kamel-cv.pdf', { type: 'application/pdf' });
    await user.upload(fileInput, cvFile);

    // Step 2: Validate & Edit
    expect(await screen.findByRole('heading', { name: 'Validate & Edit Detected Data' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Nadia')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Kamel')).toBeInTheDocument();
    expect(screen.getByText('Email or Phone required')).toBeInTheDocument();

    // Validation blocks proceeding without email or phone
    await user.click(screen.getByRole('button', { name: /Validate & View Job Fit/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/valid Email address or Phone number/i);

    // Add missing email + add an extra skill to boost match for Senior ICU Nurse
    await user.type(screen.getByLabelText('Email'), 'nadia.kamel@sgh.test');
    const addSkillInput = screen.getByLabelText('Add skill');
    await user.type(addSkillInput, 'Ventilator Management');
    await user.click(screen.getAllByRole('button', { name: 'Add' })[0]);
    expect(screen.getByText('Ventilator Management')).toBeInTheDocument();

    // Proceed to Step 3: Duplicate Check & Open-Job Recommendations
    await user.click(screen.getByRole('button', { name: /Validate & View Job Fit/i }));
    expect(await screen.findByRole('heading', { name: 'Duplicate Check & Open-Job Recommendations' })).toBeInTheDocument();

    await waitFor(() => {
      expect(api.postApi).toHaveBeenCalledWith(
        '/candidates/duplicate-check',
        expect.objectContaining({
          email: 'nadia.kamel@sgh.test',
          firstName: 'Nadia',
          lastName: 'Kamel',
        }),
      );
    });
    expect(await screen.findByText('Verified unique')).toBeInTheDocument();

    // Senior ICU Nurse is ranked #1 and recommended ahead of Senior Accountant
    const recGroup = screen.getByRole('radiogroup', { name: 'Choose open job or CV bank' });
    const items = within(recGroup).getAllByRole('radio');
    expect(items[0]).toBeChecked(); // Auto-selected top matching job (Senior ICU Nurse)
    expect(within(recGroup).getByText('Senior ICU Nurse')).toBeInTheDocument();
    expect(within(recGroup).getByText('Recommended')).toBeInTheDocument();
    expect(within(recGroup).getByText('✓ Ventilator Management')).toBeInTheDocument();

    // Confirm & Apply
    await user.click(screen.getByRole('button', { name: /Confirm & Apply to Senior ICU Nurse/i }));

    // Step 4: Confirmed
    expect(await screen.findByRole('heading', { name: 'Candidate Saved & Assigned' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open Candidate Profile/i })).toHaveAttribute('href', '/candidates/cand-nadia');
    expect(screen.getByRole('link', { name: /Open Application File/i })).toHaveAttribute('href', '/applications/app-nadia');

    expect(api.postApi).toHaveBeenCalledWith('/candidates', expect.objectContaining({
      firstName: 'Nadia',
      lastName: 'Kamel',
      email: 'nadia.kamel@sgh.test',
      skills: ['ICU', 'ACLS', 'Ventilator Management'],
    }));
    expect(api.postApi).toHaveBeenCalledWith('/applications', {
      vacancyId: 'vac-icu',
      candidateId: 'cand-nadia',
      source: 'CV Intake Upload',
    });
    expect(api.postFormDataApi).toHaveBeenCalledWith('/documents/upload', expect.any(FormData));
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('detects existing duplicate candidate by email and links & enriches instead of creating a second identity', async () => {
    const user = userEvent.setup();

    api.postFormDataApi.mockImplementation(async (path: string) => {
      if (path === '/resume/parse') {
        return {
          firstName: 'Mariam',
          lastName: 'Essam',
          email: 'mariam@sgh.test',
          title: 'ICU Nurse',
          experienceYears: 5,
          skills: ['ICU', 'ACLS'],
          rawText: 'Mariam Essam ICU Nurse ACLS',
          parsingQuality: 'high',
          parserSource: 'legacy',
        };
      }
      if (path === '/documents/upload') return { id: 'doc-dup-1' };
      throw new Error(`Unexpected multipart POST ${path}`);
    });

    api.postApi.mockImplementation(async (path: string) => {
      if (path === '/candidates/duplicate-check') {
        return {
          normalized: { email: 'mariam@sgh.test', phone: null },
          isDuplicate: true,
          matches: [
            { candidateId: 'cand-existing', candidateCode: 'CAN-010', name: 'Mariam Essam', status: 'Active', matchedBy: ['email'] },
          ],
        };
      }
      if (path === '/candidates/cand-existing/fill-from-cv') {
        return { filled: ['skills'], conflicts: [], compared: true };
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderDrawer();

    await user.upload(
      screen.getByLabelText('Choose CV file for intake engine'),
      new File(['%PDF-1.4 mariam'], 'mariam.pdf', { type: 'application/pdf' }),
    );
    await screen.findByRole('heading', { name: 'Validate & Edit Detected Data' });
    await user.click(screen.getByRole('button', { name: /Validate & View Job Fit/i }));

    expect(await screen.findByText('Existing match found')).toBeInTheDocument();
    expect(screen.getByText(/CAN-010/)).toBeInTheDocument();

    // Save to CV Bank only
    await user.click(screen.getByLabelText(/Save to CV Bank only/i));
    await user.click(screen.getByRole('button', { name: /Confirm & Save to CV Bank/i }));

    expect(await screen.findByText('Candidate linked & CV stored')).toBeInTheDocument();
    expect(api.postApi).not.toHaveBeenCalledWith('/candidates', expect.anything());
    expect(api.postApi).toHaveBeenCalledWith('/candidates/cand-existing/fill-from-cv', expect.objectContaining({ documentId: 'doc-dup-1' }));
  });

  it('renders NVIDIA AI parser badge when CV intake parse returns parserSource nvidia', async () => {
    const user = userEvent.setup();

    api.postFormDataApi.mockImplementation(async (path: string) => {
      if (path === '/resume/parse') {
        return {
          firstName: 'Hana',
          lastName: 'Zaki',
          email: 'hana.zaki@example.org',
          title: 'ER Nurse',
          experienceYears: 4,
          skills: ['Emergency Medicine'],
          rawText: 'Hana Zaki ER Nurse',
          parsingQuality: 'high',
          parserSource: 'nvidia',
        };
      }
      throw new Error(`Unexpected multipart POST ${path}`);
    });

    renderDrawer();

    await user.upload(
      screen.getByLabelText('Choose CV file for intake engine'),
      new File(['%PDF-1.4 hana'], 'hana.pdf', { type: 'application/pdf' }),
    );
    await screen.findByRole('heading', { name: 'Validate & Edit Detected Data' });
    expect(screen.getByText(/NVIDIA AI/)).toBeInTheDocument();
  });

  it('displays NVIDIA AI wise duplicate reasoning and JD skills gap analysis on Step 3', async () => {
    const user = userEvent.setup();

    api.postFormDataApi.mockImplementation(async (path: string) => {
      if (path === '/resume/parse') {
        return {
          firstName: 'Omar',
          lastName: 'Hassan',
          email: 'omar.new@example.com',
          title: 'Hospital Software Developer',
          currentCompany: 'Saudi German Health',
          experienceYears: 5,
          skills: ['ICU', 'Critical Care', 'Angular'],
          languages: ['Arabic (5/5 · Native)', 'English (3/5 · Intermediate)'],
          rawText: 'Omar Hassan Hospital Software Developer ICU Angular',
          parsingQuality: 'high',
          parserSource: 'nvidia',
        };
      }
      throw new Error(`Unexpected multipart POST ${path}`);
    });

    api.postApi.mockImplementation(async (path: string) => {
      if (path === '/candidates/duplicate-check') {
        return {
          normalized: { email: 'omar.new@example.com', phone: null },
          isDuplicate: false,
          identityConflict: false,
          aiInsight: {
            engine: 'nvidia',
            summary: 'Possible identity overlap found via transliterated name and matching employer despite new email.',
            recommendedAction: 'review_manually',
          },
          matches: [
            {
              candidateId: 'cand-fuzzy-1',
              candidateCode: 'CAN-777',
              name: 'Umar Hassan',
              status: 'Active',
              matchedBy: [],
              matchKind: 'ai_suspect',
              aiAnalysis: {
                engine: 'nvidia',
                verdict: 'possible_duplicate',
                confidence: 'medium',
                signals: ['Transliterated first name', 'Same employer (Saudi German Health)'],
                reason: 'Name spelling variant and shared employer history detected.',
              },
            },
          ],
        };
      }
      if (path === '/vacancies/vac-icu/evaluate-fit') {
        return {
          requirementsStatus: 'ready',
          fitBand: 'Partial fit',
          evidencedRequiredSkills: 1,
          totalRequiredSkills: 3,
          evidencedPreferredSkills: 0,
          totalPreferredSkills: 0,
          experienceYears: 5,
          minExperienceYears: 4,
          experienceStatus: 'evidence_found',
          evidencedCertifications: 0,
          totalRequiredCertifications: 0,
          evidenceFoundCount: 1,
          confirmationNeededCount: 0,
          missingCount: 2,
          criteria: [],
          aiGapAnalysis: {
            engine: 'nvidia',
            overallVerdict: 'trainable_gap',
            summary: 'Core clinical foundation covered; verify ACLS certification currency.',
            directMatches: ['ICU'],
            transferableMatches: [
              {
                jdSkill: 'Ventilator Management',
                candidateSkill: 'Critical Care',
                rationale: 'Critical care ward duties normally involve mechanical ventilation.',
              },
            ],
            criticalGaps: [
              {
                skill: 'ACLS',
                severity: 'critical',
                reason: 'Required ACLS credential not detected in CV.',
                interviewProbe: 'Do you hold a valid AHA ACLS card?',
              },
            ],
            languageGaps: [
              { language: 'English', status: 'below_level', note: 'English 3/5 (Intermediate) vs Fluent required.' },
            ],
            recommendedNextStep: 'Verify ACLS credential and mechanical ventilator hands-on hours.',
          },
        };
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderDrawer({ initialVacancyId: 'vac-icu' });

    await user.upload(
      screen.getByLabelText('Choose CV file for intake engine'),
      new File(['%PDF-1.4 omar'], 'omar.pdf', { type: 'application/pdf' }),
    );
    await screen.findByRole('heading', { name: 'Validate & Edit Detected Data' });
    await user.click(screen.getByRole('button', { name: /Validate & View Job Fit/i }));

    expect(await screen.findByText('NVIDIA AI Check')).toBeInTheDocument();
    expect(screen.getByText(/Possible identity overlap found/i)).toBeInTheDocument();
    expect(screen.getByText('Name spelling variant and shared employer history detected.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Create separate candidate profile/i })).toBeInTheDocument();

    const gapPanel = await screen.findByLabelText('Skills fit and gap vs JD');
    expect(within(gapPanel).getByText('NVIDIA AI')).toBeInTheDocument();
    expect(within(gapPanel).getByText('Trainable gap')).toBeInTheDocument();
    expect(within(gapPanel).getByText('↔ Critical Care')).toBeInTheDocument();
    expect(within(gapPanel).getByText(/Screening probe: Do you hold a valid AHA ACLS card\?/)).toBeInTheDocument();
    expect(within(gapPanel).getByText(/English: English 3\/5/)).toBeInTheDocument();
  });

  it('guards dirty edits in full-page intake on Back and Escape while closing immediately when clean', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    renderDrawer({ presentation: 'page', onClose });

    const page = await screen.findByRole('region', { name: 'Upload & Parse Candidate CV' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Clean step 0 closes immediately without a discard confirmation.
    await user.click(within(page).getByRole('button', { name: 'Back to CV Bank' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(within(page).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Dirty manual entry triggers the discard guard on Back to intake options, Back, and Escape.
    await user.click(within(page).getByRole('button', { name: 'Add manually' }));
    const validatePage = await screen.findByRole('region', { name: 'Validate & Edit Detected Data' });
    await user.type(within(validatePage).getByLabelText(/First name/i), 'Tariq');

    await user.click(within(validatePage).getByRole('button', { name: 'Back to intake options' }));
    const discardStep1 = await screen.findByRole('alertdialog');
    expect(within(discardStep1).getByText('Discard CV intake progress?')).toBeInTheDocument();
    await user.click(within(discardStep1).getByRole('button', { name: 'Keep editing' }));
    expect(within(validatePage).getByLabelText(/First name/i)).toHaveValue('Tariq');
    expect(onClose).toHaveBeenCalledTimes(2);

    await user.click(within(validatePage).getByRole('button', { name: 'Back to CV Bank' }));
    const discard = await screen.findByRole('alertdialog');
    expect(within(discard).getByText('Discard CV intake progress?')).toBeInTheDocument();
    await user.click(within(discard).getByRole('button', { name: 'Keep editing' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(within(validatePage).getByLabelText(/First name/i)).toHaveValue('Tariq');

    await user.keyboard('{Escape}');
    const discardAgain = await screen.findByRole('alertdialog');
    await user.click(within(discardAgain).getByRole('button', { name: 'Discard changes' }));
    expect(onClose).toHaveBeenCalledTimes(3);

    // Discarding back to upload options clears draft state so step 0 Cancel closes cleanly.
    await user.click(within(page).getByRole('button', { name: 'Add manually' }));
    const validateAgain = await screen.findByRole('region', { name: 'Validate & Edit Detected Data' });
    await user.type(within(validateAgain).getByLabelText(/First name/i), 'Noura');
    await user.click(within(validateAgain).getByRole('button', { name: 'Back to intake options' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard changes' }));
    const uploadAgain = await screen.findByRole('region', { name: 'Upload & Parse Candidate CV' });
    await user.click(within(uploadAgain).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(4);
  });
});
