-- RecruitFlow Full Workflow Redesign (Additive Migration)
-- Adds referral tracking, CV intake info requests, offer send events & decline reasons,
-- compliance owner/notes, joining postponement history, vacancy-wide blockers,
-- genuine candidate outreach events, and screening master-data catalogs.

ALTER TABLE "vacancies"
  ADD COLUMN IF NOT EXISTS "blockerReason" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "blockerOwnerId" UUID,
  ADD COLUMN IF NOT EXISTS "blockerNextAction" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "blockerTargetDate" DATE,
  ADD COLUMN IF NOT EXISTS "blockerUpdatedAt" TIMESTAMPTZ(6);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vacancies_blockerOwnerId_fkey') THEN
    ALTER TABLE "vacancies"
      ADD CONSTRAINT "vacancies_blockerOwnerId_fkey"
      FOREIGN KEY ("blockerOwnerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "candidates"
  ADD COLUMN IF NOT EXISTS "referrerName" VARCHAR(120);

ALTER TABLE "applications"
  ADD COLUMN IF NOT EXISTS "referrerName" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "infoRequestedAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "infoRequestNote" VARCHAR(500);

ALTER TABLE "offer_versions"
  ADD COLUMN IF NOT EXISTS "declineReason" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "declinedAt" TIMESTAMPTZ(6);

ALTER TABLE "compliance_requirements"
  ADD COLUMN IF NOT EXISTS "ownerUserId" UUID,
  ADD COLUMN IF NOT EXISTS "verificationNote" VARCHAR(500);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'compliance_requirements_ownerUserId_fkey') THEN
    ALTER TABLE "compliance_requirements"
      ADD CONSTRAINT "compliance_requirements_ownerUserId_fkey"
      FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "offer_send_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "offerId" UUID NOT NULL,
  "offerVersionId" UUID NOT NULL,
  "channel" VARCHAR(20) NOT NULL,
  "templateId" UUID,
  "proposedJoiningDate" TIMESTAMPTZ(6),
  "sentById" UUID,
  "sentAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "offer_send_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "offer_send_events_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "offer_send_events_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "offer_send_events_offerVersionId_fkey" FOREIGN KEY ("offerVersionId") REFERENCES "offer_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "offer_send_events_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "offer_send_events_organizationId_sentAt_idx" ON "offer_send_events"("organizationId", "sentAt");
CREATE INDEX IF NOT EXISTS "offer_send_events_offerVersionId_sentAt_idx" ON "offer_send_events"("offerVersionId", "sentAt");

CREATE TABLE IF NOT EXISTS "joining_postponements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "hiringCaseId" UUID NOT NULL,
  "previousDate" TIMESTAMPTZ(6),
  "newDate" TIMESTAMPTZ(6) NOT NULL,
  "reason" VARCHAR(500),
  "postponedById" UUID,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "joining_postponements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "joining_postponements_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "joining_postponements_hiringCaseId_fkey" FOREIGN KEY ("hiringCaseId") REFERENCES "hiring_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "joining_postponements_postponedById_fkey" FOREIGN KEY ("postponedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "joining_postponements_hiringCaseId_createdAt_idx" ON "joining_postponements"("hiringCaseId", "createdAt");

CREATE TABLE IF NOT EXISTS "candidate_outreaches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "candidateId" UUID NOT NULL,
  "vacancyId" UUID,
  "channel" VARCHAR(40) NOT NULL,
  "note" VARCHAR(500),
  "invitedById" UUID,
  "invitedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "candidate_outreaches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "candidate_outreaches_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "candidate_outreaches_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "candidate_outreaches_vacancyId_fkey" FOREIGN KEY ("vacancyId") REFERENCES "vacancies"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "candidate_outreaches_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "candidate_outreaches_organizationId_invitedAt_idx" ON "candidate_outreaches"("organizationId", "invitedAt");
CREATE INDEX IF NOT EXISTS "candidate_outreaches_candidateId_vacancyId_idx" ON "candidate_outreaches"("candidateId", "vacancyId");

-- Idempotent master-data catalog seeding for screening & candidate sources across all organizations.
INSERT INTO "master_data_values" ("id", "organizationId", "category", "code", "name", "status", "version", "createdAt", "updatedAt")
SELECT gen_random_uuid(), o."id", v.category, v.code, v.name, 'Active', 1, now(), now()
FROM "organizations" o
CROSS JOIN (VALUES
  ('candidate-sources', 'LINKEDIN', 'LinkedIn'),
  ('candidate-sources', 'REFERRAL', 'Referral'),
  ('candidate-sources', 'JOB_BOARD', 'Job Board'),
  ('candidate-sources', 'DIRECT', 'Direct Application'),
  ('candidate-sources', 'AGENCY', 'Agency'),
  ('candidate-sources', 'INTERNAL', 'Internal'),
  ('screening-methods', 'PHONE', 'Phone'),
  ('screening-methods', 'VIDEO', 'Video'),
  ('screening-methods', 'IN_PERSON', 'In person'),
  ('screening-methods', 'WHATSAPP', 'WhatsApp'),
  ('screening-methods', 'EMAIL', 'Email'),
  ('screening-outcomes', 'PASSED', 'Passed'),
  ('screening-outcomes', 'ON_HOLD', 'On Hold'),
  ('screening-outcomes', 'FAILED', 'Failed'),
  ('screening-next-actions', 'MOVE_TO_INTERVIEW', 'Move to interview'),
  ('screening-next-actions', 'KEEP_IN_SCREENING', 'Keep in screening'),
  ('screening-next-actions', 'REQUEST_INFO', 'Request information'),
  ('screening-next-actions', 'DO_NOT_PROCEED', 'Do not proceed')
) AS v(category, code, name)
ON CONFLICT DO NOTHING;
