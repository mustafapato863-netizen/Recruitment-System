import type { ExtractedCandidate } from '@recruitflow/contracts';
import { detectClinicalDomain, generateAISummary } from './sgh-enrichment.ts';

export const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
export const PHONE_REGEX = /(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{2,4}\)?[-.\s]?)?\d{3,4}[-.\s]?\d{3,4}(?:[-.\s]?\d{3,4})?|\+?\d{8,15}/;

export const HEADER_BLACKLIST = [
  'curriculum vitae',
  'resume',
  'cv',
  'profile',
  'profile summary',
  'biodata',
  'personal details',
  'contact information',
  'contact details',
  'professional summary',
  'career objective',
  'objective',
  'work experience',
  'work history',
  'experience',
  'education',
  'skills',
  'technical skills',
  'languages',
  'certifications',
];

export const KNOWN_TITLES = [
  // Clinical Physicians & Consultants (SGH Medical)
  'Consultant Cardiologist', 'Specialist Cardiologist', 'Interventional Cardiologist',
  'Consultant Orthopedic Surgeon', 'Specialist Orthopedic Surgeon', 'Orthopedic Surgeon',
  'Consultant Pediatrician', 'Specialist Pediatrician', 'Pediatric Intensive Care Specialist',
  'Consultant Dermatologist', 'Specialist Dermatologist',
  'Consultant Anesthesiologist', 'Specialist Anesthesiologist',
  'Consultant Radiologist', 'Specialist Radiologist', 'Diagnostic Radiologist',
  'Consultant Oncologist', 'Medical Oncologist', 'Surgical Oncologist',
  'Consultant Neurologist', 'Consultant Neurosurgeon',
  'Consultant Obstetrician & Gynecologist', 'Specialist OB/GYN', 'Obstetrician', 'Gynecologist',
  'Consultant General Surgeon', 'General Surgeon', 'Laparoscopic Surgeon',
  'Consultant Emergency Medicine', 'Emergency Physician', 'Trauma Specialist',
  'Consultant Internist', 'Specialist Internal Medicine', 'Endocrinologist', 'Gastroenterologist', 'Nephrologist',
  'Resident Doctor', 'Medical Officer', 'General Practitioner', 'Chief Medical Officer', 'Medical Director',
  // Nursing & Clinical Care
  'Head Nurse', 'Charge Nurse', 'Staff Nurse (ICU)', 'Staff Nurse (OR)', 'Staff Nurse (ER)',
  'Staff Nurse (NICU)', 'Staff Nurse', 'Registered Nurse', 'Clinical Nurse Specialist', 'Nurse Supervisor',
  // Pharmacy & Allied Health
  'Clinical Pharmacist', 'Hospital Pharmacist', 'Pharmacy Director', 'Pharmacovigilance Officer',
  'Medical Laboratory Scientist', 'Clinical Pathologist', 'Histotechnologist', 'Phlebotomist',
  'Infection Control Officer', 'Quality & Patient Safety Director', 'Healthcare Administrator',
  'Health Informatics Specialist', 'Clinical Systems Analyst',
  // Technology & Analytics
  'HRIS Developer', 'HRIS Performance Specialist', 'HR Systems Specialist',
  'Data Analyst', 'Senior Data Analyst', 'Lead Data Analyst', 'Business Intelligence Analyst',
  'BI Developer', 'Data Engineer', 'Senior Data Engineer', 'Data Scientist', 'Machine Learning Engineer',
  'Software Engineer', 'Senior Software Engineer', 'Full Stack Developer', 'Full Stack Engineer',
  'Frontend Developer', 'Backend Developer', 'DevOps Engineer', 'Cloud Architect', 'Solutions Architect',
  'Product Manager', 'Project Manager', 'Technical Project Manager', 'Scrum Master',
  'QA Engineer', 'Quality Assurance Analyst', 'Automation Tester',
  // Administration & Business
  'Accountant', 'Senior Accountant', 'Financial Analyst', 'Auditor', 'Finance Manager',
  'HR Specialist', 'Recruiter', 'Talent Acquisition Specialist', 'HR Manager',
  'Operations Manager', 'Business Analyst', 'Marketing Specialist', 'Content Creator',
  'Sales Executive', 'Account Manager', 'Customer Success Manager', 'System Administrator',
  'Network Engineer', 'Security Engineer', 'Cybersecurity Analyst', 'Database Administrator',
];

export const FILE_NAME_NOISE = /\b(?:cv|resume|curriculum vitae|profile|biodata|applicant|candidate|document|doc|pdf|final|draft|updated|copy|version|v\d+)\b/gi;
export const ROLE_WORDS = new Set([
  'analyst', 'architect', 'assistant', 'accountant', 'coordinator', 'consultant', 'developer', 'director',
  'engineer', 'executive', 'intern', 'manager', 'nurse', 'officer', 'physician', 'recruiter', 'scientist',
  'specialist', 'supervisor', 'surgeon', 'technician', 'administrator', 'lead', 'senior', 'junior',
]);
export const TITLE_LEAD_WORDS = new Set([
  'data', 'software', 'project', 'business', 'financial', 'marketing', 'technical', 'clinical',
  'quality', 'network', 'system', 'systems', 'machine', 'registered', 'general', 'staff', 'full', 'front',
  'back', 'chief', 'medical', 'seo', 'senior', 'junior', 'lead', 'hr', 'hris',
]);

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeRoleWord(value: string): string {
  return value.toLowerCase().replace(/[.’'()]/g, '');
}

export function normalizeNameText(value: string): string {
  return value
    .replace(/[_|•]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripKnownTitleFromName(value: string): string {
  let cleaned = normalizeNameText(value);
  const titleList = [...KNOWN_TITLES].sort((a, b) => b.length - a.length);
  for (const title of titleList) {
    const titlePattern = new RegExp(
      `(?:^|[\\s,:;()\\[\\]\\-])${escapeRegExp(title)}(?=$|[\\s,:;()\\[\\]\\-])`,
      'giu',
    );
    cleaned = cleaned.replace(titlePattern, ' ');
  }

  const words = cleaned.split(/\s+/).filter(Boolean);
  const roleIndex = words.findIndex((word, index) => index >= 2 && ROLE_WORDS.has(normalizeRoleWord(word)));
  if (roleIndex >= 2) {
    const prevWord = words[roleIndex - 1];
    const previousWord = prevWord ? normalizeRoleWord(prevWord) : '';
    const suffixStart = TITLE_LEAD_WORDS.has(previousWord) ? roleIndex - 1 : roleIndex;
    cleaned = words.slice(0, suffixStart).join(' ');
  }
  return normalizeNameText(cleaned);
}

export function stripLeadingJobTitle(value: string): string {
  let cleaned = normalizeNameText(value);
  const titleList = [...KNOWN_TITLES].sort((a, b) => b.length - a.length);
  for (const title of titleList) {
    const titlePattern = new RegExp(`^${escapeRegExp(title)}(?:$|[\\s,:;()\\[\\]\\-|])`, 'iu');
    if (titlePattern.test(cleaned)) {
      cleaned = cleaned.replace(titlePattern, '').trim();
      return cleaned;
    }
  }

  const words = cleaned.split(/\s+/).filter(Boolean);
  let index = 0;
  let hasRole = false;
  while (index < words.length) {
    const normalized = normalizeRoleWord(words[index] || '');
    if (ROLE_WORDS.has(normalized)) {
      hasRole = true;
      index += 1;
      continue;
    }
    if (TITLE_LEAD_WORDS.has(normalized) && index < 3) {
      index += 1;
      continue;
    }
    break;
  }
  return hasRole && words.length - index >= 2 ? words.slice(index).join(' ') : cleaned;
}

export function truncateNameAtKnownTitle(value: string): string {
  const normalized = normalizeNameText(value);
  const titleList = [...KNOWN_TITLES].sort((a, b) => b.length - a.length);
  for (const title of titleList) {
    const titlePattern = new RegExp(
      `(?:^|[\\s,:;()\\[\\]\\-])${escapeRegExp(title)}(?=$|[\\s,:;()\\[\\]\\-])`,
      'iu',
    );
    const match = normalized.match(titlePattern);
    if (match?.index !== undefined) {
      return normalized.slice(0, match.index).replace(/[\\s,;:()-]+$/g, '').trim();
    }
  }
  return normalized;
}

export function isLikelyPersonName(value: string): boolean {
  const cleaned = normalizeNameText(value)
    .replace(/^[\s,;:()-]+|[\s,;:()-]+$/g, '')
    .trim();
  if (!cleaned || cleaned.length < 4 || cleaned.length > 80) return false;
  if (/[\d@]/.test(cleaned)) return false;
  const lower = cleaned.toLowerCase();
  if (HEADER_BLACKLIST.some((header) => lower === header || lower.startsWith(`${header}:`))) return false;

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 5) return false;
  if (words.some((word) => !/^\p{L}[\p{L}\p{M}'’-]*$/u.test(word))) return false;
  const roleWordCount = words.filter((word) => ROLE_WORDS.has(normalizeRoleWord(word))).length;
  return roleWordCount === 0;
}

export function extractNameCandidate(line: string): string | undefined {
  const explicitMatch = line.match(/(?:name|candidate|full name)\s*[:|-]\s*(.+)$/iu);
  const source = explicitMatch?.[1] || line;
  const cleaned = stripKnownTitleFromName(truncateNameAtKnownTitle(stripLeadingJobTitle(source)))
    .replace(FILE_NAME_NOISE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:dr|doctor|prof|professor|eng|nurse|mr|mrs|ms)\b\.?\s*/iu, '')
    .replace(/^[\s,;:()-]+|[\s,;:()-]+$/g, '')
    .trim();
  return isLikelyPersonName(cleaned) ? cleaned : undefined;
}

export const KNOWN_SKILLS = [
  // 1. Healthcare & Clinical - Cardiology & Vascular
  'cardiology', 'interventional cardiology', 'echocardiography', 'cardiac catheterization',
  'electrophysiology', 'ecg', 'ekg', 'stress testing', 'hemodynamics', 'cardiac pacing', 'angioplasty',
  // 2. Critical Care, ICU & Emergency
  'critical care', 'intensive care unit', 'icu', 'nicu', 'picu', 'ventilator management',
  'mechanical ventilation', 'hemodynamic monitoring', 'arterial line insertion', 'central venous catheter',
  'advanced airway management', 'endotracheal intubation', 'cpr', 'bls', 'acls', 'atls', 'pals', 'nrp',
  'emergency triage', 'trauma resuscitation', 'sepsis management', 'code blue response', 'patient care',
  // 3. Surgery & Perioperative Care
  'general surgery', 'laparoscopic surgery', 'minimally invasive surgery', 'orthopedic surgery',
  'arthroscopy', 'joint replacement', 'trauma surgery', 'pre-operative assessment', 'post-operative care',
  'or protocol', 'operating room management', 'sterile technique', 'surgical scrubbing',
  // 4. Dermatology & Aesthetic Medicine
  'clinical dermatology', 'cosmetic dermatology', 'laser therapy', 'skin biopsy', 'cryotherapy',
  'dermoscopy', 'phototherapy', 'botox & dermal fillers', 'cosmetic injectables',
  // 5. Pediatrics & Women\'s Health
  'pediatrics', 'neonatology', 'pediatric intensive care', 'child immunization',
  'developmental assessment', 'obstetrics', 'gynecology', 'labor & delivery', 'c-section',
  'fetal heart monitoring', 'antenatal care', 'pelvic ultrasound',
  // 6. Diagnostic Radiology & Imaging
  'radiology', 'mri', 'ct scan', 'computed tomography', 'diagnostic ultrasound', 'x-ray',
  'fluoroscopy', 'mammography', 'interventional radiology', 'pacs', 'ris', 'dicom',
  // 7. Pharmacy & Therapeutics
  'clinical pharmacy', 'pharmacotherapy', 'pharmacovigilance', 'total parenteral nutrition', 'tpn',
  'antimicrobial stewardship', 'adverse drug reactions', 'chemotherapy preparation', 'iv admixture', 'pharmacology',
  // 8. Laboratory & Pathology
  'clinical pathology', 'histopathology', 'hematology', 'blood banking', 'transfusion medicine',
  'microbiology', 'molecular diagnostics', 'pcr testing', 'flow cytometry', 'elisa', 'phlebotomy',
  // 9. Healthcare Quality, Accreditation & Systems
  'jci accreditation', 'joint commission international', 'cbahi', 'saudi moh regulations',
  'patient safety goals', 'ipsg', 'infection control', 'root cause analysis', 'clinical audit',
  'healthcare quality management', 'cphq', 'electronic health records', 'ehr', 'emr', 'epic systems', 'cerner',
  'medical terminology', 'medical billing', 'icd-10', 'hipaa', 'healthcare management',
  // 10. Data & BI
  'sql', 'python', 'r', 'power bi', 'tableau', 'excel', 'advanced excel', 'dax', 'power query',
  'data visualization', 'data modeling', 'etl', 'data warehousing', 'pandas', 'numpy', 'scikit-learn',
  'machine learning', 'deep learning', 'bigquery', 'snowflake', 'databricks', 'statistics',
  'business intelligence', 'data analysis', 'predictive modeling', 'statistical analysis',
  // 11. Software Engineering
  'javascript', 'typescript', 'react', 'react.js', 'next.js', 'vue', 'angular', 'node.js', 'express',
  'nest.js', 'java', 'spring boot', 'c#', '.net', 'asp.net', 'c++', 'go', 'golang', 'rust', 'php',
  'laravel', 'ruby', 'ruby on rails', 'html', 'html5', 'css', 'css3', 'tailwind css', 'sass',
  'graphql', 'rest api', 'soap', 'microservices', 'websocket', 'asp.net core', 'entity framework core',
  'stored procedures', 'query tuning', 'postman', 'swagger', 'openapi', 'hl7 v2', 'fhir r4', 'his', 'lis',
  'solid principles', 'design patterns', 'object-oriented programming', 'oop',
  // 12. Cloud & DevOps
  'aws', 'amazon web services', 'azure', 'google cloud', 'gcp', 'docker', 'kubernetes', 'k8s',
  'terraform', 'ci/cd', 'jenkins', 'github actions', 'gitlab ci', 'linux', 'bash', 'powershell',
  'nginx', 'apache', 'ansible',
  // 13. Databases
  'postgresql', 'postgres', 'mysql', 'mongodb', 'redis', 'elasticsearch', 'oracle', 'sql server',
  'cassandra', 'dynamodb', 'sqlite', 'prisma', 'typeorm', 'hibernate',
  // 14. Management & Methodologies
  'agile', 'scrum', 'kanban', 'jira', 'confluence', 'pmp', 'prince2', 'lean', 'six sigma',
  'stakeholder management', 'cross-functional leadership', 'budgeting', 'risk management',
  'strategic planning', 'vendor management',
  // 15. Business & Finance
  'financial modeling', 'sap', 'oracle erp', 'quickbooks', 'ifrs', 'gaap', 'taxation',
  'auditing', 'budget forecasting', 'kpi reporting', 'cost accounting', 'variance analysis',
];

const SKILL_SECTION = /^(?:(?:technical|professional|key|core|clinical|software|computer|hard|soft)\s+)?(?:skills(?:\s+summary)?|competencies|technical proficiencies|tools\s*(?:&|and)\s*technologies|technologies|المهارات(?: التقنية| الأساسية| المهنية)?)(?=$|\s*[:：–—-])/iu;
const SKILL_GROUP = /^(?:development|(?:software|web) development|data(?:\s*(?:&|and)\s*integration)?|data(?:bases)?\s*(?:&|and)\s*(?:sql|analytics)|analytics|integration|healthcare(?: systems)?|clinical|technical|delivery(?:\s*(?:&|and)\s*security)?|security(?:\s*(?:&|and)\s*compliance)?|tools(?:\s*(?:&|and)\s*technologies)?|frameworks|programming(?: languages)?|databases|cloud(?:\s*(?:&|and)\s*devops)?|devops|front[- ]?end|back[- ]?end|methodologies)\s*[:：]\s*/iu;
const EXCLUDED_SKILL_SECTION = /^(?:education(?: and training)?|academic background|qualifications|languages|certifications(?: and licenses)?|licen[cs]es|awards|references|referees|personal (?:details|information)|interests|hobbies|contact(?: details| information)?|التعليم|المؤهلات|اللغات|الشهادات|الهوايات|المراجع|البيانات الشخصية)(?=$|\s*[:：–—-])/iu;
const WORK_SECTION = /^(?:(?:professional |work )?experience|employment(?: history)?|work history|(?:selected |personal )?projects|(?:professional )?summary|profile|about me|achievements|responsibilities|volunteer(?: experience)?|الخبرات(?: العملية)?|الخبرة(?: العملية)?|المشاريع|الملخص المهني)(?=$|\s*[:：–—-])/iu;
const SKILL_BULLET = /^[\s•▪●*–—-]+|^\d{1,2}[.)]\s+/gu;
const NON_SKILL_CLAIM = /\b(?:no(?:\s+\w+){0,2}\s+experience|no hands-on|no knowledge of|not (?:experienced|proficient|familiar)|(?:never|haven't|hasn't) used|(?:currently|still|independently|am|is|are) learning|seeking to learn|interested in|want to learn|aspiring(?: to)?|planned training|without (?:prior )?experience)\b|^\s*(?:learning|studying)\s|بدون خبرة|ليست لدي خبرة|أتعلم|اتعلم|أرغب في تعلم/iu;
const WORK_EVIDENCE = /\b(?:used|using|worked (?:with|on)|work with|built|developed|implemented|designed|deployed|administered|performed|conducted|managed|maintained|integrated|configured|optimized|experience (?:in|with)|proficien(?:t|cy) (?:in|with)|expertise in|skilled in|hands-on (?:in|with))\b|استخدمت|باستخدام|طورت|نفذت/iu;
const UNSPECIFIC_SKILL = /^(?:administration|queries|joins|data|development|maintenance|automation|dashboards?|formulas?|advanced formulas?|cleaning|familiarity|exposure|basics?|fundamentals?|beginner|intermediate|advanced|expert|proficient|proficiency|knowledge|experience|technologies|tools|frameworks|databases|methodologies|change|control|delivery|support|tracking|reviews?|scripts?|modules?|endpoints?|requirements?|workflows?|benchmark|security|integration|other|none|n\/a|not applicable|etc\.?)$/iu;
const SKILL_SENTENCE = /^(?:i|we|my|our|learning|worked|working as|responsible for|built|developed|managed|maintained|led|implemented|assisted|looking for|references available)\b|^(?:قمت|عملت|مسؤول عن)/iu;
const SKILL_ALIASES: Readonly<Record<string, string>> = {
  'java script': 'JavaScript', javascript: 'JavaScript', 'type script': 'TypeScript', typescript: 'TypeScript',
  html: 'HTML', html5: 'HTML5', css: 'CSS', css3: 'CSS3', sql: 'SQL', 'sql server': 'SQL Server',
  'microsoft sql server': 'SQL Server', 'ms sql server': 'SQL Server', mssql: 'SQL Server',
  'c#': 'C#', 'c sharp': 'C#', 'c++': 'C++', '.net': '.NET', dotnet: '.NET', 'dot net': '.NET',
  'asp.net': 'ASP.NET', 'asp net': 'ASP.NET', 'asp.net core': 'ASP.NET Core', 'asp net core': 'ASP.NET Core',
  'entity framework core': 'Entity Framework Core', 'ef core': 'Entity Framework Core',
  'react.js': 'React', reactjs: 'React', 'nodejs': 'Node.js', 'node.js': 'Node.js', 'next.js': 'Next.js', nextjs: 'Next.js', 'next js': 'Next.js', 'react js': 'React',
  'nest.js': 'NestJS', nestjs: 'NestJS', 'nest js': 'NestJS', fastapi: 'FastAPI', 'fast api': 'FastAPI',
  django: 'Django', pandas: 'Pandas', 'power query': 'Power Query', excel: 'Excel', 'microsoft excel': 'Excel',
  'advanced excel': 'Advanced Excel', 'data cleaning': 'Data Cleaning', 'data extraction': 'Data Extraction',
  hris: 'HRIS', mvc: 'MVC', 't-sql': 'T-SQL', tsql: 'T-SQL', git: 'Git', 'git hub': 'GitHub', github: 'GitHub',
  'power bi': 'Power BI', powerbi: 'Power BI', graphql: 'GraphQL', postgresql: 'PostgreSQL', postgres: 'PostgreSQL',
  mysql: 'MySQL', mongodb: 'MongoDB', openapi: 'OpenAPI', postman: 'Postman',
  'rest api': 'REST API', 'rest apis': 'REST API', rest: 'REST API', 'hl7 v2': 'HL7 v2', 'fhir r4': 'FHIR R4',
  golang: 'Go', 'ci/cd': 'CI/CD', aws: 'AWS', gcp: 'GCP', k8s: 'Kubernetes',
  'amazon web services': 'AWS', 'google cloud platform': 'GCP', 'electronic health records': 'EHR',
  'intensive care unit': 'ICU',
};
const SKILL_ACRONYMS = new Set('API ICU PICU NICU PACS RIS HIS LIS EMR EHR ECG EKG MRI CT DICOM HL7 FHIR BLS ACLS PALS ATLS CPR CPHQ CBAHI SCFHS SOAP ETL DAX OOP HIPAA ICD-10 HR HRIS HCM ATS KPI CRM ERP QA QC UAT SDLC UX UI'.split(' '));

/** Stable display labels and duplicate keys shared by provider intake and recruiter edits. */
export function normalizeResumeSkills(values: readonly unknown[], limit = Infinity): string[] {
  if (limit <= 0) return [];
  const unique = new Map<string, string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const label = value.normalize('NFKC').replace(SKILL_BULLET, '').replace(SKILL_GROUP, '').replace(/\s+/g, ' ').trim();
    if (label.length < 1 || label.length > 80 || /[:：@]/u.test(label) || !/\p{L}/u.test(label)
      || SKILL_SECTION.test(label) || EXCLUDED_SKILL_SECTION.test(label) || WORK_SECTION.test(label)
      || /^(?:none|n\/a|not applicable|other|tools|frameworks|databases|technologies|methodologies)$/iu.test(label)) continue;
    const key = label.toLowerCase();
    const canonical = (Object.hasOwn(SKILL_ALIASES, key) ? SKILL_ALIASES[key] : undefined) ?? label.split(' ').map((word) => {
      if (SKILL_ACRONYMS.has(word.toUpperCase())) return word.toUpperCase();
      return /[A-Z]/.test(word.slice(1)) ? word : word.charAt(0).toUpperCase() + word.slice(1);
    }).join(' ');
    if (!unique.has(canonical.toLowerCase())) unique.set(canonical.toLowerCase(), canonical);
    if (unique.size >= limit) break;
  }
  return [...unique.values()];
}

const KNOWN_SKILL_TERMS = new Set([...KNOWN_SKILLS, ...Object.keys(SKILL_ALIASES)]);
const CANONICAL_KNOWN_SKILLS = new Set(normalizeResumeSkills([...KNOWN_SKILL_TERMS]).map((skill) => skill.toLowerCase()));
const ALIASES_BY_CANONICAL = new Map<string, string[]>();
for (const [alias, canonical] of Object.entries(SKILL_ALIASES)) {
  const key = canonical.toLowerCase();
  if (alias === key) continue;
  const aliases = ALIASES_BY_CANONICAL.get(key) ?? [];
  aliases.push(alias);
  ALIASES_BY_CANONICAL.set(key, aliases);
}

function skillPattern(term: string, flags: string): RegExp {
  return new RegExp('(?<![\\p{L}\\p{M}\\p{N}+#.])' + escapeRegExp(term) + '(?![\\p{L}\\p{M}\\p{N}+#]|\\.[\\p{L}\\p{N}])', flags);
}

const AMBIGUOUS_NARRATIVE_WORDS = new Set(['react', 'express', 'lean', 'rust']);
const SKILL_PATTERNS = [...KNOWN_SKILL_TERMS]
  .filter((skill) => !['r', 'go', 'his', 'rest'].includes(skill))
  .sort((a, b) => b.length - a.length)
  .map((skill) => ({ skill, pattern: skillPattern(skill, 'giu') }));

/** Keep commas within qualifiers, such as Python (FastAPI, Django). */
function splitDetectedSkills(text: string): string[] {
  const entries: string[] = [];
  const openings: Array<{ index: number; closer: string }> = [];
  const matched = new Set<number>();
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '(' || char === '[') openings.push({ index: i, closer: char === '(' ? ')' : ']' });
    else if (char === ')' || char === ']') {
      const opening = openings.pop();
      if (opening?.closer === char) {
        matched.add(opening.index);
        matched.add(i);
      } else openings.length = 0;
    }
  }

  let depth = 0;
  let start = 0;
  let malformed = false;
  const finish = (end: number) => {
    if (!malformed && depth === 0) entries.push(text.slice(start, end).trim());
    malformed = false;
    depth = 0;
    start = end + 1;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '(' || char === '[' || char === ')' || char === ']') {
      if (matched.has(i)) depth += char === '(' || char === '[' ? 1 : -1;
      else malformed = true;
    } else if (depth === 0 && char && (/[,;•▪●|·،؛\t\n]/u.test(char)
      || (char === '/' && /\s/u.test(text[i - 1] ?? '') && /\s/u.test(text[i + 1] ?? '')))) {
      finish(i);
    }
  }
  finish(text.length);
  return entries.filter(Boolean);
}

function detectedLabels(text: string): string[] {
  const labels = splitDetectedSkills(text).flatMap((item) => {
    let label = item.replace(SKILL_BULLET, '').replace(SKILL_GROUP, '').replace(/\s+/gu, ' ').trim();
    if (label.endsWith('.')) label = label.slice(0, -1);
    if (!label || label.length > 100 || UNSPECIFIC_SKILL.test(label) || NON_SKILL_CLAIM.test(label)
      || SKILL_SENTENCE.test(label) || EXCLUDED_SKILL_SECTION.test(label) || WORK_SECTION.test(label)
      || /[:：@!?]|https?:\/\//iu.test(label)
      || label.split(/\s+/u).length > 10) return [];

    const grouped = label.match(/^(.+?)\s*[([]([^()[\]]+)[)\]]$/u);
    const base = grouped?.[1]?.trim();
    const qualifiers = grouped?.[2];
    if (!base || !qualifiers || !KNOWN_SKILL_TERMS.has(base.toLowerCase())) return [label];
    if (/^learning$/iu.test(qualifiers.trim())) return [];

    const details = splitDetectedSkills(qualifiers).filter((entry) =>
      KNOWN_SKILL_TERMS.has(entry.toLowerCase()) || (/^[\p{L}][\p{L}\p{M}\s&/-]+$/u.test(entry) && /\s/u.test(entry)),
    );
    // The parent term supplies context for these otherwise ambiguous labels.
    if (/^(?:microsoft )?excel$/iu.test(base)) {
      if (/\b(?:advanced )?formulas?\b/iu.test(qualifiers)) details.push('Excel Formulas');
      if (/\bdashboards?\b/iu.test(qualifiers)) details.push('Excel Dashboards');
    }
    return [base, ...details.filter((entry) => !UNSPECIFIC_SKILL.test(entry) && !SKILL_SENTENCE.test(entry))];
  });
  return normalizeResumeSkills(labels);
}

export type LanguageRating = 1 | 2 | 3 | 4 | 5;

export const LANGUAGE_LEVEL_LABELS: Readonly<Record<LanguageRating, string>> = {
  1: 'Basic',
  2: 'Elementary',
  3: 'Intermediate',
  4: 'Fluent',
  5: 'Native',
};

const LEVEL_NAME_TO_RATING: ReadonlyArray<[RegExp, LanguageRating]> = [
  [/\b(?:native|bilingual|mother\s*tongue|c2)\b/i, 5],
  [/\b(?:fluent|professional(?:\s+working)?|proficient|advanced|full\s+professional|c1)\b/i, 4],
  [/\b(?:intermediate|conversational|working\s+proficiency|b1|b2)\b/i, 3],
  [/\b(?:elementary|limited|basic\s+working|a2)\b/i, 2],
  [/\b(?:basic|beginner|novice|a1)\b/i, 1],
];

/** Parse a stored language tag like "English (4/5 · Fluent)" or "Arabic (Native)" into name + 1..5 rating. */
export function parseLanguageRating(entry: string): { name: string; rating: LanguageRating | null } {
  const cleaned = entry.replace(/\s+/gu, ' ').trim();
  if (!cleaned) return { name: '', rating: null };

  const numMatch = cleaned.match(/^(.+?)\s*(?:\(|[-–—:]\s*)\s*([1-5])\s*\/\s*5(?:\s*[·•-]\s*[^)]*)?\)?$/i);
  if (numMatch && numMatch[1] && numMatch[2]) {
    return { name: numMatch[1].trim(), rating: Number(numMatch[2]) as LanguageRating };
  }

  const parenMatch = cleaned.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch && parenMatch[1] && parenMatch[2]) {
    for (const [pattern, score] of LEVEL_NAME_TO_RATING) {
      if (pattern.test(parenMatch[2])) {
        return { name: parenMatch[1].trim(), rating: score };
      }
    }
  }

  const dashMatch = cleaned.match(/^(.+?)\s*[-–—:]\s*(.+)$/);
  if (dashMatch && dashMatch[1] && dashMatch[2]) {
    for (const [pattern, score] of LEVEL_NAME_TO_RATING) {
      if (pattern.test(dashMatch[2])) {
        return { name: dashMatch[1].trim(), rating: score };
      }
    }
  }

  return { name: cleaned, rating: null };
}

/** Format a language + optional 1..5 rating cleanly within Candidate.languages varchar(50). */
export function formatLanguageRating(name: string, rating: LanguageRating | null): string {
  const cleanName = name.replace(/\s+/gu, ' ').trim();
  if (!cleanName) return '';
  if (!rating) return cleanName.slice(0, 50);
  const full = `${cleanName} (${rating}/5 · ${LANGUAGE_LEVEL_LABELS[rating]})`;
  if (full.length <= 50) return full;
  const compact = `${cleanName} (${rating}/5)`;
  return compact.length <= 50 ? compact : `${cleanName.slice(0, 44)} (${rating}/5)`;
}

export function cleanAiExtractedSkills(values: readonly unknown[], limit = 40): string[] {
  const candidates = values
    .map((item) => (typeof item === 'string' ? item.replace(/\s+/gu, ' ').trim() : ''))
    .filter((label) => {
      if (!label || label.length > 80) return false;
      if (UNSPECIFIC_SKILL.test(label) || NON_SKILL_CLAIM.test(label) || SKILL_SENTENCE.test(label)) return false;
      if (EXCLUDED_SKILL_SECTION.test(label) || WORK_SECTION.test(label) || SKILL_SECTION.test(label)) return false;
      if (/^(?:development|data and integration|healthcare|delivery and security|qualifications?|responsibilities)$/iu.test(label)) return false;
      if (label.split(/\s+/u).length > 6) return false;
      return true;
    });
  return normalizeResumeSkills(candidates, limit);
}

/** Join continuation lines that wrapped mid-phrase inside a comma-separated skill list. */
function mergeWrappedSkillLines(lines: readonly string[]): string[] {
  const merged: string[] = [];
  for (const raw of lines) {
    const prev = merged.at(-1);
    if (
      prev
      && !/[,;:.)\]/|•▪●]$/u.test(prev)
      && /^[a-z]/u.test(raw)
      && !SKILL_BULLET.test(raw)
      && !SKILL_GROUP.test(raw)
    ) {
      merged[merged.length - 1] = `${prev} ${raw}`;
    } else {
      merged.push(raw);
    }
  }
  return merged;
}

export function extractResumeSkills(text: string, providerSkills: readonly unknown[] = [], includeNarrative = true): string[] {
  const declared: string[] = [];
  const evidence: string[] = [];
  const excluded: string[] = [];
  let section: 'skills' | 'evidence' | 'excluded' = 'evidence';
  let skillLines: string[] = [];
  const flushSkillLines = () => {
    for (const label of detectedLabels(mergeWrappedSkillLines(skillLines).join('\n'))) declared.push(label);
    skillLines = [];
  };
  for (const raw of text.slice(0, 50_000).normalize('NFKC').split(/\r?\n/)) {
    const line = raw.replace(SKILL_BULLET, '').trim();
    if (!line) continue;
    const heading = line.match(SKILL_SECTION);
    if (heading) {
      flushSkillLines();
      section = 'skills';
      const inline = line.slice(heading[0].length).replace(/^\s*[:：–—-]\s*/u, '');
      if (inline) skillLines.push(inline);
      continue;
    }
    if (EXCLUDED_SKILL_SECTION.test(line) || WORK_SECTION.test(line)) {
      flushSkillLines();
      section = EXCLUDED_SKILL_SECTION.test(line) ? 'excluded' : 'evidence';
    }
    if (section === 'skills') {
      skillLines.push(line);
      if (NON_SKILL_CLAIM.test(line)) excluded.push(line);
    } else if (section === 'excluded' || /[@]|https?:\/\//iu.test(line)) {
      excluded.push(line);
    } else {
      for (const clause of line.split(/[!?;]+|\.(?=\s|$)|\s+(?:but|however|although)\s+|,\s*(?=(?:currently learning|no experience|(?:i\s+)?have no experience)\b)/iu)) {
        if (NON_SKILL_CLAIM.test(clause)) excluded.push(clause);
        else if (WORK_EVIDENCE.test(clause)) evidence.push(clause);
        else excluded.push(clause);
      }
    }
  }
  flushSkillLines();

  const evidenceText = evidence.join('\n');
  const excludedText = excluded.join('\n');
  const providerLabels = providerSkills.flatMap((item) => typeof item === 'string' ? detectedLabels(item) : [])
    .filter((label) => {
      const key = label.toLowerCase();
      const patterns = [label, ...(ALIASES_BY_CANONICAL.get(key) ?? [])].map((term) => skillPattern(term, 'iu'));
      return patterns.some((pattern) => pattern.test(evidenceText))
        || (!patterns.some((pattern) => pattern.test(excludedText)) && (!text.trim() || CANONICAL_KNOWN_SKILLS.has(key)));
    });

  if (!includeNarrative) return normalizeResumeSkills([...declared, ...providerLabels]);
  const covered = new Uint8Array(evidenceText.length);
  const found: { skill: string; start: number }[] = [];
  for (const { skill, pattern } of SKILL_PATTERNS) {
    for (const match of evidenceText.matchAll(pattern)) {
      if (AMBIGUOUS_NARRATIVE_WORDS.has(skill) && match[0] === skill) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (covered.subarray(start, end).includes(1)) continue;
      covered.fill(1, start, end);
      found.push({ skill, start });
    }
  }
  return normalizeResumeSkills([...declared, ...providerLabels, ...found.sort((a, b) => a.start - b.start).map((item) => item.skill)], 40);
}

export const KNOWN_CERTIFICATIONS_LIST = [
  'SCFHS Consultant License', 'SCFHS Specialist License', 'SCFHS Registered Nurse', 'SCFHS Pharmacist',
  'Saudi Commission for Health Specialties (SCFHS)', 'SCFHS Verified',
  'American Board Certified', 'Arab Board of Health Specializations',
  'Fellow of the Royal College of Surgeons (FRCS)', 'Member of the Royal College of Physicians (MRCP)',
  'Basic Life Support (BLS)', 'Advanced Cardiac Life Support (ACLS)',
  'Pediatric Advanced Life Support (PALS)', 'Advanced Trauma Life Support (ATLS)',
  'Neonatal Resuscitation Program (NRP)', 'Certified Professional in Healthcare Quality (CPHQ)',
  'Certified in Infection Control (CIC)', 'JCI Quality Certified', 'Lean Six Sigma Black Belt',
  'PMP', 'Scrum Master', 'AWS Certified Solutions Architect', 'Microsoft Certified',
];

export const KNOWN_LANGUAGES = [
  'Arabic', 'English', 'French', 'German', 'Spanish', 'Mandarin', 'Hindi', 'Bengali',
  'Portuguese', 'Russian', 'Japanese', 'Turkish', 'Italian', 'Korean', 'Urdu', 'Dutch',
];

export const KNOWN_CITIES = [
  'Cairo', 'Alexandria', 'Giza', 'Riyadh', 'Jeddah', 'Dammam', 'Khobar', 'Mecca', 'Medina',
  'Dubai', 'Abu Dhabi', 'Sharjah', 'Doha', 'Kuwait City', 'Manama', 'Muscat', 'Amman', 'Beirut',
  'London', 'New York', 'Toronto', 'Berlin', 'Paris', 'Amsterdam', 'Singapore', 'Sydney', 'Melbourne', 'Istanbul',
];

export const KNOWN_COUNTRIES = [
  'Egypt', 'Saudi Arabia', 'KSA', 'United Arab Emirates', 'UAE', 'Qatar', 'Kuwait', 'Bahrain',
  'Oman', 'Jordan', 'Lebanon', 'United Kingdom', 'UK', 'United States', 'USA', 'Canada',
  'Germany', 'France', 'Australia', 'Turkey', 'India', 'Pakistan',
];

const EXPERIENCE_HEADING = /^(?:experience|(?:professional|work|employment|career|relevant)\s+(?:experience|history)|employment)[\s:–—-]*$/iu;
const OTHER_CV_SECTION = /^(?:(?:technical|core|professional)\s+skills|(?:professional|career)\s+summary|skills|education|projects|certifications|languages|training|references|awards|volunteer(?:ing| experience)?|publications|interests)[\s:–—-]*$/iu;
const EMPLOYMENT_DATE = String.raw`(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+)?(?:0?[1-9]/|1[0-2]/)?(?:19|20)\d{2}(?:-(?:0[1-9]|1[0-2])(?:-[0-3]\d)?)?`;
const EMPLOYMENT_PERIOD = new RegExp(String.raw`\b(${EMPLOYMENT_DATE})\s*(?:[-–—]|\bto\b)\s*(present|current|now|ongoing|${EMPLOYMENT_DATE})\b`, 'iu');
const PRESENT_JOB = /^(?:present|current|now|ongoing)$/iu;
const TITLE_LABEL = /^(?:(?:current|job)\s+)?(?:title|position|role)\s*:\s*/iu;
const EMPLOYER_LABEL = /^(?:(?:current|previous)\s+)?(?:employer|company|organization|workplace|at)\s*:\s*/iu;
const WORK_HEADER_SEPARATOR = /\s*\|\s*|\s+[•·–—-]\s+|\s+at\s+/iu;

export function isResumeJobTitle(value: string): boolean {
  const words = value.trim().split(/\s+/);
  if (!value || words.length > 9 || /[.!?;@\d]/u.test(value)) return false;
  const last = normalizeRoleWord(words.at(-1) ?? '');
  return ROLE_WORDS.has(last) || KNOWN_TITLES.some((title) => title.toLowerCase() === value.toLowerCase());
}

function extractLatestEmployment(lines: string[], fullName: string): { title?: string; company?: string } {
  const workLines: string[] = [];
  let inExperience = false;
  for (const line of lines) {
    if (EXPERIENCE_HEADING.test(line)) {
      inExperience = true;
    } else if (OTHER_CV_SECTION.test(line)) {
      inExperience = false;
    } else if (inExperience) {
      workLines.push(line);
    }
  }

  const usableEmployer = (value: string): boolean => {
    const lower = value.toLowerCase();
    return value.length >= 2 && value.length <= 100 && /\p{L}/u.test(value) &&
      !/[!?;@/]/u.test(value) && !TITLE_LABEL.test(value) && !isResumeJobTitle(value) &&
      !/\b(?:19|20)\d{2}\b/u.test(value) &&
      !/^(?:[-•*]|https?:|worked\b|built\b|developed\b|managed\b|responsible\b)/iu.test(value) &&
      lower !== fullName.toLowerCase() && !EXPERIENCE_HEADING.test(value) && !OTHER_CV_SECTION.test(value) &&
      !KNOWN_CITIES.some((city) => lower === city.toLowerCase() || lower.startsWith(`${city.toLowerCase()},`)) &&
      !KNOWN_COUNTRIES.some((country) => lower === country.toLowerCase());
  };

  const timestamp = (date: string | undefined) => Date.parse(date ?? '') || 0;
  const dateTextRemoved = (line: string) => line.replace(EMPLOYMENT_PERIOD, '').replace(/^[\s,|:()–—-]+|[\s,|:()–—-]+$/gu, '');
  const namePrefix = new RegExp(`^${escapeRegExp(fullName)}\\s+`, 'iu');
  const source = workLines.length ? workLines : lines.slice(0, 12);
  const entries = source.flatMap((line, index) => {
    if (/^[-•*]\s/.test(line)) return [];
    const parts = dateTextRemoved(line).split(WORK_HEADER_SEPARATOR).map((part) => part.trim()).filter(Boolean);
    const titleAt = parts.findIndex((part) => !EMPLOYER_LABEL.test(part) &&
      (TITLE_LABEL.test(part) || isResumeJobTitle(part.replace(namePrefix, ''))));
    if (titleAt < 0) return [];
    const title = (parts[titleAt] ?? '').replace(namePrefix, '').replace(TITLE_LABEL, '').trim();
    if (!title) return [];
    const next = source[index + 1] ?? '';
    const afterNext = source[index + 2] ?? '';
    const nextEmployer = dateTextRemoved(next).split(WORK_HEADER_SEPARATOR)[0]?.trim() ?? '';
    const dateOnNext = next.match(EMPLOYMENT_PERIOD);
    const dateOnThird = usableEmployer(nextEmployer) || EMPLOYER_LABEL.test(nextEmployer) ? afterNext.match(EMPLOYMENT_PERIOD) : null;
    const period = line.match(EMPLOYMENT_PERIOD) ?? dateOnNext ?? dateOnThird;
    const namedCompany = parts
      .filter((_, i) => i !== titleAt)
      .map((part) => part.replace(EMPLOYER_LABEL, '').trim())
      .find(usableEmployer);
    const adjacentCompany = EMPLOYER_LABEL.test(nextEmployer) || (workLines.length && (dateOnNext || dateOnThird))
      ? nextEmployer.replace(EMPLOYER_LABEL, '').trim()
      : '';
    const company = namedCompany || (usableEmployer(adjacentCompany) ? adjacentCompany : undefined);
    if (!workLines.length && !period && !namedCompany && !EMPLOYER_LABEL.test(nextEmployer)) return [];
    return [{ title, company, current: PRESENT_JOB.test(period?.[2] ?? ''), start: timestamp(period?.[1]), end: timestamp(period?.[2]) }];
  });

  const latest = entries.sort((a, b) =>
    Number(b.current) - Number(a.current) || b.end - a.end || b.start - a.start)[0];
  if (latest) return { title: latest.title, ...(latest.company ? { company: latest.company } : {}) };

  const explicitCompany = lines.slice(0, 15).find((line) => EMPLOYER_LABEL.test(line));
  const company = explicitCompany?.replace(EMPLOYER_LABEL, '').trim();
  return company && usableEmployer(company) ? { company } : {};
}

/**
 * Parse structured candidate information from document raw text
 */
export function extractCandidateFromText(text: string, fallbackFileName: string): ExtractedCandidate {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const textLower = text.toLowerCase();

  // 1. Extract Email
  const emailMatch = text.match(EMAIL_REGEX);
  const email = emailMatch ? emailMatch[0].trim().toLowerCase() : undefined;

  // 2. Extract Phone
  const phoneMatch = text.match(PHONE_REGEX);
  let phone = phoneMatch ? phoneMatch[0].trim() : undefined;
  if (phone && phone.length < 7) phone = undefined;

  // 3. Extract Name from top lines
  const nameCandidates: string[] = [];
  for (const line of lines.slice(0, 20)) {
    const lower = line.toLowerCase();
    const isHeader = HEADER_BLACKLIST.some((b) => lower === b || lower.startsWith(`${b}:`) || lower.startsWith(`${b} -`));
    if (isHeader) continue;

    // A labelled name can share a contact line; inspect it before skipping email/phone lines.
    const labelledName = extractNameCandidate(line);
    if (labelledName && /(?:name|candidate|full name)\s*[:|-]/iu.test(line)) {
      nameCandidates.push(labelledName);
      break;
    }

    if (lower.includes('@') || lower.includes('phone:') || lower.includes('email:') || lower.includes('http')) continue;

    const candidate = extractNameCandidate(line);
    if (candidate) {
      nameCandidates.push(candidate);
      break;
    }
  }

  const fileNameCandidate = extractNameCandidate(
    fallbackFileName.replace(/\.[^/.]+$/, '').replace(/[-_]+/g, ' '),
  );
  let fullName = nameCandidates[0] || fileNameCandidate || 'Candidate Profile';

  fullName = fullName.replace(/^(?:dr|doctor|prof|professor|eng|nurse|mr|mrs|ms)\b\.?\s*/iu, '').trim();

  const nameParts = fullName.split(/\s+/).filter(Boolean);
  const firstName = nameParts[0] || 'Candidate';
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : 'Applicant';

  // 4. Extract Job Title / Position
  let title: string | undefined;
  // Check from top lines (first 15 lines)
  for (const line of lines.slice(0, 15)) {
    const lower = line.toLowerCase();
    const matchedKnown = KNOWN_TITLES.find((t) => {
      const tLow = t.toLowerCase();
      return (
        lower === tLow ||
        lower.startsWith(`${tLow} `) ||
        lower.startsWith(`${tLow}|`) ||
        lower.startsWith(`${tLow} -`) ||
        lower.includes(` ${tLow} `) ||
        lower.includes(` ${tLow}|`) ||
        lower.includes(` ${tLow} -`)
      );
    });
    if (matchedKnown) {
      title = matchedKnown;
      break;
    }
    const titlePrefixMatch = line.match(/(?:title|position|role|headline|current role)\s*[:|-]\s*([a-zA-Z\s/&-]+)/i);
    if (titlePrefixMatch?.[1] && titlePrefixMatch[1].trim().length > 2) {
      title = titlePrefixMatch[1].trim();
      break;
    }
  }

  // If still no title, inspect filename for title cues
  if (!title) {
    const fileLower = fallbackFileName.toLowerCase().replace(/[-_]+/g, ' ');
    const matchedFileTitle = KNOWN_TITLES.find((t) => fileLower.includes(t.toLowerCase()));
    if (matchedFileTitle) {
      title = matchedFileTitle;
    }
  }

  const employment = extractLatestEmployment(lines, fullName);
  title = employment.title ?? title;
  const currentCompany = employment.company;

  // 6. Extract Experience Years
  let experienceYears: number | undefined;
  const expMatch = textLower.match(/(\d+)(?:\+| years?)(?: of)? experience/i) || textLower.match(/experience\s*[:|-]?\s*(\d+)\+?\s*years?/i);
  if (expMatch && expMatch[1]) {
    const parsedExp = parseInt(expMatch[1], 10);
    if (parsedExp > 0 && parsedExp <= 40) experienceYears = parsedExp;
  }

  // If no explicit number, calculate from year spans in text (e.g. 2018 - 2024, 2019 - Present, Jan 2020 – Dec 2021)
  if (experienceYears === undefined) {
    const monthPattern = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s*';
    const yearMatches = Array.from(
      text.matchAll(
        new RegExp(
          `(?:${monthPattern})?(19\\d\\d|20\\d\\d)\\s*[-–—to]+\\s*(?:${monthPattern})?(19\\d\\d|20\\d\\d|present|current|now)`,
          'gi',
        ),
      ),
    );
    if (yearMatches.length > 0) {
      let earliestYear = 2026;
      const currentYear = new Date().getFullYear();
      for (const m of yearMatches) {
        const startStr = m[1];
        if (!startStr) continue;
        const start = parseInt(startStr, 10);
        if (start < earliestYear && start >= 1990) {
          earliestYear = start;
        }
      }
      if (earliestYear < currentYear) {
        experienceYears = Math.min(35, currentYear - earliestYear);
      }
    }
  }

  // 7. Extract Location
  let location: string | undefined;
  for (const city of KNOWN_CITIES) {
    if (textLower.includes(city.toLowerCase())) {
      const country = KNOWN_COUNTRIES.find((c) => textLower.includes(c.toLowerCase()));
      location = country ? `${city}, ${country}` : city;
      break;
    }
  }
  if (!location) {
    for (const line of lines.slice(0, 15)) {
      const lower = line.toLowerCase();
      if (lower.startsWith('location:') || lower.startsWith('address:') || lower.startsWith('city:')) {
        const parts = line.split(':');
        if (parts[1]) {
          location = parts[1].trim();
          break;
        }
      }
    }
  }

  const skills = extractResumeSkills(text);

  // 9. Extract Education
  let education: string | undefined;
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (lower.match(/\b(bachelor|master|b\.sc|m\.sc|phd|diploma|bba|mba|degree|faculty of|university|college|institute)\b/i)) {
      if (line.length >= 5 && line.length <= 100 && !lower.includes('experience')) {
        education = line;
        break;
      }
    }
  }

  // 10. Extract Languages
  const languages: string[] = [];
  for (const lang of KNOWN_LANGUAGES) {
    if (textLower.includes(lang.toLowerCase())) {
      languages.push(lang);
    }
  }

  // 11. Extract Certifications (Section parse + Dictionary scan)
  const certSet = new Set<string>();
  let inCertSection = false;
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (lower === 'certifications' || lower === 'certificates' || lower === 'courses & licenses' || lower === 'licenses & credentials') {
      inCertSection = true;
      continue;
    }
    if (inCertSection) {
      if (lower.match(/^(experience|education|skills|projects|languages|work history)/)) {
        break;
      }
      if (line.length > 3 && line.length < 80) certSet.add(line.trim());
    }
  }

  // Scan for known high-value certifications throughout the document
  for (const knownCert of KNOWN_CERTIFICATIONS_LIST) {
    const escaped = knownCert.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?:^|[^a-zA-Z0-9#+])${escaped}(?:$|[^a-zA-Z0-9#+])`, 'i');
    if (regex.test(text)) {
      certSet.add(knownCert);
    }
  }
  // Check for common acronyms (SCFHS, BLS, ACLS, ATLS, PALS, CPHQ, MRCP, FRCS)
  if (/\bscfhs\b/i.test(text)) certSet.add('SCFHS License / Registration');
  if (/\bacls\b/i.test(text)) certSet.add('ACLS Certified');
  if (/\bbls\b/i.test(text)) certSet.add('BLS Certified');
  if (/\bpals\b/i.test(text)) certSet.add('PALS Certified');
  if (/\batls\b/i.test(text)) certSet.add('ATLS Certified');
  if (/\bcphq\b/i.test(text)) certSet.add('CPHQ Certified');
  if (/\bmrcp\b/i.test(text)) certSet.add('MRCP Credentialed');
  if (/\bfrcs\b/i.test(text)) certSet.add('FRCS Credentialed');

  const certifications = Array.from(certSet).slice(0, 10);

  // 12. Extract Summary / Bio
  let summary: string | undefined;
  let inSummarySection = false;
  const summaryLines: string[] = [];
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (lower === 'summary' || lower === 'professional summary' || lower === 'profile' || lower === 'about me' || lower === 'executive summary') {
      inSummarySection = true;
      continue;
    }
    if (inSummarySection) {
      if (lower.match(/^(?:(?:technical|core|professional|key|clinical|work)\s+)?(?:experience|education|skills|competencies|projects|languages|certifications|work history)/)) {
        break;
      }
      summaryLines.push(line);
      if (summaryLines.length >= 4) break;
    }
  }
  if (summaryLines.length > 0) {
    summary = summaryLines.join(' ');
  }

  // 13. Extract Work Experience Responsibilities & Projects
  const responsibilities: string[] = [];
  let inExpSection = false;
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (lower.match(/^(work experience|experience|employment history|work history|professional experience)\b/i)) {
      inExpSection = true;
      continue;
    }
    if (inExpSection) {
      if (lower.match(/^(education|skills|certifications|languages|references|personal details)\b/i)) {
        break;
      }
      const trimmed = line.trim();
      if (trimmed.startsWith('•') || trimmed.startsWith('-') || trimmed.startsWith('▪') || trimmed.startsWith('*') || (trimmed.length > 20 && trimmed.length < 250)) {
        const cleaned = trimmed.replace(/^[•▪*–—\s-]+/, '').trim();
        if (cleaned.length >= 20 && !responsibilities.includes(cleaned)) {
          responsibilities.push(cleaned);
          if (responsibilities.length >= 20) break;
        }
      }
    }
  }

  // 14. Clinical Subspecialty & Domain Detection
  const { domain: clinicalDomain, subspecialties, confidence: aiSummaryConfidence, keyHighlights } =
    detectClinicalDomain(skills, title, certifications, text, experienceYears ?? 0);

  // 15. Auto-generate AI Summary if missing or too brief
  const finalTitle = title || undefined;
  if (!summary || summary.trim().length < 40) {
    summary = generateAISummary({
      firstName,
      lastName,
      title: finalTitle,
      experienceYears,
      clinicalDomain,
      subspecialties,
      skills,
      certifications,
      education,
      currentCompany,
    });
  }

  return {
    firstName,
    lastName,
    email,
    phone,
    title: finalTitle,
    currentCompany,
    experienceYears,
    location,
    skills,
    education,
    languages: languages.length > 0 ? languages : [],
    certifications,
    summary,
    clinicalDomain,
    subspecialties,
    aiSummaryConfidence,
    keyHighlights,
    responsibilities: responsibilities.length > 0 ? responsibilities : undefined,
    rawText: text.slice(0, 25000),
    parserSource: 'legacy',
    parsingQuality: firstName && lastName && (email || phone) ? 'medium' : 'low',
  };
}
