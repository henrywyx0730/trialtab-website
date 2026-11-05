import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);

function read(path: string) {
  return readFileSync(new URL(path, root), "utf8");
}

function datamodel(source: string) {
  return source
    .replace(/generator client \{[\s\S]*?\}\s*/u, "")
    .replace(/datasource db \{[\s\S]*?\}\s*/u, "")
    .trim();
}

const models = [
  "Tournament",
  "User",
  "Session",
  "UserEmail",
  "AuthenticationChallenge",
  "AdminBootstrapGrant",
  "TournamentMembership",
  "TournamentRoleGrant",
  "TournamentIdentity",
  "ActivationCredential",
  "InvitationDeliveryAttempt",
  "InvitationDeliveryProviderEvent",
  "Team",
  "Pairing",
  "Ballot",
  "BallotRevision",
  "Score",
  "Judge",
  "JudgeConflict",
  "TeamMember",
  "RoundRoleAssignment",
  "JudgeAssignment",
  "AwardNomination",
  "UserAccount",
] as const;

const enums = [
  "RankingFormulaVersion",
  "TournamentMembershipRole",
  "TournamentIdentityType",
  "UserStatus",
  "SessionRevokeReason",
  "AuthenticationChallengePurpose",
  "AuthenticationChallengeStatus",
  "AuthenticationChallengeInvalidationReason",
  "AdminBootstrapGrantStatus",
  "ActivationCredentialStatus",
  "InvitationDeliveryStatus",
  "InvitationDeliveryProviderEventOutcome",
  "JudgeAssignmentPosition",
  "BallotProvenance",
  "BallotLifecycleStatus",
  "BallotRevisionActorRole",
  "BallotRevisionAction",
] as const;

test("the PostgreSQL schema preserves the complete production datamodel", () => {
  const sqlite = read("prisma/schema.prisma");
  const postgres = read("prisma/postgresql/schema.prisma");

  assert.match(postgres, /provider\s*=\s*"postgresql"/u);
  assert.equal(datamodel(postgres), datamodel(sqlite));

  for (const model of models) assert.match(postgres, new RegExp(`model ${model} \\{`));
  for (const entry of enums) assert.match(postgres, new RegExp(`enum ${entry} \\{`));
});

test("the PostgreSQL migration creates every production table and enum", () => {
  const baseline = read(
    "prisma/postgresql/migrations/0001_complete_foundation/migration.sql"
  );
  const migration = `${baseline}\n${read(
    "prisma/postgresql/migrations/0002_add_tournament_role_grants/migration.sql"
  )}`;

  for (const model of models) {
    assert.match(migration, new RegExp(`CREATE TABLE "${model}"`));
  }
  for (const entry of enums) {
    assert.match(baseline, new RegExp(`CREATE TYPE "${entry}" AS ENUM`));
  }
  assert.doesNotMatch(
    migration,
    /\bPRAGMA\b|\bGLOB\b|\btypeof\s*\(|\bjulianday\s*\(|\bjson_valid\s*\(|\bchar\s*\(/iu
  );
});

test("the PostgreSQL migration includes critical custom constraints", () => {
  const migration = read(
    "prisma/postgresql/migrations/0001_complete_foundation/migration.sql"
  );
  const required = [
    "User_status_disabledAt_check",
    "UserEmail_displayEmail_check",
    "UserEmail_normalizedEmail_check",
    "Session_verifier_check",
    "Session_time_check",
    "Session_revocation_check",
    "AuthenticationChallenge_selector_check",
    "AuthenticationChallenge_normalizedEmail_check",
    "AuthenticationChallenge_verifier_check",
    "AuthenticationChallenge_failedAttempts_check",
    "AuthenticationChallenge_expiry_check",
    "AuthenticationChallenge_purpose_user_check",
    "AuthenticationChallenge_lifecycle_check",
    "AdminBootstrapGrant_normalizedEmail_check",
    "AdminBootstrapGrant_selectorVerifier_check",
    "AdminBootstrapGrant_expiry_check",
    "AdminBootstrapGrant_lifecycle_check",
    "TournamentIdentity_type_target_check",
    "ActivationCredential_tokenFormatVersion_check",
    "ActivationCredential_verifier_check",
    "ActivationCredential_keyVersion_check",
    "ActivationCredential_expiry_check",
    "ActivationCredential_recovery_material_check",
    "ActivationCredential_lifecycle_check",
    "InvitationDeliveryAttempt_recipientEmail_check",
    "InvitationDeliveryAttempt_lifecycle_check",
    "InvitationDeliveryProviderEvent_providerName_check",
    "InvitationDeliveryProviderEvent_providerEventId_check",
    "InvitationDeliveryProviderEvent_providerEventType_check",
    "JudgeAssignment_position_check",
    "Ballot_lifecycle_submitted_check",
    "Ballot_online_owner_check",
    "BallotRevision_revisionNumber_check",
    "BallotRevision_action_lifecycle_check",
    "BallotRevision_actor_reason_check",
    "BallotRevision_snapshotVersion_check",
    "BallotRevision_snapshotJson_check",
  ] as const;

  for (const constraint of required) {
    assert.match(migration, new RegExp(`CONSTRAINT "${constraint}"`));
  }

  assert.match(migration, /octet_length\("tokenVerifier"\) = 32/u);
  assert.match(migration, /octet_length\("verifier"\) = 32/u);
  assert.match(migration, /octet_length\("selectorVerifier"\) = 32/u);
  assert.match(migration, /"action" = 'REOPENED_SAVED'[\s\S]*?\) IS TRUE/u);
});

test("partial uniqueness and relational ownership remain database enforced", () => {
  const migration = read(
    "prisma/postgresql/migrations/0001_complete_foundation/migration.sql"
  );

  for (const index of [
    "UserEmail_one_primary_per_user_key",
    "AuthenticationChallenge_one_active_per_email_key",
    "AdminBootstrapGrant_one_active_per_tournament_key",
    "ActivationCredential_one_active_per_identity_key",
  ]) {
    assert.match(migration, new RegExp(`CREATE UNIQUE INDEX "${index}"[\\s\\S]*?WHERE`));
  }

  assert.match(
    migration,
    /FOREIGN KEY \("judgeAssignmentId", "pairingId"\) REFERENCES "JudgeAssignment"\("id", "pairingId"\) ON DELETE RESTRICT ON UPDATE CASCADE/u
  );
  assert.match(
    migration,
    /CREATE UNIQUE INDEX "BallotRevision_ballotId_revisionNumber_key" ON "BallotRevision"\("ballotId", "revisionNumber"\)/u
  );
  assert.match(
    migration,
    /CREATE UNIQUE INDEX "JudgeAssignment_judgeId_pairingId_key" ON "JudgeAssignment"\("judgeId", "pairingId"\)/u
  );
});

test("every custom PostgreSQL CHECK rejects SQL UNKNOWN", () => {
  const migration = read(
    "prisma/postgresql/migrations/0001_complete_foundation/migration.sql"
  );
  const checks = [
    ...migration.matchAll(
      /ADD CONSTRAINT "[^"]+_check" CHECK \(([\s\S]*?)\)(?:,|;)/gu
    ),
  ];

  assert.equal(checks.length, 38);
  for (const check of checks) {
    assert.match(check[1] ?? "", /\) IS TRUE$/u);
  }
});

test("PostgreSQL runtime and migration connections are separated", () => {
  const runtime = read("prisma/postgresql/prisma.runtime.config.ts");
  const migration = read("prisma/postgresql/prisma.migrate.config.ts");
  const validation = read("prisma/postgresql/prisma.validation.config.ts");

  assert.match(runtime, /TRIALTAB_POSTGRES_DATABASE_URL/u);
  assert.doesNotMatch(runtime, /TRIALTAB_POSTGRES_DIRECT_URL/u);
  assert.match(migration, /TRIALTAB_POSTGRES_DIRECT_URL/u);
  assert.doesNotMatch(migration, /TRIALTAB_POSTGRES_DATABASE_URL/u);
  assert.match(validation, /127\.0\.0\.1:1\/trialtab_postgres_validation/u);
});

test("the parity matrix and remote behavior suite cover the major invariants", () => {
  const matrix = read("docs/database/postgresql-constraint-parity.md");
  const behavior = read("prisma/postgresql/tests/constraint-behavior.sql");

  for (const area of [
    "Accounts and authentication",
    "Tournament identity and invitation delivery",
    "Judge assignment and Ballot ownership",
    "Ballot lifecycle and revision history",
    "Legacy tournament operations",
  ]) {
    assert.match(matrix, new RegExp(`## ${area}`));
  }

  for (const marker of [
    "duplicate primary email",
    "duplicate identity target",
    "invalid challenge lifecycle",
    "cross-pairing Ballot owner",
    "invalid Ballot lifecycle",
    "invalid revision actor and reason",
    "malformed REOPENED_SAVED snapshot",
    "invalid activation lifecycle",
    "invalid delivery lifecycle",
    "restrictive Ballot deletion",
    "cross-tournament identity target",
  ]) {
    assert.match(behavior, new RegExp(marker, "i"));
  }
  assert.match(behavior, /ROLLBACK;/u);
});

test("restrict violations are accepted only by the restrictive deletion assertion", () => {
  const behavior = read("prisma/postgresql/tests/constraint-behavior.sql");
  const genericHelper = behavior.match(
    /CREATE FUNCTION pg_temp\.expect_integrity_failure[\s\S]*?\$\$;/u
  )?.[0];
  const restrictiveHelper = behavior.match(
    /CREATE FUNCTION pg_temp\.expect_restrict_failure[\s\S]*?\$\$;/u
  )?.[0];

  assert.ok(genericHelper);
  assert.doesNotMatch(genericHelper, /restrict_violation/u);
  assert.ok(restrictiveHelper);
  assert.match(restrictiveHelper, /restrict_violation/u);
  assert.match(restrictiveHelper, /foreign_key_violation/u);
  assert.match(
    behavior,
    /expect_restrict_failure\([\s\S]*?'restrictive Ballot deletion'/u
  );
});
