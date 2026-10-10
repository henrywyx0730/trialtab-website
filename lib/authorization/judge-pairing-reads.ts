import type { PrismaClient } from "@/app/generated/prisma/client";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";
import {
  authoritativeJudgeAssignmentStatuses,
  isAuthoritativeJudgeAssignmentStatus,
} from "./judge-assignment-authority";

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

type Dependencies = {
  database: PrismaClient;
  authenticateRead: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  now?: () => Date;
};

class JudgePairingReadError extends Error {
  constructor(readonly code: "INVALID_REQUEST") {
    super(code);
    this.name = "JudgePairingReadError";
  }
}

const privateHeaders = { "Cache-Control": "private, no-store" };

function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
}

function authorizationResponse(error: AuthorizationError) {
  const statuses: Record<AuthorizationError["code"], number> = {
    AUTHENTICATION_REQUIRED: 401,
    FORBIDDEN: 403,
    RESOURCE_NOT_FOUND: 404,
    AUTHORIZATION_CONFLICT: 409,
    SERVICE_UNAVAILABLE: 503,
  };
  return privateJson({ error: error.code }, statuses[error.code]);
}

function requiredTournamentId(request: Request) {
  const value = new URL(request.url).searchParams.get("tournamentId")?.trim();
  if (!value) throw new JudgePairingReadError("INVALID_REQUEST");
  return value;
}

export function createJudgePairingReadHandler(dependencies: Dependencies) {
  return async function readJudgePairings(request: Request) {
    try {
      const actor = await dependencies.authenticateRead(
        request,
        dependencies.now?.()
      );
      const tournamentId = requiredTournamentId(request);
      const pairings = await dependencies.database.$transaction(async (tx) => {
        const judge = await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentJudge({
          userId: actor.userId,
          tournamentId,
        });
        const assignments = await tx.judgeAssignment.findMany({
          where: {
            judgeId: judge.judgeId,
            status: { in: [...authoritativeJudgeAssignmentStatuses] },
            pairing: { tournamentId },
          },
          select: {
            id: true,
            judgeId: true,
            pairingId: true,
            status: true,
            pairing: {
              select: {
                id: true,
                tournamentId: true,
                roundNumber: true,
                room: true,
                isChampionship: true,
                prosecutionId: true,
                defenseId: true,
              },
            },
          },
          orderBy: [
            { pairing: { roundNumber: "asc" } },
            { pairingId: "asc" },
          ],
        });
        if (
          assignments.some(
            (assignment) =>
              assignment.judgeId !== judge.judgeId ||
              assignment.pairingId !== assignment.pairing.id ||
              assignment.pairing.tournamentId !== judge.tournamentId ||
              !isAuthoritativeJudgeAssignmentStatus(assignment.status)
          )
        ) {
          throw new AuthorizationError("AUTHORIZATION_CONFLICT");
        }

        const teamIds = [
          ...new Set(
            assignments.flatMap(({ pairing }) => [
              pairing.prosecutionId,
              pairing.defenseId,
            ])
          ),
        ];
        const teams = await tx.team.findMany({
          where: { id: { in: teamIds }, tournamentId },
          select: { id: true, teamNumber: true, name: true },
        });
        const teamMap = new Map(teams.map((team) => [team.id, team]));
        if (
          assignments.some(
            ({ pairing }) =>
              pairing.prosecutionId === pairing.defenseId ||
              !teamMap.has(pairing.prosecutionId) ||
              !teamMap.has(pairing.defenseId)
          )
        ) {
          throw new AuthorizationError("AUTHORIZATION_CONFLICT");
        }

        return assignments.map(({ pairing }) => ({
          id: pairing.id,
          tournamentId: pairing.tournamentId,
          roundNumber: pairing.roundNumber,
          room: pairing.room,
          isChampionship: pairing.isChampionship,
          prosecutionTeam: teamMap.get(pairing.prosecutionId)!,
          defenseTeam: teamMap.get(pairing.defenseId)!,
        }));
      });
      return privateJson(pairings);
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return authorizationResponse(error);
      }
      if (error instanceof JudgePairingReadError) {
        return privateJson({ error: error.code }, 400);
      }
      return privateJson({ error: "SERVICE_UNAVAILABLE" }, 503);
    }
  };
}
