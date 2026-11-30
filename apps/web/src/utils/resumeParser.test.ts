import { describe, it, expect } from 'vitest';
import { extractResumeSkills, normalizeResumeSkills } from '@recruitflow/validation';
import { extractCandidateFromText } from './resumeParser';

describe('extractCandidateFromText', () => {
  it('extracts full structured candidate profile from resume text', () => {
    const resumeText = `
      Mustafa Zain
      Data Analyst
      Email: mustafazainhom9@gmail.com
      Phone: +20 1111680029
      Location: Cairo, Egypt

      Professional Summary
      Results-driven Data Analyst with 5+ years of experience in data visualization, business intelligence, and ETL pipelines.

      Work Experience
      Data Analyst | Saudi German Health | 2021 - Present
      - Built automated Power BI dashboards and SQL reporting queries.
      - Developed Python models for patient flow analytics.

      Education
      Bachelor of Science in Computer Science, Cairo University

      Technical Skills
      Python, SQL, Power BI, Tableau, Excel, DAX, PostgreSQL, ETL, Statistics

      Languages
      Arabic (Native), English (Fluent)

      Certifications
      Microsoft Certified: Data Analyst Associate
    `;

    const extracted = extractCandidateFromText(resumeText, 'MUSTAFA_ZAIN_DATA_ANALYST_CV.PDF');

    expect(extracted.firstName).toBe('Mustafa');
    expect(extracted.lastName).toBe('Zain');
    expect(extracted.email).toBe('mustafazainhom9@gmail.com');
    expect(extracted.phone).toBe('+20 1111680029');
    expect(extracted.title).toBe('Data Analyst');
    expect(extracted.currentCompany).toContain('Saudi German Health');
    expect(extracted.location).toBe('Cairo, Egypt');
    expect(extracted.experienceYears).toBe(5);
    expect(extracted.education).toContain('Computer Science');
    expect(extracted.skills).toEqual(expect.arrayContaining(['Python', 'SQL', 'Power BI', 'Tableau', 'Excel']));
    expect(extracted.languages).toEqual(expect.arrayContaining(['English', 'Arabic']));
    expect(extracted.certifications?.length).toBeGreaterThan(0);
    expect(extracted.summary).toContain('Results-driven Data Analyst');
  });

  it('falls back cleanly when minimal fields are present', () => {
    const minimalText = `
      John Doe
      johndoe@example.com
      +1 555-0199
    `;

    const extracted = extractCandidateFromText(minimalText, 'John_Doe_Resume.docx');

    expect(extracted.firstName).toBe('John');
    expect(extracted.lastName).toBe('Doe');
    expect(extracted.email).toBe('johndoe@example.com');
    expect(extracted.phone).toBe('+1 555-0199');
    expect(extracted.title).toBeUndefined();
    expect(extracted.skills).toBeDefined();
    expect(extracted.summary).toBeDefined();
    expect(extracted.aiSummaryConfidence).toBeLessThan(85);
    expect(extracted.summary).not.toContain('3+ years');
    expect(extracted.email).toBe('johndoe@example.com');
  });

  it('uses a software developer headline without treating it as the employer', () => {
    const header = 'Mariam Nabil\nSoftware Developer | Cairo, Egypt\nmariam@example.com';
    const withoutEmployer = extractCandidateFromText(`${header}\nSkills\nC#, SQL`, 'Mariam_Nabil_CV.pdf');
    expect(withoutEmployer.title).toBe('Software Developer');
    expect(withoutEmployer.currentCompany).toBeUndefined();

    const withEmployer = extractCandidateFromText(`${header}\nWork Experience:\nSoftware Developer | Nile Health Systems | 2022 – Present`, 'Mariam_Nabil_CV.pdf');
    expect(withEmployer.currentCompany).toBe('Nile Health Systems');
  });

  it('keeps job titles out of names and filename fallbacks', () => {
    const resumeWithTitleInHeader = `
      Data Analyst
      Mustafa Zain Mahmoud Data Analyst
      Email: mustafa@example.com
      Phone: +20 1111680029
      Professional Summary
      Data Analyst with 1 year of experience.
    `;

    const extracted = extractCandidateFromText(
      resumeWithTitleInHeader,
      'Mustafa_Zain_Data_Analyst_CV.pdf',
    );

    expect(extracted.firstName).toBe('Mustafa');
    expect(extracted.lastName).toBe('Zain Mahmoud');
    expect(extracted.title).toBe('Data Analyst');
    expect(extracted.currentCompany).not.toBe('Mustafa Zain Mahmoud Data Analyst');

    const filenameOnly = extractCandidateFromText(
      'Data Analyst\nEmail: mustafa@example.com',
      'Mustafa_Zain_Data_Analyst_CV.pdf',
    );
    expect(filenameOnly.firstName).toBe('Mustafa');
    expect(filenameOnly.lastName).toBe('Zain');

    const genericTitle = extractCandidateFromText(
      'Senior SEO Specialist\nAli Hassan Senior SEO Specialist\nali@example.com',
      'Ali_Hassan_Senior_SEO_Specialist_CV.pdf',
    );
    expect(genericTitle.firstName).toBe('Ali');
    expect(genericTitle.lastName).toBe('Hassan');

    const combinedHeader = extractCandidateFromText(
      'Mustafa Zain Mahmoud Data Analyst | Saudi German Health | 2021 - Present\nEmail: mustafa@example.com',
      'Mustafa_Zain_Data_Analyst_CV.pdf',
    );
    expect(combinedHeader.firstName).toBe('Mustafa');
    expect(combinedHeader.lastName).toBe('Zain Mahmoud');
    expect(combinedHeader.currentCompany).toBe('Saudi German Health');

    const titleBeforeName = extractCandidateFromText(
      'Senior SEO Specialist - Ali Hassan\nali@example.com',
      'candidate.pdf',
    );
    expect(titleBeforeName.firstName).toBe('Ali');
    expect(titleBeforeName.lastName).toBe('Hassan');
  });

  it('extracts clinical subspecialties, medical licenses, and synthesizes executive summary for healthcare professionals', () => {
    const medicalResume = `
      Dr. Tamer Radwan
      Consultant Cardiologist
      Email: tamer.radwan@sgh.med.sa
      Phone: +966 50 123 4567
      Location: Riyadh, Saudi Arabia

      Experience: 12 years of clinical cardiology experience

      Work History
      Consultant Cardiologist | Saudi German Hospital Riyadh | 2018 - Present
      - Managed cardiac catheterization lab and performed diagnostic coronary angiograms.
      - Conducted transthoracic and transesophageal echocardiography.

      Core Competencies
      Interventional Cardiology, Echocardiography, Cardiac Catheterization, Hemodynamics, ECG, Code Blue Response

      Licenses & Certifications
      SCFHS Consultant License
      Fellow of the Royal College of Surgeons (FRCS)
      Advanced Cardiac Life Support (ACLS)
      Basic Life Support (BLS)

      Languages: Arabic, English
    `;

    const extracted = extractCandidateFromText(medicalResume, 'Dr_Tamer_Radwan_Cardiologist.pdf');

    expect(extracted.firstName).toBe('Tamer');
    expect(extracted.lastName).toBe('Radwan');
    expect(extracted.title).toBe('Consultant Cardiologist');
    expect(extracted.clinicalDomain).toBe('Cardiovascular Medicine');
    expect(extracted.experienceYears).toBe(12);
    expect(extracted.skills).toEqual(expect.arrayContaining(['Echocardiography', 'Cardiac Catheterization', 'ECG']));
    expect(extracted.certifications).toEqual(expect.arrayContaining(['SCFHS Consultant License', 'Advanced Cardiac Life Support (ACLS)', 'Basic Life Support (BLS)']));
    expect(extracted.subspecialties?.length).toBeGreaterThan(0);
    expect(extracted.keyHighlights).toEqual(expect.arrayContaining(['12+ Years Experience', 'SCFHS Licensed / Registered', 'BLS/ACLS Certified']));
    expect(extracted.summary).toContain('Tamer Radwan');
    expect(extracted.summary).toContain('Saudi German Hospital Riyadh');
    expect(extracted.aiSummaryConfidence).toBeGreaterThanOrEqual(90);
  });

  it('detects ICU nursing competencies and builds SGH quality-compliant summary', () => {
    const nurseResume = `
      Mona El-Shenawy
      Staff Nurse (ICU)
      Email: mona.shenawy@example.com
      Phone: +966 54 111 3355
      Location: Jeddah, Saudi Arabia
      5 years of experience in intensive care units

      Skills: Critical Care, ICU, Ventilator Management, Hemodynamic Monitoring, Sepsis Management, Triage

      Certifications:
      SCFHS Registered Nurse
      ACLS Certified
      BLS Certified
    `;

    const extracted = extractCandidateFromText(nurseResume, 'Mona_Shenawy_ICU.pdf');

    expect(extracted.title).toBe('Staff Nurse (ICU)');
    expect(extracted.clinicalDomain).toBe('Critical Care & Emergency Medicine');
    expect(extracted.subspecialties).toContain('Intensive Care & Mechanical Ventilation');
    expect(extracted.skills).toEqual(expect.arrayContaining(['Critical Care', 'ICU', 'Ventilator Management']));
    expect(extracted.summary).toContain('Mona El-Shenawy');
    expect(extracted.summary).not.toContain('Saudi German Health');
  });
});

describe('CV skill extraction', () => {
  it('removes isolated fragments and normalizes specific skills without changing named credentials', () => {
    const cv = `Technical Skills: ASP.NET Core MVC, Basic SOAP, Familiarity, Agile/Scrum, Basic EMR Exposure, Input, Validation, Input Validation, Basic Life Support
Professional Experience:
Worked on ASP.NET Core and authentication.`;
    expect(extractResumeSkills(cv)).toEqual([
      'ASP.NET Core MVC', 'SOAP', 'Agile', 'Scrum', 'EMR', 'Input Validation', 'Basic Life Support',
    ]);
  });
  it('extracts grouped and inline skills without counting headings or casing variants twice', () => {
    const cvText = [
      'Worked with Microsoft SQL Server.',
      'His responsibilities included planning.',
      'Technical Skills: JavaScript, Typescript, C#, C++',
      'Development: ASP.NET Core, .NET, Entity Framework Core, Java Script',
      'Data and Integration: SQL Server; Query Tuning; CI/CD; HL7 v2',
      'Healthcare: HIS, EMR, EHR, RIS',
      'Education: Bachelor of Science',
      'No experience with Kubernetes',
    ].join('\n');
    const skills = extractResumeSkills(cvText, ['javascript', 'TYPE SCRIPT', 'mssql', 'SOAP', 'Development:']);
    expect(skills).toEqual(['JavaScript', 'TypeScript', 'C#', 'C++', 'ASP.NET Core', '.NET', 'Entity Framework Core', 'SQL Server',
      'Query Tuning', 'CI/CD', 'HL7 v2', 'HIS', 'EMR', 'EHR', 'RIS', 'SOAP']);
  });

  it('keeps distinct skills and prefers a precise phrase over nested dictionary hits', () => {
    expect(extractResumeSkills('Built a service in ASP.NET Core with SQL Server.')).toEqual(['ASP.NET Core', 'SQL Server']);
    expect(normalizeResumeSkills(['Java', 'JavaScript', 'javascript', 'C#', 'C++'])).toEqual(['Java', 'JavaScript', 'C#', 'C++']);
  });
});
