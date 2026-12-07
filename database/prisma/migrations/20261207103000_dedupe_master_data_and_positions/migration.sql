-- 1. Normalize leading, trailing, NBSP, narrow NBSP, and repeated whitespace across Master Data tables.
UPDATE "positions"
SET "title" = REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("title", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g'),
    "updatedAt" = NOW()
WHERE BTRIM(REPLACE(REPLACE(REPLACE("title", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')) <> ''
  AND "title" <> REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("title", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g');

UPDATE "branches"
SET "name" = REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g'),
    "updatedAt" = NOW()
WHERE BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')) <> ''
  AND "name" <> REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g');

UPDATE "master_data_values"
SET "name" = REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g'),
    "updatedAt" = NOW()
WHERE BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')) <> ''
  AND "name" <> REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g');

-- 2. Merge and remove duplicate Positions per (organizationId, LOWER(title)).
CREATE TEMP TABLE "_pos_dedup" AS
SELECT
  p."id" AS dup_id,
  FIRST_VALUE(p."id") OVER (
    PARTITION BY p."organizationId", LOWER(p."title")
    ORDER BY (CASE WHEN p."status" = 'Active' THEN 0 ELSE 1 END), p."createdAt" ASC, p."id" ASC
  ) AS keep_id
FROM "positions" p;

DELETE FROM "_pos_dedup" WHERE dup_id = keep_id;

UPDATE "vacancies" v
SET "positionId" = d.keep_id
FROM "_pos_dedup" d
WHERE v."positionId" = d.dup_id;

UPDATE "vacancy_requests" vr
SET "positionId" = d.keep_id
FROM "_pos_dedup" d
WHERE vr."positionId" = d.dup_id;

DELETE FROM "positions" p
USING "_pos_dedup" d
WHERE p."id" = d.dup_id;

DROP TABLE "_pos_dedup";

-- 3. Merge and remove duplicate Branches per (organizationId, LOWER(name)).
CREATE TEMP TABLE "_branch_dedup" AS
SELECT
  b."id" AS dup_id,
  FIRST_VALUE(b."id") OVER (
    PARTITION BY b."organizationId", LOWER(b."name")
    ORDER BY (CASE WHEN b."status" = 'Active' THEN 0 ELSE 1 END), b."createdAt" ASC, b."id" ASC
  ) AS keep_id
FROM "branches" b;

DELETE FROM "_branch_dedup" WHERE dup_id = keep_id;

UPDATE "users" u
SET "branchId" = d.keep_id
FROM "_branch_dedup" d
WHERE u."branchId" = d.dup_id;

UPDATE "vacancies" v
SET "branchId" = d.keep_id
FROM "_branch_dedup" d
WHERE v."branchId" = d.dup_id;

UPDATE "vacancy_requests" vr
SET "branchId" = d.keep_id
FROM "_branch_dedup" d
WHERE vr."branchId" = d.dup_id;

UPDATE "grade_bands" gb
SET "branchId" = d.keep_id
FROM "_branch_dedup" d
WHERE gb."branchId" = d.dup_id;

DELETE FROM "branches" b
USING "_branch_dedup" d
WHERE b."id" = d.dup_id;

DROP TABLE "_branch_dedup";

-- 4. Merge and remove duplicate MasterDataValues per (organizationId, category, LOWER(name)).
CREATE TEMP TABLE "_mdv_dedup" AS
SELECT
  m."id" AS dup_id,
  FIRST_VALUE(m."id") OVER (
    PARTITION BY m."organizationId", m."category", LOWER(m."name")
    ORDER BY (CASE WHEN m."status" = 'Active' THEN 0 ELSE 1 END), m."createdAt" ASC, m."id" ASC
  ) AS keep_id
FROM "master_data_values" m;

DELETE FROM "_mdv_dedup" WHERE dup_id = keep_id;

UPDATE "vacancy_requests" vr
SET "gradeId" = d.keep_id
FROM "_mdv_dedup" d
WHERE vr."gradeId" = d.dup_id;

UPDATE "vacancy_requests" vr
SET "departmentId" = d.keep_id
FROM "_mdv_dedup" d
WHERE vr."departmentId" = d.dup_id;

DELETE FROM "vacancy_request_departments" vrd
USING "_mdv_dedup" d
WHERE vrd."departmentId" = d.dup_id
  AND EXISTS (
    SELECT 1
    FROM "vacancy_request_departments" keep_vrd
    WHERE keep_vrd."vacancyRequestId" = vrd."vacancyRequestId"
      AND keep_vrd."departmentId" = d.keep_id
  );

UPDATE "vacancy_request_departments" vrd
SET "departmentId" = d.keep_id
FROM "_mdv_dedup" d
WHERE vrd."departmentId" = d.dup_id;

UPDATE "grade_bands" gb
SET "gradeId" = d.keep_id
FROM "_mdv_dedup" d
WHERE gb."gradeId" = d.dup_id;

-- Re-point candidate_skill_evidence before removing conflicting duplicate candidate_skills rows.
UPDATE "candidate_skill_evidence" cse
SET "candidateSkillId" = keep_cs."id"
FROM "candidate_skills" dup_cs
JOIN "_mdv_dedup" d ON d.dup_id = dup_cs."skillId"
JOIN "candidate_skills" keep_cs
  ON keep_cs."candidateId" = dup_cs."candidateId"
 AND keep_cs."skillId" = d.keep_id
WHERE cse."candidateSkillId" = dup_cs."id";

DELETE FROM "candidate_skills" dup_cs
USING "_mdv_dedup" d
WHERE dup_cs."skillId" = d.dup_id
  AND EXISTS (
    SELECT 1
    FROM "candidate_skills" keep_cs
    WHERE keep_cs."candidateId" = dup_cs."candidateId"
      AND keep_cs."skillId" = d.keep_id
  );

UPDATE "candidate_skills" cs
SET "skillId" = d.keep_id
FROM "_mdv_dedup" d
WHERE cs."skillId" = d.dup_id;

DELETE FROM "master_data_values" m
USING "_mdv_dedup" d
WHERE m."id" = d.dup_id;

DROP TABLE "_mdv_dedup";

-- 5. Enforce case-insensitive uniqueness inside each organization.
CREATE UNIQUE INDEX IF NOT EXISTS "positions_org_lower_title_uq"
  ON "positions" ("organizationId", LOWER("title"));

CREATE UNIQUE INDEX IF NOT EXISTS "branches_org_lower_name_uq"
  ON "branches" ("organizationId", LOWER("name"));

CREATE UNIQUE INDEX IF NOT EXISTS "master_data_values_org_cat_lower_name_uq"
  ON "master_data_values" ("organizationId", "category", LOWER("name"));
