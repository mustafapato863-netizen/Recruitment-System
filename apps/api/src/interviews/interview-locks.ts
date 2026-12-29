import type { Prisma } from '@recruitflow/database';

export interface InterviewLockTarget {
  organizationId: string;
  attendeeUserIds: readonly string[];
  applicationId?: string;
  title?: string;
}

/**
 * Normalizes an interview title for advisory lock key equality.
 * Collapses internal whitespace and lowercases so casing/spacing variations
 * serialize on the same lock key.
 */
export function normalizeInterviewLockTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Builds deterministic, lexicographically sorted advisory lock keys shared
 * across manual interview creation, rescheduling, and candidate self-scheduling.
 * Sorting prevents deadlocks when concurrent requests lock overlapping panels.
 */
export function buildInterviewLockKeys(target: InterviewLockTarget): string[] {
  const keys: string[] = [];
  if (target.applicationId && target.title) {
    keys.push(
      `interview:app:${target.organizationId}:${target.applicationId}:${normalizeInterviewLockTitle(target.title)}`,
    );
  }
  for (const attendeeUserId of new Set(target.attendeeUserIds)) {
    if (attendeeUserId) {
      keys.push(`interview:interviewer:${target.organizationId}:${attendeeUserId}`);
    }
  }
  return keys.sort();
}

/**
 * Acquires transaction-scoped PostgreSQL advisory locks for the target
 * application+title and interviewer panel so concurrent conflict/duplicate
 * checks cannot race under READ COMMITTED.
 */
export async function lockInterviewSlots(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  target: InterviewLockTarget,
): Promise<void> {
  const lockKeys = buildInterviewLockKeys(target);
  for (const lockKey of lockKeys) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
  }
}
