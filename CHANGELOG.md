# Changelog

All notable changes to **TrialTab** (`numt-tabulator`) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html):

- **`0.x.y`** — Pre-GA releases and live tournament beta cycles (`0.4.0`–`0.6.0`: Fall Beta 1 and post-tournament hardening; `0.7.0` planned for Spring Beta 2).
- **`1.0.0`** — Reserved for the Summer official GA launch.

## [Unreleased]

### Planned
- **Spring Beta 2 (`0.7.0`)**: Automatic import from tournament registration forms directly into TrialTab ahead of the Summer `1.0.0` official launch.

## [0.6.0] - 2026-11-27

Post-Fall Beta 1 hardening, optional password authentication, automated backups, and repository cleanup.

### Added
- Optional password sign-in for activated accounts alongside email OTP authentication (PostgreSQL migration `0005`), plus account password management at `/account/password`.
- Automated 6-hourly AES-256 encrypted logical backups of the Official Neon PostgreSQL database via GitHub Actions (`.github/workflows/postgresql-backup.yml`) and restore runbook (`docs/operations/database-backups.md`).
- Pull-request GitHub Actions CI workflow (`.github/workflows/ci.yml`) running lint, unit tests, and build in local SQLite mode, while restricting Vercel builds to production.

### Changed
- Unified tournament operations workflow pages and simplified the Admin dashboard into `Setup` and `Rounds` groups.
- Excluded local `.claude/**` and `data/**` directories from ESLint (`eslint.config.mjs`) and excluded `data/` from TypeScript checking (`tsconfig.json`).
- Dropped the retired staging target from the PostgreSQL migration workflow.

### Fixed
- Hardened Ballot Review, Judge draft recovery, and older Safari browser compatibility under failure conditions.
- Made CI and migration verification tests portable across non-macOS hosts and tightened OTP delivery assertions.

### Removed
- Unreachable retired Classic UI code (`components/official-scoring-home.tsx`, `components/interface-switcher.tsx`, `ClassicTabulatorBrand`, Classic layout/presentation branches, and unused interface-preference helpers), while retaining `expiredInterfacePreferenceCookie` to clear legacy browser cookies.
- Obsolete `experiments/neon-postgres/` compatibility PoC directory and its `tsconfig.json` exclusion.

## [0.5.0] - 2026-11-22

Fall Beta 1 live tournament feature upgrades and field fixes.

### Added
- Redesigned Judge Ballot trial-sequence layout with Judge participant selection and live Round Roster integration on Judge Ballots.
- Batch round feedback export and per-team confidential feedback ZIP/PDF downloads using Plaintiff/Defense terminology.
- Round pairings PNG image export and URL-persisted round selection (`?round=N`) on Pairings.
- Safe Judge deletion and identity retirement (PostgreSQL migration `0003`), inline courtroom editing on Pairings, and bulk participant roster import.
- TrialTab SEO metadata, OpenGraph/Twitter social preview images, `robots.txt`, `sitemap.xml`, and `noindex` headers on private routes.

### Fixed
- Prevented confidential scoring data from appearing in exported Judge feedback PDFs.
- Added Judge draft recovery and wheel-safe score inputs to prevent accidental score changes.
- Persisted Judge comments independently without requiring scores (PostgreSQL migration `0004`).
- Kept pairings PNG export visible across all rounds and aligned Courtroom All Loss penalty test assertions.

## [0.4.0] - 2026-11-15

Fall Beta 1 launch baseline.

### Added
- Modern-only TrialTab production routing (retiring Classic from production navigation) and Judge availability management.
- Independent multi-role tournament grants supporting dual `ADMIN` + `JUDGE` accounts without signing out.
- Secure magic-link Judge invitation activation and guarded Official/Beta tournament provisioning and NUMT Fall importers.
- Enforced approved PostgreSQL migration registry, guarded Persistent Beta migration and runtime ACL recovery tooling, and verified Official Neon initialization documentation.

### Changed
- Separated Judge roster/access authority (`/judges`) from per-pairing Presiding and Scoring Judge assignments (`/pairings`).

### Fixed
- Preserved tied competition ranks in standings, prevented concurrent team and pairing conflicts, repaired authenticated roster save/load races, and prevented stale tournament views when switching tournaments.

## [0.3.0] - 2026-10-30

TrialTab cloud architecture, authentication/authorization foundation, and Judge Portal.

### Added
- Rebranded to **TrialTab** with approved gavel brand mark, Official/Beta application mode isolation, and Scoring Reconciliation workspace (`/reconciliation`).
- Production authentication and authorization stack: opaque sessions, CSRF protection, email OTP sign-in, signed Resend invitation delivery and webhook reconciliation, first-admin bootstrap, Upstash rate limiting, and role-based access control across all routes.
- Audited Ballot ownership and lifecycle services (including reopened draft revisions), Judge Ballot Portal (`/judge`), and redesigned Admin Dashboard, Teams, Pairings, and Paper Ballot Entry workspaces with per-score comments.
- Neon PostgreSQL schema foundation, runtime adapter, Vercel deployment configuration, serializable transaction retries, PostgreSQL concurrency race harness, and isolated Playwright E2E test suite.

## [0.2.0] - 2026-07-21

NUMT 2026 Summer local tournament tabulator.

### Added
- Versioned tournament ranking engine (`opponent_adjusted_v2`) with reproducible verification.
- Courtroom All Loss standings penalty, Championship round ballot workflow, editable team display names, active tournament switching, and summer roster import.
- Dedicated Courtroom Schedule view, pairing Judge assignments, round exports, ballot editing, and zero-score support.

### Fixed
- Tightened standings tiebreakers, individual award rules, and mid-tournament tabulation workflows.

## [0.1.0] - 2026-06-02

Initial local paper-ballot prototype.

### Added
- Initial Next.js, Prisma, and SQLite paper ballot tabulation prototype locked to the 4v4 summer format, including team setup, preliminary standings, and individual awards workflow.
