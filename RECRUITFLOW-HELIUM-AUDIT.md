# RecruitFlow Helium Audit & Upgrade Log

- **Workspace:** `D:\Projects\RecruitFlow_Helium_20261229`
- **Branch:** `feat/helium-recruitflow-audit`
- **Canonical Baseline Commit:** `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1` (`Merge branch 'fix/ocean-workflow-parity-dec28' into 'main'`)
- **Host Constraints:** 15.67 GB RAM (~3.11 GB free at start), `C:` 0.82 GB free / `D:` 150.85 GB free; single-concurrency (`concurrency = 1`) enforced for builds, lint, typecheck, and test runs. No other project processes touched.
- **Safety Boundaries:** No production DB/API, no `.env` copied, no external paid calls, no push/merge/deploy, no hiring automation or scoring on sensitive personal attributes.

---

## Stage 0 — Repository Inventory & Reproducible Local Baseline

### Architecture Inventory
- **Monorepo (`pnpm` v11.9.0, Node `v24.12.0`):**
  - `apps/web` — React 19 + Vite 8 + React Router 7 + Tailwind CSS v4 (Ocean Blue V2 shell & pages under `apps/web/src/v2/`).
  - `apps/api` — NestJS 11 modular API (38 modules under `apps/api/src/`, 48 controllers, 305 `@RequirePermissions` / `@RequireAnyPermissions` / `@Public` decorators).
  - `apps/worker` — BullMQ + Redis + Nodemailer background workers (due reminders, scorecard reminders, offer expiry, sweepers).
  - `packages/` — `config`, `contracts`, `design-system`, `validation`.
  - `database/` — Prisma 6.19.3 schema & generated client (`database/generated/client`).
- **68 Registered Frontend Routes** (`apps/web/src/v2/screenRegistry.ts`):
  - Public/Auth/Candidate Entry: 13
  - Core Recruitment Workflows: 19
  - Recruiter Desk: 13
  - Manager Desk: 4
  - Administration: 7
  - Legacy Redirects: 12 (+ `*` catch-all)
- **RBAC & Tenant Scoping:**
  - Three workspace seats (`employee`, `manager`, `admin`) resolved server-first.
  - Global `JwtAuthGuard`, `PermissionsGuard`, and route-level `TenantScopedGuard` + `TENANT_RESOURCE_POLICIES`.
  - Separate compensation permissions: `OFFER_PAY_VIEW` (offer pay) vs `VIEW_CURRENT_SALARY` (candidate current/expected salary).
- **Recent Ocean Blue Redesign (`48ee0dce`):**
  - `cfa1b501`: Extended Ocean Blue to full workflow pages and quick drawers.
  - `10dd2e12`: Completed Ocean Blue workflow review and refresh-failure editor recovery.
  - `f0ca17ae`: Validated real V2 CSS selector lists including dark themes and nested media rules.

### Verification of Prior Repo Audit Notes (`SECTION_F` / `SECTION_G`)
- **Refuted (already fixed in `48ee0dce`):**
  - `F1` (`recruiter-targets.controller.ts`): Consistently uses `@RequireAnyPermissions('VACANCY_MANAGE', 'VACANCY_ASSIGN')`.
  - `F3` (`screening.service.ts`): Validates `rawCurrencyInput` against `SUPPORTED_CURRENCIES` before normalizing.
  - `F5` / `F6` (`users.service.ts`): `assignRole`, `removeRole`, and `listAssignable` are tenant-scoped (`organizationId`).
  - `H-5` (`applications.service.ts`): `updateStage` runs inside `$transaction` with conditional `updateMany` (CAS).

### Baseline Gate Results (at `48ee0dce`)
| Gate | Status | Result / Notes |
|---|---|---|
| `pnpm install --frozen-lockfile --prefer-offline` | PASS | 991 packages, 30.4s |
| `pnpm db:generate` | PASS | Prisma Client v6.19.3 generated in 666ms |
| `pnpm typecheck` (`api`, `web`, `worker`) | PASS | Exit 0 |
| `pnpm check:design-tokens` | PASS | 91 strict files; 1741/10420 legacy production utilities; 0 grandfathered strict files |
| `pnpm lint` | **FAIL (baseline)** | 13 `@typescript-eslint/no-explicit-any` errors in `apps/api/src/auth/adm08-sessions.spec.ts` (0 warnings) |
| `pnpm test:worker` | PASS | 4/4 files, 22/22 tests (1.09s) |
| `pnpm test:api` | **FAIL (baseline policy conflict)** | 135 passed, 27 skipped (Postgres integration), 2 failed (972 passed, 193 skipped, 2 failed in 60.51s). Both failures (`b2-no-delete.spec.ts` & `rules-pack.db.spec.ts`) flag `ADM-07` permanent deletion (`authToken.deleteMany` / `user.deleteMany`) in `apps/api/src/users/users.service.ts`. |
| `pnpm test:web` (`--maxWorkers=1`) | **PARTIAL (stopped at 10m)** | 43/179 files passed, 0 failures before canceling to avoid holding the 16 GB machine for ~40 minutes on a single worker. |

---

## Implemented Atomic Slices & Decisions

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **Slice 1** | `ca1bd51c944810f2444d9d5a4f94db06854bdaf1` | `fa9992519852709f325931e8223f513493799d9e` | Security & Data Integrity | Enforced `accessControl.assertApplicationAccess(user, input.applicationId)` in `POST /interviews/self-schedule-link`, attributed `applicationNote.authorId` to `user.userId`, aligned `getInvitationView` duplicate status check to include `'Rescheduled'`, moved conflict and duplicate checks inside `$transaction` in `bookSelfSchedule`, and added `safeDownloadFilename` header sanitizer (used on `GET /interviews/:id/cv`). **Verified:** `self-schedule.spec.ts` 13/13, `content-disposition.spec.ts` 2/2, `apps/api` typecheck PASS, scoped eslint PASS. | **GO** |
| **Slice 2** | `9a09e14fa5b94d4adfa50dda3c2553167e0f0a53` | `7885c2608acf7c50be657fcdf304125f0d369dd3` | Security & Performance | Applied `safeDownloadFilename` to `GET /documents/:id/download`. Replaced full `include` with `CV_BANK_LIST_SELECT` in `listCvBank` and `exportCvManifest` so `extractionText` (full raw CV text / PII) is never loaded or transmitted on list/manifest calls (`extractionText: null` preserves contract). Bounded `storage.exists` concurrency (`STORAGE_STAT_CONCURRENCY = 16`) in `exportCvManifest` and `getBackupStatus`. **Verified:** `apps/api/src/documents/__tests__` 3/3 files (9/9 tests), `apps/api` typecheck PASS, scoped eslint PASS. | **GO** |
| **Slice 3** | `bb8e887898a27a78c99f8ee36b810586980c4ad6` | `e92a70e117e87e6d8ebd69e08a252dbd5070ec38` | Maintainability / Lint Gate | Replaced the 13 baseline `no-explicit-any` casts in `apps/api/src/auth/adm08-sessions.spec.ts` with typed `unknown` / service type imports. **Verified:** `adm08-sessions.spec.ts` 12/12, `apps/api` typecheck PASS, full monorepo `pnpm lint` PASS (0 errors, 0 warnings). | **GO** |
| **Slice 4** | `cc345c4aa88fc703c4c88e70cf94b6f7dcd03288` | `23557b534ec59636ca390e4e6f0ac92463a0d6ef` | Performance / Stability | Bounded `apps/web/src/v2/api/viewCache.ts` with LRU eviction (`MAX_VIEW_CACHE_ENTRIES = 120`) and refreshed recency order on `readViewCache` / `writeViewCache` / `loadCachedView` so long sessions with many search/filter queries cannot retain unbounded memory. **Verified:** `viewCache.test.tsx` 6/6, `apps/web` typecheck PASS, scoped eslint PASS. | **GO** |
| **Slice 5** | `0a705533d0e88fef281a82ec56765931376fd683` | `f238f9c802f2ba426f6ae91468aa2412c0ad4009` | Security & Performance | Switched `PermissionsGuard` (`apps/api/src/common/guards/permissions.guard.ts`) from nested `include` (which loaded `passwordHash` and full role/permission records on every authenticated request) to minimal `select` projection for `role.code` and `permission.code`. **Verified:** `permissions.guard.admin-only.spec.ts` 23/23, `apps/api` typecheck PASS, scoped eslint PASS. | **GO** |

---

## Final Build, Bundle & Quality Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| `pnpm --dir apps/api build` | PASS | `nest build` exited 0 |
| `pnpm --dir apps/worker build` | PASS | `tsc -p tsconfig.json` exited 0 |
| `pnpm --dir apps/web build` | PASS | `tsc -b && vite build` in 2.44s |
| `pnpm check:bundle` | PASS | Main JS `280.77 KB` raw / `84.75 KB` gzip (`<= 500 KB` / `150 KB`); Main CSS `157.94 KB` raw / `24.48 KB` gzip / `19.39 KB` brotli (`<= 225 KB` / `60 KB`); PDF chunks lazy-loaded |
| `pnpm check:design-tokens` | PASS | 91 strict files; 1741/10420 legacy production utilities; 0 grandfathered strict files |
| `pnpm lint` | PASS | 0 errors, 0 warnings across `apps` and `packages` |
| `pnpm typecheck` | PASS | Verified on `api`, `web`, and `worker` |

---

## Open Items & Unverified Gates (Require Review / Local DB)

1. **Product Policy Conflict (Baseline, untouched):** `apps/api/src/common/__tests__/b2-no-delete.spec.ts` and `apps/api/src/rules-pack/__tests__/rules-pack.db.spec.ts` fail because `ADM-07` in `apps/api/src/users/users.service.ts` performs permanent `authToken.deleteMany` and `user.deleteMany` for unused `Invited` users. Needs an explicit policy decision: either add an allow-list / exception for `ADM-07` or switch unused invited-user removal to soft-archive.
2. **Interview Availability Conflict Title Redaction:** `POST /api/v1/interviews/availability` (`checkConflicts`) returns the conflicting interview's `title` across the organization regardless of caller ownership; not modified because no active frontend caller was found and policy for displaying slot labels should be confirmed.
3. **Spreadsheet Formula-Prefix Hardening:** `access-export.builder.ts` already neutralizes formula prefixes (`^[=+\-@\t\r]`). `documents.service.ts` (`exportCvManifest`), `reports-excel.helper.ts`, and `candidates.service.ts` (`exportExcel`) use SheetJS XLSX string cells (`aoa_to_sheet` / `json_to_sheet`), which should be reviewed for optional prefix neutralization if CSV re-export workflows are used.
4. **Heavy Chunk Opportunity:** `TeamResultV2` builds to `353.39 KB` raw / `104.27 KB` gzip (likely dominated by chart library code); consider lazy-splitting chart views if profiling shows slow initial manager render.
5. **Unrun Gates (No Local DB / Disposable Seed in Isolated Copy):**
   - Postgres integration specs (`*.db.spec.ts` — 27 files skipped in `test:api`).
   - Live browser E2E matrix (`pnpm test:browser`) and before/after responsive screenshots at 320/390/768/1440 (no local API/DB running in this isolated copy).
   - Full 179-file `apps/web` test suite (partial baseline: 43/179 passed, 0 failures in 10m under `--maxWorkers=1`).

---

## H02 Continuation — Branch `feat/helium-recruitflow-h02`

- **Frozen H01 Branch Preserved:** `feat/helium-recruitflow-audit` remains untouched at `0b843096942c1e993000aba4eca5105e1a854a88` (canonical baseline `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1` intact).
- **Isolated Disk / Disposable DB Setup:** All H02 temp/cache/PG directories placed on `D:` (`D:\Projects\RecruitFlow_Helium_20261229\.helium-tmp\`, excluded via `.git/info/exclude`); `C:` had `0.78 GiB` free / `D:` had `146.99 GiB` free. Disposable loopback PostgreSQL 18.4 cluster (`127.0.0.1:55482/recruitflow_h02`) initialized via `C:\Program Files\PostgreSQL\18\bin\initdb.exe` (no system services touched, 81/81 migrations deployed cleanly, daemon stopped on completion).

### H02 Atomic Commits

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H02-1** | `eeba228da33dfeb87c44373549aed0fc20cc73e4` | `b795a430b0fb35947dfbc5e4f6f78dbff7330287` | Security / Concurrency | **Reproduced** `READ COMMITTED` double-booking race against real PG 18.4 (`expected 2 to be 1` on concurrent same-slot/same-interviewer bookings). Fixed `self-schedule.service.ts` by acquiring deterministic sorted transaction-scoped advisory locks via `tx.$executeRaw\`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))\`` before conflict/duplicate checks and moving `nextInterviewCode(tx)` inside the transaction after validation. Verified `self-schedule.spec.ts` (13/13), `self-schedule-concurrency.db.spec.ts` (2/2 on PG 18.4), `apps/api` typecheck PASS, scoped eslint PASS. | **GO** |
| **H02-2** | `608c959d3dc5b9169038870ea0796ed76b6d873f` | `7f4e199b6ba1167e4396f1241ce7d85e50ddc7d0` | Security / Export Safety | Added shared `sanitizeSpreadsheetText` (`apps/api/src/common/http/spreadsheet-safety.ts`) neutralizing `^[=+\-@\t\r]` prefixes and applied it to untrusted text cells in `documents.service.ts` `exportCvManifest`. Verified via `XLSX.read` round-trip in `documents-security-perf.spec.ts` (3/3 files, 10/10 tests), `apps/api` typecheck PASS, scoped eslint PASS. Confirmed `CvBankV2.tsx` is the sole frontend consumer of `GET /documents/cv-bank` and never reads `extractionText`. | **GO** |
| **H02-3** | `ba6d506d2ec18dede08215ca6aa3d2bc019c75ac` | `e4c842b8e0b3fe814e2e57bd6871adedc4d448a2` | Ocean Blue UX | Fixed 3 concrete defects: (1) preserved `candidateId` and `ids` in `CandidatesV2.tsx` `QUERY_KEYS` / `orderedQuery` across view/filter/page switches (clearing `ids` on Bank tab); (2) fixed `.rf2-hsearch__pop` hardcoded `min-width: 420px` overflow in `search.css` with `width: min(420px, calc(100vw - 24px)); min-width: 0; max-width: calc(100vw - 24px);`; (3) raised `.rf2-cvb__page-btn` mobile touch target (`<= 480px`) from `36px` to `44px` in `cv-bank.css`. Verified `CandidatesV2.test.tsx` (21/21), `Scope.test.ts` (6/6), `check:design-tokens` PASS, `apps/web` typecheck PASS, scoped eslint PASS. | **GO** |

### Real PostgreSQL 18.4 Before/After Performance Benchmark (Identical Isolated Setup)

Synthetic nonpersonal fixture: 25 CV documents × ~4.2 KB generic text in `recruitflow_h02` (`127.0.0.1:55482`):

| Measurement | Before (`48ee0dce`) | After (`H02`) | Delta |
|---|---:|---:|---:|
| `listCvBank` (25 rows) raw JSON payload | `125,449 B` | `18,499 B` | **−85.3%** |
| `listCvBank` (25 rows) gzip transfer | `2,604 B` | `1,913 B` | **−26.5%** |
| `listCvBank` cold query + serialize | `19.05 ms` | `12.69 ms` | **−33.4%** |
| `listCvBank` warm avg (5× parallel) | `129.90 ms` | `14.81 ms` | **−88.6%** |
| `PermissionsGuard` row payload / request | `1,530 B` | `117 B` | **−92.4%** |
| `PermissionsGuard` loads `passwordHash` | `true` | `false` | Eliminated |

### Remaining Blockers / Unverified Gates
- **Admin deletion policy (`ADM-07`):** Left unchanged as instructed; `b2-no-delete.spec.ts` and `rules-pack.db.spec.ts` continue to flag `authToken.deleteMany` and `user.deleteMany` in `users.service.ts` pending product owner policy reconciliation.
- **Full multi-role browser screenshot matrix (`320/390/768/1440`):** Not executed live against seeded API/web servers (CSS overflow and touch-target fixes verified via static inspection, `Scope.test.ts`, and `CandidatesV2.test.tsx`).
- **Remaining repo `*.db.spec.ts` suites & full 179-file `apps/web` suite:** Not executed in this single-concurrency pass on the constrained host.

---

## H03 Continuation — Branch `feat/helium-recruitflow-h03`

- **Frozen Refs Preserved:**
  - `main` / `origin/main`: `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`
  - `feat/helium-recruitflow-audit` (H01): `0b843096942c1e993000aba4eca5105e1a854a88`
  - `feat/helium-recruitflow-h02` (H02): `cda4669cd3aded2c51899d933064f0d52985c8f2` (tree `d54c142ed82f06c96cc21e9c1a7ed5de2b4d0844`)
- **Isolated Disk / Disposable DB Setup:** All H03 temp/PG/cache dirs placed on `D:\Projects\RecruitFlow_Helium_20261229\.helium-h03\` (`C:` `0.74 GiB` free / `D:` `146.99 GiB` free). Disposable loopback PostgreSQL 18.4 (`127.0.0.1:55483/recruitflow_h03`), 81/81 migrations deployed, seeded with synthetic nonpersonal demo fixtures (`users: 8`, `roles: 12`, `candidates: 26`, `vacancies: 11`, `applications: 26`, `interviews: 5`, `offers: 10`, `hiringCases: 4`). All daemons stopped cleanly and `.helium-h03` removed afterward.

### H03 Atomic Commits

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H03-1** | `819e8ba32fda545f404daae93ebae4c979db731a` | `fac54c705184f2fed3bc98d3a29c5a478e853a4b` | Security & Concurrency | Extracted shared `lockInterviewSlots` (`apps/api/src/interviews/interview-locks.ts`) with normalized title equality (`trim().replace(/\s+/g, ' ').toLowerCase()`) and lexicographically sorted advisory lock keys (`interview:app:...`, `interview:interviewer:...`). Applied to manual `createInterview`, `updateInterview`, and `bookSelfSchedule` with in-transaction `checkConflicts(..., tx)` and `nextInterviewCode(tx)`. Redacted out-of-scope `title` (`'Busy (scheduled interview)'`) and `interviewId` (`''`) in `InterviewsService.getAvailability` when caller lacks visibility to the conflicting interview's application or attendee seat. Verified: 11/11 interview test files (54/54 tests, including 3/3 real PG 18.4 concurrency tests covering same-app, same-slot, and cross-path manual vs self-schedule), `apps/api` typecheck PASS, scoped eslint PASS. | **GO** |
| **H03-2** | `099b7a7c5ec8c6e6e5216502dc50b8a30e7946ff` | `ce1b097438d77a2c22e178152c84deccf151d772` | Ocean Blue UX (`320px`) | Real browser acceptance caught a `+10.4px` horizontal overflow across every route at `320×700` caused by `body { min-width: 320px; }` in `apps/web/src/index.css` while the vertical scrollbar occupies ~10.4px of `innerWidth = 320`. Changed to `min-width: 0;`. Re-verified live in browser: `wheelDeltaX` dropped from **`10.4px → 0px`** across `/my-work`, `/candidates?candidateId=c-test&ids=a1,a2&view=cards`, `/cv-bank`, and `/search?q=nurse`. Verified: `check:design-tokens` PASS, `Scope.test.ts` (6/6), `apps/web` build (5.43s) + `check:bundle` PASS. | **GO** |

### Real Browser Acceptance Summary (`http://127.0.0.1:4199` → API `127.0.0.1:3099` → PG 18.4 `127.0.0.1:55483`)

| Role | Route | Viewports Checked | Overflow Result (After Fix) | Console / Network (`>=400`) |
|---|---|---|---|---|
| Recruiter (`sarah.ahmed@recruitflow.local`) | `/my-work` | `1440`, `768`, `390`, `320` | `0 px` at all 4 (`wheelDeltaX = 0`) | 0 / 0 |
| Recruiter | `/candidates?candidateId=c-test&ids=a1,a2` → `Cards` | `1440`, `768`, `390`, `320` | `0 px` at all 4; URL preserved `candidateId=c-test&ids=a1%2Ca2&view=cards` | 0 / 0 |
| Recruiter | `/cv-bank` | `390`, `320` | `0 px`; all 3 `.rf2-cvb__page-btn` buttons measured **`44×44 px`** | 0 / 0 |
| Recruiter | `/search?q=nurse` | `390`, `320` | `0 px` (`Candidates 9`, `Jobs 1`) | 0 / 0 |
| Recruiter | `/joinings`, `/candidates/upload-cv` | `1440`, `390` | `0 px` | 0 / 0 |
| Manager (`mona.manager@recruitflow.local`) | `/team-work` | `1440`, `320` | `0 px` | 0 / 0 |
| Admin (`ahmed.mahmoud@recruitflow.local`) | `/users` | `1440`, `320` | `0 px` | 0 / 0 |

### Remaining Unrun / Policy-Pending Items
- **Admin deletion policy (`ADM-07`):** Unchanged; `b2-no-delete.spec.ts` and `rules-pack.db.spec.ts` remain baseline policy conflicts pending product-owner decision.
- **Unrun suites:** Remaining repo `*.db.spec.ts` suites (other than `self-schedule-concurrency.db.spec.ts`), full 179-file `apps/web` test suite, and live browser testing of scorecard submission / CV extraction upload / header search popover (since global header search is not mounted in `AppShellV2.tsx`).

---

## H04 Continuation — Branch `feat/helium-recruitflow-h04`

- **Frozen Refs Preserved:**
  - `main` / `origin/main`: `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`
  - `feat/helium-recruitflow-audit` (H01): `0b843096942c1e993000aba4eca5105e1a854a88`
  - `feat/helium-recruitflow-h02` (H02): `cda4669cd3aded2c51899d933064f0d52985c8f2` (tree `d54c142ed82f06c96cc21e9c1a7ed5de2b4d0844`)
  - `feat/helium-recruitflow-h03` (H03): `25594604f0659679e268a2d54183a75db07500f3` (tree `e4877ccff6e3f2aea1546a9739144eeafdd7f4ab`)
- **Isolated Disk / Disposable DB Setup:** All H04 temp/PG/upload dirs placed on `D:\Projects\RecruitFlow_Helium_20261229\.helium-h04\` (`C:` `0.67 GiB` free / `D:` `142.92 GiB` free). Disposable loopback PostgreSQL 18.4 (`127.0.0.1:55484/recruitflow_h04`), 81/81 migrations deployed and seeded with synthetic nonpersonal demo fixtures. All daemons stopped cleanly and `.helium-h04` removed afterward.

### H04 Atomic Commits

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H04-1** | `9e698e5c6cd4a718870de9b7bb24c09b2b63d4d5` | `da43a623700533f95cf98f82ae3f61fb84d1d7a1` | Security / Concurrency | Added `FOR UPDATE` row lock and closed-status conflict check inside `InterviewsService.updateInterview`'s `$transaction` so a concurrent reschedule or status update cannot resurrect a `Cancelled`, `Completed`, or `No-show` interview. Verified: 11/11 interview test files (55/55 tests, including 4/4 real PG 18.4 concurrency tests covering same-app, same-slot, cross-path manual vs self-schedule, and cancel vs reschedule), `apps/api` typecheck PASS, scoped eslint PASS, `apps/api` build PASS. | **GO** |
| **H04-2** | `173dcdad04c1704c569e9bed36b9ec5f0619c268` | `212377a1b8b6a8aa658db5d25d3532640c60e5cc` | Ocean Blue UX (Mobile Scorecard) | Live browser testing on `/interviews/:id/scorecard` at `390×844` caught the sticky action bar floating over mid-scroll form fields and the Back-to-top button overlapping Section 07's `Pending` badge. Inside `@media (max-width: 680px)` in `apps/web/src/v2/pages/scorecard-v2.css`, switched `.rf2-scorecard__actions` to `position: static;` and reset `.rf2-back-to-top` to `bottom: 16px;`. Re-verified live at `390×844`: action bar sits in-flow below form (`y=1987.1`), Back-to-top (`44×44` at `y=784`) clears `Pending` badge (`y=669.3`) by `>114px`, `wheelDeltaX = 0`, 0 console/network errors. Verified: `check:design-tokens` PASS, `Scope.test.ts` (6/6), `apps/web` build (2.41s) + `check:bundle` PASS. | **GO** |

### H04 Live Browser Workflows (`http://127.0.0.1:4198` → API `127.0.0.1:3098` → PG 18.4 `127.0.0.1:55484`)

| Role | Workflow / Route | Viewports | Outcome |
|---|---|---|---|
| Recruiter (`sarah.ahmed@recruitflow.local`) | `/interviews` → `/interviews/20000000-0000-4000-8000-000000000602/scorecard` → `Back to application` | `1440`, `390`, `320` | **PASS** — Return link restores `/applications/20000000-0000-4000-8000-000000000502`; mobile overlap fixed & re-verified; `wheelDeltaX = 0`, 0 console / 0 network (`>=400`) errors. |
| Recruiter | `/candidates/upload-cv` → `Add manually` | `390`, `320` | **PASS** — Guided Intake Studio + all 14 manual fields labeled cleanly; `wheelDeltaX = 0`, 0 errors. |
| Recruiter | `/joinings` + reload | `390`, `320` | **PASS** — Seeded record rendered & persisted identically across reload (`persistedMatch: true`); `wheelDeltaX = 0`, 0 errors. |
| Manager (`mona.manager@recruitflow.local`) | `/team-work` | `1440`, `320` | **PASS** — 4 team members, 19 open items; `wheelDeltaX = 0`, 0 errors. |
| Manager | `/reports` (`TeamResultV2` + `recharts`) | `1440`, `768`, `390`, `320` | **PASS** — KPI cards, funnel, SVG chart & targets table rendered; `wheelDeltaX = 0`, 0 errors. Verified `TeamResultV2` (`353.39 KB` raw / `104.27 KB` gzip) is already lazy-loaded outside the main entry bundle (`index.js` `280.77 KB` raw / `84.74 KB` gzip), so no speculative chart split performed. |
| Both | Dark/light theme toggle | — | **Not present** in V2 header/account menu (only `Profile` and `Sign out`). |

### Export Scoping & Remaining Unrun Items
- **Reports export scoping:** Confirmed all `ReportsService` endpoints/exports apply `accessControl.getApplicationVisibilityWhere(user)` / `getVacancyVisibilityWhere(user)`. Note: `ReportsController` Excel export endpoints do not carry `@AuditAction(...)` decorators (minor audit-logging gap to consider in a future slice).
- **Admin deletion policy (`ADM-07`):** Left unchanged; `b2-no-delete.spec.ts` and `rules-pack.db.spec.ts` remain baseline conflicts pending product-owner decision.
- **Unrun:** Remaining repo `*.db.spec.ts` suites, full 179-file `apps/web` suite, interactive scorecard draft/submit mutation & CV file upload parsing end-to-end in the browser, and dark-mode screenshot capture (no theme toggle exposed in V2 header menu).

---

## H05 Final Local Candidate — Branch `feat/helium-recruitflow-h05`

- **Frozen Refs Preserved:**
  - `main` / `origin/main`: `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`
  - `feat/helium-recruitflow-audit` (H01): `0b843096942c1e993000aba4eca5105e1a854a88`
  - `feat/helium-recruitflow-h02` (H02): `cda4669cd3aded2c51899d933064f0d52985c8f2` (tree `d54c142ed82f06c96cc21e9c1a7ed5de2b4d0844`)
  - `feat/helium-recruitflow-h03` (H03): `25594604f0659679e268a2d54183a75db07500f3` (tree `e4877ccff6e3f2aea1546a9739144eeafdd7f4ab`)
  - `feat/helium-recruitflow-h04` (H04): `9bc3763b2dc3be08693f4c464b826c2bf3ca2199` (tree `b9a40c0ae2a704d7c98930ff9682fc564cd6382d`)
- **Isolated Disk / Disposable DB Setup:** All H05 temp/PG/upload/training-PDF files isolated on `D:\Projects\RecruitFlow_Helium_20261229\.helium-h05\` (`C:` `0.63 GiB` free / `D:` `142.87 GiB` free). Disposable loopback PostgreSQL 18.4 (`127.0.0.1:55485/recruitflow_h05`), 81/81 migrations deployed and seeded. All daemons stopped cleanly and `.helium-h05` removed afterward.

### H05 Atomic Commit

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H05-1** | `2709ffedab35a4710f97e17bbb07e8d4d2c8fc52` | `4e34e8877770bb0fe4df153ddf5bbeee484b3a03` | Audit Trail / RBAC | Confirmed `@AuditAction` contract on `candidates.controller.ts` (`CANDIDATE_EXPORT_XLSX`) and `vacancies.controller.ts` (`VACANCY_EXPORT_XLSX`). Added `@AuditAction(...)` to all 4 Excel export endpoints in `ReportsController` (`REPORT_OVERVIEW_EXPORT_XLSX`, `REPORT_VACANCY_TRACKER_EXPORT_XLSX`, `REPORT_CANDIDATE_ACTIVITY_EXPORT_XLSX`, `REPORT_MONTHLY_MANAGER_EXPORT_XLSX`), preserving `APPLICATION_VIEW` RBAC and zero sensitive query logging. Verified via `reports-export-audit.spec.ts` (4/4) and live HTTP `GET /api/v1/reports/export.xlsx` (`AuditLog` written). | **GO** |

### Real End-to-End HTTP Mutation Proofs (`127.0.0.1:3097/api/v1` → PG 18.4 `127.0.0.1:55485/recruitflow_h05`)

| Workflow | Proof Executed | Result |
|---|---|---|
| **Interview Scorecard Lifecycle** (`TEST-ONLY` past interview, no clock change) | Draft save → readback → Submit → readback → Duplicate retry → Non-attendee denial → `AuditLog` check | Draft `201` (`"Draft"`), Submit `201` (`"Submitted"`, `isLocked: true`), Duplicate `409` (`SCORECARD_ALREADY_SUBMITTED`), Non-attendee (`omar.nasser`) `403`, **1** persisted row, `AuditLog` (`SCORECARD_SUBMIT`) `true`. |
| **CV Upload Multipart** (synthetic minimal PDF, unsafe filename `../test;bad"name.pdf`, fake `MZ` PDF, no AI provider) | Upload valid PDF → Upload fake executable PDF → `GET /documents/:id/download` → `GET /documents/cv-bank` | Valid `201` (`scanStatus: "Clean"`, sanitized `fileName: "test_bad_name.pdf"`, `hasSha256: true`), Fake PDF `201` (`scanStatus: "Rejected"`), Download `200` (`Content-Disposition: attachment; filename="test_bad_name.pdf"`), `cv-bank` `extractionText` omitted (`false`). |
| **Joining Compliance Task** | `PATCH /hiring/20000000-0000-4000-8000-000000000861/compliance/:reqId` → reload `GET` → `AuditLog` check | `PATCH 200`, persisted `status: "Verified"`, `verificationNote: "TEST-ONLY H05 compliance check"`, `AuditLog` (`HIRING_COMPLIANCE_UPDATE`) `true`. |
| **Report Excel Export Audit** | Manager `GET /reports/export.xlsx` → XLSX signature + `AuditLog` check | `200`, valid XLSX (`PK\x03\x04`, `38,448 B`), `AuditLog` (`REPORT_OVERVIEW_EXPORT_XLSX`, `result: 'SUCCESS'`) `true`. |

### Broad Final Gate Results (`feat/helium-recruitflow-h05`)

| Gate | Status | Result |
|---|---|---|
| `pnpm test:worker` | **PASS** | 4/4 files, 22/22 tests (0.55s) |
| `pnpm test:api` (with `H02_TEST_DATABASE_URL`) | **PASS except unchanged ADM-07 policy conflict** | 140 passed, 27 skipped (Postgres `RULES_TEST_DATABASE_URL` not set), 2 failed (**993 passed, 193 skipped, 2 failed** vs baseline 972 passed). Only failures: `b2-no-delete.spec.ts` & `rules-pack.db.spec.ts` flagging unchanged `ADM-07` deletes in `users.service.ts`. |
| `pnpm lint` | **PASS** | 0 errors, 0 warnings across `apps` & `packages` (baseline had 13 errors) |
| `pnpm typecheck` (`api`, `web`, `worker`) | **PASS** | Exit 0 |
| `pnpm --dir apps/web build` + `check:bundle` | **PASS** (verified at H04, no web changes in H05) | `index.js` `280.77 KB` raw / `84.74 KB` gzip; `index.css` `157.94 KB` raw / `24.47 KB` gzip |
| `pnpm check:design-tokens` | **PASS** (verified at H04, no web changes in H05) | 91 strict files; 0 grandfathered strict files |

### Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate — Pending Independent Review & Two External Decisions):**
- All security, concurrency, export-safety, audit-trail, performance, lint, typecheck, build, and real mutation proofs pass on `feat/helium-recruitflow-h05`.
- **Do not merge/deploy until:**
  1. Product owner resolves the pre-existing `ADM-07` deletion policy conflict (`users.service.ts` vs `b2-no-delete.spec.ts` & `rules-pack.db.spec.ts`).
  2. CI / staging runs the 27 skipped Postgres `*.db.spec.ts` integration suites (with `RULES_TEST_DATABASE_URL`) and the full 179-file `apps/web` suite.
  3. Optional follow-up: decide whether to expose a dark/light theme toggle in the V2 header menu (no toggle currently exists) and whether to apply `sanitizeSpreadsheetText` to `reports-excel.helper.ts` / `candidates.service.ts` XLSX exports.

---

## H06 Targeted Closure — Branch `feat/helium-recruitflow-h06`

- **Frozen Refs Preserved:**
  - `main` / `origin/main`: `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`
  - `feat/helium-recruitflow-audit` (H01): `0b843096942c1e993000aba4eca5105e1a854a88`
  - `feat/helium-recruitflow-h02` (H02): `cda4669cd3aded2c51899d933064f0d52985c8f2`
  - `feat/helium-recruitflow-h03` (H03): `25594604f0659679e268a2d54183a75db07500f3`
  - `feat/helium-recruitflow-h04` (H04): `9bc3763b2dc3be08693f4c464b826c2bf3ca2199`
  - `feat/helium-recruitflow-h05` (H05): `3d028f6ad9bd002a9ba2b28ce3dc06d427dbd305` (tree `9ddddbda12a23bb1746caf2219e007be89d2e82a`)
- **Isolated Disk / Disposable DB Setup:** All H06 temp/PG files isolated on `D:\Projects\RecruitFlow_Helium_20261229\.helium-h06\`. Disposable loopback PostgreSQL 18.4 (`127.0.0.1:55486/recruitflow_h06`), 81/81 migrations deployed and seeded. Daemon stopped cleanly and `.helium-h06` removed afterward.

### H06 Atomic Commit

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H06-1** | `0b97835604e1a880a19e093873e79fd5d7d23a3a` | `82bc40598b780553bd06fe078fb74314747778a0` | Security / HTTP Header Safety | **Reproduced** Node `http.validateHeaderValue('Content-Disposition', ...)` throwing `ERR_INVALID_CHAR` on `السيرة.pdf` and `cv-📄.pdf`. Upgraded `apps/api/src/common/http/content-disposition.ts` with `safeContentDisposition` (RFC 6266 / RFC 5987): strips C0/C1 controls, bidi/format chars, lone UTF-16 surrogates, quotes, slashes, and semicolons; truncates to 180 chars preserving extension; emits ASCII fallback `filename="..."` plus UTF-8 `filename*=UTF-8''...` when non-ASCII chars are present. Updated both `documents.controller.ts` and `interviews.controller.ts`. Verified via `content-disposition.spec.ts` (5/5 with real `http.validateHeaderValue`), `apps/api` typecheck PASS, scoped eslint PASS, `nest build` PASS. | **GO** |

### Real PostgreSQL 18.4 `RULES_TEST_DATABASE_URL` Verification (`127.0.0.1:55486/recruitflow_h06`)
- `rules-pack.db.spec.ts`: **17/18 PASS** — ALL Postgres integration checks passed (R1, R2 `CANDIDATE_DELETE` retired, R3/R4, R5, R6, R7, Gates 1–5, `HAS_VACANCY_OWNER`); only the unchanged static `ADM-07` policy-conflict check (`users.service.ts`) failed.
- `self-schedule-concurrency.db.spec.ts`: **4/4 PASS** (355ms)
- `apps/api/src/documents/__tests__`: **3/3 files, 10/10 PASS**

### Remaining Decisions & Unrun Suites
- **ADM-07 policy decision (unchanged):** Product owner must resolve whether unused `Invited` user deletion in `users.service.ts` is an explicit allow-listed exception to `b2-no-delete.spec.ts` & `rules-pack.db.spec.ts` R2, or should become soft-archive.
- **Unrun:** Remaining repo `*.db.spec.ts` suites (using separate env flags such as `b2-no-delete.db.spec.ts`) and the full 179-file `apps/web` suite — recommended to run in CI/staging with full RAM and DB container.
- **Final Local Verdict:** **CONDITIONAL GO** — ready for independent human review; do not push, merge, or deploy until approved.

---

## H07 Full Unrun-Gates Verification — Branch `feat/helium-recruitflow-h07`

- **Frozen Refs Preserved:**
  - `main` / `origin/main`: `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`
  - `feat/helium-recruitflow-audit` (H01): `0b843096942c1e993000aba4eca5105e1a854a88`
  - `feat/helium-recruitflow-h02` (H02): `cda4669cd3aded2c51899d933064f0d52985c8f2`
  - `feat/helium-recruitflow-h03` (H03): `25594604f0659679e268a2d54183a75db07500f3`
  - `feat/helium-recruitflow-h04` (H04): `9bc3763b2dc3be08693f4c464b826c2bf3ca2199`
  - `feat/helium-recruitflow-h05` (H05): `3d028f6ad9bd002a9ba2b28ce3dc06d427dbd305`
  - `feat/helium-recruitflow-h06` (H06): `413f614c16ff578bffe4467b543d0d6dee30d66a` (tree `0845f48a06939551ac7341a13cf477155c2d810b`)
- **Code Changes in H07:** None (verification-only pass; zero regressions discovered in H01–H06 changes).
- **Host / Isolation:** `FreeRAM_GB=2.2 / 15.67`, `C: 1.34 GiB free`, `D: 133.92 GiB free`. All H07 temp/PG/chunk dirs isolated on `D:\Projects\RecruitFlow_Helium_20261229\.helium-h07\`. Disposable loopback PG 18.4 (`127.0.0.1:55487/recruitflow_h07`) stopped before web chunks; `.helium-h07` removed cleanly afterward.

### Full 179-File `apps/web` Test Suite (Sequential, `--maxWorkers=1`)

| Chunk | Files | Tests | Duration | Exit |
|---|---:|---:|---:|---:|
| Chunk 1 | 45/45 passed | 279/279 passed | 232.14s | 0 |
| Chunk 2 | 45/45 passed | 448/448 passed | 309.73s | 0 |
| Chunk 3 | 45/45 passed | 525/525 passed | 328.06s | 0 |
| Chunk 4 | 44/44 passed | 468/468 passed | 486.69s | 0 |
| **Total** | **179/179 passed** | **1,720/1,720 passed** | **1,356.62s** | **0** |

### Full PostgreSQL 18.4 `*.db.spec.ts` Matrix (28/29 Suites Run Sequentially, `127.0.0.1:55487/recruitflow_h07`)

- **Summary:** **23 passed, 5 failed (186 passed, 12 failed in 105.95s)**.
- **Not run:** `applications/__tests__/b5-migration-mapping.db.spec.ts` (`B5_UPGRADE_DATABASE_URL`) — requires a separate pre-B5 schema database snapshot to test historical migration mapping.
- **Passed (23 suites):** `self-schedule-concurrency.db.spec.ts` (4/4), `b2-no-delete.db.spec.ts` (6/6), `users.delete.db.spec.ts` (5/5), `b3-lifecycle.db.spec.ts` (18/18), `b7-manager-decision.db.spec.ts` (17/17), `b5-application-file.db.spec.ts` (13/13), `b5-followups.db.spec.ts` (10/10), `b1-followups.db.spec.ts` (13/13), `m1-requisitions.db.spec.ts` (12/12), `license-check-approver-read.db.spec.ts` (9/9), `b4-my-work.db.spec.ts` (8/8), `b2r-job-scope.db.spec.ts` (6/6), `results.db.spec.ts` (6/6), `b1-search.db.spec.ts` (4/4), `scorecard-revise-remind.db.spec.ts` (4/4), `b2-12-link-bank.db.spec.ts` (3/3), `b2-8-manager-tree.db.spec.ts` (2/2), `c5-audit-search.db.spec.ts` (2/2), `fill-from-cv.db.spec.ts` (2/2), `notification-safety.db.spec.ts` (2/2), `contact-race.db.spec.ts` (1/1), `b2r6-other-roundtrip.db.spec.ts` (1/1), `seed-idempotent.db.spec.ts` (1/1).
- **Failed (5 suites / 12 tests — ALL pre-existing baseline/policy/shared-DB-fixture items; 0 H01–H07 regressions):**
  1. `rules-pack.db.spec.ts` (1/18): Static `R2 no delete` flagging unchanged `ADM-07` deletes in `users.service.ts` (17/18 PG integration checks passed).
  2. `b9-admin.db.spec.ts` (2/6): `DELETE /users/:id is 405` (pre-existing `ADM-07` policy conflict) and `one pipeline template` (pre-existing baseline/seed state).
  3. `seat-rollout.db.spec.ts` (1/2): `default: employee seat on v2, manager not` (pre-existing env/seed assumption).
  4. `b6-matching.db.spec.ts` (7 failures): `repairContactKeys` duplicate phone `+971501112233` collision on shared DB + pre-existing screening/match comparison assertions.
  5. `b1-ownership.db.spec.ts` (1 failure): `backfill` invariant hit a row with `primaryRecruiterId` without matching `VacancyAssignment` row (shared DB state from seed/prior suite).

### Proposed `ADM-07` Archival Policy & UI Wording (For Owner Decision — NOT Implemented)

- **Safest Option A (Recommended — Preserve R2 No-Hard-Delete Invariant):**
  - Replace hard deletion of unused `Invited` accounts with soft-archival: set `User.status = 'Archived'` (or `'Cancelled'`), mark pending `Invitation` tokens consumed/revoked (`consumedAt = now()`), keep `UserRole` rows deactivated/read-only, and write `AuditLog` (`USER_INVITE_ARCHIVE`). Keep `b2-no-delete.spec.ts` and `rules-pack.db.spec.ts` R2 intact without exceptions.
  - **Proposed UI wording:**
    - Action button: **Archive invitation**
    - Confirm title: **Archive unused invitation?**
    - Confirm body: *“This invitation has never been activated. Archiving cancels the pending link and hides the user from active lists while keeping a complete audit record.”*
    - Primary confirm button: **Archive invitation**
- **Option B (Explicit Exception):** Keep `ADM-07` permanent delete strictly for zero-history `Invited` accounts, document the exception in `docs/system-guide/01-workspaces-roles-and-rbac.md`, and explicitly allow-list `users.service.ts`'s guarded `authToken.deleteMany` + `user.deleteMany` in `b2-no-delete.spec.ts` and `rules-pack.db.spec.ts`.

### Final H07 Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate):**
- Every single H01–H06 change passes cleanly across **179/179 web test files (1,720/1,720 tests)**, **4/4 worker files (22/22 tests)**, **lint (0 errors / 0 warnings)**, **typecheck**, **production builds**, **bundle budgets**, **design tokens**, **live browser checks (320/390/768/1440)**, **HTTP mutation proofs**, and **PG 18.4 concurrency/rules checks**.
- **Owner decisions before merge/deploy:** (1) Choose Option A or B for `ADM-07`; (2) Triage the pre-existing `b6-matching`, `b9-admin`, `seat-rollout`, and `b1-ownership` DB test isolation issues and run `b5-migration-mapping.db.spec.ts` against a pre-B5 snapshot in CI.

---

## H08 ADM-07 Option A Soft-Archival Implementation — Branch `feat/helium-recruitflow-h08`

- **Product-Owner Approval:** Option A approved for local code policy — archive unused `Invited` accounts instead of hard-deleting them, cancel pending `Invitation` links in place, preserve role grants and audit history.
- **Frozen Refs Preserved:**
  - `main` / `origin/main`: `48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`
  - `feat/helium-recruitflow-audit` (H01): `0b843096942c1e993000aba4eca5105e1a854a88`
  - `feat/helium-recruitflow-h02` (H02): `cda4669cd3aded2c51899d933064f0d52985c8f2`
  - `feat/helium-recruitflow-h03` (H03): `25594604f0659679e268a2d54183a75db07500f3`
  - `feat/helium-recruitflow-h04` (H04): `9bc3763b2dc3be08693f4c464b826c2bf3ca2199`
  - `feat/helium-recruitflow-h05` (H05): `3d028f6ad9bd002a9ba2b28ce3dc06d427dbd305`
  - `feat/helium-recruitflow-h06` (H06): `413f614c16ff578bffe4467b543d0d6dee30d66a` (tree `0845f48a06939551ac7341a13cf477155c2d810b`)
  - `feat/helium-recruitflow-h07` (H07): `03024ec10eb2651c41a50cb1ba671af17aa903c6` (tree `8718b0f3d00d9d220b633909d22413c921e2dfdf`)
- **Schema Migration Required:** **None** (`User.status` is `VarChar(30)`).
- **Route Compatibility:** Existing `GET /users/:id/delete-eligibility` and `DELETE /users/:id` (with `confirmUserId`, `@RequireAdmin()`, `@RequirePermissions('USERS_MANAGE')`, `@TenantResource`) preserved; underlying implementation performs zero hard deletes.

### H08 Atomic Commits

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H08-1** | `0b6a77e563db4a15a9f8394ef5c4e3bf598b1f47` | `bec5a3b994514a8dee81c4d1d73b2f60be30240b` | Security / Data Integrity (API) | Replaced `authToken.deleteMany`, `userRole.deleteMany`, and `user.deleteMany` in `UsersService.deleteUser` with in-place token revocation (`authToken.updateMany` setting `consumedAt = now`), atomic `user.updateMany` (`status = 'Archived'`, `tokenVersion + 1`), preserved `userRole` rows, and atomic `AuditLog` (`USER_INVITE_ARCHIVE`). Added `USER_ARCHIVED` guard in `UsersService.update` blocking reactivation. Updated `users.delete.spec.ts` (21/21) and `users.delete.db.spec.ts` (5/5 on PG 18.4). | **GO** |
| **H08-2** | `10319190f1970e9258690fb122933d1d4879c80f` | `08bfb25245b6c0fcf70ba79e161ae9016cd59a6d` | UX / Policy Copy (Web) | Updated `UsersV2.tsx`, `usersApi.ts`, and `UsersV2.delete.test.tsx` (5/5) to approved wording: `Archive invitation`, `Archive unused invitation?`, exact confirmation body, retryable conflict error retaining dialog/record. Swapped `Trash2` icon for `Archive`. | **GO** |

### Verification Evidence (Disposable PG 18.4 `127.0.0.1:55488/recruitflow_h08`, 81 Migrations + Seed, D-Local Temp)

- **R2 No-Hard-Delete Tests (COMPLETELY UNTOUCHED):**
  - `apps/api/src/common/__tests__/b2-no-delete.spec.ts`: **12/12 PASS**
  - `apps/api/src/rules-pack/__tests__/rules-pack.db.spec.ts` (`RULES_TEST_DATABASE_URL`): **18/18 PASS**
- **ADM-07 Soft-Archival Unit & PG 18.4 Tests:**
  - `apps/api/src/users/users.delete.spec.ts`: **21/21 PASS**
  - `apps/api/src/users/__tests__/users.delete.db.spec.ts` (`ADM07_TEST_DATABASE_URL`): **5/5 PASS** (in-place token revocation, `status === 'Archived'`, `tokenVersion === 1`, preserved `userRole` + `USER_INVITE` audit, `USER_INVITE_ARCHIVE` audit, excluded from active `list()`, reactivation blocked, idempotent repeat rejection, atomic rollback on audit failure, concurrent activation-vs-archive `FOR UPDATE` row lock).
- **Full API Unit Suite (`apps/api/src`, `--maxWorkers=1`):** **140/141 passed** before updating `users.delete.spec.ts` (990 passed, 28 DB suites skipped); the sole failure (`users.delete.spec.ts`, 4 mock assertions) was updated and passed **21/21** on re-run.
- **Focused Admin Web Tests (`--maxWorkers=1`):** `UsersRoles.test.tsx` (34/34), `UsersPasswordManagement.test.tsx` (4/4), `UsersV2.delete.test.tsx` (5/5), `UsersV2.sessions.test.tsx` (4/4) — **47/47 PASS**.
- **Worker Tests:** `pnpm test:worker` — **4/4 files, 22/22 PASS**.
- **Static & Build Gates:** `pnpm lint` (**0 errors, 0 warnings**), `pnpm typecheck` (**api/web/worker PASS**), `apps/api` build (`nest build` **PASS**), `apps/web` build (`tsc -b && vite build` **PASS**, 2.06s), `pnpm check:bundle` (**PASS**), `pnpm check:design-tokens` (**PASS**).

### Remaining 4 Non-R2 DB Suites on Clean `recruitflow_h08` (Not Modified)

| Suite | Result | Root Cause Verified on Clean DB |
|---|---|---|
| `b9-admin.db.spec.ts` | 4/6 passed, 2 failed | (1) `one pipeline template` expects `stageCount: 6` (current seed has `8`); (2) old `DELETE /users/:id is 405` assertion calling `ctl.deleteUser()` with 0 args (superseded by ADM-07 Option A archive endpoint). |
| `seat-rollout.db.spec.ts` | 1/2 passed, 1 failed | Expects default `v2Seats: ['employee']`; repo default is `['employee', 'manager', 'admin']`. |
| `b6-matching.db.spec.ts` | 11/15 passed, 4 failed (down from 7 on shared DB) | Structured `roleFit` / `fitBand` & criteria count fields violate legacy `/fit/` and `numbersDeep === []` regex assertions; async CV evidence derivation returned 0; screening/profile fallback cells returned `[null, null]`. |
| `b1-ownership.db.spec.ts` | 7/8 passed, 1 failed | `backfill` invariant hit a seeded row with `primaryRecruiterId` missing a matching active `PRIMARY` `VacancyAssignment` row. |

### Rollback
- To revert H08 back to frozen H07 without touching `main` or H01–H07: `git checkout feat/helium-recruitflow-h07` (no DB migration to roll back; any `User.status = 'Archived'` rows created during future runtime use remain intact in `users`).

### Final H08 Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate):**
- `ADM-07` Option A is cleanly implemented with **zero hard deletes**, **zero schema migrations**, **12/12 untouched `b2-no-delete.spec.ts`**, **18/18 untouched `rules-pack.db.spec.ts`**, **21/21 unit + 5/5 real PG 18.4 ADM-07 tests**, **47/47 admin web tests**, **22/22 worker tests**, **0 lint errors/warnings**, **typecheck**, **API/Web builds**, **bundle budgets**, and **design tokens** all green.
- **Remaining before merge/deploy:** Update or triage the 4 pre-existing stale/baseline DB test suites (`b9-admin`, `seat-rollout`, `b6-matching`, `b1-ownership`) and run `b5-migration-mapping.db.spec.ts` against a pre-B5 snapshot in CI. Do not push, merge, or deploy until approved.

---

## H09 ADM-07 Archive TOCTOU & Lifecycle Immutability Fix — Branch `feat/helium-recruitflow-h09`

- **Frozen Refs Preserved:** `main` (`48ee0dce…`), H01 (`0b843096…`), H02 (`cda4669c…`), H03 (`25594604…`), H04 (`9bc3763b…`), H05 (`3d028f6a…`), H06 (`413f614c…`), H07 (`03024ec1…`), H08 (`a0b24ebd…` / tree `d1015038df47d25a5b43d427675a40b2d32c4ae0`).
- **Root Cause Found & Reproduced RED on Real PG 18.4 (`127.0.0.1:55489/recruitflow_h09`):**
  - Pre-fix run of `users.archive-toctou.db.spec.ts`: **6/7 RED**:
    1. `UsersService.update({ status: 'Active' })` read `Invited` pre-tx, `deleteUser()` committed `Archived`, then `update()` overwrote `status` back to `'Active'`.
    2. Role-only `UsersService.update({ roleIds })` mutated archived `user_roles`.
    3. `UsersService.assignRole()` granted a new role to an `Archived` account.
    4. `UsersService.removeRole()` deleted historical `user_roles` from an `Archived` account.
    5. `UsersService.adminChangePassword()` wrote `passwordHash` onto an `Archived` account.
    6. Concurrent `assignRole()` raced past archive and granted a role.

### H09 Atomic Commit

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H09-1** | `8e9d5da6204905c097173afbdd00d9a1473cd282` | `93f7050873aafc8876588db0fac8462dc083bbbe` | Concurrency / Data Integrity (API) | Added shared `lockMutableUser(tx, organizationId, userId)` using `SELECT "id", "status" FROM "users" ... FOR UPDATE` and throwing `ConflictException({ code: 'USER_ARCHIVED' })`. Wired inside `$transaction` across `update` (also adding `status: { not: 'Archived' }` on `updateMany`), `assignRole`, `removeRole`, and `adminChangePassword`. Added `users.archive-toctou.db.spec.ts` covering all 5 TOCTOU/archive mutations, both-orders `update` vs archive, archive-wins vs `assignRole`, archive-wins vs `acceptInvitation`, `acceptInvitation`-wins vs archive, and post-archive `createInvitation` rejection. | **GO** |

### Verification Results (Disposable PG 18.4 `127.0.0.1:55489/recruitflow_h09`, D-Local Temp)
- `users.archive-toctou.db.spec.ts`: **9/9 PASS** (973ms)
- `users.delete.db.spec.ts`: **5/5 PASS** (897ms)
- `users.delete.spec.ts`: **21/21 PASS** (37ms)
- `b2-no-delete.spec.ts` (**untouched**): **12/12 PASS** (145ms)
- `rules-pack.db.spec.ts` (**untouched**): **18/18 PASS** (1,212ms)
- `pnpm lint`: **0 errors, 0 warnings**
- `pnpm typecheck`: **PASS** (`api`/`web`/`worker`)
- `apps/api` build (`nest build`): **PASS**

### Exact-Main Diff Classification of Remaining 4 DB Suites
- `git diff --stat 48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1..HEAD -- apps/api/src/admin-override apps/api/src/auth apps/api/src/matching apps/api/src/common/access database/prisma` shows **zero** code/schema/seed changes in `admin-override`, `matching`, `common/access`, or `database/prisma` (only `adm08-sessions.spec.ts` type-safety edits in `auth`).
- Therefore `b9-admin.db.spec.ts` (except the `DELETE /users/:id is 405` check superseded by ADM-07 Option A), `seat-rollout.db.spec.ts`, `b6-matching.db.spec.ts`, and `b1-ownership.db.spec.ts` are **pre-existing exact-main baseline failures**, not H01–H09 regressions. `b5-migration-mapping.db.spec.ts` remains unrun (requires pre-B5 DB snapshot).

### Final H09 Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate)** — H08's archive TOCTOU and post-archive mutability defects are reproduced RED and fixed GREEN with deterministic PG 18.4 `FOR UPDATE` locking and zero hard deletes. No push, merge, deploy, or production access performed.

---

## H10 Explicit Archived-Email Invite Conflict & Paired Exact-Main DB Proof — Branch `feat/helium-recruitflow-h10`

- **Frozen Refs Preserved:** `main` (`48ee0dce…`), H01–H08, H09 (`7aaeb673b9c0287b220444c20939c24025dac74e` / tree `91f3dc13f3a298c6070eb724823a488389d57a10`).
- **Narrow Defect Reproduced RED (`users.archived-reinvite.db.spec.ts`):**
  - After archiving an unused invitation, calling `AuthService.createInvitation` with exact, upper-case, or whitespace-padded email returned generic `USER_ALREADY_EXISTS` instead of an explicit archived-account conflict.

### H10 Atomic Commit

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H10-1** | `3d702817ec7ed507fc4b2935520eb62c7a1e7aba` | `22008965a5d191753cc123990c091ff839a3aafd` | UX / Auth Integrity (API + Web Test) | Updated `AuthService.createInvitation` to select `{ id: true, status: true }` and throw `ConflictException({ code: 'USER_EMAIL_ARCHIVED', message, fields: { email: [message] } })` when `existing.status === 'Archived'`, preserving `USER_ALREADY_EXISTS` for ordinary duplicates, cross-org isolation, zero hidden reactivation/token/mail/seat creation, and existing user ID/roles/history. Added `users.archived-reinvite.db.spec.ts` (2/2 on PG 18.4) and `InviteDrawer` `ApiError` inline error + `aria-invalid="true"` + retry test in `UsersV2.delete.test.tsx` (6/6). | **GO** |

### Verification Results (Disposable PG 18.4 `127.0.0.1:55490/recruitflow_h10`, D-Local Temp)
- `users.archived-reinvite.db.spec.ts`: **2/2 PASS** (293ms) — exact/case/whitespace variants, no hidden reactivation/token/role mutation, cross-org isolation, ordinary `USER_ALREADY_EXISTS` preserved.
- `users.archive-toctou.db.spec.ts`: **9/9 PASS** (913ms).
- `rules-pack.db.spec.ts` (**untouched**): **18/18 PASS** (1,059ms).
- `b2-no-delete.spec.ts` (**untouched**): **12/12 PASS** (109ms).
- `UsersV2.delete.test.tsx`: **6/6 PASS** (2,716ms) — inline `fields.email` error via real `ApiError`, `aria-invalid="true"`, drawer retained, retry succeeds.
- `pnpm lint`: **0 errors, 0 warnings**; `pnpm typecheck`: **PASS** (`api`/`web`/`worker`); `apps/api` build (`nest build`): **PASS**.

### Paired Runtime DB Proof: Exact `main` (`48ee0dce`) on Clean `recruitflow_main_cmp` vs H10

Executed directly via detached `main` worktree (`.helium-h10/main-wt`, directory junctions, zero installs on `C:`) with identical assertions and freshly migrated+seeded PG 18.4 DB:

| Suite | Exact `main` (`48ee0dce`) | Classification |
|---|---|---|
| `b1-ownership.db.spec.ts` | **8/8 PASS** (1,806ms) | Clean on isolated DB (`H07` 1 failure was shared-DB contamination from a prior suite). |
| `b6-matching.db.spec.ts` | **11/15 PASS, 4 failed** (995ms) | **Exact-main baseline** (orders `/fit/` regex, compare `numbersDeep`, `auto-derives evidence` 0 vs 2, notice-period/fit-note `[null, null]`). |
| `b9-admin.db.spec.ts` | **4/6 PASS, 2 failed** (296ms) | **Exact-main baseline** (`stageCount` 8 vs 6; `DELETE /users/:id is 405`). |
| `seat-rollout.db.spec.ts` | **1/2 PASS, 1 failed** (205ms) | **Exact-main baseline** (`v2Seats` default includes `manager`, `admin`). |
| `b5-migration-mapping.db.spec.ts` | **Not run** | Requires valid pre-B5 DB snapshot. |

### Final H10 Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate)** — H08/H09/H10 ADM-07 Option A soft-archival, concurrency locking, and explicit `USER_EMAIL_ARCHIVED` UX are all proven GREEN on real PG 18.4 with zero hard deletes and untouched R2 specs; the remaining 3 failing DB suites are runtime-proven exact-`main` baselines. No push, merge, deploy, or production access performed.

---

## H11 Triage of Exact-Main Baseline DB Failures — Branch `feat/helium-recruitflow-h11`

- **Frozen Refs Preserved:** `main` (`48ee0dce…`), H01–H09, H10 (`7d83fcb2163f8c78141fdf32db6ed1ac0bd1a994` / tree `2aeb53c698d004bcdc4edc503d59c345d16bf432`).
- **Production Behavior / RBAC / Matching Policy Changes:** **None** (comment-only update in `seat-rollout.ts` + stale test alignments in `seat-rollout.db.spec.ts` and `b9-admin.db.spec.ts`).

### Complete 7-Item Exact-Main Baseline Triage

| # | Suite & Test | Root Cause & Direct Code Evidence | Classification | H11 Action |
|---|---|---|---|---|
| 1 | `seat-rollout.db.spec.ts` — `default: employee seat on v2, manager not` | `seat-rollout.ts` line 13 sets `DEFAULT_V2_SEATS = ['employee', 'manager', 'admin']` (100% cutover, matching `docs/development/v2-seat-rollout.md`). Header comment line 8 still said `["employee"]`. | Stale test contract + outdated comment | Updated header comment and DB assertions + added `RF_V2_SEATS=none` rollback assertion. (**2/2 PASS**) |
| 2 | `b9-admin.db.spec.ts` — `one pipeline template` | `database/prisma/seed.cjs` lines 204–213 seeds **8** canonical stages (`Applied`, `Screening`, `Interview`, `Offer`, `Pre-Hire`, `Joined`, `Rejected`, `Withdrawn`); test expected legacy `stageCount: 6`. | Stale test contract | Updated assertion to `stageCount: 8`. (**6/6 PASS**) |
| 3 | `b9-admin.db.spec.ts` — `users are deactivate-only: DELETE /users/:id is 405` | Test invoked `ctl.deleteUser()` with 0 args expecting `405`. Owner-approved ADM-07 Option A uses `DELETE /users/:id` with `confirmUserId` to archive (zero hard deletes). | Superseded contract (ADM-07 Option A) | Updated assertion to verify delegation with `org`, `actor`, `id`, `confirmUserId` returning `{ archived: true, deleted: false, status: 'Archived' }`. (**6/6 PASS**) |
| 4 | `b6-matching.db.spec.ts` — `orders by evidenced required skills...` | Response now includes structured `roleFit` / `fitBand` and numeric criteria counts, tripping legacy `/fit/i` key regex and `numbersDeep === []` check (still no `%` or weighted score). | Stale assertion / contract ambiguity | **Deferred untouched** pending explicit owner confirmation of `roleFit`/`fitBand` naming contract. |
| 5 | `b6-matching.db.spec.ts` — `compare: 2 to 4 candidates...` | Same structured `roleFits` numeric count fields inside `compare` response (`numbersDeep({ ...res, infoRows: [] })`). | Stale assertion / contract ambiguity | **Deferred untouched** alongside #4. |
| 6 | `b6-matching.db.spec.ts` — `auto-derives evidence after CV text is stored...` | `deriveEvidence` filters through `eligibleCvTextWhere()` (`cv-eligibility.ts:70-82`), requiring `scanStatus: 'Clean'`, `cleanupStatus: 'None'`, valid consent, and `anonymizedAt: null`. Test omits `scanStatus: 'Clean'`, so security gate correctly excludes unscanned CV text. | Stale test fixture (security hardening) | **Deferred untouched** (do not weaken `eligibleCvTextWhere()`!). |
| 7 | `b6-matching.db.spec.ts` — `compare: notice-period and fit-note rows...` | `matching.service.ts:960-967` prepends 4 rows (`experience`, `certifications`, `preferred-skills`, `nationality`) before `notice-period` and `fit-note`. Test destructures `const [notice, fit] = res.infoRows;` instead of matching by `.key`. | Stale test destructuring | **Deferred untouched** to keep all 4 `b6-matching` baseline assertions intact in one review slice. |

### H11 Atomic Commit

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H11-1** | `85cd784d5bbbef2541914482b8e9d0ee759624b0` | `7c94e15bba5587182badac237e6d3f4e93575e07` | Test Alignment / Docs | Updated outdated comment in `seat-rollout.ts` and stale assertions in `seat-rollout.db.spec.ts` (2/2) and `b9-admin.db.spec.ts` (6/6). Zero production behavior changes. | **GO** |

### Verification Results (Disposable PG 18.4 `127.0.0.1:55491/recruitflow_h11`, D-Local Temp)
- **8/8 files, 62/62 tests PASS** (26.11s): `b1-ownership.db.spec.ts` (8/8), `b9-admin.db.spec.ts` (6/6), `seat-rollout.db.spec.ts` (2/2), `rules-pack.db.spec.ts` (18/18, untouched), `users.archive-toctou.db.spec.ts` (9/9), `users.delete.db.spec.ts` (5/5), `users.archived-reinvite.db.spec.ts` (2/2), `b2-no-delete.spec.ts` (12/12, untouched).
- `pnpm lint`: **0 errors, 0 warnings**; `pnpm typecheck`: **PASS** (`api`/`web`/`worker`).
- **Remaining:** `b6-matching.db.spec.ts` (4 deferred stale/contract items documented above); `b5-migration-mapping.db.spec.ts` (unrun; requires pre-B5 DB snapshot).

### Final H11 Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate)** — Every exact-main DB failure is now individually triaged with direct code evidence (**0 real production correctness regressions found**). `seat-rollout`, `b9-admin`, `b1-ownership`, H08/H09/H10 ADM-07 suites, and untouched R2 specs are all **62/62 GREEN**. No push, merge, deploy, or production access performed.

---

## H12 Narrow B6 Stale Test Fixture Alignment — Branch `feat/helium-recruitflow-h12`

- **Frozen Refs Preserved:** `main` (`48ee0dce…`), H01–H10, H11 (`1658dbd3c6ae136031ce44b0819ff3a12050a11b` / tree `1a9e1708a75f35b851a948bf8c785efab8bf260e`).
- **Runtime / Policy / Ranking / Permission Changes:** **None** (test-only commit touching 2 unequivocally stale fixtures in `apps/api/src/matching/__tests__/b6-matching.db.spec.ts`).

### H12 Atomic Commit

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H12-1** | `9689b783eaa0d9b4855fcce5303f688d052b8f44` | `3687ac9afcc8507186cb65f5130535278c9ca0bd` | Test Alignment (Matching DB) | (1) In `auto-derives evidence`: kept `createDocument` security behavior (`MetadataOnly`/`Unknown`), simulated server-side `scanStatus: 'Clean'` + `consentStatus: 'Granted'` on the 2 valid CVs, added explicit negative unscanned (`MetadataOnly`) and withdrawn-consent (`Withdrawn`) CVs, asserted the approved `2026-12-14` newest-CV-only rule (`CV_TEXT_DOCUMENT_LIMIT = 1`, `sourceRef === cleanDocIds[1]`), and moved the test interview start from future `2031-01-01` to past `2025-01-01` to satisfy the started-interview scorecard rule. (2) In `compare: notice-period and fit-note rows`: replaced positional destructuring `const [notice, fit] = res.infoRows` with `.find((r) => r.key === 'notice-period')` and `.find((r) => r.key === 'fit-note')`. Left the 2 `roleFit`/`fitBand` tests untouched (deferred). | **GO** |

### Verification Results (Disposable PG 18.4 `127.0.0.1:55492/recruitflow_h12_v2`, D-Local Temp)
- `b6-matching.db.spec.ts`: **13/15 PASS** (1,081ms) — only the **2 untouched deferred `roleFit`/`fitBand` tests** remain failing (`orders by evidenced required skills...` and `compare: 2 to 4 candidates...`).
- `pnpm lint`: **0 errors, 0 warnings**; `pnpm typecheck`: **PASS** (`api`/`web`/`worker`).
- **Remaining Blockers:**
  1. Owner decision on `roleFit`/`fitBand` naming and numeric criteria counts in the 2 deferred `b6-matching.db.spec.ts` assertions.
  2. `b5-migration-mapping.db.spec.ts` remains unrun (requires valid pre-B5 DB snapshot).

### Final H12 Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate)** — Zero runtime, RBAC, or ranking changes; both unequivocally stale B6 fixtures are now GREEN on clean PG 18.4 with explicit negative security coverage. No push, merge, deploy, or production access performed.

---

## H13 Reproducible Pre-B5 Migration Mapping Acceptance — Branch `feat/helium-recruitflow-h13`

- **Frozen Refs Preserved:** `main` (`48ee0dce…`), H01–H11, H12 (`894737eb8b3702231956ac81999ebf29d8579805` / tree `dfdd26c58459bc59879b8022892fcb14fae494e3`).
- **Runtime / Migration / Assertion Changes:** **None** — both `20261010_b5_application_file_gates/migration.sql` and `apps/api/src/applications/__tests__/b5-migration-mapping.db.spec.ts` ran **100% unmodified**.

### H13 Atomic Commit

| Slice | Commit SHA | Tree SHA | Category | Summary & Evidence | Decision |
|---|---|---|---|---|---|
| **H13-1** | `1c7c88f07b877ce9e2bf112d0ca0508087aa6a08` | `647d1e51956288f72b7e3caa73dcffa882787d2a` | Test Harness (Migrations) | Added `scripts/fixtures/b5-pre-upgrade-synthetic.sql` containing minimal fictional pre-B5 legacy fixtures (zero real records, zero production snapshots) to reconstruct a disposable pre-B5 database from the 52 checked-in pre-B5 migrations. | **GO** |

### Verification Receipts (Disposable PG 18.4 `127.0.0.1:55493/recruitflow_b5_upgrade`, D-Local Temp)
1. **52/52 pre-B5 migrations** (`20260806_init` through `20261010_b4_due_date_reminders`) applied cleanly with `ON_ERROR_STOP=1`.
2. **`scripts/fixtures/b5-pre-upgrade-synthetic.sql`** seeded cleanly; `node scripts/b5-mapping-report.cjs --pre --label "H13 PRE-B5"` confirmed:
   - `Application stages: Hired=3, New=1, Scorecard=1, Withdrawn=1`
   - `APP-100184: ID ok, contract ok, licence ok`; `APP-100200: licence missing`; `APP-100201: all missing`
   - `Offer status plan: "Sent to Candidate" -> "Sent": 1`
   - `Scorecards isLocked -> status: unlocked->Draft=1, locked->Submitted=1`
   - `Free-text interviewers: 3; matched to exactly one user: 2; unmatched: 1`
3. **29/29 B5+ migrations** (`20261010_b5_application_file_gates` through `20261223200000_adm08_user_sessions`) applied cleanly with `ON_ERROR_STOP=1`.
4. **`node scripts/b5-mapping-report.cjs --label "H13 POST-B5"`** confirmed:
   - `Application stages: Applied=1, Interview=1, Joined=1, Pre-Hire=2, Rejected=1`
   - `Offers normalized "Sent to Candidate" -> "Sent": 1; offer status now: Accepted=2, Sent=1`
   - `Scorecard status: Draft=1, Submitted=1`; `Offer version status: Approved=1`
   - `Legacy interviewer names: 3; mapped to an attendee user: 2; unmatched: 1` (`INT-B5-NOUSER: "Dr. Unknown Panelist"`)
   - `Rejection reasons per org: H13_B5_TEST=8`; `isLocked columns left: 0`
   - `joining_checks (type/verified -> count): CONTRACT/verified=2, ID/verified=2, SCFHS_LICENCE/verified=1`
5. **Unmodified `apps/api/src/applications/__tests__/b5-migration-mapping.db.spec.ts`:** **7/7 PASS** (170ms).

### Final H13 Release Verdict
**CONDITIONAL GO (Local Review-Ready Candidate)** — The previously unrun B5 migration mapping suite is now **closed and 7/7 GREEN** against a genuinely reconstructed pre-B5 DB and unmodified historical migrations. Only the **2 deferred `roleFit`/`fitBand` assertions** in `b6-matching.db.spec.ts` remain open pending owner sign-off. No push, merge, deploy, or production access performed.

---

## H14 Final Integrated Release Acceptance — Branch `feat/helium-recruitflow-h14`

- **Frozen Refs Preserved:** `main` (`48ee0dce6507c81bc6e3ee0ee3ef1e29b4ebf3c1`), H01–H12, H13 (`77d1fd28089c890993d7899f3460ea19fd8dd38b` / tree `d255f2f1cc8e1770e22b6ac2501c19f1ded92fc0`).
- **Code / Policy / Migration Changes in H14:** **None** (final verification & documentation only).

### Complete `main..H13` Change Inventory (34 Commits, 42 Files, +2,920 / −264)
- **Database Schema Migrations:** **0** (no Prisma schema changes; zero new dependencies).
- **Production Code (23 files):**
  - *API (15 files):* `auth.service.ts` (`USER_EMAIL_ARCHIVED`), `seat-rollout.ts` (comment), `permissions.guard.ts` (minimal select), `content-disposition.ts` (RFC 6266/5987), `spreadsheet-safety.ts` (formula neutralization), `documents.controller.ts`, `documents.service.ts` (omit `extractionText`, bounded `storage.exists`), `interview-locks.ts` (shared advisory locks), `interviews.controller.ts`, `interviews.service.ts` (`FOR UPDATE` cancel-vs-reschedule guard), `self-schedule.service.ts` (auth/scope + advisory locks), `reports.controller.ts` (`@AuditAction`), `users.controller.ts` (comment), `users.service.ts` (Option A soft-archival + `lockMutableUser` `FOR UPDATE`).
  - *Web (8 files):* `index.css` (`320px` overflow fix), `UsersV2.tsx` (`Archive invitation` copy/icon), `usersApi.ts`, `viewCache.ts` (LRU bound), `CandidatesV2.tsx` (query key preservation), `cv-bank.css` (44×44px mobile targets), `scorecard-v2.css` (mobile sticky bar clearance), `search.css` (mobile popover overflow).
- **Tests & Synthetic Fixtures (18 files):** 14 API spec files, 3 Web spec files, `scripts/fixtures/b5-pre-upgrade-synthetic.sql`.
- **Docs (1 file):** `RECRUITFLOW-HELIUM-AUDIT.md`.

### Fresh H14 Integrated Acceptance Totals (Disposable PG 18.4 `127.0.0.1:55494`, D-Local Temp)

| Gate / Suite | Result | Notes |
|---|---|---|
| `pnpm lint` | **PASS** (0 errors, 0 warnings) | Repo-wide eslint |
| `pnpm typecheck` | **PASS** | `apps/api`, `apps/web`, `apps/worker` |
| `apps/api` build (`nest build`) | **PASS** | Clean production build |
| `apps/web` build (`tsc -b && vite build`) | **PASS** (2.07s) | Clean production build |
| `pnpm check:bundle` | **PASS** | Main JS 280.76 KB / 84.74 KB gzip; CSS 157.94 KB / 24.47 KB gzip |
| `pnpm check:design-tokens` | **PASS** | 91 strict files, 0 grandfathered |
| `pnpm test:worker` | **4/4 files, 22/22 PASS** | 552ms |
| Focused `apps/web` suites | **6/6 files, 75/75 PASS** | `UsersRoles`, `CandidatesV2`, `UsersPasswordManagement`, `UsersV2.delete`, `UsersV2.sessions`, `viewCache` (full 179-file / 1,720-test run last green in H07) |
| Core PG + H01–H13 pack (`recruitflow_h14_core`) | **17/17 files, 146/146 PASS** | Includes untouched `rules-pack.db.spec.ts` (18/18), `b2-no-delete.spec.ts` (12/12), `b1-ownership` (8/8), `b9-admin` (6/6), `seat-rollout` (2/2), `self-schedule-concurrency` (4/4), `users.delete.db` (5/5), `users.archive-toctou.db` (9/9), `users.archived-reinvite.db` (2/2), `permissions.guard`, `content-disposition`, `reports-export-audit` |
| Historical B5 upgrade (`recruitflow_h14_b5`) | **1/1 file, 7/7 PASS** | 52 pre-B5 + synthetic fixture + 29 B5+ + unmodified `b5-migration-mapping.db.spec.ts` |
| B6 matching (`recruitflow_h14_b6`) | **13/15 PASS, 2 deferred** | Only the 2 untouched `roleFit`/`fitBand` assertions fail |

*Test hygiene note:* `users.archive-toctou.db.spec.ts` emitted 1 benign `PromiseRejectionHandledWarning` while awaiting the winning promise before checking the losing rejection; all 9/9 assertions passed.

### Release Notes & Rollback
- **Key Improvements:** Self-scheduling scope/concurrency/advisory locks; cancel-vs-reschedule `FOR UPDATE` guard; RFC 6266/5987 safe `Content-Disposition` headers; CV Bank XLSX formula neutralization; `@AuditAction` on all 4 Excel report exports; `CV_BANK_LIST_SELECT` (−85.3% payload) & `PermissionsGuard` (−92.4% payload); bounded LRU `viewCache`; ADM-07 Option A soft-archival (`status='Archived'`, in-place token revocation, preserved roles/audit, `FOR UPDATE` immutability guards, explicit `USER_EMAIL_ARCHIVED` 409 inline error); mobile `320px`/search/scorecard/CV pagination UX fixes; reproducible pre-B5 migration test fixture.
- **Rollback:** Zero DB migrations to revert. Revert branch cleanly to `main` (`git checkout main`) or any prior frozen milestone ref (`H01`–`H13`).
- **Remaining Open Decisions Before Production Merge/Deploy:**
  1. Owner sign-off on `roleFit`/`fitBand` naming & numeric criteria count contract in the 2 deferred `b6-matching.db.spec.ts` assertions.
  2. Fresh live-browser smoke test against the built H14 bundle was not re-run inside H14 (last live multi-viewport 320/390/768/1440 checks passed in H03/H04).
  3. Optional test-hygiene cleanup: attach `.catch()` earlier on `archivePromise` in `users.archive-toctou.db.spec.ts` to silence Vitest's `PromiseRejectionHandledWarning`.

### Final H14 Release Verdict
**CONDITIONAL GO (Final Local Review-Ready Candidate)** — Every implemented H01–H13 slice passes fresh static, build, bundle, design-token, worker, focused web, core PG 18.4, and historical pre-B5 migration gates with **zero hard deletes**, **zero schema migrations**, and **zero regressions**. Ready for independent human review; do **not** push, merge, or deploy until approved.
