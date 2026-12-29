-- Synthetic pre-B5 legacy fixtures for H13 B5 migration mapping verification.
-- Fictional test identities only; never run on production.
DO $$
DECLARE
  v_org uuid := '10000000-0000-4000-8000-000000000001';
  v_branch uuid := '10000000-0000-4000-8000-000000000002';
  v_pos uuid := '10000000-0000-4000-8000-000000000003';
  v_req uuid := '10000000-0000-4000-8000-000000000009';
  v_vac uuid := '10000000-0000-4000-8000-000000000010';
  v_sarah uuid := '10000000-0000-4000-8000-000000000021';
  v_omar uuid := '10000000-0000-4000-8000-000000000022';
  v_c1 uuid := '10000000-0000-4000-8000-000000000101';
  v_c2 uuid := '10000000-0000-4000-8000-000000000102';
  v_c3 uuid := '10000000-0000-4000-8000-000000000103';
  v_c4 uuid := '10000000-0000-4000-8000-000000000104';
  v_c5 uuid := '10000000-0000-4000-8000-000000000105';
  v_c6 uuid := '10000000-0000-4000-8000-000000000106';
  v_a_score uuid := '10000000-0000-4000-8000-000000000201';
  v_a_new uuid := '10000000-0000-4000-8000-000000000202';
  v_a_hired_ok uuid := '10000000-0000-4000-8000-000000000203';
  v_a_hired_no1 uuid := '10000000-0000-4000-8000-000000000204';
  v_a_hired_no2 uuid := '10000000-0000-4000-8000-000000000205';
  v_a_withdrawn uuid := '10000000-0000-4000-8000-000000000206';
  v_hc_ok uuid := '10000000-0000-4000-8000-000000000301';
  v_hc_no1 uuid := '10000000-0000-4000-8000-000000000302';
  v_iv1 uuid := '10000000-0000-4000-8000-000000000401';
  v_iv2 uuid := '10000000-0000-4000-8000-000000000402';
  v_iv3 uuid := '10000000-0000-4000-8000-000000000403';
  v_offer uuid := '10000000-0000-4000-8000-000000000501';
  v_offer_ok uuid := '10000000-0000-4000-8000-000000000503';
  v_offer_no1 uuid := '10000000-0000-4000-8000-000000000504';
  v_ov uuid := '10000000-0000-4000-8000-000000000502';
BEGIN
  INSERT INTO "organizations" ("id", "code", "name", "updatedAt")
  VALUES (v_org, 'H13_B5_TEST', 'H13 Synthetic Pre-B5 Org', CURRENT_TIMESTAMP);

  INSERT INTO "branches" ("id", "organizationId", "code", "name", "updatedAt")
  VALUES (v_branch, v_org, 'BR1', 'Test Branch', CURRENT_TIMESTAMP);

  INSERT INTO "positions" ("id", "organizationId", "code", "title", "updatedAt")
  VALUES (v_pos, v_org, 'POS1', 'Test Nurse', CURRENT_TIMESTAMP);

  INSERT INTO "users" ("id", "organizationId", "email", "emailNormalized", "displayName", "status", "updatedAt")
  VALUES
    (v_sarah, v_org, 'sarah.ahmed@recruitflow.local', 'sarah.ahmed@recruitflow.local', 'Sarah Ahmed', 'Active', CURRENT_TIMESTAMP),
    (v_omar, v_org, 'omar.nasser@recruitflow.local', 'omar.nasser@recruitflow.local', 'Omar Nasser', 'Active', CURRENT_TIMESTAMP);

  INSERT INTO "vacancy_requests" ("id", "organizationId", "branchId", "positionId", "requesterId", "requestCode", "requestedHeadcount", "updatedAt")
  VALUES (v_req, v_org, v_branch, v_pos, v_sarah, 'REQ-B5-1', 1, CURRENT_TIMESTAMP);

  INSERT INTO "vacancies" ("id", "organizationId", "vacancyCode", "vacancyRequestId", "branchId", "positionId", "approvedHeadcount", "status", "updatedAt")
  VALUES (v_vac, v_org, 'VAC-B5-1', v_req, v_branch, v_pos, 1, 'Open', CURRENT_TIMESTAMP);

  INSERT INTO "candidates" ("id", "organizationId", "candidateCode", "firstName", "lastName", "email", "updatedAt")
  VALUES
    (v_c1, v_org, 'C-B5-1', 'Test', 'One', 'c1@b5.test', CURRENT_TIMESTAMP),
    (v_c2, v_org, 'C-B5-2', 'Test', 'Two', 'c2@b5.test', CURRENT_TIMESTAMP),
    (v_c3, v_org, 'C-B5-3', 'Test', 'Three', 'c3@b5.test', CURRENT_TIMESTAMP),
    (v_c4, v_org, 'C-B5-4', 'Test', 'Four', 'c4@b5.test', CURRENT_TIMESTAMP),
    (v_c5, v_org, 'C-B5-5', 'Test', 'Five', 'c5@b5.test', CURRENT_TIMESTAMP),
    (v_c6, v_org, 'C-B5-6', 'Test', 'Six', 'c6@b5.test', CURRENT_TIMESTAMP);

  INSERT INTO "applications" ("id", "organizationId", "applicationCode", "vacancyId", "candidateId", "stage", "version", "updatedAt")
  VALUES
    (v_a_score, v_org, 'APP-100185', v_vac, v_c1, 'Scorecard', 1, CURRENT_TIMESTAMP),
    (v_a_new, v_org, 'APP-100192', v_vac, v_c2, 'New', 1, CURRENT_TIMESTAMP),
    (v_a_hired_ok, v_org, 'APP-100184', v_vac, v_c3, 'Hired', 1, CURRENT_TIMESTAMP),
    (v_a_hired_no1, v_org, 'APP-100200', v_vac, v_c4, 'Hired', 1, CURRENT_TIMESTAMP),
    (v_a_hired_no2, v_org, 'APP-100201', v_vac, v_c5, 'Hired', 1, CURRENT_TIMESTAMP),
    (v_a_withdrawn, v_org, 'APP-100186', v_vac, v_c6, 'Withdrawn', 1, CURRENT_TIMESTAMP);

  INSERT INTO "offers" ("id", "organizationId", "offerCode", "applicationId", "status", "updatedAt")
  VALUES
    (v_offer, v_org, 'OFF-B5-1', v_a_score, 'Sent to Candidate', CURRENT_TIMESTAMP),
    (v_offer_ok, v_org, 'OFF-B5-2', v_a_hired_ok, 'Accepted', CURRENT_TIMESTAMP),
    (v_offer_no1, v_org, 'OFF-B5-3', v_a_hired_no1, 'Accepted', CURRENT_TIMESTAMP);

  INSERT INTO "hiring_cases" ("id", "organizationId", "applicationId", "offerId", "status", "updatedAt")
  VALUES
    (v_hc_ok, v_org, v_a_hired_ok, v_offer_ok, 'Active', CURRENT_TIMESTAMP),
    (v_hc_no1, v_org, v_a_hired_no1, v_offer_no1, 'Active', CURRENT_TIMESTAMP);

  INSERT INTO "compliance_requirements" ("id", "hiringCaseId", "type", "name", "status", "updatedAt")
  VALUES
    (gen_random_uuid(), v_hc_ok, 'ID', 'National ID', 'Verified', CURRENT_TIMESTAMP),
    (gen_random_uuid(), v_hc_ok, 'Contract', 'Employment Contract', 'Verified', CURRENT_TIMESTAMP),
    (gen_random_uuid(), v_hc_ok, 'License', 'SCFHS License', 'Verified', CURRENT_TIMESTAMP),
    (gen_random_uuid(), v_hc_no1, 'ID', 'National ID', 'Verified', CURRENT_TIMESTAMP),
    (gen_random_uuid(), v_hc_no1, 'Contract', 'Employment Contract', 'Verified', CURRENT_TIMESTAMP);

  INSERT INTO "interviews" ("id", "organizationId", "interviewCode", "applicationId", "title", "interviewType", "scheduledStart", "scheduledEnd", "interviewerName", "status", "updatedAt")
  VALUES
    (v_iv1, v_org, 'INT-300789', v_a_score, 'Panel By Name', 'Technical', '2025-01-01T08:00:00Z', '2025-01-01T09:00:00Z', 'Sarah Ahmed', 'Scheduled', CURRENT_TIMESTAMP),
    (v_iv2, v_org, 'INT-B5-EMAIL', v_a_score, 'Panel By Email', 'Technical', '2025-01-02T08:00:00Z', '2025-01-02T09:00:00Z', 'omar.nasser@recruitflow.local', 'Scheduled', CURRENT_TIMESTAMP),
    (v_iv3, v_org, 'INT-B5-NOUSER', v_a_score, 'Panel Unknown', 'Technical', '2025-01-03T08:00:00Z', '2025-01-03T09:00:00Z', 'Dr. Unknown Panelist', 'Scheduled', CURRENT_TIMESTAMP);

  INSERT INTO "interview_scorecards" ("id", "interviewId", "interviewerId", "overallRating", "recommendation", "notes", "isLocked", "submittedAt")
  VALUES
    (gen_random_uuid(), v_iv1, v_sarah, 4, 'Hire', 'Legacy locked scorecard', true, CURRENT_TIMESTAMP),
    (gen_random_uuid(), v_iv2, v_omar, 3, 'Maybe', 'Legacy unlocked scorecard', false, CURRENT_TIMESTAMP);

  INSERT INTO "offer_versions" ("id", "offerId", "versionNumber", "approvalStatus", "isLocked", "updatedAt")
  VALUES (v_ov, v_offer, 1, 'Approved', true, CURRENT_TIMESTAMP);
END $$;
