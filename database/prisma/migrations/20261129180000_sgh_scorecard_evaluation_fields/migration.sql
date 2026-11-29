ALTER TABLE "interview_scorecards"
  ADD COLUMN "hr_evidence" TEXT,
  ADD COLUMN "hr_comments" TEXT,
  ADD COLUMN "hr_recommendation" VARCHAR(60),
  ADD COLUMN "technical_recommendation" VARCHAR(60),
  ADD COLUMN "technical_notes" TEXT,
  ADD COLUMN "development_areas" TEXT,
  ADD COLUMN "final_decision" VARCHAR(60),
  ADD COLUMN "further_validation" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "further_validation_other" VARCHAR(500);
