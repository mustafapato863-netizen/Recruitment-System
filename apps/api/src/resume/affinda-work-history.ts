import { isResumeJobTitle } from '../../../../packages/validation/src/resume-parser';

export interface AffindaWorkExperience {
  id?: string | null;
  jobTitle?: string | null;
  organization?: string | null;
  isCurrent?: boolean | null;
  jobDescription?: string | null;
  description?: string | null;
  dates?: {
    startDate?: string | null;
    endDate?: string | null;
    isCurrent?: boolean | null;
  } | null;
  dateRange?: {
    start?: { date?: string | null; raw?: string | null } | null;
    end?: { date?: string | null; raw?: string | null; current?: boolean | null } | null;
    isCurrent?: boolean | null;
  } | null;
}

export function affindaWorkIdentity(entry: AffindaWorkExperience) {
  const title = entry.jobTitle?.trim() || undefined;
  const company = entry.organization?.trim() || undefined;
  if (!title && company && /\s/.test(company) && isResumeJobTitle(company)) {
    return { title: company, company: undefined };
  }
  return { title, company: title && title.toLowerCase() === company?.toLowerCase() ? undefined : company };
}

function currentRank(entry: AffindaWorkExperience): number {
  const flags = [entry.dateRange?.end?.current, entry.dateRange?.isCurrent, entry.isCurrent, entry.dates?.isCurrent];
  const end = entry.dateRange?.end?.date || entry.dates?.endDate || entry.dateRange?.end?.raw;
  if (flags.includes(true) || /^(?:present|current|now|ongoing)$/iu.test(end?.trim() ?? '')) return 2;
  if (flags.includes(false) || end) return 0;
  return entry.dateRange?.start?.date || entry.dates?.startDate ? 1 : 0;
}

export function affindaWorkDates(entry: AffindaWorkExperience) {
  return {
    isCurrent: currentRank(entry) > 0,
    startDate: entry.dateRange?.start?.date || entry.dates?.startDate || undefined,
    endDate: entry.dateRange?.end?.date || entry.dates?.endDate || undefined,
  };
}

export function latestAffindaEmployment(work: AffindaWorkExperience[]) {
  const timestamp = (date: string | undefined) => Date.parse(date ?? '') || 0;
  return work.map((entry) => {
    const { startDate, endDate } = affindaWorkDates(entry);
    return { entry, rank: currentRank(entry), start: timestamp(startDate), end: timestamp(endDate) };
  }).sort((a, b) => b.rank - a.rank || b.end - a.end || b.start - a.start)[0]?.entry;
}
