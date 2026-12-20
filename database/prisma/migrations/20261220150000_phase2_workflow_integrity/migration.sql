-- Phase 2: Workflow integrity additive columns & safe backfills (R4, R5, R6, R7, R8, R9)

-- 1. PipelineStage.behaviorCode
ALTER TABLE "pipeline_stages"
  ADD COLUMN IF NOT EXISTS "behaviorCode" VARCHAR(40);

UPDATE "pipeline_stages"
SET "behaviorCode" = CASE
  WHEN "isHiredStage" = true
    OR LOWER(TRIM("stageType")) IN ('joined', 'hired')
    OR LOWER(TRIM("name")) IN ('joined', 'hired')
    THEN 'Joined'
  WHEN LOWER(TRIM("name")) = 'rejected'
    OR LOWER(TRIM("stageType")) = 'rejected'
    THEN 'Rejected'
  WHEN LOWER(TRIM("name")) IN ('withdrawn', 'declined')
    OR LOWER(TRIM("stageType")) IN ('withdrawn', 'declined')
    THEN 'Withdrawn'
  WHEN LOWER(TRIM("stageType")) = 'exit'
    THEN 'Rejected'
  WHEN LOWER(TRIM("stageType")) = 'pre-hire'
    OR LOWER(REGEXP_REPLACE(TRIM("name"), '[_-]+', ' ', 'g')) = 'pre hire'
    THEN 'Pre-Hire'
  WHEN LOWER(TRIM("stageType")) = 'offer'
    OR LOWER(TRIM("name")) = 'offer'
    THEN 'Offer'
  WHEN LOWER(TRIM("stageType")) = 'assessment'
    OR LOWER(TRIM("name")) ~ '(assessment|skills test|test)'
    THEN 'Assessment'
  WHEN LOWER(TRIM("stageType")) = 'interview'
    OR LOWER(TRIM("name")) ~ '(interview|panel)'
    THEN 'Interview'
  WHEN LOWER(TRIM("stageType")) = 'screening'
    OR LOWER(TRIM("name")) ~ '^screen'
    THEN 'Screening'
  WHEN LOWER(TRIM("stageType")) = 'applied'
    OR LOWER(TRIM("name")) = 'applied'
    THEN 'Applied'
  ELSE 'Custom'
END
WHERE "behaviorCode" IS NULL;

-- Ensure existing screening-outcomes master data rows carry canonical behaviorCode in metadata
UPDATE "master_data_values"
SET "metadata" = COALESCE("metadata", '{}'::jsonb) || jsonb_build_object(
  'behaviorCode',
  CASE
    WHEN UPPER(TRIM(COALESCE("code", ''))) IN ('PASSED', 'PASS') OR LOWER(TRIM("name")) = 'passed' THEN 'PASSED'
    WHEN UPPER(TRIM(COALESCE("code", ''))) IN ('FAILED', 'FAIL') OR LOWER(TRIM("name")) = 'failed' THEN 'FAILED'
    WHEN UPPER(TRIM(COALESCE("code", ''))) IN ('INFO_REQUESTED', 'INFORMATION_REQUESTED') OR LOWER(TRIM("name")) LIKE '%information%' THEN 'INFO_REQUESTED'
    WHEN UPPER(TRIM(COALESCE("code", ''))) IN ('HOLD', 'ON_HOLD') OR LOWER(TRIM("name")) LIKE '%hold%' THEN 'HOLD'
    ELSE NULL
  END
)
WHERE "category" = 'screening-outcomes'
  AND ("metadata" IS NULL OR NOT ("metadata" ? 'behaviorCode'))
  AND (
    UPPER(TRIM(COALESCE("code", ''))) IN ('PASSED', 'PASS', 'FAILED', 'FAIL', 'INFO_REQUESTED', 'INFORMATION_REQUESTED', 'HOLD', 'ON_HOLD')
    OR LOWER(TRIM("name")) IN ('passed', 'failed', 'on hold', 'hold', 'information requested')
  );

-- 2. ScreeningLog.salaryPeriod & idempotencyKey
ALTER TABLE "screening_logs"
  ADD COLUMN IF NOT EXISTS "salaryPeriod" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "idempotencyKey" VARCHAR(100);

CREATE UNIQUE INDEX IF NOT EXISTS "screening_logs_organizationId_applicationId_idempotencyKey_key"
  ON "screening_logs"("organizationId", "applicationId", "idempotencyKey");

-- 3. Application reopen tracking
ALTER TABLE "applications"
  ADD COLUMN IF NOT EXISTS "reopenedAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "reopenedById" UUID,
  ADD COLUMN IF NOT EXISTS "reopenEvidenceVerified" BOOLEAN NOT NULL DEFAULT false;

-- 4. OfferVersion.lockVersion
ALTER TABLE "offer_versions"
  ADD COLUMN IF NOT EXISTS "lockVersion" INTEGER NOT NULL DEFAULT 1;
