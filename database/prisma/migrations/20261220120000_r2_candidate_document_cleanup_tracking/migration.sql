-- R2: Candidate document blob cleanup tracking for reliable post-anonymization removal and worker retries.
-- Additive only: nullable/defaulted columns and one partial-friendly index.

ALTER TABLE "candidate_documents"
  ADD COLUMN "cleanupStatus" VARCHAR(20) NOT NULL DEFAULT 'None',
  ADD COLUMN "cleanupAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cleanupLastError" TEXT,
  ADD COLUMN "cleanedUpAt" TIMESTAMPTZ(6),
  ADD COLUMN "pendingCleanupStorageKey" VARCHAR(500);

CREATE INDEX "candidate_documents_cleanupStatus_cleanupAttempts_idx"
  ON "candidate_documents"("cleanupStatus", "cleanupAttempts");
