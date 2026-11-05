import type {
  PrismaClient,
  TournamentMembershipRole,
} from "@/app/generated/prisma/client";

import {
  AuthorizationError,
  type AuthorizationResource,
  type JudgePairingAssignmentContext,
  type ResourceTournamentAdminContext,
  type TournamentAdminContext,
  type TournamentJudgeContext,
  type TournamentParticipantContext,
  type TournamentRoleContext,
} from "./authorization";
import { isAuthoritativeJudgeAssignmentStatus } from "./judge-assignment-authority";

export type AuthorizationDatabase = Pick<
  PrismaClient,
  | "tournamentMembership"
  | "tournamentIdentity"
  | "team"
  | "teamMember"
  | "pairing"
  | "ballot"
  | "judge"
  | "judgeAssignment"
>;

const roles = new Set<TournamentMembershipRole>([
  "ADMIN",
  "JUDGE",
  "PARTICIPANT",
]);

function reject(code: AuthorizationError["code"]): never {
  throw new AuthorizationError(code);
}

async function storeOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof AuthorizationError) throw error;
    reject("SERVICE_UNAVAILABLE");
  }
}

function validIdentifier(value: string) {
  return typeof value === "string" && value.length > 0;
}

export function createAuthorizationPolicyService(options: {
  database: AuthorizationDatabase;
}) {
  const { database } = options;

  async function loadTournamentMembership(input: {
    userId: string;
    tournamentId: string;
  }) {
    if (!validIdentifier(input.userId) || !validIdentifier(input.tournamentId)) {
      return null;
    }
    return storeOperation(() =>
      database.tournamentMembership.findUnique({
        where: {
          userId_tournamentId: {
            userId: input.userId,
            tournamentId: input.tournamentId,
          },
        },
        select: {
          id: true,
          userId: true,
          tournamentId: true,
          roleGrants: {
            select: { role: true },
            orderBy: [{ role: "asc" }, { id: "asc" }],
          },
        },
      })
    );
  }

  async function requireTournamentMembership(input: {
    userId: string;
    tournamentId: string;
  }): Promise<TournamentRoleContext> {
    const membership = await loadTournamentMembership(input);
    if (!membership) reject("FORBIDDEN");
    return {
      userId: membership.userId,
      tournamentId: membership.tournamentId,
      membershipId: membership.id,
      roles: membership.roleGrants.map(({ role }) => role),
    };
  }

  async function requireTournamentRole(input: {
    userId: string;
    tournamentId: string;
    allowedRoles: readonly TournamentMembershipRole[];
  }): Promise<TournamentRoleContext> {
    if (
      input.allowedRoles.length === 0 ||
      input.allowedRoles.some((role) => !roles.has(role))
    ) {
      reject("AUTHORIZATION_CONFLICT");
    }
    const membership = await requireTournamentMembership(input);
    if (!membership.roles.some((role) => input.allowedRoles.includes(role))) {
      reject("FORBIDDEN");
    }
    return membership;
  }

  async function requireTournamentAdmin(input: {
    userId: string;
    tournamentId: string;
  }): Promise<TournamentAdminContext> {
    const membership = await requireTournamentRole({
      ...input,
      allowedRoles: ["ADMIN"],
    });
    return {
      userId: membership.userId,
      tournamentId: membership.tournamentId,
      membershipId: membership.membershipId,
    };
  }

  async function requireTournamentParticipant(input: {
    userId: string;
    tournamentId: string;
  }): Promise<TournamentParticipantContext> {
    const membership = await requireTournamentRole({
      ...input,
      allowedRoles: ["PARTICIPANT"],
    });
    const identities = await storeOperation(() =>
      database.tournamentIdentity.findMany({
        where: {
          claimedByUserId: input.userId,
          tournamentId: input.tournamentId,
          type: "PARTICIPANT",
        },
        take: 2,
        select: {
          id: true,
          tournamentId: true,
          type: true,
          claimedByUserId: true,
          claimedAt: true,
          teamMemberId: true,
          judgeId: true,
          teamMember: {
            select: {
              id: true,
              teamId: true,
              team: {
                select: {
                  id: true,
                  tournamentId: true,
                },
              },
            },
          },
        },
      })
    );
    if (identities.length === 0) reject("FORBIDDEN");
    if (identities.length !== 1) reject("AUTHORIZATION_CONFLICT");

    const identity = identities[0];
    const member = identity.teamMember;
    if (
      identity.claimedByUserId !== input.userId ||
      identity.tournamentId !== input.tournamentId ||
      identity.type !== "PARTICIPANT" ||
      !identity.claimedAt ||
      identity.judgeId !== null ||
      !identity.teamMemberId ||
      !member ||
      member.id !== identity.teamMemberId ||
      !member.team ||
      member.team.id !== member.teamId ||
      member.team.tournamentId !== input.tournamentId
    ) {
      reject("AUTHORIZATION_CONFLICT");
    }

    return {
      userId: membership.userId,
      tournamentId: membership.tournamentId,
      membershipId: membership.membershipId,
      identityId: identity.id,
      teamMemberId: member.id,
      teamId: member.team.id,
    };
  }

  async function requireTournamentJudge(input: {
    userId: string;
    tournamentId: string;
  }): Promise<TournamentJudgeContext> {
    const membership = await requireTournamentRole({
      ...input,
      allowedRoles: ["JUDGE"],
    });
    const identities = await storeOperation(() =>
      database.tournamentIdentity.findMany({
        where: {
          claimedByUserId: input.userId,
          tournamentId: input.tournamentId,
          type: "JUDGE",
        },
        take: 2,
        select: {
          id: true,
          tournamentId: true,
          type: true,
          claimedByUserId: true,
          claimedAt: true,
          judgeId: true,
          teamMemberId: true,
          judge: {
            select: {
              id: true,
              tournamentId: true,
            },
          },
        },
      })
    );
    if (identities.length === 0) reject("FORBIDDEN");
    if (identities.length !== 1) reject("AUTHORIZATION_CONFLICT");

    const identity = identities[0];
    const judge = identity.judge;
    if (
      identity.claimedByUserId !== input.userId ||
      identity.tournamentId !== input.tournamentId ||
      identity.type !== "JUDGE" ||
      !identity.claimedAt ||
      identity.teamMemberId !== null ||
      !identity.judgeId ||
      !judge ||
      judge.id !== identity.judgeId ||
      judge.tournamentId !== input.tournamentId
    ) {
      reject("AUTHORIZATION_CONFLICT");
    }

    return {
      userId: membership.userId,
      tournamentId: membership.tournamentId,
      membershipId: membership.membershipId,
      identityId: identity.id,
      judgeId: judge.id,
    };
  }

  async function requireJudgeAssignmentForPairing(input: {
    userId: string;
    pairingId: string;
  }): Promise<JudgePairingAssignmentContext> {
    if (!validIdentifier(input.pairingId)) reject("RESOURCE_NOT_FOUND");
    const pairing = await storeOperation(() =>
      database.pairing.findUnique({
        where: { id: input.pairingId },
        select: { id: true, tournamentId: true },
      })
    );
    if (!pairing) reject("RESOURCE_NOT_FOUND");

    const judge = await requireTournamentJudge({
      userId: input.userId,
      tournamentId: pairing.tournamentId,
    });
    const assignments = await storeOperation(() =>
      database.judgeAssignment.findMany({
        where: {
          pairingId: pairing.id,
          judgeId: judge.judgeId,
        },
        take: 2,
        select: {
          id: true,
          pairingId: true,
          judgeId: true,
          status: true,
          pairing: { select: { tournamentId: true } },
          judge: { select: { tournamentId: true } },
        },
      })
    );
    if (assignments.length === 0) reject("FORBIDDEN");
    if (assignments.length !== 1) reject("AUTHORIZATION_CONFLICT");

    const assignment = assignments[0];
    if (!isAuthoritativeJudgeAssignmentStatus(assignment.status)) {
      reject("FORBIDDEN");
    }
    if (
      assignment.pairingId !== pairing.id ||
      assignment.judgeId !== judge.judgeId ||
      assignment.pairing.tournamentId !== judge.tournamentId ||
      assignment.judge.tournamentId !== judge.tournamentId
    ) {
      reject("AUTHORIZATION_CONFLICT");
    }

    return {
      ...judge,
      pairingId: pairing.id,
      assignmentId: assignment.id,
    };
  }

  async function resolveResourceTournament(
    resource: AuthorizationResource
  ): Promise<string> {
    if (!validIdentifier(resource.id)) reject("RESOURCE_NOT_FOUND");

    const tournamentId = await storeOperation(async () => {
      switch (resource.type) {
        case "TEAM": {
          const row = await database.team.findUnique({
            where: { id: resource.id },
            select: { tournamentId: true },
          });
          return row?.tournamentId ?? null;
        }
        case "TEAM_MEMBER": {
          const row = await database.teamMember.findUnique({
            where: { id: resource.id },
            select: { team: { select: { tournamentId: true } } },
          });
          if (!row) return null;
          if (!row.team?.tournamentId) reject("AUTHORIZATION_CONFLICT");
          return row.team.tournamentId;
        }
        case "PAIRING": {
          const row = await database.pairing.findUnique({
            where: { id: resource.id },
            select: { tournamentId: true },
          });
          return row?.tournamentId ?? null;
        }
        case "BALLOT": {
          const row = await database.ballot.findUnique({
            where: { id: resource.id },
            select: { pairing: { select: { tournamentId: true } } },
          });
          if (!row) return null;
          if (!row.pairing?.tournamentId) reject("AUTHORIZATION_CONFLICT");
          return row.pairing.tournamentId;
        }
        case "JUDGE": {
          const row = await database.judge.findUnique({
            where: { id: resource.id },
            select: { tournamentId: true },
          });
          return row?.tournamentId ?? null;
        }
        case "JUDGE_ASSIGNMENT": {
          const row = await database.judgeAssignment.findUnique({
            where: { id: resource.id },
            select: {
              pairing: { select: { tournamentId: true } },
              judge: { select: { tournamentId: true } },
            },
          });
          if (!row) return null;
          if (
            !row.pairing?.tournamentId ||
            !row.judge?.tournamentId ||
            row.pairing.tournamentId !== row.judge.tournamentId
          ) {
            reject("AUTHORIZATION_CONFLICT");
          }
          return row.pairing.tournamentId;
        }
      }
    });

    if (!tournamentId) reject("RESOURCE_NOT_FOUND");
    return tournamentId;
  }

  async function requireResourceTournamentAdmin(input: {
    userId: string;
    resource: AuthorizationResource;
  }): Promise<ResourceTournamentAdminContext> {
    const tournamentId = await resolveResourceTournament(input.resource);
    const membership = await loadTournamentMembership({
      userId: input.userId,
      tournamentId,
    });
    // Conceal an existing object when the caller has no relationship to its tournament.
    if (!membership) reject("RESOURCE_NOT_FOUND");
    if (!membership.roleGrants.some(({ role }) => role === "ADMIN")) {
      reject("FORBIDDEN");
    }
    return {
      userId: membership.userId,
      tournamentId: membership.tournamentId,
      membershipId: membership.id,
      resource: input.resource,
    };
  }

  return {
    requireTournamentMembership,
    requireTournamentRole,
    requireTournamentAdmin,
    requireTournamentParticipant,
    requireTournamentJudge,
    requireJudgeAssignmentForPairing,
    resolveResourceTournament,
    requireResourceTournamentAdmin,
  };
}
