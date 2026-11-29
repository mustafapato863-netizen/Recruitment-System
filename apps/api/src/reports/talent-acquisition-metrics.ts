import type { TalentAcquisitionMetrics } from '@recruitflow/contracts';

interface Branch {
  name: string;
  country?: string | null;
  city?: string | null;
}

interface ApplicationEvidence {
  candidateId: string;
  vacancyId: string;
  appliedAt: Date;
  stage: string;
  vacancy: {
    branch: Branch | null;
    position: { title: string } | null;
    department: string | null;
    vacancyRequest: { department: { name: string } | null } | null;
  };
  primaryRecruiter: { id: string; displayName: string } | null;
  statusHistory: Array<{ fromStage?: string | null; toStage: string; createdAt: Date }>;
  interviews: Array<{ interviewType: string; stageContext: string | null; status: string; scheduledStart: Date }>;
  screeningLogs: Array<{ screenedAt: Date }>;
  offers: Array<{ versions: Array<{ sentAt: Date | null; sendDates: Date[] }> }>;
  hiringCase: { status: string; actualJoiningDate: Date | null } | null;
}

interface OutreachEvidence {
  candidateId: string;
  vacancyId: string | null;
  invitedById: string | null;
  invitedBy: { displayName: string } | null;
  invitedAt: Date;
}

const CLOSED = new Set(['Joined', 'Rejected', 'Withdrawn']);
const OPEN = new Set(['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire']);
const HR_INTERVIEWS = new Set(['HR', 'Behavioral', 'Screening']);
type StageCounts = [number, number, number, number, number];

const TECHNICAL_INTERVIEWS = new Set(['Technical', 'Managerial']);

function entityOf(branch: Branch | null): { entity: string; country: string | null } {
  const country = branch?.country?.toUpperCase() ?? null;
  if (country === 'ARE' || country === 'UAE') {
    const place = [branch?.city, branch?.name].filter(Boolean).join(' ');
    for (const city of ['Dubai', 'Sharjah', 'Ajman']) {
      if (new RegExp(`\\b${city}\\b`, 'i').test(place)) return { country: 'ARE', entity: city };
    }
    if (/\bmental health\b/i.test(branch?.name ?? '')) return { country: 'ARE', entity: 'Dubai' };
    return { country: 'ARE', entity: branch?.name || 'Unassigned UAE entity' };
  }
  return { country, entity: branch?.name || 'Unassigned entity' };
}

function stageAt(app: ApplicationEvidence, cutoff: Date): string | null {
  let previous: ApplicationEvidence['statusHistory'][number] | undefined;
  let following: typeof previous;
  for (const event of app.statusHistory ?? []) {
    if (event.createdAt < cutoff) {
      if (!previous || event.createdAt >= previous.createdAt) previous = event;
    } else if (!following || event.createdAt < following.createdAt) {
      following = event;
    }
  }
  return previous?.toStage ?? following?.fromStage ?? (app.stage === 'Applied' ? 'Applied' : null);
}

function firstOnOrAfter(values: Array<Date | null>, start: Date, cutoff: Date) {
  let first: Date | null = null;
  for (const value of values) {
    if (value && value >= start && value < cutoff && (!first || value < first)) first = value;
  }
  return first;
}

function tallyStages(counts: StageCounts, app: ApplicationEvidence, start: Date, cutoff: Date) {
  const qualifying = (app.interviews ?? []).filter((i) => i.status === 'Completed' && i.stageContext !== 'Pre-Hire');
  const screening = firstOnOrAfter([
    ...(app.screeningLogs ?? []).map((log) => log.screenedAt),
    ...qualifying.filter((i) => HR_INTERVIEWS.has(i.interviewType)).map((i) => i.scheduledStart),
  ], start, cutoff);
  if (!screening) return;
  counts[1] += 1;

  const technical = firstOnOrAfter(
    qualifying.filter((i) => TECHNICAL_INTERVIEWS.has(i.interviewType)).map((i) => i.scheduledStart),
    screening,
    cutoff,
  );
  if (!technical) return;
  counts[2] += 1;

  const sent = firstOnOrAfter((app.offers ?? []).flatMap((o) =>
    (o.versions ?? []).flatMap((version) => [version.sentAt, ...(version.sendDates ?? [])])), technical, cutoff);
  if (!sent) return;
  counts[3] += 1;

  const join = app.hiringCase?.actualJoiningDate;
  if (app.hiringCase?.status === 'Joined' && join && join >= sent && join < cutoff) counts[4] += 1;
}

export function buildTalentAcquisitionMetrics(
  applications: ApplicationEvidence[],
  outreach: OutreachEvidence[],
  range: { from: Date; to: Date },
  now: Date,
): TalentAcquisitionMetrics {
  const joins = new Map<string, TalentAcquisitionMetrics['joinsByPosition'][number]>();
  const recruiterJoins = new Map<string, TalentAcquisitionMetrics['joinsByRecruiterAndEntity'][number]>();
  const pipeline = new Map<string, TalentAcquisitionMetrics['pipeline']['byEntity'][number]>();
  const funnels = new Map<string, { recruiter: string; invited: StageCounts; applied: StageCounts }>();
  const matches = new Map<string, ApplicationEvidence>();
  const historical = range.to <= now;
  const cutoff = historical ? range.to : now;
  let active = 0;
  let unknownStage = 0;

  const bucketFor = (id: string | null | undefined, recruiter: string) => {
    const key = id || '';
    const row: { recruiter: string; invited: StageCounts; applied: StageCounts } = funnels.get(key) ?? { recruiter, invited: [0, 0, 0, 0, 0], applied: [0, 0, 0, 0, 0] };
    funnels.set(key, row);
    return row;
  };

  for (const app of applications) {
    const { entity, country } = entityOf(app.vacancy.branch);
    const owner = app.primaryRecruiter;
    const recruiter = owner?.displayName || 'Unassigned';
    const joinedAt = app.hiringCase?.actualJoiningDate;
    if (app.hiringCase?.status === 'Joined' && joinedAt && joinedAt >= range.from && joinedAt < cutoff) {
      const position = app.vacancy.position?.title || 'Unspecified role';
      const department = app.vacancy.vacancyRequest?.department?.name || app.vacancy.department || 'Unassigned department';
      const key = JSON.stringify([country, entity, department, position]);
      const row = joins.get(key) ?? { country, entity, department, position, joins: 0 };
      row.joins += 1;
      joins.set(key, row);

      const recruiterKey = JSON.stringify([country, entity, owner?.id]);
      const recruiterRow = recruiterJoins.get(recruiterKey) ?? { entity, recruiter, joins: 0 };
      recruiterRow.joins += 1;
      recruiterJoins.set(recruiterKey, recruiterRow);
    }

    if (app.appliedAt >= cutoff) continue;
    const stage = historical ? stageAt(app, cutoff) : app.stage;
    if (!stage || (!OPEN.has(stage) && !CLOSED.has(stage))) unknownStage += 1;
    if (stage && OPEN.has(stage)) {
      active += 1;
      const key = JSON.stringify([entity, owner?.id]);
      const row = pipeline.get(key) ?? { entity, recruiter, active: 0 };
      row.active += 1;
      pipeline.set(key, row);
    }

    if (app.candidateId && app.vacancyId && owner?.id) {
      matches.set(JSON.stringify([app.candidateId, app.vacancyId, owner.id]), app);
    }
    if (app.appliedAt >= range.from) {
      const counts = bucketFor(owner?.id, recruiter).applied;
      counts[0] += 1;
      tallyStages(counts, app, app.appliedAt, cutoff);
    }
  }

  const firstInvites = new Map<string, OutreachEvidence>();
  for (const invitation of outreach) {
    if (!invitation.invitedById || invitation.invitedAt < range.from || invitation.invitedAt >= cutoff) continue;
    const key = JSON.stringify([invitation.candidateId, invitation.vacancyId, invitation.invitedById]);
    const previous = firstInvites.get(key);
    if (!previous || invitation.invitedAt < previous.invitedAt) firstInvites.set(key, invitation);
  }
  for (const [key, invitation] of firstInvites) {
    const app = matches.get(key);
    const counts = bucketFor(invitation.invitedById, invitation.invitedBy?.displayName || app?.primaryRecruiter?.displayName || 'Assigned recruiter').invited;
    counts[0] += 1;
    if (app) tallyStages(counts, app, invitation.invitedAt, cutoff);
  }

  const recruiterFunnels: TalentAcquisitionMetrics['recruiterFunnels'] = [];
  for (const row of funnels.values()) {
    const basis = row.invited[0] ? 'outreach' : 'applications';
    const counts = basis === 'outreach' ? row.invited : row.applied;
    const labels = [basis === 'outreach' ? 'Recorded invitations' : 'Applications', 'HR screening', 'Technical interview', 'Offer sent', 'Actual join'];
    recruiterFunnels.push({
      recruiter: row.recruiter,
      basis,
      stages: counts.map((count, i) => {
        const previous = counts[i - 1];
        return { label: labels[i]!, count, fromPreviousPct: previous ? Math.round(100 * count / previous) : null };
      }),
    });
  }
  return {
    joinsByPosition: [...joins.values()].sort((a, b) => a.entity.localeCompare(b.entity) || a.department.localeCompare(b.department) || a.position.localeCompare(b.position)),
    joinsByRecruiterAndEntity: [...recruiterJoins.values()].sort((a, b) => a.recruiter.localeCompare(b.recruiter) || a.entity.localeCompare(b.entity)),
    recruiterFunnels: recruiterFunnels.sort((a, b) => a.recruiter.localeCompare(b.recruiter)),
    pipeline: { asOf: cutoff.toISOString(), historical, active, unknownStage, byEntity: [...pipeline.values()].sort((a, b) => a.entity.localeCompare(b.entity) || a.recruiter.localeCompare(b.recruiter)) },
  };
}
