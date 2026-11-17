\set ON_ERROR_STOP on

-- Run only against a separately authorized, empty disposable database after
-- deploying every approved migration (0001 through 0003). The transaction
-- always rolls back.
BEGIN;

CREATE FUNCTION pg_temp.expect_integrity_failure(label text, statement text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'Expected integrity failure did not occur: %', label;
EXCEPTION
  WHEN check_violation OR unique_violation OR foreign_key_violation
    OR invalid_text_representation THEN
    NULL;
END;
$$;

CREATE FUNCTION pg_temp.expect_restrict_failure(label text, statement text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'Expected restrictive deletion failure did not occur: %', label;
EXCEPTION
  WHEN restrict_violation OR foreign_key_violation THEN
    NULL;
END;
$$;

INSERT INTO "Tournament" (id, name, rounds, format, "rankingFormulaVersion") VALUES
  ('t_a', 'Foundation A', 4, '6v6', 'legacy_v1'),
  ('t_b', 'Foundation B', 4, '6v6', 'opponent_adjusted_v2');

INSERT INTO "User" (id, status, "createdAt", "updatedAt") VALUES
  ('u_admin', 'ACTIVE', now(), now()),
  ('u_judge', 'ACTIVE', now(), now());

INSERT INTO "Team" (id, "tournamentId", "teamNumber") VALUES
  ('team_a1', 't_a', '1'),
  ('team_a2', 't_a', '2'),
  ('team_b1', 't_b', '1');

INSERT INTO "Judge" (id, "tournamentId", name, "accessCode") VALUES
  ('judge_a', 't_a', 'Judge A', 'legacy-a'),
  ('judge_b', 't_b', 'Judge B', 'legacy-b');

INSERT INTO "Pairing" (
  id, "tournamentId", "roundNumber", "prosecutionId", "defenseId"
) VALUES
  ('pair_a1', 't_a', 1, 'team_a1', 'team_a2'),
  ('pair_a2', 't_a', 2, 'team_a2', 'team_a1'),
  ('pair_b1', 't_b', 1, 'team_b1', 'team_b1');

INSERT INTO "JudgeAssignment" (id, "pairingId", "judgeId", position)
VALUES ('assign_a1', 'pair_a1', 'judge_a', 'PRESIDING');

INSERT INTO "UserEmail" (
  id, "userId", "displayEmail", "normalizedEmail", "verifiedAt", "isPrimary",
  "createdAt", "updatedAt"
) VALUES (
  'email_a', 'u_judge', 'judge@example.test', 'judge@example.test', now(), true,
  now(), now()
);

-- duplicate primary email
SELECT pg_temp.expect_integrity_failure(
  'duplicate primary email',
  $sql$INSERT INTO "UserEmail" (
    id, "userId", "displayEmail", "normalizedEmail", "verifiedAt", "isPrimary",
    "createdAt", "updatedAt"
  ) VALUES (
    'email_b', 'u_judge', 'other@example.test', 'other@example.test', now(), true,
    now(), now()
  )$sql$
);

INSERT INTO "Session" (
  id, "userId", "tokenVerifier", "lastSeenAt", "idleExpiresAt", "absoluteExpiresAt"
) VALUES (
  'session_a', 'u_judge', decode(repeat('aa', 32), 'hex'), now(),
  now() + interval '15 minutes', now() + interval '1 hour'
);

SELECT pg_temp.expect_integrity_failure(
  'invalid Session timeline',
  $sql$INSERT INTO "Session" (
    id, "userId", "tokenVerifier", "lastSeenAt", "idleExpiresAt", "absoluteExpiresAt"
  ) VALUES (
    'session_bad', 'u_judge', decode(repeat('ab', 32), 'hex'), now(),
    now() - interval '1 minute', now() + interval '1 hour'
  )$sql$
);

INSERT INTO "AuthenticationChallenge" (
  id, selector, purpose, "normalizedEmail", "userId", verifier,
  "verifierKeyVersion", "createdAt", "updatedAt", "expiresAt"
) VALUES (
  'challenge_a', 'abcdefghijklmnopqrstuv', 'SIGN_IN', 'judge@example.test',
  'u_judge', decode(repeat('bb', 32), 'hex'), 'v1', now(), now(),
  now() + interval '10 minutes'
);

-- invalid challenge lifecycle
SELECT pg_temp.expect_integrity_failure(
  'invalid challenge lifecycle',
  $sql$UPDATE "AuthenticationChallenge"
    SET status = 'CONSUMED' WHERE id = 'challenge_a'$sql$
);

INSERT INTO "Ballot" (
  id, "pairingId", "judgeAssignmentId", "judgeName", provenance,
  "lifecycleStatus", submitted
) VALUES (
  'ballot_a', 'pair_a1', 'assign_a1', 'Judge A', 'JUDGE_ONLINE', 'SUBMITTED', true
);

-- cross-pairing Ballot owner
SELECT pg_temp.expect_integrity_failure(
  'cross-pairing Ballot owner',
  $sql$INSERT INTO "Ballot" (
    id, "pairingId", "judgeAssignmentId", "judgeName", provenance,
    "lifecycleStatus", submitted
  ) VALUES (
    'ballot_cross', 'pair_a2', 'assign_a1', 'Judge A', 'JUDGE_ONLINE', 'DRAFT', false
  )$sql$
);

INSERT INTO "BallotRevision" (
  id, "ballotId", "revisionNumber", "actorUserId", "actorRole", action,
  "lifecycleStatus", "snapshotJson"
) VALUES (
  'revision_a', 'ballot_a', 1, 'u_judge', 'JUDGE', 'SUBMITTED', 'SUBMITTED',
  '{"ballot":{},"scores":[],"awardNominations":[]}'
);

-- malformed REOPENED_SAVED snapshot
SELECT pg_temp.expect_integrity_failure(
  'malformed REOPENED_SAVED snapshot',
  $sql$INSERT INTO "BallotRevision" (
    id, "ballotId", "revisionNumber", "actorUserId", "actorRole", action,
    "lifecycleStatus", "snapshotJson"
  ) VALUES (
    'revision_bad_snapshot', 'ballot_a', 2, 'u_judge', 'JUDGE',
    'REOPENED_SAVED', 'REOPENED', '{}'
  )$sql$
);

INSERT INTO "TournamentIdentity" (
  id, "tournamentId", type, "judgeId", "createdAt", "updatedAt"
) VALUES ('identity_a', 't_a', 'JUDGE', 'judge_a', now(), now());

-- duplicate identity target
SELECT pg_temp.expect_integrity_failure(
  'duplicate identity target',
  $sql$INSERT INTO "TournamentIdentity" (
    id, "tournamentId", type, "judgeId", "createdAt", "updatedAt"
  ) VALUES ('identity_duplicate', 't_a', 'JUDGE', 'judge_a', now(), now())$sql$
);

-- Judge identity without a Judge requires retirement (0003)
SELECT pg_temp.expect_integrity_failure(
  'unretired Judge identity without a Judge',
  $sql$INSERT INTO "TournamentIdentity" (
    id, "tournamentId", type, "createdAt", "updatedAt"
  ) VALUES ('identity_orphan', 't_a', 'JUDGE', now(), now())$sql$
);

INSERT INTO "TournamentIdentity" (
  id, "tournamentId", type, "contactEmail", "retiredAt", "retiredJudgeName",
  "createdAt", "updatedAt"
) VALUES (
  'identity_retired', 't_a', 'JUDGE', 'retired@example.test', now(), 'Deleted Judge',
  now(), now()
);

-- retired identity claim (0003)
SELECT pg_temp.expect_integrity_failure(
  'retired identity claim',
  $sql$UPDATE "TournamentIdentity"
    SET "claimedByUserId" = 'u_judge', "claimedAt" = now()
    WHERE id = 'identity_retired'$sql$
);

-- retirement of a Judge-targeted identity (0003)
SELECT pg_temp.expect_integrity_failure(
  'retirement while a Judge is attached',
  $sql$UPDATE "TournamentIdentity"
    SET "retiredAt" = now(), "retiredJudgeName" = 'Judge A'
    WHERE id = 'identity_a'$sql$
);

INSERT INTO "ActivationCredential" (
  id, "tournamentIdentityId", verifier, "encryptedCiphertext", "encryptionIv",
  "authenticationTag", "encryptionKeyVersion", status, "createdAt", "updatedAt",
  "expiresAt"
) VALUES (
  'activation_a', 'identity_a', decode(repeat('11', 32), 'hex'),
  decode(repeat('22', 28), 'hex'), decode(repeat('33', 12), 'hex'),
  decode(repeat('44', 16), 'hex'), 'v1', 'ACTIVE', now(), now(), now() + interval '1 hour'
);

-- invalid activation lifecycle
SELECT pg_temp.expect_integrity_failure(
  'invalid activation lifecycle',
  $sql$UPDATE "ActivationCredential"
    SET status = 'CONSUMED', "consumedAt" = now()
    WHERE id = 'activation_a'$sql$
);

INSERT INTO "InvitationDeliveryAttempt" (
  id, "activationCredentialId", "recipientEmail", status, "createdAt", "updatedAt"
) VALUES (
  'delivery_a', 'activation_a', 'judge@example.test', 'PENDING', now(), now()
);

-- invalid delivery lifecycle
SELECT pg_temp.expect_integrity_failure(
  'invalid delivery lifecycle',
  $sql$UPDATE "InvitationDeliveryAttempt"
    SET status = 'DELIVERED', "acceptedAt" = now()
    WHERE id = 'delivery_a'$sql$
);

SELECT pg_temp.expect_integrity_failure(
  'duplicate JudgeAssignment',
  $sql$INSERT INTO "JudgeAssignment" (id, "pairingId", "judgeId", position)
    VALUES ('assign_duplicate', 'pair_a1', 'judge_a', 'SCORING')$sql$
);

-- invalid Ballot lifecycle
SELECT pg_temp.expect_integrity_failure(
  'invalid Ballot lifecycle',
  $sql$INSERT INTO "Ballot" (
    id, "pairingId", "judgeName", provenance, "lifecycleStatus", submitted
  ) VALUES (
    'ballot_bad_lifecycle', 'pair_a2', 'Paper Judge', 'ADMIN_PAPER',
    'SUBMITTED', false
  )$sql$
);

-- invalid revision actor and reason
SELECT pg_temp.expect_integrity_failure(
  'invalid revision actor and reason',
  $sql$INSERT INTO "BallotRevision" (
    id, "ballotId", "revisionNumber", "actorUserId", "actorRole", action,
    "lifecycleStatus", reason, "snapshotJson"
  ) VALUES (
    'revision_bad_actor', 'ballot_a', 2, 'u_judge', 'JUDGE', 'CORRECTED',
    'SUBMITTED', NULL, '{"ballot":{}}'
  )$sql$
);

-- restrictive Ballot deletion
SELECT pg_temp.expect_restrict_failure(
  'restrictive Ballot deletion',
  $sql$DELETE FROM "Ballot" WHERE id = 'ballot_a'$sql$
);

-- cross-tournament identity target: this is deliberately service-enforced in
-- the current datamodel because the FK does not carry tournamentId. Phase
-- 1D.V3.2 must preserve the live claim/authorization check; do not interpret
-- this documented gap as database authority.
INSERT INTO "TournamentIdentity" (
  id, "tournamentId", type, "judgeId", "createdAt", "updatedAt"
) VALUES ('identity_cross_tournament', 't_a', 'JUDGE', 'judge_b', now(), now());

ROLLBACK;
