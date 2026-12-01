ALTER TABLE "vacancy_requests"
ADD COLUMN IF NOT EXISTS "replacedEmployeeName" VARCHAR(160);
