-- Clean and deduplicate skills stored in Master Data (category = 'skills'), candidates.skills, and vacancies.requiredSkills.

-- 1. Strip stray leading bullets / trailing commas or semicolons and collapse whitespace on catalog skills.
WITH cleaned AS (
  SELECT
    "id",
    "organizationId",
    REGEXP_REPLACE(
      REGEXP_REPLACE(
        REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g'),
        '^[•▪▫▸►*]+\s*|^-+\s+',
        ''
      ),
      '[,;]+$',
      ''
    ) AS next_name
  FROM "master_data_values"
  WHERE "category" = 'skills'
),
ranked AS (
  SELECT
    c."id",
    c.next_name,
    FIRST_VALUE(c."id") OVER (
      PARTITION BY c."organizationId", LOWER(c.next_name)
      ORDER BY (CASE WHEN m."status" = 'Active' THEN 0 ELSE 1 END), m."createdAt" ASC, m."id" ASC
    ) AS keep_id
  FROM cleaned c
  JOIN "master_data_values" m ON m."id" = c."id"
  WHERE BTRIM(c.next_name) <> ''
)
SELECT "id" AS dup_id, keep_id, next_name
INTO TEMP TABLE "_skill_cat_dedup"
FROM ranked
WHERE "id" <> keep_id;

UPDATE "candidate_skill_evidence" cse
SET "candidateSkillId" = keep_cs."id"
FROM "candidate_skills" dup_cs
JOIN "_skill_cat_dedup" d ON d.dup_id = dup_cs."skillId"
JOIN "candidate_skills" keep_cs
  ON keep_cs."candidateId" = dup_cs."candidateId"
 AND keep_cs."skillId" = d.keep_id
WHERE cse."candidateSkillId" = dup_cs."id";

DELETE FROM "candidate_skills" dup_cs
USING "_skill_cat_dedup" d
WHERE dup_cs."skillId" = d.dup_id
  AND EXISTS (
    SELECT 1
    FROM "candidate_skills" keep_cs
    WHERE keep_cs."candidateId" = dup_cs."candidateId"
      AND keep_cs."skillId" = d.keep_id
  );

UPDATE "candidate_skills" cs
SET "skillId" = d.keep_id
FROM "_skill_cat_dedup" d
WHERE cs."skillId" = d.dup_id;

DELETE FROM "master_data_values" m
USING "_skill_cat_dedup" d
WHERE m."id" = d.dup_id;

DROP TABLE "_skill_cat_dedup";

UPDATE "master_data_values" m
SET "name" = sub.next_name,
    "updatedAt" = NOW()
FROM (
  SELECT
    "id",
    BTRIM(REGEXP_REPLACE(
      REGEXP_REPLACE(
        REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE("name", CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g'),
        '^[•▪▫▸►*]+\s*|^-+\s+',
        ''
      ),
      '[,;]+$',
      ''
    )) AS next_name
  FROM "master_data_values"
  WHERE "category" = 'skills'
) sub
WHERE m."id" = sub."id"
  AND sub.next_name <> ''
  AND m."name" <> sub.next_name
  AND NOT EXISTS (
    SELECT 1
    FROM "master_data_values" peer
    WHERE peer."organizationId" = m."organizationId"
      AND peer."category" = 'skills'
      AND peer."id" <> m."id"
      AND LOWER(peer."name") = LOWER(sub.next_name)
  );

-- 2. Clean whitespace and remove case/space duplicate entries inside candidates.skills[].
WITH cleaned_cand_skills AS (
  SELECT
    c."id",
    COALESCE(
      (
        SELECT ARRAY_AGG(LEFT(elem_clean, 100)::VARCHAR(100) ORDER BY first_ord)::VARCHAR(100)[]
        FROM (
          SELECT DISTINCT ON (LOWER(elem_clean))
            elem_clean,
            ord AS first_ord
          FROM (
            SELECT
              ord,
              BTRIM(REGEXP_REPLACE(
                REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE(raw_elem, CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g'),
                '[,;]+$',
                ''
              )) AS elem_clean
            FROM UNNEST(c."skills") WITH ORDINALITY AS u(raw_elem, ord)
          ) s
          WHERE elem_clean <> ''
          ORDER BY LOWER(elem_clean), ord ASC
        ) deduped
      ),
      ARRAY[]::VARCHAR(100)[]
    ) AS next_skills
  FROM "candidates" c
)
UPDATE "candidates" c
SET "skills" = cs.next_skills
FROM cleaned_cand_skills cs
WHERE c."id" = cs."id"
  AND c."skills"::text[] IS DISTINCT FROM cs.next_skills::text[];

-- 3. Clean whitespace and remove case/space duplicate entries inside vacancies.requiredSkills[].
WITH cleaned_vac_skills AS (
  SELECT
    v."id",
    COALESCE(
      (
        SELECT ARRAY_AGG(LEFT(elem_clean, 100)::VARCHAR(100) ORDER BY first_ord)::VARCHAR(100)[]
        FROM (
          SELECT DISTINCT ON (LOWER(elem_clean))
            elem_clean,
            ord AS first_ord
          FROM (
            SELECT
              ord,
              BTRIM(REGEXP_REPLACE(
                REGEXP_REPLACE(BTRIM(REPLACE(REPLACE(REPLACE(raw_elem, CHR(160), ' '), CHR(8199), ' '), CHR(8239), ' ')), '\s+', ' ', 'g'),
                '[,;]+$',
                ''
              )) AS elem_clean
            FROM UNNEST(v."requiredSkills") WITH ORDINALITY AS u(raw_elem, ord)
          ) s
          WHERE elem_clean <> ''
          ORDER BY LOWER(elem_clean), ord ASC
        ) deduped
      ),
      ARRAY[]::VARCHAR(100)[]
    ) AS next_skills
  FROM "vacancies" v
)
UPDATE "vacancies" v
SET "requiredSkills" = vs.next_skills
FROM cleaned_vac_skills vs
WHERE v."id" = vs."id"
  AND v."requiredSkills"::text[] IS DISTINCT FROM vs.next_skills::text[];
