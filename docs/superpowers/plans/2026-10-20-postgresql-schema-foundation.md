# Complete PostgreSQL Schema Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a complete, independently deployable PostgreSQL schema and baseline migration with data-integrity guarantees equivalent to TrialTab's production SQLite schema, without changing the current application runtime.

**Architecture:** Keep PostgreSQL artifacts under `prisma/postgresql` and leave the production SQLite schema and 20 migrations untouched. Prisma expresses portable models, enums, relations, indexes, and foreign keys; one reviewed SQL baseline adds PostgreSQL-native CHECK constraints and partial unique indexes that Prisma cannot represent. Offline contract tests prove model completeness and SQL coverage, while a separate SQL behavioral suite is reserved for an explicitly authorized empty PostgreSQL database.

**Tech Stack:** Prisma 7.8.0, PostgreSQL, Node.js 24.21.0, Node test runner, SQL.

## Global Constraints

- Do not alter `prisma/schema.prisma` or any existing SQLite migration.
- Do not switch the production adapter or application runtime.
- Do not connect to `trialtab_poc_01`, production databases, `dev.db`, or backups.
- Do not transfer historical data in this phase.
- Do not add dependencies, stage, commit, push, or deploy.

---

### Task 1: Offline completeness contract

**Files:**
- Create: `tests/postgresql-schema-foundation.test.ts`

**Interfaces:**
- Consumes: production `prisma/schema.prisma` and the V2 PoC constraint names.
- Produces: failing assertions for the isolated schema, migration, configs, matrix, and behavioral suite.

- [ ] Write tests that compare every enum/model block and require every production table.
- [ ] Require named lifecycle, ownership, identity, delivery, and authentication constraints.
- [ ] Require null-safe predicates, partial indexes, restrictive foreign keys, and no SQLite-only SQL.
- [ ] Run the focused test and confirm it fails because the PostgreSQL foundation does not exist.

### Task 2: Complete PostgreSQL Prisma schema and configs

**Files:**
- Create: `prisma/postgresql/schema.prisma`
- Create: `prisma/postgresql/prisma.validation.config.ts`
- Create: `prisma/postgresql/prisma.runtime.config.ts`
- Create: `prisma/postgresql/prisma.migrate.config.ts`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: all enum/model definitions from `prisma/schema.prisma`.
- Produces: PostgreSQL Prisma schema with isolated generated client output and separate pooled/direct configuration.

- [ ] Copy all production enum/model blocks without semantic changes.
- [ ] Change only provider and generated-client output for PostgreSQL isolation.
- [ ] Add an unreachable validation datasource and separate pooled/direct environment contracts.
- [ ] Run Prisma validation and generation under Node.js 24.21.0.

### Task 3: Authoritative PostgreSQL baseline migration

**Files:**
- Create: `prisma/postgresql/migrations/0001_complete_foundation/migration.sql`
- Create: `prisma/postgresql/migrations/migration_lock.toml`

**Interfaces:**
- Consumes: `prisma/postgresql/schema.prisma` and every custom constraint from the 20 SQLite migrations.
- Produces: empty-database PostgreSQL migration with complete enums, tables, keys, indexes, CHECK constraints, and partial indexes.

- [ ] Generate Prisma's PostgreSQL empty-to-schema SQL as a starting point.
- [ ] Add every custom database invariant using PostgreSQL syntax.
- [ ] Wrap nullable cross-column CHECK predicates in `IS TRUE` where SQL UNKNOWN could bypass enforcement.
- [ ] Incorporate the V2 complete `REOPENED_SAVED` snapshot requirement.
- [ ] Diff the migration history back to the schema and require no Prisma-visible drift.

### Task 4: Constraint parity and behavioral verification assets

**Files:**
- Create: `docs/database/postgresql-constraint-parity.md`
- Create: `prisma/postgresql/tests/constraint-behavior.sql`

**Interfaces:**
- Consumes: authoritative SQLite and PostgreSQL SQL.
- Produces: invariant-by-invariant mapping and an executable test transaction for an authorized empty PostgreSQL database.

- [ ] Document each significant invariant, original SQLite definition, PostgreSQL equivalent, and verification case.
- [ ] Add positive fixtures and expected-failure cases for lifecycle, uniqueness, ownership, cross-tournament relations, snapshots, and restrictive deletion.
- [ ] Keep the SQL suite rollback-only and prohibit execution against nonempty or unconfirmed databases.

### Task 5: Verification and review

**Files:**
- Inspect all changed files; no production application edits expected.

**Interfaces:**
- Consumes: completed PostgreSQL foundation.
- Produces: verification evidence and a scoped readiness verdict for Phase 1D.V3.2.

- [ ] Run focused PostgreSQL schema tests.
- [ ] Run the complete existing regression suite under Node.js 24.21.0.
- [ ] Run SQLite and PostgreSQL Prisma validation/generation.
- [ ] Run TypeScript, targeted ESLint, webpack production build, and `git diff --check`.
- [ ] Review every CHECK for nullable operands and every ownership/deletion path.
- [ ] Record remote deployment/pg_catalog tests as deferred unless a separately authorized empty PostgreSQL database is supplied.
