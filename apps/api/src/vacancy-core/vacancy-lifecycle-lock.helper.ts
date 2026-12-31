import { Prisma } from '@recruitflow/database';

export interface LifecycleLockResult {
  requestId: string | null;
  vacancyIds: string[];
}

type RawQueryableTx = {
  $queryRaw?: <T = unknown>(query: Prisma.Sql) => Promise<T>;
  vacancy?: {
    findFirst?: (args: {
      where: { id: string; organizationId: string };
      select: { id: true; vacancyRequestId: true };
    }) => Promise<{ id: string; vacancyRequestId: string } | null>;
  };
  application?: {
    findFirst?: (args: {
      where: { id: string; organizationId: string };
      select: {
        id: true;
        vacancyId: true;
        vacancy: { select: { vacancyRequestId: true } };
      };
    }) => Promise<{
      id: string;
      vacancyId: string;
      vacancy: { vacancyRequestId: string };
    } | null>;
  };
};

/**
 * Ensures lifecycle locking runs real PostgreSQL SELECT ... FOR UPDATE statements.
 * Isolated unit-test mocks without $queryRaw are allowed only inside a test runner;
 * outside tests, a missing $queryRaw fails loudly instead of silently skipping locks.
 */
function canRunRawLocks(tx: Prisma.TransactionClient): boolean {
  const candidate = tx as unknown as RawQueryableTx;
  if (typeof candidate.$queryRaw === 'function') {
    return true;
  }
  if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
    return false;
  }
  throw new Error('Lifecycle row locking requires a PostgreSQL Prisma transaction client ($queryRaw).');
}

/**
 * Canonical required lock acquisition order across lifecycle and scheduling writers:
 * 1. vacancy_requests (FOR UPDATE)
 * 2. vacancies (FOR UPDATE, ordered by id ASC)
 * 3. applications (FOR UPDATE, ordered by id ASC — locked by lockVacancyLifecycleByApplication)
 * 4. interviews (FOR UPDATE, by id — locked by InterviewsService.updateInterview)
 * 5. Interview slot advisory locks (pg_advisory_xact_lock, sorted lexicographically via lockInterviewSlots)
 * 6. code_sequences row lock (nextInterviewCode(tx))
 *
 * Invariant: lockInterviewSlots (step 5) MUST NEVER be acquired before lifecycle row locks (steps 1-3)
 * or interview row locks (step 4). Callers MUST re-read authoritative state after acquiring these locks
 * under PostgreSQL READ COMMITTED. lockVacancyLifecycleByApplication assumes application.vacancyId and
 * vacancy.vacancyRequestId do not change concurrently (no reparenting writer exists).
 */
export async function lockVacancyLifecycleByRequest(
  tx: Prisma.TransactionClient,
  organizationId: string,
  requestId: string,
): Promise<LifecycleLockResult> {
  if (!canRunRawLocks(tx)) {
    return { requestId, vacancyIds: [] };
  }
  const rawTx = tx as unknown as Required<Pick<RawQueryableTx, '$queryRaw'>>;
  const reqRows = await rawTx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "vacancy_requests" WHERE "id" = ${requestId}::uuid AND "organizationId" = ${organizationId}::uuid FOR UPDATE`,
  );
  const vacRows = await rawTx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "vacancies" WHERE "vacancyRequestId" = ${requestId}::uuid AND "organizationId" = ${organizationId}::uuid ORDER BY "id" ASC FOR UPDATE`,
  );
  return {
    requestId: reqRows[0]?.id ?? null,
    vacancyIds: vacRows.map((row) => row.id),
  };
}

/**
 * Resolves the owning vacancy request without locking descendants first, then acquires
 * locks in canonical order (vacancy_requests -> vacancies).
 */
export async function lockVacancyLifecycleByVacancy(
  tx: Prisma.TransactionClient,
  organizationId: string,
  vacancyId: string,
): Promise<LifecycleLockResult> {
  if (!canRunRawLocks(tx)) {
    return { requestId: null, vacancyIds: [vacancyId] };
  }
  const candidate = tx as unknown as RawQueryableTx;
  if (typeof candidate.vacancy?.findFirst !== 'function') {
    throw new Error('Lifecycle row locking requires tx.vacancy.findFirst.');
  }
  const row = await candidate.vacancy.findFirst({
    where: { id: vacancyId, organizationId },
    select: { id: true, vacancyRequestId: true },
  });
  if (!row) {
    return { requestId: null, vacancyIds: [] };
  }
  return lockVacancyLifecycleByRequest(tx, organizationId, row.vacancyRequestId);
}

/**
 * Resolves parent lifecycle IDs via a preliminary non-locking read, acquires
 * vacancy_requests -> vacancies -> applications FOR UPDATE locks in canonical order,
 * and returns the locked parent IDs. Callers must re-read application, vacancy, and
 * request state after locking.
 */
export async function lockVacancyLifecycleByApplication(
  tx: Prisma.TransactionClient,
  organizationId: string,
  applicationId: string,
): Promise<LifecycleLockResult> {
  if (!canRunRawLocks(tx)) {
    return { requestId: null, vacancyIds: [] };
  }
  const candidate = tx as unknown as RawQueryableTx;
  if (typeof candidate.application?.findFirst !== 'function') {
    throw new Error('Lifecycle row locking requires tx.application.findFirst.');
  }
  const app = await candidate.application.findFirst({
    where: { id: applicationId, organizationId },
    select: {
      id: true,
      vacancyId: true,
      vacancy: { select: { vacancyRequestId: true } },
    },
  });
  if (!app?.vacancy?.vacancyRequestId) {
    return { requestId: null, vacancyIds: [] };
  }
  const locked = await lockVacancyLifecycleByRequest(tx, organizationId, app.vacancy.vacancyRequestId);
  const rawTx = tx as unknown as Required<Pick<RawQueryableTx, '$queryRaw'>>;
  await rawTx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "applications" WHERE "id" = ${applicationId}::uuid AND "organizationId" = ${organizationId}::uuid FOR UPDATE`,
  );
  return locked;
}
