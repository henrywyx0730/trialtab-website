import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const schemaPath = new URL("prisma/schema.prisma", root);
const migrationPath = new URL(
  "prisma/migrations/0001_critical_foundation/migration.sql",
  root
);
const snapshotRepairPath = new URL(
  "prisma/migrations/0002_require_complete_reopened_snapshot/migration.sql",
  root
);

function read(path: URL) {
  return readFileSync(path, "utf8");
}

test("the PoC schema is isolated and uses PostgreSQL", () => {
  const schema = read(schemaPath);

  assert.match(schema, /provider\s*=\s*"postgresql"/);
  assert.match(schema, /output\s*=\s*"\.\.\/generated\/client"/);
  for (const model of [
    "User",
    "UserEmail",
    "Session",
    "AuthenticationChallenge",
    "AdminBootstrapGrant",
    "TournamentMembership",
    "ActivationCredential",
    "JudgeAssignment",
    "Ballot",
    "BallotRevision",
  ]) {
    assert.match(schema, new RegExp(`model ${model}\\b`));
  }
});

test("the migration encodes the critical partial uniqueness contracts", () => {
  const migration = read(migrationPath);

  assert.match(
    migration,
    /UserEmail_one_primary_per_user_key[\s\S]*WHERE "isPrimary" = true/
  );
  assert.match(
    migration,
    /AuthenticationChallenge_one_active_per_email_key[\s\S]*WHERE "status" = 'ACTIVE'/
  );
  assert.match(
    migration,
    /ActivationCredential_one_active_per_identity_key[\s\S]*WHERE "status" = 'ACTIVE'/
  );
  assert.match(
    migration,
    /AdminBootstrapGrant_one_active_per_tournament_key[\s\S]*WHERE "status" = 'ACTIVE'/
  );
});

test("the migration preserves relational Ballot ownership and revision sequencing", () => {
  const migration = read(migrationPath);

  assert.match(
    migration,
    /UNIQUE \("judgeId", "pairingId"\)/
  );
  assert.match(migration, /UNIQUE \("id", "pairingId"\)/);
  assert.match(
    migration,
    /FOREIGN KEY \("judgeAssignmentId", "pairingId"\)[\s\S]*REFERENCES "JudgeAssignment"\s*\("id", "pairingId"\)[\s\S]*ON DELETE RESTRICT/
  );
  assert.match(
    migration,
    /UNIQUE \("judgeAssignmentId", "pairingId"\)/
  );
  assert.match(migration, /UNIQUE \("ballotId", "revisionNumber"\)/);
});

test("the migration preserves lifecycle, actor, snapshot, and byte constraints", () => {
  const migration = read(migrationPath);

  for (const constraint of [
    "User_status_disabledAt_check",
    "Session_verifier_check",
    "Session_revocation_check",
    "AuthenticationChallenge_selector_check",
    "AuthenticationChallenge_lifecycle_check",
    "ActivationCredential_recovery_material_check",
    "ActivationCredential_lifecycle_check",
    "Ballot_lifecycle_submitted_check",
    "Ballot_online_owner_check",
    "BallotRevision_action_lifecycle_check",
    "BallotRevision_actor_reason_check",
    "BallotRevision_snapshotJson_check",
  ]) {
    assert.match(migration, new RegExp(`CONSTRAINT "${constraint}"`));
  }

  assert.match(migration, /octet_length\("tokenVerifier"\) = 32/);
  assert.match(migration, /octet_length\("verifier"\) = 32/);
  assert.match(migration, /jsonb_typeof\("snapshotJson"::jsonb\) = 'object'/);
});

test("all critical ownership and history foreign keys are restrictive", () => {
  const migration = read(migrationPath);

  for (const constraint of [
    "UserEmail_userId_fkey",
    "Session_userId_fkey",
    "TournamentMembership_userId_fkey",
    "ActivationCredential_tournamentIdentityId_fkey",
    "Ballot_judgeAssignmentId_pairingId_fkey",
    "BallotRevision_ballotId_fkey",
    "BallotRevision_actorUserId_fkey",
  ]) {
    const start = migration.indexOf(`CONSTRAINT "${constraint}"`);
    assert.notEqual(start, -1, `missing ${constraint}`);
    assert.match(migration.slice(start, start + 320), /ON DELETE RESTRICT/);
  }
});

test("the PostgreSQL migration contains no SQLite-only migration primitives", () => {
  const migration = `${read(migrationPath)}\n${read(snapshotRepairPath)}`;

  assert.doesNotMatch(
    migration,
    /\bPRAGMA\b|\bGLOB\b|\btypeof\s*\(|\bjulianday\s*\(|\bjson_valid\s*\(|\bchar\s*\(/i
  );
});

test("missing REOPENED_SAVED snapshot keys cannot pass through SQL NULL", () => {
  const migration = read(snapshotRepairPath);

  assert.match(
    migration,
    /DROP CONSTRAINT IF EXISTS "BallotRevision_snapshotJson_check"/
  );
  assert.match(migration, /ADD CONSTRAINT "BallotRevision_snapshotJson_check"/);
  assert.match(migration, /\) IS TRUE\s*\n\);/);
});
