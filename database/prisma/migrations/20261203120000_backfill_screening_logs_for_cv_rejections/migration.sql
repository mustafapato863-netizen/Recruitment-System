-- Backfill screening logs for CV/application rejections made directly from Applied or Screening
-- without an explicit screening log entry, excluding administrative/candidate-initiated closures.
INSERT INTO "screening_logs" (
  "id",
  "organizationId",
  "applicationId",
  "screenerId",
  "outcome",
  "notes",
  "salaryCurrency",
  "method",
  "evidence_source",
  "next_step",
  "screenedAt",
  "createdAt"
)
SELECT DISTINCT ON (h."applicationId")
  gen_random_uuid(),
  a."organizationId",
  h."applicationId",
  h."changedById",
  'Failed',
  COALESCE(NULLIF(BTRIM(h."reason"), ''), NULLIF(BTRIM(a."rejectionReason"), ''), 'Rejected during CV review'),
  'SAR',
  'CV Review',
  'CV / Application Review',
  'Do not proceed',
  h."createdAt",
  h."createdAt"
FROM "application_status_histories" h
INNER JOIN "applications" a ON a."id" = h."applicationId"
WHERE h."toStage" = 'Rejected'
  AND h."fromStage" IN ('Applied', 'Screening')
  AND h."changedById" IS NOT NULL
  AND COALESCE(LOWER(BTRIM(h."reason")), '') NOT IN (
    'requisition cancelled',
    'declined offer',
    'withdrawn by candidate',
    'position filled'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "screening_logs" s
    WHERE s."applicationId" = h."applicationId"
      AND s."outcome" <> '__discarded__'
  )
ORDER BY h."applicationId", h."createdAt" DESC;
