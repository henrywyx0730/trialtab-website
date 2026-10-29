# TrialTab Dual-Mode Architecture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recover the authentic July 7, 2026 tab-room interface for Official Scoring while preserving the October application for Beta Testing and sharing only the current authoritative scoring implementation.

**Architecture:** Build-time deployment mode selects either the recovered Official Scoring home or the current Beta Testing home. The two deployments use distinct exact origins, databases, session stores, keyrings, Redis namespaces, and email configuration; a visible mode selector links between origins instead of switching data inside one process. Both modes call the same current APIs, ballot lifecycle, score mappings, award logic, and `opponent_adjusted_v2` standings engine.

**Tech Stack:** Next.js 16.3.4, React, Prisma 7.8, PostgreSQL/SQLite test adapters, Node 24.21.0.

## Global Constraints

- Historical source commit is `dcc0ba0e66d15ed697ef50a8c01e30bb3f1d800b` from July 7, 2026.
- Official Scoring must reject `legacy_v1`; historical ranking code is never restored.
- Beta Testing remains the current October application.
- No schema, migration, dependency, deployment, DNS, or live-data changes.
- No commit before independent Claude Code visual/UX and functional/security audit.

---

### Task 1: Fail-Closed Mode And Data Partition Contract

**Files:**
- Create: `lib/application-mode.ts`
- Modify: `lib/database/application-prisma.ts`
- Test: `tests/application-mode.test.ts`

**Interfaces:**
- Produces: `resolveApplicationModeConfiguration(environment)` and `resolvePublicApplicationModeConfiguration(environment)`.
- Enforces: deployed mode, data partition, current origin, and distinct Official/Beta origins agree before a database client is selected.

- [x] Write tests for local defaults and deployed fail-closed configuration.
- [x] Implement strict mode/origin/partition parsing.
- [x] Invoke the deployment guard from the centralized database boundary.
- [x] Run `node --import tsx --test tests/application-mode.test.ts`.

### Task 2: Official Scoring Interface And Mode Selection

**Files:**
- Create: `components/application-mode-switcher.tsx`
- Create: `components/official-scoring-home.tsx`
- Modify: `app/page.tsx`
- Modify: `app/layout.tsx`
- Test: `tests/official-mode-ui.test.ts`

**Interfaces:**
- Consumes: existing authoritative `/api/auth/me` and `/api/tournaments` browser clients.
- Produces: July-style nine-step operations checklist with validated tournament-scoped links.

- [x] Characterize the July 7 workflow order and copy in tests.
- [x] Add a mode selector that only links to configured exact origins.
- [x] Render the recovered Official Scoring home only in an Official build.
- [x] Preserve the current homepage as the Beta branch where practical.
- [x] Run focused UI source and client tests.

### Task 3: Current Scoring Policy In Both Modes

**Files:**
- Create: `lib/scoring/official-scoring-policy.ts`
- Modify: `lib/standings/service.ts`
- Test: `tests/dual-mode-scoring-parity.test.ts`

**Interfaces:**
- Consumes: current `calculateTournamentStandings`, `buildScoreFields`, and ballot preview logic.
- Produces: a server-side Official-mode rejection for non-`opponent_adjusted_v2` tournaments.

- [x] Test 4v4 and 6v6 field/comment mappings.
- [x] Test tie handling and All Loss against the current engine.
- [x] Test identical adjusted standings in Official and Beta modes.
- [x] Test that Official mode rejects `legacy_v1` without invoking historical formulas.
- [x] Implement the narrow policy guard in the shared standings service.

### Task 4: Operator Isolation Contract

**Files:**
- Create: `docs/architecture/dual-mode-trialtab.md`
- Modify: `docs/deployment/vercel.md`
- Test: `tests/application-mode.test.ts`

**Interfaces:**
- Documents: separate projects/deployments, origins, databases, keyrings, Redis namespaces, Resend configuration, and no cross-mode writes.

- [x] Document exact non-secret environment names and cutover gates.
- [x] Document local two-process validation without real data.
- [x] Document that mode selection is navigation between isolated deployments.
- [x] Document rollback and independent-audit gate.

### Task 5: Verification

**Files:**
- Test: focused mode/scoring tests and existing regression suites.

- [x] Run focused mode and parity tests under Node 24.21.0.
- [x] Run full Node regression and disposable Chromium E2E.
- [x] Run both Prisma validations/generation, TypeScript, targeted ESLint, production build, and `git diff --check`.
- [x] Inspect Official desktop/mobile screenshots and preserve the validated Beta suite.
- [x] Leave all changes unstaged and report the mandatory Claude audit gate.

---

## Independent Audit Repair Pass

### Task 6: Restore The Complete July Operations Surface

- [x] Compare all nine July 7 route implementations with the current routes.
- [ ] Keep Beta route components unchanged and add Official-only July route variants.
- [x] Carry a live-authorized `tournamentId` through every Official destination.
- [x] Preserve the July paper-ballot-first workflow without restoring historical authority mechanisms.

### Task 7: Repair Official Workflow Defects

- [x] Route Courtroom Schedule writes through the authenticated CSRF mutation client.
- [x] Replace the unsupported browser tournament-creation form with an accurate restricted-provisioning state.
- [x] Reject missing, revoked, or foreign tournament selections without silently falling back.
- [x] Add focused authorization, persistence, and error-state tests.

### Task 8: Enforce One Authoritative Scoring Policy

- [x] Reject `legacy_v1` in all authoritative standings and export paths.
- [x] Return a stable policy error rather than an infrastructure-unavailable response.
- [x] Preserve low-level historical calculation fixtures without making them authoritative.
- [x] Verify 4v4, 6v6, ties, All Loss, awards, comments, CSV, and mode parity.

### Task 9: Strengthen Deployment Isolation Without Overclaiming

- [x] Reject Official mode in Vercel Preview and reject public/server mode disagreement.
- [x] Audit origins, cookies, keyrings, Redis namespaces, invitations, and session separation.
- [x] Document the current `staging.trialtab.org` redirect and the resulting Beta-origin blocker.
- [x] Specify the independently verifiable database-binding gate; do not claim physical isolation from environment-to-environment checks.

### Task 10: Complete Verification And Independent Audit

- [x] Run focused Node tests, full Node regression, Beta and Official Chromium suites, TypeScript, ESLint, Prisma validation, production builds, and `git diff --check`.
- [x] Capture Official desktop and mobile evidence across the nine-step workflow.
- [ ] Submit the complete unstaged diff for independent Claude Code visual/UX and functional/security review.
- [x] Leave all work unstaged and report remaining cloud and database-isolation blockers.
