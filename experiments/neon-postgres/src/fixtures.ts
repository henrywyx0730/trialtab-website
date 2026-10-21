import { randomBytes, randomUUID } from "node:crypto";

import type { PrismaClient } from "../generated/client/client";

function fixtureId(label: string) {
  return `${label}_${randomUUID()}`;
}

function challengeSelector() {
  return randomBytes(16).toString("base64url");
}

export async function createBallotFixture(database: PrismaClient) {
  const now = new Date();
  const tournamentId = fixtureId("tournament");
  const prosecutionId = fixtureId("team_p");
  const defenseId = fixtureId("team_d");
  const pairingId = fixtureId("pairing");
  const judgeId = fixtureId("judge");
  const assignmentId = fixtureId("assignment");
  const judgeUserId = fixtureId("judge_user");
  const adminUserId = fixtureId("admin_user");
  const ballotId = fixtureId("ballot");

  await database.$transaction(async (transaction) => {
    await transaction.tournament.create({
      data: {
        id: tournamentId,
        name: "Neon PoC Tournament",
        rounds: 2,
        format: "4v4",
        createdAt: now,
      },
    });
    await transaction.team.createMany({
      data: [
        { id: prosecutionId, tournamentId, teamNumber: 1, name: "P Team" },
        { id: defenseId, tournamentId, teamNumber: 2, name: "D Team" },
      ],
    });
    await transaction.user.createMany({
      data: [
        { id: judgeUserId, createdAt: now, updatedAt: now },
        { id: adminUserId, createdAt: now, updatedAt: now },
      ],
    });
    await transaction.tournamentMembership.createMany({
      data: [
        {
          id: fixtureId("membership"),
          userId: judgeUserId,
          tournamentId,
          role: "JUDGE",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: fixtureId("membership"),
          userId: adminUserId,
          tournamentId,
          role: "ADMIN",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    await transaction.judge.create({
      data: { id: judgeId, tournamentId, name: "PoC Judge" },
    });
    await transaction.tournamentIdentity.create({
      data: {
        id: fixtureId("identity"),
        tournamentId,
        type: "JUDGE",
        claimedByUserId: judgeUserId,
        judgeId,
        claimedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    });
    await transaction.pairing.create({
      data: {
        id: pairingId,
        tournamentId,
        roundNumber: 1,
        prosecutionId,
        defenseId,
        room: "101",
      },
    });
    await transaction.judgeAssignment.create({
      data: {
        id: assignmentId,
        pairingId,
        judgeId,
        position: "PRESIDING",
        status: "assigned",
        createdAt: now,
      },
    });
    await transaction.ballot.create({
      data: {
        id: ballotId,
        pairingId,
        judgeAssignmentId: assignmentId,
        judgeName: "PoC Judge",
        provenance: "JUDGE_ONLINE",
        lifecycleStatus: "DRAFT",
        submitted: false,
        createdAt: now,
      },
    });
    await transaction.ballotRevision.create({
      data: {
        id: fixtureId("revision"),
        ballotId,
        revisionNumber: 1,
        actorUserId: judgeUserId,
        actorRole: "JUDGE",
        action: "DRAFT_SAVED",
        lifecycleStatus: "DRAFT",
        snapshotVersion: 1,
        snapshotJson: JSON.stringify({
          ballot: { id: ballotId, lifecycleStatus: "DRAFT" },
          scores: [],
          awardNominations: [],
        }),
        createdAt: now,
      },
    });
  });

  return {
    tournamentId,
    prosecutionId,
    defenseId,
    pairingId,
    assignmentId,
    judgeUserId,
    adminUserId,
    ballotId,
  };
}

export async function createChallengeFixture(database: PrismaClient) {
  const now = new Date();
  const userId = fixtureId("challenge_user");
  const challengeId = fixtureId("challenge");
  const normalizedEmail = `poc-${randomUUID()}@example.test`;
  await database.$transaction(async (transaction) => {
    await transaction.user.create({
      data: { id: userId, createdAt: now, updatedAt: now },
    });
    await transaction.authenticationChallenge.create({
      data: {
        id: challengeId,
        selector: challengeSelector(),
        purpose: "SIGN_IN",
        normalizedEmail,
        userId,
        verifier: randomBytes(32),
        verifierKeyVersion: "poc-v1",
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 600_000),
      },
    });
  });
  return { userId, challengeId, normalizedEmail };
}

export async function createActivationFixture(database: PrismaClient) {
  const now = new Date();
  const tournamentId = fixtureId("activation_tournament");
  const userId = fixtureId("activation_user");
  const judgeId = fixtureId("activation_judge");
  const identityId = fixtureId("activation_identity");
  const credentialId = fixtureId("activation_credential");

  await database.$transaction(async (transaction) => {
    await transaction.tournament.create({
      data: {
        id: tournamentId,
        name: "Activation PoC Tournament",
        rounds: 1,
        format: "4v4",
        createdAt: now,
      },
    });
    await transaction.user.create({
      data: { id: userId, createdAt: now, updatedAt: now },
    });
    await transaction.judge.create({
      data: { id: judgeId, tournamentId, name: "Activation Judge" },
    });
    await transaction.tournamentIdentity.create({
      data: {
        id: identityId,
        tournamentId,
        type: "JUDGE",
        judgeId,
        createdAt: now,
        updatedAt: now,
      },
    });
    await transaction.activationCredential.create({
      data: {
        id: credentialId,
        tournamentIdentityId: identityId,
        verifier: randomBytes(32),
        encryptedCiphertext: randomBytes(28),
        encryptionIv: randomBytes(12),
        authenticationTag: randomBytes(16),
        encryptionKeyVersion: "poc-v1",
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 600_000),
      },
    });
  });

  return { tournamentId, userId, identityId, credentialId };
}
