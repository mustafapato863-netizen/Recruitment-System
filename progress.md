# Progress

## 2026-12-31 — PR #98 BullMQ release-age cleanup, BullMQ 5→6 audit, Modal focus fix & TZ=UTC web green
- **Dependency & release-age cleanup (zero `minimumReleaseAgeExclude`, zero audit suppressions):**
  - Pinned `apps/worker/package.json` `"bullmq": "6.9.3"` (published `2026-12-26T22:03:34Z`, 5 days old; depends on `cron-parser@5.11.0`, fixing `GHSA-r9w7-75q6-r884` without floating to same-day `6.9.13`).
  - Removed `minimumReleaseAgeExclude: [bullmq@6.9.13]` AND removed the obsolete `auditConfig.ignoreGhsas: [GHSA-hp3w-g68c-fv3c]` block from `pnpm-workspace.yaml` (`mammoth@1.13.1` replaced `argparse@1` + `sprintf-js@1.0.3` with `argparse@3.0.5`; `sprintf-js` is absent from `pnpm-lock.yaml`).
  - Reset `pnpm-lock.yaml` to `8a7ffd01` prior to `pnpm install` so supply-chain verification ran cleanly without `6.9.13`; `pnpm install --frozen-lockfile` (`Already up to date`) and `pnpm audit --prod` (`No known vulnerabilities found`, exit 0).
- **BullMQ `5.81.3` → `6.9.3` runtime/Redis/Lua compatibility audit (`apps/worker/src/main.ts`):**
  - `addJobFromScheduler.lua` and `storeJobScheduler.lua`: byte-identical.
  - `addJobScheduler-11.lua`: only drops deprecated v5 `nrjid` HSET (4 deletions). `updateJobScheduler-12.lua`: drops deprecated v5 `ARGV[3]` fallback and `nrjid` HSET (1 ins, 13 del).
  - `promote-9.lua`: replaces `getTargetQueueList` with `isQueuePausedOrMaxed` (removes deprecated paused-list marker). `moveToDelayed-12.lua` → `moveToDelayed-11.lua`: drops unused paused key.
  - `job-scheduler.js`: preserves `repeat`, `repeat:<id>`, and `repeat:<id>:<nextMillis>` keys; `isLegacyRepeatableJobKey('email-outbox-drain')` returns `false`; uses `CronExpressionParser.parse` (`cron-parser@5.11.0`).
  - `create-backend.js` / `ioredis-client.js` / `redis-connection.js`: accepts raw `IORedis` instance, duplicates it for worker `blockingConnection`, validates `maxRetriesPerRequest === null` (already set), rejects `keyPrefix` (not set). Operational note (unchanged from v5): `enableOfflineQueue: false` + `retryStrategy: () => null` means transient disconnects outside v6's `bzpopmin` watchdog (`resetBlockedConnection` → `reconnectBlocking()`) will not auto-reconnect while `runPollingFallback()` continues draining PostgreSQL `EmailOutbox` independently.
- **Web CI failures root-caused and fixed (zero assertion weakening, zero CI `TZ` change):**
  - `apps/web/src/components/Modal.tsx` (`WorkflowReadinessPhase2.test.tsx:742` root cause): `requestAnimationFrame` unconditionally moved focus to `Close dialog` even after `autoFocus`/user input was already inside the dialog and did not cancel on unmount. Guarded with `dialogRef.current.contains(document.activeElement)` and added `window.cancelAnimationFrame(rafId)` on cleanup. Added 2 deterministic regression tests in `Modal.test.tsx` (proved RED before fix, GREEN after).
  - `ApplicationFileV2.test.tsx` (lines 258, 261, 647, 1033) & `JobsV2.test.tsx` (lines 303, 307, 309): replaced stale hardcoded Cairo (`10:00`) expectations with independent `Intl.DateTimeFormat('en-GB', { timeZone: deviceTimeZone(), ... })` helpers matching exact UTC fixture timestamps.
- **Local verification (worktree `pr98-ci-green`, all exit 0):**
  - Touched 5 web specs: `TZ=UTC` 5/5 (169/169); `TZ=Africa/Cairo` 5/5 (169/169).
  - Complete `apps/web` test suite under `TZ=UTC`: **179/179 files, 1,726/1,726 tests passed**.
  - `pnpm audit --prod`: **No known vulnerabilities found**; `pnpm install --frozen-lockfile`: passed.
  - `pnpm test:worker`: 4/4 (22/22); BullMQ `6.9.3` / `cron-parser@5.11.0` / `es-toolkit@1.54.0` runtime smoke passed.
  - API specs: `apps/api/src/resume` 9/9 (123/123); `worker-thread-document-extractor` + `self-schedule` + `users-password` + `users-reporting` 4/4 (47/47); `vacancy-core` + `interviews/__tests__` (non-DB, incl. `activation-optional-grade`) 23/23 (167/167).
  - `pnpm check:design-tokens`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm check:bundle`: all passed.

## 2026-12-31 — PR #98 `pnpm audit --prod` remediation (3 minimal dependency fixes)
- **Root cause & exact transitions (zero audit suppressions, zero CI workflow changes, zero `.ts`/`.tsx` changes):**
  - `mammoth` (`high`, `GHSA-fp33-4hh4-xjj5`, `<1.12.3`): `1.12.1` -> `1.13.1` (`"mammoth": "^1.12.3"` in `apps/api/package.json` and `apps/web/package.json`; also dropped transitive `sprintf-js@1.0.3` and `bluebird@3.4.7`, shrinking web `lib-` chunk from `424.95 kB` to `343.20 kB`).
  - `es-toolkit` (`high`, `GHSA-mc5p-3gj7-h877`, `<1.53.1`): `1.52.0` -> `1.54.0` via `overrides: es-toolkit: ">=1.53.1"` in `pnpm-workspace.yaml` (`recharts` stays `3.10.1`).
  - `cron-parser` (`moderate`, `GHSA-r9w7-75q6-r884`, `<=5.10.0`): `4.9.0` -> `5.11.0` via `"bullmq": "^6.9.13"` in `apps/worker/package.json` (all 5.x releases through `5.81.6` pin `cron-parser: 4.9.0`; `bullmq@6.9.13` natively depends on `cron-parser: 5.11.0`, keeps `pg`/`redis`/`bullmq-otel` optional peers uninstalled, and `pnpm` added `bullmq@6.9.13` to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`).
- **Pre-existing finding disclosed (NOT changed in this PR):** Direct `mammoth.extractRawText({ buffer })` smoke fails identically on `main` (`mammoth@1.12.1`) and `mammoth@1.13.1` because existing `pnpm-workspace.yaml` override `"@xmldom/xmldom": ">=0.8.15"` resolves to `0.9.12`, where `DOMParser.parseFromString(string)` without `mimeType` throws `TypeError` (both `mammoth` versions declare `"^0.8.6"`). Primary JSZip DOCX extraction passes all tests; narrowing the `@xmldom/xmldom` override is left as a separate follow-up.
- **Local verification (worktree `pr98-dep-audit`, hardlinked from `D:\.pnpm-store\v11`):**
  - `pnpm install --frozen-lockfile`: passed; `pnpm audit --prod`: **No known vulnerabilities found** (exit 0).
  - Worker (`bullmq@6.9.13` + `cron-parser@5.11.0`): `typecheck` exit 0, `build` exit 0, `lint` exit 0, `test:worker` 4/4 files (22/22 passed), runtime smoke verified `upsertJobScheduler`, `Queue.waitUntilReady`, `Worker.waitUntilReady`, and `cron-parser@5.11.0`.
  - `es-toolkit` resolution under `recharts`: `1.54.0`.
  - API DOCX/resume specs: 4/4 files, 70/70 passed (`document-extractor`, `worker-thread-document-extractor`, `resume-parsing.service`, `resume-recovery`).
  - Web DOCX/Recharts/Requisitions specs: 5/5 files, 105/105 passed (`RequisitionsV2` 59/59, `TeamResultV2` 19/19, `CvIntakeEngineDrawer` 5/5, `resumeParser` 16/16, `jdParser` 6/6).
  - Full CI static/build gates: `pnpm check:design-tokens` passed (91 strict files, 0 violations), `pnpm lint` exit 0, `pnpm typecheck` exit 0, `pnpm build` exit 0, `pnpm check:bundle` passed, `pnpm audit --prod` exit 0.

## 2026-12-31 — PR #98 CI test-oracle fixes & full CI suite verification (zero production changes)
- **Baseline proof on exact `main` (`a632632c`):**
  - `activation-optional-grade.spec.ts`: passed 2/2 on `a632632c` (2 failures in PR #98 run `52989211409` introduced by MR `!20` transactional `findFirst` / `updateMany` CAS in `activateVacancyRequest`).
  - `users-password.spec.ts`: failed 2/11 on `a632632c` (pre-existing H14 baseline; `adminChangePassword` upgraded to `$transaction` + `$queryRaw` `lockMutableUser` + `updateMany` with `status: { not: 'Archived' }` + `userSession.updateMany`).
  - `users-reporting.spec.ts`: failed 1/12 on `a632632c` (pre-existing H14 baseline; `updateMany` predicate hardened to include `status: { not: 'Archived' }`).
  - `validate-and-build` on `main` (run `52621378489`) and PR #98 (run `52989211393`) both passed Steps 1–16 and both failed Step 17 (`Dependency Audit`: `pnpm audit --prod`) on the same 3 pre-existing upstream advisories (`mammoth`, `es-toolkit`, `cron-parser`), skipping Steps 18–22.
- **Test-only fixes (no production logic, workflow, lockfile, or suppression changes):**
  - `apps/api/src/vacancy-core/__tests__/activation-optional-grade.spec.ts`: added `updatedAt`, `write.vacancy.findFirst`, `write.vacancyRequest.findFirst`, and `write.vacancyRequest.updateMany` CAS mock + updated assertion to `updateMany`.
  - `apps/api/src/users/__tests__/users-password.spec.ts`: added `user.updateMany`, `userSession.updateMany`, `$queryRaw`, and `$transaction` mocks; updated `adminChangePassword` assertions to check `status: { not: 'Archived' }` and session revocation.
  - `apps/api/src/users/__tests__/users-reporting.spec.ts`: updated expected `updateMany` `where` predicate to include `status: { not: 'Archived' }`.
- **Untouched non-CI items:** `self-schedule-concurrency.db.spec.ts` (Thursday date collision) and `users.archive-toctou.db.spec.ts` (unhandled rejection warning) were left untouched because neither runs in `rules-pack.yml`.
- **Local full CI suites (disposable PG 18.4 `127.0.0.1:55497`, synthetic fixtures only):**
  - 3 fixed specs: 3/3 files, 25/25 passed, ESLint 0 errors.
  - `rules-pack.yml` suites on `recruitflow_rules`: `rules-pack` 18/18; full 172-file API suite (`--no-file-parallelism`) 160 passed | 12 skipped (172), 1,145 passed | 71 skipped (1,216), 0 failed. (Parallel run hit 2 transient 5s timeouts on `b3-lifecycle-concurrency` and `m1-requisitions` under 172-file import contention; both passed serially — `b3-lifecycle-concurrency` 9/9 in 3.24s, `m1-requisitions` 12/12 in 3.54s.)
  - `ci.yml` security/isolation matrices (`RECRUITFLOW_API_PORT=3097`, `recruitflow_ci`): `test-p36-auth-matrix.cjs` 117/117, `test-isolation.cjs` 10/10, `test-rbac.cjs` 11/11.
  - Full `apps/web` unit suite (`--no-file-parallelism`): 179/179 files, 1,724/1,724 passed.
  - Static/builds: `check-design-tokens.mjs` passed (91 strict files, 0 violations), `eslint apps packages --max-warnings=25` exit 0, API/web/worker `tsc` exit 0, `nest build` OK, `vite build` OK, `check-bundle-budgets.mjs` passed.
- **Local browser smoke (`http://127.0.0.1:5197/`, synthetic `recruitflow_ci`, zero mutations, zero console errors/500s):**
  - `admin@sgh.com`: Manager workspace `/vacancy-requests` showed 0 (no direct reports); `/vacancies` included Open `VAC-DEMO-2026-001` and excluded Closed `VAC-DEMO-2026-010`.
  - `ahmed.mahmoud@recruitflow.local`: `VR-DEMO-2026-015` displayed `Job closed` (direct `?drawer=target` locked: `"This job is closed. Its target can no longer be changed."`, inputs disabled, no Save button); `VR-DEMO-2026-010` displayed `Cancelled` (direct `?drawer=target` locked: `"This requisition is cancelled. Its target can no longer be changed."`, inputs disabled, no Save button).
  - `hassan.ali@recruitflow.local`: `VR-DEMO-2026-001` displayed `Job active` (direct `?drawer=target` editable with `Save target` enabled; not clicked). Note: `VR-DEMO-2026-014` (2-hop indirect owner `lady` under `omar.hassan`) was not listed under `hassan.ali` (`3 Total requisitions`).

## 2026-12-31 — GitHub `main` (`a632632c`) reconciliation of GitLab MR !20 (`1bf33340`)
- **Branch & preservation:** Isolated worktree branch `fix/requisition-closed-job-consistency-main` branched from exact GitHub `main` `a632632c31194e2928c25bd10a3dbd0edde2a39a` (H14; matches live frontend assets 57/57 SHA256). Cherry-picked all 5 reviewed MR `!20` commits (`1a6fee3f`..`1bf33340`, based on `48ee0dce`). Local `main` (`a632632c`) and `fix/requisition-closed-job-consistency` (`1bf33340`) remain untouched; no force-push, merge, or deploy.
- **CI status (GitLab pipeline `3268620433`):** Failed only `mirror-to-github` with `ci_quota_exceeded`; tests did not run in GitLab CI. Required CI was not modified or disabled.
- **3-file overlap reconciliation (100% H14 preserved):**
  - `apps/api/src/interviews/interviews.service.ts`: preserved H14 `getAvailability` caller-scope redaction, `lockInterviewSlots`, transactional `checkConflicts(..., tx)` / `nextInterviewCode(tx)`, and `updateInterview` `interviews FOR UPDATE` + `INTERVIEW_STATUS_CONFLICT`; integrated MR `!20` `lockVacancyLifecycleByApplication` and locked lifecycle revalidation strictly before `lockInterviewSlots`.
  - `apps/api/src/interviews/self-schedule.service.ts`: preserved H14 3-arg `AccessControlService` constructor, `assertApplicationAccess`, `authorId: user?.userId ?? null`, `Rescheduled` invitation view check, `lockInterviewSlots`, transactional conflict/`alreadyBooked`/`nextInterviewCode(tx)`; integrated MR `!20` `lockVacancyLifecycleByApplication` and locked lifecycle revalidation strictly before `lockInterviewSlots` (single `alreadyBooked` query using `lockedApp.id`).
  - `apps/api/src/interviews/__tests__/self-schedule.spec.ts`: preserved all H14 tests (incl. exact `txOrder`), added `application.findFirst` mock, and added tests proving locked `REQUISITION_CANCELLED` / `FILE_CLOSED` rejection and strict `vacancy_requests -> vacancies -> applications -> lockInterviewSlots` ordering when `$queryRaw` is present.
- **Canonical 6-step required lock acquisition order (documented in both `vacancy-lifecycle-lock.helper.ts` and `interview-locks.ts`):**
  1. `vacancy_requests` (`FOR UPDATE`) -> 2. `vacancies` (`FOR UPDATE`, `id ASC`) -> 3. `applications` (`FOR UPDATE`, `id ASC`; assumes parent links remain stable — no reparenting writer) -> 4. `interviews` (`FOR UPDATE`, by `id` in `updateInterview`) -> 5. `pg_advisory_xact_lock` (`lockInterviewSlots`, sorted lexicographically) -> 6. `code_sequences` (`nextInterviewCode(tx)`).
- **Local verification (disposable PostgreSQL 18.4 on `127.0.0.1:55496/rf_mr20_gh_test`, synthetic fixtures only):**
  - MR `!20` API unit specs: 10/10 files, 133/133 tests passed (incl. `self-schedule.spec.ts` 15/15, `interview-locks-and-availability.spec.ts` 3/3, `b3-lifecycle.spec.ts` 61/61, `offers.service.spec.ts` 7/7).
  - MR `!20` real PG DB specs: `b3-lifecycle-concurrency.db.spec.ts` 9/9 (controlled-holder `FOR UPDATE` proofs plus 5 real service-vs-service barrier races verifying exact `(holderPid, waiterPid)` `pg_blocking_pids` contention, independent step-5 advisory serialization across distinct requisitions, both reschedule-vs-create winner orders, and exact `ConflictException` codes/messages rejecting deadlock/timeout errors), `b3-lifecycle.db.spec.ts` 20/20, `m1-requisitions.db.spec.ts` 12/12, `b2r-job-scope.db.spec.ts` 6/6, `b4-my-work.db.spec.ts` 8/8, `b2-no-delete.db.spec.ts` 6/6.
  - H14 regression DB specs: `rules-pack.db.spec.ts` 18/18, `b9-admin.db.spec.ts` 6/6, `users.delete.db.spec.ts` 5/5, `users.archived-reinvite.db.spec.ts` 2/2; `users.archive-toctou.db.spec.ts` 9/9 tests passed (1 pre-existing Vitest `PromiseRejectionHandledWarning` / unhandled rejection on the untouched H14 concurrency helper, verified diff-identical to `a632632c`); `self-schedule-concurrency.db.spec.ts` 3/4 in batch due to a pre-existing Thursday calendar collision in untouched H14 `nextWeekdaySlot(8)` vs `nextWeekdaySlot(10)` (both resolve to `2027-01-10T09:00:00.000Z` when run on `2026-12-31`), and the 4th test passed 1/1 in isolation (`-t "prevents a concurrent reschedule"`).
  - Web tests: `RequisitionsV2.test.tsx` 59/59, `JobsV2.test.tsx` 38/38, `TeamWorkV2.test.tsx` 42/42, `Ops.test.tsx` 20/20 (159/159 passed). Live browser verification deferred to keep host load minimal; API + 159-test RTL coverage + production build verified.
  - Typecheck, lint, builds, budgets: API/web/worker `tsc --noEmit` 0 errors, `nest build` OK, web `tsc -b && vite build` OK, `check-design-tokens.mjs` passed (91 strict files, 0 violations), `check-bundle-budgets.mjs` passed, scoped ESLint (27/27 changed files) 0 errors, repo-wide ESLint (`apps/api/src apps/web/src`) 0 errors (`adm08-sessions.spec.ts` clean on H14).
- **Cleanup plan status:** Unchanged — PLAN ONLY (NOT EXECUTED); requires root-supplied exact UUID allowlist, per-table counts, and verified backup before any dry-run or execution. Zero production records or credentials touched.

## 2026-12-31 — GitLab MR !20 (`fix/requisition-closed-job-consistency`) hardening
- **Scope & branch safety:** Isolated worktree on `fix/requisition-closed-job-consistency` starting from draft `1a6fee3f1a6b3b14eccb8f78b5be22c9b694055f` (base `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`). Local H14 `main` (`a632632c31194e2928c25bd10a3dbd0edde2a39a`) and `H01`–`H14` refs were left untouched and never merged into this branch.
- **Deployment source evidence (read-only docs):** `.gitlab-ci.yml` states GitHub stays the deploy source and GitLab mirrors pushes to GitHub; `deploy/README.md` and `deploy/hostinger-vercel.md` configure Dokploy Compose from GitHub repository `Recruitment-System`, branch `main`, compose path `./compose.production.yml` (optional frontend-only Vercel via `vercel.json`).
- **CI status (pipeline `3268515809`):** Failed only `mirror-to-github` with `ci_quota_exceeded`; tests did not run in GitLab CI. Required CI was not modified or disabled.
- **Fixes completed (from Astra High review of `1a6fee3f`):**
  - Added canonical PostgreSQL lifecycle locking (`apps/api/src/vacancy-core/vacancy-lifecycle-lock.helper.ts`): `vacancy_requests -> vacancies -> applications` `FOR UPDATE` (throws loudly outside test mode if `$queryRaw` is missing).
  - Hardened `cancelVacancyRequest` (auth before idempotency, tenant-scoped queries, locked commitment check, guarded `status`/`approvalRevision` update, application `version` CAS + increment, transactional `VACANCY_REQUEST_CANCEL` audit), `activateVacancyRequest`, `saveRequest`, `updateRequisitionTarget` (`409 JOB_NOT_EDITABLE` for `Closed`/`Filled` jobs + canonical date formatting), `getCancellationImpact`, `updateActiveRequest`, `changeJobStatus` / `overrideJobStatus`, `updateVacancyRecord`, and `deactivateVacancyRecord` (fast-fail pre-check plus locked re-check).
  - Serialized competing writers under the shared lock and revalidated state inside transactions: `interviews.service.ts` (`createInterview`), `self-schedule.service.ts` (`bookSelfSchedule`), `offers.service.ts` (`assertOfferLifecycleOpen` for `submitOffer`, `sendOffer`, and `updateOfferStatus('Accepted')`; resolution statuses remain allowed on closed jobs), `hiring.service.ts` (`decideFinalApproval('Approve')`), and `applications.service.ts` (`createApplication` and `updateStage` reopen).
  - Separated frontend lifecycle classifications in `apps/web/src/v2/api/requisitions.ts` (`requisitionLifecycleKey`, `requisitionStatusText`, `requisitionStatusTone`, `canEditRequisitionTarget`). `RequisitionsV2.tsx` uses mutually exclusive `Job active`, `Job on hold`, `Filled`, `Job closed`, `Rejected`, and `Cancelled` filters and 1-to-1 summary counts. `RequisitionViews.tsx` guards both hero and Overview Target buttons and updates step 4 (`4. Job closed` / `4. Filled` / `4. Job on hold`). `RequisitionDrawers.tsx` fixes drawer kicker/status badges, reports `rejectedApplications` even when `closedJob === false`, and locks direct URL `?req=<id>&drawer=target` for closed/filled/cancelled/unauthorized-approved requisitions.
- **Local verification (disposable PostgreSQL 18.4 on `127.0.0.1:55495/rf_mr20_test`, synthetic fixtures only):**
  - API unit tests (40 files): 34 passed/skipped initially; 8 files updated for strict `tx.*.findFirst` mock shapes (zero test-mode production branching) and re-run 8/8 passing (`offers.service.spec.ts` 7/7).
  - Real PG DB specs: `b3-lifecycle.db.spec.ts` 20/20, `b3-lifecycle-concurrency.db.spec.ts` 8/8 (deterministic two-connection `pg_blocking_pids` `FOR UPDATE` lock proofs, P1-A..P1-C regressions, rollback), `m1-requisitions.db.spec.ts` 12/12, `b2r-job-scope.db.spec.ts` 6/6, `b4-my-work.db.spec.ts` 8/8, `b2-no-delete.db.spec.ts` 6/6; `rules-pack.db.spec.ts` 17/18 (only pre-existing ADM-07 static R2 hit on untouched `apps/api/src/users/users.service.ts`); `b9-admin.db.spec.ts` 4/6 (only pre-existing `stageCount: 8 vs 6` and `DELETE /users/:id 405` baseline failures; `job.close` override passed).
  - Astra High round-1 fixes resolved (`01a2cc98-de2c-79b3-bf63-e1a864b2d131`): P1-A (`deactivateVacancyRecord` runs `assertNoCancellationCommitments` under lock and writes `cancelledAt`/`cancelReason`/`VACANCY_REQUEST_CANCEL` audit), P1-B (`activateVacancyRequest` checks locked `updatedAt` against snapshot -> `409 REQUISITION_CHANGED`), P1-C (`updateRequisitionTarget` re-checks `isRequesterOrManager` against locked `current.requesterId`), plus all 5 P2s (`On Hold` precedence over inferred `Filled`, unified `canEditRequisitionTarget`/`TargetDrawer`, neutral `JOB_NOT_EDITABLE` copy, org-scoped preliminary count, `pg_blocking_pids` holder PID correlation).
  - Focused web tests: `JobsV2`, `TeamWorkV2`, `Ops` passed; `RequisitionsV2.test.tsx` 59/59 passed after test assertion/label update.
  - Typecheck & builds: API/web/worker `tsc --noEmit` 0 errors, `nest build` OK, web `tsc -b && vite build` OK, `check-design-tokens.mjs` passed (91 strict files, 0 violations), `check-bundle-budgets.mjs` passed.
  - Repo-wide lint had 13 pre-existing `@typescript-eslint/no-explicit-any` errors in untouched `apps/api/src/auth/adm08-sessions.spec.ts`; changed MR !20 files linted clean (0 errors, 0 warnings).
- **Safe cleanup PLAN for 3 test requisitions (PLAN ONLY — NOT EXECUTED):**
  - **Blocked on allowlist:** The 3 explicit test requisition IDs are absent from version control; owner must provide and approve an immutable manifest (`organizationId`, exactly 3 distinct `vacancyRequestId` UUIDs, `requestCode`s, linked `vacancyId`s, dependent row IDs, and per-table expected counts) before any dry-run or execution.
  - **Trigger check:** Verified `0` `CREATE TRIGGER` definitions across all 81 migrations in `database/prisma/migrations/`.
  - **Preflight & backup:** Reject cleanup if any ID is missing/duplicated, org mismatches, any linked record touches a live workflow, or any shared candidate/outreach/activity-target/document would be affected. Take recoverable DB backup + export allowlisted graph + checksums + test isolated restore before running.
  - **Single-transaction locked deletion order (bottom-up for `Restrict` FKs):** (1) verified test-only polymorphic `notifications`, `tasks`, `due_date_reminders`; (2) `interview_scorecard_ratings`; (3) `interview_scorecards`, `interview_attendees`; (4) `interviews`; (5) `compliance_requirements`, `hiring_case_approvals`, `joining_postponements`; (6) `hiring_cases`; (7) `offer_components`, `offer_approvals`, `offer_version_decisions`; (8) `offer_send_events`, `offer_versions`; (9) `offers`; (10) `joining_checks`, `file_reassignments`; (11) `application_status_histories`, `application_notes`, `screening_logs`, `screening_drafts`; (12) `applications`; (13) verified test-only `employee_activity_targets`, `vacancy_assignments`, `vacancy_status_histories`; (14) verified test-only `candidate_outreaches`, `vacancy_documents`; (15) `vacancies`; (16) `vacancy_request_approvals`, `vacancy_request_departments`, remaining `vacancy_documents`; (17) the exact 3 `vacancy_requests`.
  - **Preservation & post-check:** Retain 100% of `audit_logs`, `candidates`, `users`, `positions`, `branches`, `master_data_values`, and unrelated jobs/applications; defer any document object deletion until after commit and backup verification. Abort and roll back on any count or ID mismatch; verify post-commit from a separate connection.

## Monthly target plans follow-up
Current implementation and checks: `.scratch/monthly-target-plans/progress.md`.

Completed and activated on5174; final gates and limitations are recorded in `.scratch/monthly-target-plans/verification.md`.

## 2026-11-02 — Manager results implementation
Implementing the approved overview, real period analytics, and target-management composition. Evidence: `.scratch/manager-results-improvement/progress.md`.

Completed and activated on localhost5174. Exact verification and untested boundaries: `.scratch/manager-results-improvement/verification.md`.

## 2026-11-02 — Manager analytics visibility audit
Started read-only route, source, history, and fixture verification. Detailed progress: `.scratch/manager-analytics-audit/progress.md`.

## 2026-10-12 — correct remaining mode and icon mismatch
- Selected ui-ux-pro-max for visual review and ui-design-system for reusable brand/theme/icon consistency. Preserved prior local documentation and user ZIP.
- Found the prior fix deliberately kept a navy sidebar in both modes and retained 16px unboxed icons. Restored theme surfaces, 32px rounded icon tiles, 20px glyphs, cyan selection markers and cyan/emerald primary actions. Added a white plate behind the fixed-colour SGH emblem in both modes.
- Passed 57 focused existing tests, TypeScript, lint, design-token, production build and bundle checks. Local browser review passed light/dark styles, 375px and 768px overflow checks and tools focus return. Temporary fixtures removed and local server stopped.
- PR #37 merged as 16e26b3dbb21c12d7c69bead86b35e188b56aceb after all four checks passed: 822 frontend tests, 117 security cases, tenant/RBAC gates and all 384 Chromium browser/accessibility checks.
- Production deployment succeeded. Stable URL assets passed all new style checks; live tokens resolve sidebar/text to #fff / #334155 light and #0f1a2e / #e2e8f0 dark. Original light preference restored. Main fast-forwarded; release evidence and labelled shell previews saved in artifacts/theme-icons-review.

## 2026-10-11 — workspace simplification and release
- COMPLETE: PR #36 merged at 12:39 UTC as e8ec1879aa087db4fee5e53c89fa65f702eb11ff, with all four PR checks passing. Local main fast-forwarded to the merged commit.
- Final CI passed 100 frontend files / 822 tests, 117 P3.6 security cases, cross-tenant isolation and RBAC scenarios, and 384/384 Chromium browser/accessibility checks. Build, lint, typecheck, schema/migration validation, dependency audit and budgets passed.
- Production deployment succeeded for the merged SHA. Live entry index-D62Xx0V7.js loads AppShellV2-CcutHF9w.js containing Workspace tools, Settings & tools, tool search and SGH branding, without the former expanded More (classic) menu.
- Live browser light theme resolves SGH cyan #00a3e0 and emerald #00a859; dark theme resolves card #0f1a2e and native colour scheme dark, persisting after refresh. Restored the original light preference and saved production screenshots. Authenticated role workflows were verified in CI and local fixtures; production review used the login page and deployed assets, without altering recruitment records.
- TeamWork isolated rerun passed all 13 tests. The three other focused files passed all 126 tests in the preceding run; final CI will verify the full suite on the final head.
- Browser review passed recruiter/admin navigation, template search, light/dark switch, Escape and return focus, and a 375px phone layout. Temporary fixture files were removed; review screenshots remain under artifacts.
- Full frontend run: 820/821 passed, with a timeout in the existing reassignment workflow test. A focused run exposed its immediate drawer assertion racing router completion; changed that assertion to wait for the actual close and gave this multi-step workflow plus axe check a 10-second limit. Subsequent focused run passed reassignment but hit a different existing 5-second TeamWork test under local load; rerunning TeamWork alone without simultaneous build checks.
- Latest frontend TypeScript build passed; lint passed with 12 existing hook warnings and no errors. No business data, permissions or API changes.
- Read selected skills and inspected navigation, route permissions and specialist homes.
- Confirmed explicit user authorization to improve, merge and deploy.
- Started tracking this task while preserving prior planning notes.
- Shared dialog discovery: neither `components/ui/Modal.tsx` nor `components/v2/Modal.tsx` exists. Located existing `components/v2/Drawer.tsx` and `components/Modal.tsx`; use the verified shared dialog rather than inventing paths.
- Implemented grouped tools discovery and plain task names; removed the always-expanded classic section.
- Added verification for search/no-results, admin grouping, routing, focus restoration, specialist queues and interviewer-only navigation. Local checks are running.
- Broader checks caught routing test fixtures that mount the real shell without the ThemeProvider required by the restored switch. Original PR CI also failed on those fixtures; fixing them before release and running the full frontend suite.
- New drawer accessibility check found the shared drawer header was exposed as a second page banner. Explicit presentation semantics remove that duplicate landmark. Corrected invalid Testing Library `exact` role options found by the type checker.

## 2026-09-23
- Started diagnosis of Administrator access to Reports and requested recruiter/overall performance reporting.
- Read `planning-with-files`, `senior-fullstack`, and `code-reviewer` skill guidance.
- Recorded prior uncommitted candidate comparison UI/logic edits to preserve.
- One PowerShell search command failed due to unsupported `2>$null` parsing; reran as separate commands successfully.
- First report-page inspection found fallback hard-coded KPI figures, a fabricated prior-period trend, an empty time-to-hire series, and no recruiter leaderboard/activity section.
- Confirmed Reports route, shared navigation metadata, and backend report APIs all use `APPLICATION_VIEW`; confirmed recruiter workload data is already computed on the server but is not displayed on ReportsPage.
- Service review confirms existing recruiter workload counts are basic workload, not audited actions. Confirmed AuditLog records successful actions for key recruiter workflows (application create/note/move, screening, interview schedule/update/scorecard, offer create/status, and hiring changes).
- Identified menu defect: `AppShell` had no Reports `NavigationItem`. Added Reports item to Governance.
- Added explicit Administrator full-access check in frontend `usePermissions` and backend `PermissionsGuard` after active-user and tenant validation.
- Added date-filtered recruiter action aggregates from successful audit records, scoped to manager/admin roles for team-wide reporting and to self for other report viewers. Added a recruiter table and included the activity breakdown in CSV and Excel exports.
- Removed fabricated KPI fallbacks, inferred probation pass rates, and synthetic prior-period chart data. The empty time-to-fill chart is now a measured average tile; headcount by position now shows approved target, joined hires, and fill rate.
- Committed Reports improvements as `1818f64 fix(reports): restore admin access and show recruiter performance`.
- Implemented unified responsive `VacancyCard` component (`VacancyCard.tsx`, `VacancyCard.test.ts`) across `RecruitmentCommandCenter.tsx` and `VacantListPage.tsx`.
- Committed unified vacancy cards as `b249d9f feat(web): unify responsive vacancy cards`.
- Candidate Comparison Matrix and Fit Scorecard Refinements:
  - Updated `CandidateFitScorecard.tsx` to introduce a `compact` size variant (`size="compact"`, `h-9 w-9`) with scaled typography to prevent overflow in dense multi-column comparison cards.
  - Refactored `ComparisonMatrixCard.tsx` with compact match score badge, awaiting-position state, and streamlined responsive card padding.
  - Enhanced `CandidateComparisonPage.tsx` to preserve user's comparison set when selecting or switching positions (instead of wiping with vacancy applicants), dynamic fit recalculation against the selected position, and real-time synchronization of candidate `ids` in URL search parameters (`syncComparisonCandidateIds`).
- Verification completed:
  - Monorepo full typecheck (`pnpm -r typecheck`): 8 of 8 projects compiled cleanly with 0 errors (`apps/worker`, `apps/api`, `apps/web`, and packages).
  - Web linter check (`pnpm lint:web`): 0 errors, 23 warnings within allowable project threshold.
  - Web unit tests executed and passed (`skillTags.test.ts`, `VacancyCard.test.ts`).
  - System-Wide 10% Visual Compaction & 8px Card Padding (/goal):
  - Achieved ~10% proportional visual compaction at 100% browser zoom without using CSS `zoom` or `transform: scale()`.
  - Updated root typography token `html { font-size: 12px; }` in `tokens.css` for natural ~7.7% proportional shrink across all rem-based Tailwind utilities.
  - Scaled layout tokens: `--sidebar: 208px`, `--sidebar-collapsed: 72px`, `--header: 48px`, `--page-gutter: 20px`, `--control-height: 32px`, `--control-height-compact: 28px`, `--control-height-touch: 40px`.
  - Scaled UI primitives and components: `PageFrame`, `Button`, `Input`, `Card`, `Badge`, `DataTable`, `MetricCard`, `BreadcrumbsBar`, `Modal`, `AlertDialog`, `AppShell`, `VacancyCard`, `CandidateFitScorecard`, `ComparisonMatrixCard`, `InterviewAgendaCard`, and `MyTargetsWidget`.
  - Set card padding to 8px from all sides (`--space-card: 8px;`, `--rf-space-card: 8px;`, `p-[8px]`) across cards, metric cards, vacancy cards, kanban cards, and reports cards.
  - Verification results:
    - `pnpm --dir apps/web check:design-tokens`: 0 violations across 93 strict boundary files.
    - `pnpm -r typecheck`: 8 of 8 projects compiled with 0 errors.
    - User visual confirmation in Chrome DevTools showing vacancy cards with 8px padding and sleek high-density layout.
  - Brand Button Color Alignment:
    - Configured `--color-blue-600: oklch(0.51 0.14 249.51);`, `--color-blue-700: oklch(0.44 0.14 249.51);`, and `--color-blue-500: oklch(0.58 0.14 249.51);` in `index.css` under `@theme inline` and global CSS utilities.
    - Updated `--color-action` and related tokens in `tokens.css` to match `oklch(0.51 0.14 249.51)`.
    - Resolved `PageFrame.tsx` responsive fragment unwrapping in `flattenChildren` helper so actions wrapped in Fragments cleanly separate primary and overflow menus.
    - Monorepo full typecheck (`pnpm -r typecheck`): 8 of 8 projects compiled cleanly with 0 errors.
    - Design tokens check (`pnpm --dir apps/web check:design-tokens`): Passed (97 strict files; 0 violations).
    - Full Web test suite (`pnpm --dir apps/web test`): 69 test files passed (287/287 tests passed, 0 failures).

## 2026-10-12 — old production restored; v2 local only
Production is pinned to classic commit e2ef442 / deployment dpl_4CWQRx6YHvJ6p9CHvminiiqEiFg5. Vercel autoAssignCustomDomains=false; do not release v2 until the user approves after local testing. Latest v2 source stays on local main 16e26b3. Local web 127.0.0.1:5173 and API 127.0.0.1:3000 run against isolated Recruitment_V2_Local_20261012; original Recruitment_DB remains unchanged. Login and Users screen verified locally; full workflow acceptance testing is pending. Evidence and restart instructions: artifacts/rollback-review/verification.md.

# 2026-10-13 — Figma workflow implementation

User approved all six recommendations. Skills loaded, scope and findings recorded. Existing implementation helpers and current frame IDs recovered. No production/code/mobile mutations authorized or planned.

Discovery complete: local component keys/properties, IBM Plex Sans styles, current theme colour tokens and Glass Neo effects verified. Only legacy FLOAT tokens exist (radii 6/8/12); approved v4 geometry is 12/16 and will be preserved from live controls rather than resetting to older tokens. Existing workflow states are arranged in five-column grids. New states will form an additional grid below current desktop frames, with Light/Dark parity.

Employee Light/Dark: added Interviews/Joining tabs, reschedule/no-show/attendance, assignment-only evaluation/licence review, two-check technical joining and three-check clinical readiness, revised/expired/declined offers, held-job commitments and outcomes for import/send/join/reopen. Manager Light/Dark: unified requisition/goal form, edit-existing-plan, validation and activation outcomes, own scorecard completion and decisions with outcomes. Admin rule and permission views are updated. All changes committed in Figma; structural/visual verification and targeted corrections are next.

Targeted corrections committed: proper task/calendar/check tab icons; connected original HRIS pipeline/import/hold paths; distinct single vs bulk import results with accurate Applied/Screening/Interview counts; removed joined Lina from active offers; pending checklist save outcome; distinct manager vs candidate offer changes; sent/approved/reminder states; correct Salma rejection and separate Nourhan no-show closure; restricted specialist header/sidebar; canvas scenario entry guides. Joining screenshot visually passes. Manager activation now has an active plan state and reassignment only commits from the actual drawer footer.

Completed verification: every updated desktop frame passes layout/button/destination checks; 1,286 existing/new prototype navigation actions resolve; all new scenarios reachable through workspace or role-scoped canvas entry points. Required checklist and approval guards verified. Input growth was corrected after screenshots revealed inherited centered-value positioning; 166 field geometries now pass. Final representative screenshots pass with the approved IBM Plex Sans, glass-neumorphism, SGH colours and Light/Dark modes. Bulk/single candidate names and initials match CV source records. Evidence saved to workflow-six-points-verification.json. Application, mobile and public deployment remain untouched.

# 2026-10-13 — Integration assessment

Selected planning-with-files, code-reviewer and figma-use. Route/file discovery begun. This turn is analysis only; preserve app code and public classic deployment.

# Integration assessment completed — 2026-10-13

Read local routes, classic App at the pinned reference, backend gates, My Work filters, capability controllers/schema and nine live Figma frames across Employee/Manager/Admin. Saved evidence-backed preservation map and local integration order. No app/Figma writes, production changes or runtime tests. Only assessment and planning artifacts changed.

Search errors: several inferred directory names did not exist; corrected using rg file inventory (import, email and public-interviews paths). One file-inventory pipeline failed because the outer shell expanded $input; replaced it with direct rg globs. No state mutations resulted.

# Business-complete design started — 2026-10-13

User confirmed final hiring approval for every hire. Inspected three role pages and existing dependencies. Components/input/select/badge property keys, SGH variable collection/modes and Light/Dark Glass Neo styles verified; IBM Plex Sans font styles available. No Code Connect mappings found; local masters provide all required dependencies. Planned contextual states preserve main navigation and avoid replacement of granular permissions.

Error: UX recommendation command hit Windows cp1252 UnicodeEncodeError. Retried with Python UTF-8 mode; keep the approved product font/palette rather than switching to generic recommendations.
Discovery recovery: a read-only icon lookup encountered a missing legacy icon ID; safeToRetryWithoutCanvasRead=true. Replaced direct dereference with current instance/main-component inspection. One source-controller search used a non-existent inferred filename; source evidence from verified hiring/interview controllers remains valid. No design mutation occurred in either failure.
Employee Light/Dark business states added and initial layout/font checks pass: final approval pending/approved/declined, capacity block, bank/pools/import review, document versions/requests, correspondence failures, follow-ups, access changes and stale/loading states. Existing joining-ready action now submits for final approval rather than bypassing it. Manager Light final hiring and requisition decisions added; initial structure checks pass. New controls are contextual; main navigation stays unchanged. Detailed visual and semantic audit is next.
Manager and Admin Light/Dark composition completed with initial structure/font checks passing. A final-approval screenshot passes typography, card alignment and field geometry. User confirmed responsible Recruiter records actual joining after final approval; recorded the required backend permission alignment. Source inspection clarified cancellation rejects all live applications; design copy and impact guards are being aligned. Remaining work: external candidate/auth journeys, targeted semantic fixes, permission guards, complete reachability and final screenshots.
Final layout pass fixed badge widths and centered input values, and added semantic action icons. Candidate forms are grouped at a readable desktop width and require consent before submission. An expired candidate invitation no longer has a path into a named person’s portal. Specialist/interviewer outcomes remain in their assigned scope. Error: both Manager guard updates rolled back because changing instance text invalidated cached child node references (safeToRetryWithoutCanvasRead=true). Replaced cached text nodes with string snapshots and fresh instance-child discovery before each update; retrying the corrected batch.
Scoped layout/reachability audit passed all Employee/Admin business frames and found two small Manager width issues, both corrected. Main navigation stays at 3 Employee / 3 Manager / 8 Admin destinations; the extra frames represent prototype states. Token contrast checks showed Light primary white text on brand emerald at 3.11:1; adjusted Light gradients to semantic SGH dark green (minimum 5.44:1) and Dark gradients to SGH emerald/bright green with dark text (minimum 5.91:1). The font remains IBM Plex Sans. Final semantic cases include expired licence at actual joining and invalid/expired staff access.
Business scenario entries are connected from the original START HERE guides, including separate candidate journeys. Loading and provider-test prototypes now have timed terminal outcomes. Final case guards: pending final approval and clinical approval cannot join; candidate privacy consent is required; cancellation waits for resolved commitments; the dedicated final approver has isolated approve/decline/outcome paths. Main navigation remains unchanged.

Business design completed: all 252 new Business states pass the final six-page scoped audit, with valid destinations and reachability, IBM Plex Sans, aligned fields and no scoped row/content-clipping issues. Narrow approver/licence/interviewer paths remain isolated. Screenshot review exposed external content clipping missed by the original audit; fixed 48 external/access frames and strengthened the containment check. Also corrected Admin variable-chip wrapping, table columns/headers and drawer bounds. Six final screenshots reviewed. Primary endpoint contrast measured on 344 enabled controls: minimum 5.440:1 Light and 5.905:1 Dark. Saved business-design-readiness.md with decisions, lifecycle/ownership, capability parity, exceptions, code gaps and 26 local acceptance scenarios; business-design-verification.json retains audit and mutation evidence. No app code, mobile, database, deployment or Git mutation.

Local implementation planning requested. Verified HEAD 16e26b3 and existing scripts for web/API/worker type checking, lint, unit, database and browser checks. Read design handoff and isolated preview restart record. No application tests or services started in this planning turn. Search error: an inferred features/seat directory does not exist; App.tsx results remain valid. Corrected discovery to rg file inventory rather than assuming a feature path.

Saved docs/local-v2-replacement-plan.md with nine staged deliveries, entry/exit conditions, complete hiring trial after phase 5, preserved features/history, explicit permission and joining rules, safe local restore and final same-address cutover. Updated task_plan.md with future implementation checklist. Plan-only task complete; source files, services, database, Figma, mobile and deployment unchanged.

User requested English. Converted the complete saved local replacement plan to English, preserving phase order, acceptance criteria, approved rules and local-only scope. Implementation remains unstarted.

# Phases 1–3 implementation — 2026-10-13

Continued the local replacement on branch `codex/local-desktop-upgrade` at `16e26b3`. No commit, no production change, and no write to `Recruitment_DB`. Stopped after phase 3.

Preserved the pre-change stash `pre-phase1 local-desktop-upgrade snapshot 16e26b3` (object `bb5633aa901fdb7bb0d866d4596126d680899571`). Recovery remains `git stash apply stash^{/pre-phase1 local-desktop-upgrade snapshot 16e26b3}`. Older stashes were left in place.

Verified the isolated API start script, applied `20261013_joining_policy` only to `Recruitment_V2_Local_20261012` and to a disposable restore of the phase-1 dump, then dropped that restore. Tagged Registered Nurse as clinical and Senior Software Engineer as technical. Added local user `v2.interviewer@recruitflow.local` with the INTERVIEWER role. Scenario logins for admin, recruiter, manager, final approver, licence specialist and interviewer returned the expected roles. Mail stayed in the start script's console mode. Document bytes for the 26 stored keys are not on disk.

Shared desktop work: IBM Plex Sans on the token stack and dev fixtures, seat navigation shows every permitted destination, More (classic) stays the classic drawer, and TabsV2 covers loading, empty, error and disabled samples. Playwright reviewed 1280, 1440 and 1920 in both themes. Horizontal overflow was 0. Escape closed More (classic) and returned focus to that button. ArrowRight moved the fixture tab to Approval.

Joining foundation: `joining-policy.ts`, shared contract codes, additive Prisma columns, seed and migration grants, both Joined write paths, stale-approval invalidation, and narrowed hiring-case, licence and interview payloads. Unit tests cover missing approval, wrong owner, wrong organization, incomplete checks, expired licence, stale approval and preserved snapshots. Database specs that need a dedicated test URL were updated and still skip when that URL is unset.

AppShell assertion was corrected so Templates stays in the admin sidebar. The application-stage Joined path now also marks the hiring case Joined. The rules-pack allow-list includes `getInterview`. The master-data round-trip spec no longer constructs Prisma when its test URL is unset.

Package typechecks, lint, design-token check, web unit tests and worker unit tests passed. The API unit run passed after two spec fixes; one extractor timeout passed on an isolated retry. Package builds then passed: `pnpm --dir apps/api build` (nest build, exit 0), `pnpm --dir apps/web build` (tsc -b && vite build, exit 0), and `pnpm --dir apps/worker build` (tsc, exit 0). Root `pnpm build` was not used because that script is `pnpm -r build` and would re-enter the root script. `pnpm test:db` and `pnpm test:browser` were not run. Full command results, screenshots and restore evidence are in artifacts/local-desktop-upgrade/phases-1-3-report.md.

# Phase 4 implementation — 2026-10-13

Continued the local replacement on branch `codex/local-desktop-upgrade` at `16e26b3`. No commit, no production change, and no write to `Recruitment_DB`. Stopped after phase 4. Phases 5–9 are not started.

The web server already on `127.0.0.1:5173` and the API started with `artifacts/rollback-review/start-local-v2-api.ps1` were left running. Mail stayed in console mode. The outbox worker stayed stopped. No new migration. The phase 1 dump was not restored again.

Aligned the isolated reporting tree to the existing seed rules so Hassan could assign Sarah. Reduced VR-2026-011 from 2 seats to 1 after fixing the target body to send `seats`. Added obviously sample candidate Phase4 Sample and moved the application to Screening. Counts on My Work, Open jobs and Candidates come from those rows and survived refresh. Cancel impact allowed close and the job was left Open. More (classic) still opens and Escape closes it. Narrow overflow on the requisition drawer and the pipeline was 0.

Web typecheck and the requisition unit file were re-run after the seats rename and passed. Earlier api, web and worker typechecks, project eslint and the design-token check had already passed. `pnpm test:db` and `pnpm test:browser` were not run.

Walkthrough evidence, screenshots and the command list are in artifacts/local-desktop-upgrade/phase-4-report.md. Completed machine record: artifacts/local-desktop-upgrade/phase-4-walkthrough/evidence-continue.json.

# Phase 5 implementation — 2026-10-13

Continued the local replacement on branch `codex/local-desktop-upgrade` at `16e26b3`. No commit, no production change, and no write to `Recruitment_DB`. Stopped after phase 5. Phases 6–9 are not started.

Reused Vite on `127.0.0.1:5173`. Rebuilt the API with `artifacts/rollback-review/start-local-v2-api.ps1` after the application payload gained `rejectionReason`. Mail stayed in console mode. The worker stayed stopped. No new migration.

Ran one technical hire on `VAC-2026-010` and one clinical hire on `VAC-2026-011`. Each joining counted once. Final approval, a declined approval, the last seat, and an expired licence did not count a hire. The interviewer, licence specialist, administrator, and final approver were checked against those records. Phase 4’s Screening file is still Screening.

Package typechecks, project eslint (13 warnings), the design-token check, and the phase unit tests passed. The read-only recheck passed again after the browser clicked the blocked joining actions. Evidence is in artifacts/local-desktop-upgrade/phase-5-report.md.

# Phase 6 implementation — 2026-10-13

Continued the local replacement on branch `codex/local-desktop-upgrade` at `16e26b3`. No commit, no production change, and no write to `Recruitment_DB`. Stopped after phase 6. Phases 7–9 are not started.

Reused Vite on `127.0.0.1:5173`. Rebuilt the API with `artifacts/rollback-review/start-local-v2-api.ps1` after the local-message path import was fixed. Mail stayed in console mode. The worker stayed stopped. No new migration.

Sarah reviewed one candidate workbook (1 valid, 1 invalid, 1 duplicate skipped) and confirmed it. One bank identity stayed one person and was added once to `VAC-2026-011`. A small PDF is in that file’s document history. The failed acknowledgement attempt stayed when retry wrote a Sent attempt to the local test destination. Ahmed’s mail test stayed unverified. Phase 5 joined counts stayed 1 of 1 and 1 of 2. Phase 4’s Screening file is still Screening.

Package typechecks, project eslint (13 warnings), the design-token check, and the phase unit tests passed. Browser checks covered 1440 and 390 in light and dark. Evidence is in artifacts/local-desktop-upgrade/phase-6-report.md.

# Phase 7 implementation — 2026-10-13

Continued the local replacement on branch `codex/local-desktop-upgrade` at `16e26b3`. No commit, no production change, and no write to `Recruitment_DB`. Stopped after phase 7. Phases 8–9 are not started.

Reused Vite on `127.0.0.1:5173`. Rebuilt the API with `artifacts/rollback-review/start-local-v2-api.ps1` after the position-level target was saved, then read 17 back. Mail stayed in console mode. The worker stayed stopped. No new migration.

Ahmed saved the organization activity matrix, previewed a protected joining profile without applying it, deactivated one disposable user, changed that user’s reporting line, and recorded one local invitation. Hassan’s team result listed Mona only. Ahmed’s report and export covered the wider team. Sarah opened configuration and her application file without an individual salary. Phase 5 joined counts stayed 1 of 1 and 1 of 2. Phase 4’s Screening file is still Screening. Phase 6’s sample file is still Applied.

Package typechecks, project eslint (13 warnings), the design-token check, and the phase unit tests passed. Browser checks covered 1440 and 390 in light and dark. Evidence is in artifacts/local-desktop-upgrade/phase-7-report.md.

# Phase 8 implementation — 2026-10-13

Continued the local replacement on branch `codex/local-desktop-upgrade` at `16e26b3`. No commit, no production change, and no write to `Recruitment_DB`. Stopped after phase 8. Phase 9 has not been started.

Reused Vite on `127.0.0.1:5173`. Rebuilt the API with `artifacts/rollback-review/start-local-v2-api.ps1` before the walkthrough. Mail stayed in console mode. The worker stayed stopped. No new migration.

Two public applications were created on a new open sample job, `VAC-2026-P8`. `APP-2026-023` is `7a768adc-c9e1-49e1-8829-82cacdd73497`. `APP-2026-024` is `1c55dcca-939f-47e9-9620-ceadbf62e982`. Each portal showed only its own reference. A missing consent post was rejected and created no candidate. The requested PDF stayed `AwaitingVerification` with no joining check and no compliance row. A revoked link returned no file bytes. A held sample job refused scheduling, and an occupied slot refused a second booking. Sarah’s sign-in still opened My Work, and `/portal` stayed the candidate entry. Phase 5 joined counts, the phase 4 Screening file, the phase 6 Applied file, L4-TECH at 17, and the phase 7 users were left as they were.

Package typechecks, project eslint (13 warnings), the design-token check, and the phase unit tests passed. Browser checks covered 1440 and 390 in light and dark. Evidence is in artifacts/local-desktop-upgrade/phase-8-report.md.

# Phase 9 implementation — 2026-10-13

Continued the local replacement on branch `codex/local-desktop-upgrade` at `16e26b3`. No commit, no production change, and no write to `Recruitment_DB`. Stopped after phase 9. The public release has not been started.

Reused Vite on `127.0.0.1:5173` and the isolated API already on port 3000. Mail stayed off. The worker stayed stopped. No new migration. More (classic) was removed from the sidebar after each classic capability still had a gated home. Sarah’s login opens My Work and stays there on refresh. `/settings/targets` still opens Targets. Ahmed opened the advanced pipeline page and did not apply a rule. Anonymous document reads return 401. Desktop widths 1280, 1440, and 1920 were checked in light and dark, including Chrome and Edge for the classic URL. The phase-1 dump restored onto `recruitment_v2_phase9_recover_20261013` (15 users, 28 candidates, 8 vacancies, 18 applications) and that database was dropped. Protected walkthrough rows were unchanged afterward.

Package typechecks, project eslint (13 warnings), the design-token check, and the navigation unit tests passed. `pnpm test:db` and `pnpm test:browser` were skipped. Evidence is in artifacts/local-desktop-upgrade/phase-9-report.md.
# 2026-10-28 — v2 recovery audit

Started product/design/capability review. Read repository instructions, RTK rules and the three selected skills. Confirmed baseline and existing local modifications; requested optional examples from the user while continuing discovery. No app-code, database, deployment, branch or remote mutation.

Completed employee-focused audit and saved docs/employee-journey-audit-2026-10-28.md. Reviewed v1 retained capability plan, v2 route/shell components, employee pages, file loader, task projection and candidate activity component. Browser walkthrough used existing session and only read/open/cancel actions. Recorded twenty width measurements (five surfaces x four widths). Verified candidate filter return succeeds, import/CV-bank destinations loop, and My Work return reaches a job ownership restriction. Cancelled screening and offer dialogs without saving; restored viewport. Baseline checks: five targeted web test files / 285 tests passed (53.32s), web typecheck exit 0, design-token check exit 0 with recorded legacy exceptions. No runtime data modification or deployment. Audit report separates runtime evidence, source-derived gaps and unresolved API/data discrepancies.

Follow-up: user asked for colors, clarity, guiding icons, and feature/presentation gaps against previously compared systems. Identified Odoo as the only explicitly named benchmark in local files and requested optional names of others. Inspected reference contact sheet, My Work and application reference images, local source and indexed official Odoo 19 documentation. Wrote docs/employee-visual-odoo-benchmark-2026-10-28.md with prioritized feature mapping, semantic icon and color direction, screen concepts and verification criteria. No app changes, no new runtime/color-contrast tests, no direct Odoo account. Official page fetch timed out; indexed primary-source excerpts were available. HTML extraction using BeautifulSoup failed because the module was unavailable; Python standard library extraction succeeded.

User supplied Linear, Ashby and Notion and clarified each reference's purpose and priority. Consulted indexed official documentation and extended the benchmark with a mapping for all four references, workflow/visual gaps and source links. Vendor products were not directly operated; the report distinguishes documented behavior from proposed RecruitFlow design and unverified current behavior.

Planning request completed: authored the canonical employee-experience implementation plan, an execution spec and 19 individual tickets. Preserved both audit inputs and existing app changes. Plan covers nine phases, dependencies, visual/icon/contrast contract, state/API/data integration, milestones, risks, 18 acceptance cases, exact repository gates and controlled recovery/release. Checked 21 Markdown files for relative-file links, complete ticket sequence, backward-only dependencies, initial progress/status and acceptance coverage; zero errors. Planning-document diff whitespace check passed. No new app test run was required or claimed for documentation-only changes; prior 285 tests remain historical audit evidence.

Notion design follow-up completed: created docs/notion-inspired-design-spec.md covering system-wide appearance, SGH brand/token use, consistent outline icons, flat surfaces, selective motion timings, reduced motion and performance measurement/budgets. Updated main plan to v1.1, tracker and tickets 01/02/03/18/19; added 20 system visual coverage and 21 motion/performance. Scope now explicitly includes visual consistency for remaining role/admin/report/auth/public routes while preserving functional boundaries. Final Phase 8 sequence is 20 → 21 → 18 → 19. Validated 24 Markdown files, all relative file links, ticket IDs/statuses, dependency DAG and 20 acceptance cases: zero errors. Whitespace check passed. No application code/test/build/performance run, database mutation or deployment in this task. Official Notion and web.dev docs informed the specification; no exact shared Notion icon asset library was asserted. The skill's generic landing-page/font suggestions were not adopted over SGH/product requirements.

---


## Employee experience Phase 0 — 28 October 2026
Recorded source snapshot, static inventory, focused mocked test, typecheck and existing bundle measurements. Gate remains incomplete; no database restore or write tests attempted. See phase-00 baseline evidence for outcomes and inspection errors.

Phase 0 continuation: migrated, backed up and restored synthetic PostgreSQL data; built current web source in a temporary directory and measured login. Gate remains incomplete; details and command failures recorded in phase-00 evidence.

Phase 0 continuation: seeded isolated environment, verified database and delivery boundary, measured employee routes, and reproduced two current web test failures. See phase-00 evidence; owner gate review remains pending.

Phase 0 subsequently completed for isolated local development: reviewed source archive hash, loopback listeners and independent API-to-disposable-DB/outbox verification; synthetic database/attachment restore and current-source signed-in baselines are documented. Two current web failures remain unresolved; full API/worker/DB testing and real-data/attachment recovery are not claimed and remain later gates. Tracker updated; production release is not authorized.

## Phase 1
Read tickets 02/03, design spec and project directions; auditing affected components before edits.

Phase 1: 196 focused tests passed; later drag/Display tests 38 passed and motion test 1 passed; web typecheck and token check passed. Browser evidence and limits recorded in artifacts/employee-experience-recovery/phase-01/verification.md.

Phase 1 follow-up: final focused suite passed 33 tests; typecheck and token checks passed. See phase-01 verification evidence. Baseline failures remain open.

## Phase 2
Started Phase 2 audit; prior jobs adapter and TeamResult failures remain unwaived pending their assigned tickets.

Phase 2 orchestration: AGY corrected the two 04A permission-flow defects, then recreated 04A on clean branch `codex/ticket-04-import-access` from `fc3cce2` for a separate PR. The reported 154 focused tests and static checks passed. Source review found inaccurate per-action permission copy for candidate users with only `CANDIDATE_CREATE` or `CANDIDATE_EDIT`; AGY is correcting this on that clean branch, so 04A is still pending. In parallel, Grok ticket 05 runs in `codex/ticket-05-partial-failure` from `fc3cce2`; do not start 04B until it stops because both may edit the application-file surface. The orchestration review will inspect each branch separately, will not write product code or repeat delegate tests, and will create separate GitHub PRs only after review. `main`, GitLab, merges, and deployment remain unchanged.
