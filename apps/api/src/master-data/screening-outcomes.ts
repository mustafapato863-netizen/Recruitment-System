import type { Prisma } from '@recruitflow/database';
import {
  resolveScreeningOutcomeBehavior,
  type ScreeningOutcomeBehavior,
} from '@recruitflow/validation';

export function enrichScreeningOutcomeMetadata(record: {
  code?: string | null;
  name?: string | null;
  metadata?: unknown;
}): Record<string, unknown> | null {
  const existing =
    record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
      ? { ...(record.metadata as Record<string, unknown>) }
      : {};
  const behavior = resolveScreeningOutcomeBehavior({
    code: record.code ?? null,
    name: record.name ?? null,
    metadata: existing,
  });
  if (behavior && !existing.behaviorCode) {
    existing.behaviorCode = behavior;
  }
  return Object.keys(existing).length > 0 ? existing : null;
}

export async function resolveScreeningOutcome(
  db: Pick<Prisma.TransactionClient, 'masterDataValue'>,
  organizationId: string,
  rawOutcome: string,
): Promise<{
  storedName: string;
  code: string | null;
  behaviorCode: ScreeningOutcomeBehavior | null;
}> {
  const trimmed = rawOutcome.trim();
  const rows = await db.masterDataValue.findMany({
    where: { organizationId, category: 'screening-outcomes', status: 'Active' },
    select: { code: true, name: true, metadata: true },
  });

  const lower = trimmed.toLowerCase();
  const direct = rows.find(
    (r) =>
      r.name.trim().toLowerCase() === lower ||
      (r.code && r.code.trim().toLowerCase() === lower) ||
      resolveScreeningOutcomeBehavior(r) === resolveScreeningOutcomeBehavior(trimmed),
  );

  if (direct) {
    return {
      storedName: direct.name,
      code: direct.code,
      behaviorCode: resolveScreeningOutcomeBehavior(direct),
    };
  }

  return {
    storedName: trimmed,
    code: null,
    behaviorCode: resolveScreeningOutcomeBehavior(trimmed),
  };
}
