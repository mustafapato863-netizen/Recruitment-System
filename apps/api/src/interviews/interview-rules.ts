import { BadRequestException } from '@nestjs/common';
import type { MissingScorecardItem, WorkflowBehaviorCode } from '@recruitflow/contracts';
import { inferStageBehaviorCode } from '@recruitflow/validation';

/**
 * B5 (v2 §7 "Link is a room URL"): an interview has an online room (https URL
 * on an allowlisted meeting host) or a physical room (text). One is required.
 *
 * INTERVIEW_ROOM_HOSTS: comma-separated hosts; "*.example.com" also matches subdomains.
 * Default: Microsoft Teams, Zoom, Google Meet, Webex.
 */
export const DEFAULT_ROOM_HOSTS = [
  'teams.microsoft.com',
  'teams.live.com',
  'zoom.us',
  '*.zoom.us',
  'meet.google.com',
  'webex.com',
  '*.webex.com',
];

export function roomHostsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.INTERVIEW_ROOM_HOSTS?.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  return raw && raw.length ? raw : DEFAULT_ROOM_HOSTS;
}

export function hostAllowed(host: string, allowlist: string[]): boolean {
  const h = host.toLowerCase();
  return allowlist.some((entry) => (entry.startsWith('*.') ? h.endsWith(entry.slice(1)) && h !== entry.slice(2) : h === entry));
}

export function validateInterviewRoom(
  input: { locationUrl?: string | null | undefined; roomName?: string | null | undefined },
  allowlist: string[] = roomHostsFromEnv(),
): { locationUrl: string | null; roomName: string | null } {
  const url = input.locationUrl?.trim() || null;
  const room = input.roomName?.trim() || null;
  // Ticket 12: interview room link and physical room are optional; validate URL format/host only when provided.
  if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BadRequestException({ code: 'ROOM_URL_INVALID', message: 'The meeting link is not a valid URL.' });
    }
    if (parsed.protocol !== 'https:') {
      throw new BadRequestException({ code: 'ROOM_URL_NOT_HTTPS', message: 'The meeting link must use https.' });
    }
    if (parsed.username || parsed.password || !hostAllowed(parsed.hostname, allowlist)) {
      throw new BadRequestException({
        code: 'ROOM_URL_HOST_NOT_ALLOWED',
        message: `The meeting link must be on an approved meeting host (${allowlist.join(', ')}).`,
      });
    }
  }
  return { locationUrl: url, roomName: room };
}

/** B5: scorecard state for API responses. isLocked is derived (Submitted), not stored. */
export function scorecardState(sc: {
  status: string;
  revision: number;
  previousRevisionId: string | null;
  revisedById: string | null;
  revisionReason: string | null;
  submittedAt: Date | null;
  createdAt: Date;
}) {
  return {
    status: sc.status as 'Draft' | 'Submitted',
    revision: sc.revision,
    previousRevisionId: sc.previousRevisionId,
    revisedById: sc.revisedById,
    revisionReason: sc.revisionReason,
    // TODO(E3): remove isLocked once Frontend reads `status` (kept as a derived, read-only mirror of Submitted).
    isLocked: sc.status === 'Submitted',
    submittedAt: (sc.submittedAt ?? sc.createdAt).toISOString(),
  };
}

export interface InterviewTypeCatalogReader {
  masterDataValue?: {
    findMany?: (args: {
      where: { organizationId: string; category: string; status: string };
      select: { name: true; code: true };
    }) => Promise<Array<{ name: string; code: string | null }>>;
  };
  pipelineStage?: {
    findMany?: (args: {
      where: { status: { not: string }; template: { organizationId: string; isDefault: boolean; status: { not: string } } };
      select: { name: true; stageType: true; behaviorCode: true };
    }) => Promise<Array<{ name: string; stageType: string; behaviorCode?: string | null }>>;
  };
}

/**
 * Validates and canonicalizes an interview type against the organization's active
 * Master Data `interview-types` catalog when configured. Preserves an unchanged
 * historical type on edit and allows standard scheduling if the catalog is not seeded.
 */
export async function resolveActiveInterviewType(
  prisma: InterviewTypeCatalogReader,
  organizationId: string,
  rawType: string,
  options?: { allowUnchanged?: string | null },
): Promise<string> {
  const trimmed = typeof rawType === 'string' ? rawType.trim() : '';
  if (!trimmed) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      field: 'interviewType',
      message: 'Choose an interview type.',
    });
  }
  if (options?.allowUnchanged && options.allowUnchanged.trim().toLowerCase() === trimmed.toLowerCase()) {
    return options.allowUnchanged.trim();
  }
  const findMany = prisma.masterDataValue?.findMany;
  if (!findMany) return trimmed;
  const configured = await findMany({
    where: { organizationId, category: 'interview-types', status: 'Active' },
    select: { name: true, code: true },
  });
  if (configured.length === 0) return trimmed;
  const lowered = trimmed.toLowerCase();
  const matched = configured.find(
    (item) => item.name.trim().toLowerCase() === lowered || (item.code && item.code.trim().toLowerCase() === lowered),
  );
  if (matched) return matched.name.trim();

  if (prisma.pipelineStage?.findMany) {
    const stages = await prisma.pipelineStage.findMany({
      where: {
        status: { not: 'Archived' },
        template: { organizationId, isDefault: true, status: { not: 'Archived' } },
      },
      select: { name: true, stageType: true, behaviorCode: true },
    });
    const stageMatch = stages.find((s) => {
      const behavior = inferStageBehaviorCode(s);
      return (behavior === 'Interview' || behavior === 'Assessment') && s.name.trim().toLowerCase() === lowered;
    });
    if (stageMatch) return stageMatch.name.trim();
  }

  throw new BadRequestException({
    code: 'VALIDATION_ERROR',
    field: 'interviewType',
    message: `"${trimmed}" is not an active interview type.`,
  });
}

export interface PipelineStageRoundInput {
  id: string;
  name: string;
  stageType?: string | null;
  behaviorCode?: string | null;
  sortOrder?: number;
  status?: string;
  isHiredStage?: boolean;
}

export interface PipelineInterviewRound {
  stageId: string;
  stageName: string;
  behaviorCode: 'Interview' | 'Assessment';
  roundKey: string;
  isGenericSingleRound: boolean;
}

export interface InterviewReadinessInput {
  id: string;
  title: string;
  interviewType: string;
  stageContext?: string | null;
  status: string;
  scheduledStart: Date;
  scheduledEnd: Date;
  attendees: Array<{ userId: string; response?: string | null; user?: { displayName?: string | null } | null }>;
  scorecards: Array<{ interviewerId: string; status: string }>;
}

export interface NoShowResolutionRecord {
  interviewId: string;
  resolution: 'Reschedule' | 'Proceed' | 'Reject';
  decisionNotes: string;
}

export interface InterviewReadinessEvaluation {
  readyForOffer: boolean;
  missingScorecards: MissingScorecardItem[];
  missingRounds: PipelineInterviewRound[];
  unresolvedNoShows: Array<{ interviewId: string; title: string; roundName: string; scheduledStart: string }>;
  rounds: Array<{
    stageId: string;
    stageName: string;
    behaviorCode: WorkflowBehaviorCode;
    complete: boolean;
    interviewCount: number;
    missingScorecardCount: number;
  }>;
  activeInterviewCount: number;
  cancelledInterviewCount: number;
  noShowInterviewCount: number;
}

const NO_SHOW_NOTE_REGEX = /^\[No-show Decision:([^:\]]+):(Reschedule|Proceed|Reject)\]\s*(.+)$/i;

export function parseNoShowDecisionNote(content: string): NoShowResolutionRecord | null {
  const match = NO_SHOW_NOTE_REGEX.exec(content.trim());
  if (!match) return null;
  const [, interviewId, resolution, decisionNotes] = match;
  if (!interviewId || !resolution || !decisionNotes?.trim()) return null;
  const canonical =
    resolution.toLowerCase() === 'reschedule'
      ? 'Reschedule'
      : resolution.toLowerCase() === 'reject'
        ? 'Reject'
        : 'Proceed';
  return {
    interviewId: interviewId.trim(),
    resolution: canonical,
    decisionNotes: decisionNotes.trim(),
  };
}

export function formatNoShowDecisionNote(
  interviewId: string,
  resolution: 'Reschedule' | 'Proceed' | 'Reject',
  decisionNotes: string,
): string {
  return `[No-show Decision:${interviewId}:${resolution}] ${decisionNotes.trim()}`;
}

export function normalizeRoundToken(raw: string): string {
  const stripped = raw
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\b(?:interview|round|stage|panel)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped === 'human resources' || stripped === 'people' || stripped === 'hr') return 'hr';
  if (stripped === 'tech' || stripped === 'technical') return 'technical';
  if (stripped === 'behavioural' || stripped === 'behavioral') return 'behavioral';
  if (stripped === 'manager' || stripped === 'hiring manager' || stripped === 'managerial') return 'managerial';
  if (stripped === 'exec' || stripped === 'executive') return 'executive';
  if (stripped === 'skills test' || stripped === 'practical assessment' || stripped === 'technical assessment') return 'assessment';
  return stripped;
}

export function resolvePipelineInterviewRounds(
  stages: readonly PipelineStageRoundInput[],
): PipelineInterviewRound[] {
  const active = [...stages]
    .filter((s) => s.status !== 'Archived' && s.status !== 'Inactive')
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const offerOrLaterIdx = active.findIndex((s) => {
    const b = inferStageBehaviorCode({
      name: s.name,
      stageType: s.stageType,
      behaviorCode: s.behaviorCode,
      isHiredStage: s.isHiredStage,
    });
    return b === 'Offer' || b === 'Pre-Hire' || b === 'Joined';
  });

  const preOfferStages = offerOrLaterIdx >= 0 ? active.slice(0, offerOrLaterIdx) : active;
  const interviewStages = preOfferStages
    .map((s) => ({
      stage: s,
      behaviorCode: inferStageBehaviorCode({
        name: s.name,
        stageType: s.stageType,
        behaviorCode: s.behaviorCode,
        isHiredStage: s.isHiredStage,
      }),
    }))
    .filter(
      (entry): entry is { stage: PipelineStageRoundInput; behaviorCode: 'Interview' | 'Assessment' } =>
        entry.behaviorCode === 'Interview' || entry.behaviorCode === 'Assessment',
    );

  const isSingleGeneric =
    interviewStages.length === 1 &&
    interviewStages[0]!.behaviorCode === 'Interview' &&
    normalizeRoundToken(interviewStages[0]!.stage.name) === '';

  return interviewStages.map(({ stage, behaviorCode }) => ({
    stageId: stage.id,
    stageName: stage.name,
    behaviorCode,
    roundKey: normalizeRoundToken(stage.name) || (behaviorCode === 'Assessment' ? 'assessment' : 'interview'),
    isGenericSingleRound: isSingleGeneric,
  }));
}

export function doesInterviewMatchRound(
  interview: Pick<InterviewReadinessInput, 'interviewType' | 'title' | 'stageContext'>,
  round: PipelineInterviewRound,
): boolean {
  if (interview.stageContext === 'Pre-Hire') return false;
  if (round.isGenericSingleRound) return true;

  const typeLower = interview.interviewType.trim().toLowerCase();
  const stageLower = round.stageName.trim().toLowerCase();
  if (typeLower === stageLower) return true;

  const typeToken = normalizeRoundToken(interview.interviewType);
  if (typeToken && typeToken === round.roundKey) return true;
  if (round.behaviorCode === 'Assessment' && typeToken === 'assessment') return true;
  if (round.roundKey === 'hr' && (typeToken === 'hr' || typeToken === 'behavioral')) return true;

  if (interview.title && interview.title.trim().toLowerCase().includes(stageLower)) {
    return true;
  }

  return false;
}

export function evaluateInterviewReadiness(input: {
  stages?: readonly PipelineStageRoundInput[];
  interviews: readonly InterviewReadinessInput[];
  noShowResolutions?: readonly NoShowResolutionRecord[];
}): InterviewReadinessEvaluation {
  const stageInterviews = input.interviews.filter((iv) => iv.stageContext !== 'Pre-Hire');
  const cancelledInterviews = stageInterviews.filter((iv) => iv.status === 'Cancelled');
  const noShowInterviews = stageInterviews.filter((iv) => iv.status === 'No-show');
  const activeInterviews = stageInterviews.filter((iv) => iv.status !== 'Cancelled' && iv.status !== 'No-show');
  const rounds = resolvePipelineInterviewRounds(input.stages ?? []);

  const resolutionsByInterview = new Map<string, NoShowResolutionRecord>();
  for (const res of input.noShowResolutions ?? []) {
    resolutionsByInterview.set(res.interviewId, res);
  }

  const missingScorecards: MissingScorecardItem[] = [];
  let hasActiveWithoutSubmitted = false;

  const specificRounds = rounds.filter((r) => !r.isGenericSingleRound && r.roundKey !== 'interview');
  const genericRounds = rounds.filter((r) => r.isGenericSingleRound || r.roundKey === 'interview');
  const interviewsForRound = (
    round: PipelineInterviewRound,
    pool: readonly InterviewReadinessInput[],
  ): InterviewReadinessInput[] => {
    if (round.isGenericSingleRound) return [...pool];
    if (round.roundKey !== 'interview') {
      return pool.filter((iv) => doesInterviewMatchRound(iv, round));
    }
    return pool.filter((iv) => !specificRounds.some((sr) => doesInterviewMatchRound(iv, sr)));
  };

  const roundLabelFor = (iv: InterviewReadinessInput): string => {
    const matchedSpecific = specificRounds.find((r) => doesInterviewMatchRound(iv, r));
    if (matchedSpecific) return matchedSpecific.stageName;
    if (genericRounds[0]) return genericRounds[0].stageName;
    return iv.interviewType;
  };

  for (const iv of activeInterviews) {
    const activeAttendees = iv.attendees.filter((a) => a.response !== 'Removed');
    const submittedIds = new Set(
      iv.scorecards.filter((sc) => sc.status === 'Submitted').map((sc) => sc.interviewerId),
    );
    const roundName = roundLabelFor(iv);
    for (const att of activeAttendees) {
      if (!submittedIds.has(att.userId)) {
        missingScorecards.push({
          interviewId: iv.id,
          interviewTitle: iv.title,
          roundName,
          scheduledEnd: iv.scheduledEnd.toISOString(),
          interviewerId: att.userId,
          interviewerName: att.user?.displayName ?? 'Interviewer',
          scorecardRoute: `/v2/interviews/${iv.id}/scorecard`,
        });
      }
    }
    if (activeAttendees.length === 0 || submittedIds.size === 0) {
      hasActiveWithoutSubmitted = true;
    }
  }

  const isNoShowResolvedByActive = (ns: InterviewReadinessInput): boolean => {
    const matchedSpecific = specificRounds.find((r) => doesInterviewMatchRound(ns, r));
    if (matchedSpecific) {
      return activeInterviews.some((active) => doesInterviewMatchRound(active, matchedSpecific));
    }
    if (genericRounds.length > 0) {
      return interviewsForRound(genericRounds[0]!, activeInterviews).length > 0;
    }
    return activeInterviews.some(
      (active) => normalizeRoundToken(active.interviewType) === normalizeRoundToken(ns.interviewType),
    );
  };

  const unresolvedNoShows: Array<{ interviewId: string; title: string; roundName: string; scheduledStart: string }> = [];
  let hasExplicitProceedNoShow = false;

  for (const ns of noShowInterviews) {
    const resolution = resolutionsByInterview.get(ns.id);
    const resolvedByReschedule = isNoShowResolvedByActive(ns);
    const resolvedByProceed = resolution?.resolution === 'Proceed';
    if (resolvedByProceed) {
      hasExplicitProceedNoShow = true;
    }
    if (!resolvedByReschedule && !resolvedByProceed) {
      unresolvedNoShows.push({
        interviewId: ns.id,
        title: ns.title,
        roundName: roundLabelFor(ns),
        scheduledStart: ns.scheduledStart.toISOString(),
      });
    }
  }

  const missingRounds: PipelineInterviewRound[] = [];
  const roundSummaries: InterviewReadinessEvaluation['rounds'] = [];

  for (const round of rounds) {
    const roundActive = interviewsForRound(round, activeInterviews);
    const roundNoShows = interviewsForRound(round, noShowInterviews);
    const roundProceed = roundNoShows.some((ns) => resolutionsByInterview.get(ns.id)?.resolution === 'Proceed');
    const roundActiveIds = new Set(roundActive.map((iv) => iv.id));
    const roundMissingCount = missingScorecards.filter((m) => roundActiveIds.has(m.interviewId)).length;
    const roundHasSubmitted = roundActive.some((iv) => iv.scorecards.some((sc) => sc.status === 'Submitted'));
    const roundUnresolvedNoShow = roundNoShows.some(
      (ns) => unresolvedNoShows.some((u) => u.interviewId === ns.id),
    );

    const complete =
      !roundUnresolvedNoShow &&
      ((roundActive.length > 0 && roundMissingCount === 0 && roundHasSubmitted) ||
        (roundActive.length === 0 && roundProceed));

    if (roundActive.length === 0 && !roundProceed && !roundUnresolvedNoShow) {
      missingRounds.push(round);
    }

    roundSummaries.push({
      stageId: round.stageId,
      stageName: round.stageName,
      behaviorCode: round.behaviorCode,
      complete,
      interviewCount: roundActive.length,
      missingScorecardCount: roundMissingCount,
    });
  }

  const readyForOffer =
    missingScorecards.length === 0 &&
    missingRounds.length === 0 &&
    unresolvedNoShows.length === 0 &&
    !hasActiveWithoutSubmitted &&
    (activeInterviews.length > 0 || hasExplicitProceedNoShow);

  return {
    readyForOffer,
    missingScorecards,
    missingRounds,
    unresolvedNoShows,
    rounds: roundSummaries,
    activeInterviewCount: activeInterviews.length,
    cancelledInterviewCount: cancelledInterviews.length,
    noShowInterviewCount: noShowInterviews.length,
  };
}
