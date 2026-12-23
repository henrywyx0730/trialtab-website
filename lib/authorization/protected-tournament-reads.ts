import type { PrismaClient } from "@/app/generated/prisma/client";
import {
  rankStandings,
  StandingsDataIntegrityError,
  UNSUPPORTED_RANKING_FORMULA_MESSAGE,
  UnsupportedRankingFormulaError,
} from "@/lib/standings";
import { calculateCaseBalance } from "@/lib/standings/case-balance";
import { calculateTournamentStandings } from "@/lib/standings/service";
import {
  OfficialScoringPolicyError,
} from "@/lib/scoring/official-scoring-policy";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";
import { judgeRosterProjection } from "./judge-pairing-reads";
import { roundRosterVersion } from "./round-roster-version";
import { isPlatformAdminUser } from "@/lib/identity/platform-admin";

type AuthenticatedRead = (request: Request, now?: Date) => Promise<{
  userId: string;
  sessionId: string;
}>;

class ProtectedReadRequestError extends Error {
  constructor(readonly status: 400 | 404 | 409, readonly code: string) {
    super(code);
    this.name = "ProtectedReadRequestError";
  }
}

const privateHeaders = { "Cache-Control": "private, no-store" };

function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
}

function csvEscape(value: unknown) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

function privateCsv(body: string, filename: string) {
  return new Response(body, {
    headers: {
      ...privateHeaders,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

function requiredParameter(searchParams: URLSearchParams, name: string) {
  const value = searchParams.get(name);
  if (!value) throw new ProtectedReadRequestError(400, "INVALID_REQUEST");
  return value;
}

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);
  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }
  return a.localeCompare(b);
}

function authorizationResponse(error: AuthorizationError) {
  const status =
    error.code === "AUTHENTICATION_REQUIRED"
      ? 401
      : error.code === "FORBIDDEN"
        ? 403
        : error.code === "RESOURCE_NOT_FOUND"
          ? 404
          : error.code === "AUTHORIZATION_CONFLICT"
            ? 409
            : 503;
  return privateJson({ error: error.code }, status);
}

export function createProtectedTournamentReadHandlers(options: {
  database: PrismaClient;
  authenticateRead: AuthenticatedRead;
  now?: () => Date;
}) {
  const { database } = options;
  const policy = createAuthorizationPolicyService({ database });

  async function handle(
    request: Request,
    operation: (userId: string) => Promise<Response>
  ) {
    try {
      const authenticated = await options.authenticateRead(
        request,
        options.now?.()
      );
      return await operation(authenticated.userId);
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return authorizationResponse(error);
      }
      if (error instanceof ProtectedReadRequestError) {
        return privateJson({ error: error.code }, error.status);
      }
      if (error instanceof StandingsDataIntegrityError) {
        return privateJson(
          {
            error: error.message,
            code: "MALFORMED_SUBMITTED_BALLOT",
            ballotId: error.ballotId,
          },
          422
        );
      }
      if (error instanceof UnsupportedRankingFormulaError) {
        return privateJson(
          { error: UNSUPPORTED_RANKING_FORMULA_MESSAGE },
          500
        );
      }
      if (error instanceof OfficialScoringPolicyError) {
        return privateJson(
          {
            error:
              "This tournament uses a retired ranking configuration and is read-only until an authorized conversion is completed.",
            code: "RANKING_POLICY_BLOCKED",
          },
          409
        );
      }
      return privateJson({ error: "SERVICE_UNAVAILABLE" }, 503);
    }
  }

  async function requireTournamentAdmin(userId: string, tournamentId: string) {
    await policy.requireTournamentAdmin({ userId, tournamentId });
  }

  async function requireTeamReadContext(userId: string, tournamentId: string) {
    const membership = await policy.requireTournamentMembership({
      userId,
      tournamentId,
    });
    if (membership.roles.includes("ADMIN")) {
      return { kind: "ADMIN" as const };
    }
    if (membership.roles.includes("PARTICIPANT")) {
      return {
        kind: "PARTICIPANT" as const,
        participant: await policy.requireTournamentParticipant({
          userId,
          tournamentId,
        }),
      };
    }
    throw new AuthorizationError("FORBIDDEN");
  }

  async function loadTournamentForStandings(tournamentId: string) {
    const tournament = await database.tournament.findUnique({
      where: { id: tournamentId },
      select: {
        id: true,
        name: true,
        rounds: true,
        format: true,
        rankingFormulaVersion: true,
        teams: {
          select: { id: true, teamNumber: true, name: true },
        },
        pairings: {
          select: {
            id: true,
            roundNumber: true,
            prosecutionId: true,
            defenseId: true,
            prosecutionAllLossPenalty: true,
            defenseAllLossPenalty: true,
            isChampionship: true,
            ballots: {
              where: { submitted: true, lifecycleStatus: "SUBMITTED" },
              select: {
                id: true,
                submitted: true,
                prosecutionTotal: true,
                defenseTotal: true,
              },
            },
          },
        },
      },
    });
    if (!tournament) throw new ProtectedReadRequestError(404, "NOT_FOUND");
    return tournament;
  }

  function standingsPayload(
    tournament: Awaited<ReturnType<typeof loadTournamentForStandings>>
  ) {
    const calculation = calculateTournamentStandings(tournament);
    const opponentNumbers = Object.fromEntries(
      tournament.teams.map((team) => [team.id, team.teamNumber])
    );
    return {
      tournament: {
        id: tournament.id,
        name: tournament.name,
        rounds: tournament.rounds,
        format: tournament.format,
        rankingFormulaVersion: tournament.rankingFormulaVersion,
      },
      formula: calculation.metadata,
      standings: rankStandings(calculation).map(({ rank, standing }) => ({
        rank,
        ...standing,
        S:
          calculation.version === "legacy_v1"
            ? Number(standing.S.toFixed(6))
            : standing.S,
        opponents: standing.opponents.map(
          (id) => opponentNumbers[id] ?? "?"
        ),
      })),
      caseBalance: calculateCaseBalance({
        rounds: tournament.rounds,
        pairings: tournament.pairings,
      }),
    };
  }

  function listTournaments(request: Request) {
    return handle(request, async (userId) => {
      const memberships = await database.tournamentMembership.findMany({
        where: { userId },
        select: {
          roleGrants: {
            select: { role: true },
            orderBy: [{ role: "asc" }, { id: "asc" }],
          },
          tournament: {
            select: {
              id: true,
              name: true,
              rounds: true,
              format: true,
              status: true,
              rankingFormulaVersion: true,
              createdAt: true,
            },
          },
        },
      });
      const canCreate = await isPlatformAdminUser(database, userId);
      const tournaments = memberships
        .sort(
          (a, b) =>
            b.tournament.createdAt.getTime() -
            a.tournament.createdAt.getTime()
        )
        .map(({ roleGrants, tournament }) => ({
          id: tournament.id,
          name: tournament.name,
          rounds: tournament.rounds,
          format: tournament.format,
          status: tournament.status,
          createdAt: tournament.createdAt.toISOString(),
          rankingFormulaVersion: tournament.rankingFormulaVersion,
          roles: roleGrants.map(({ role }) => role),
        }));
      return Response.json(tournaments, {
        status: 200,
        headers: {
          ...privateHeaders,
          "X-TrialTab-Can-Create-Tournament": canCreate ? "1" : "0",
        },
      });
    });
  }

  function listTeams(request: Request) {
    return handle(request, async (userId) => {
      const tournamentId = requiredParameter(
        new URL(request.url).searchParams,
        "tournamentId"
      );
      const access = await requireTeamReadContext(userId, tournamentId);
      const teams = await database.team.findMany({
        where:
          access.kind === "ADMIN"
            ? { tournamentId }
            : { id: access.participant.teamId, tournamentId },
        select: {
          id: true,
          teamNumber: true,
          name: true,
          members: {
            select: { id: true, name: true },
            orderBy: { name: "asc" },
          },
        },
      });
      return privateJson(
        teams.sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber))
      );
    });
  }

  function listTeamMembers(request: Request) {
    return handle(request, async (userId) => {
      const teamId = requiredParameter(
        new URL(request.url).searchParams,
        "teamId"
      );
      const team = await database.team.findUnique({
        where: { id: teamId },
        select: { tournamentId: true },
      });
      if (!team) throw new ProtectedReadRequestError(404, "NOT_FOUND");
      const access = await requireTeamReadContext(userId, team.tournamentId);
      if (
        access.kind === "PARTICIPANT" &&
        access.participant.teamId !== teamId
      ) {
        throw new ProtectedReadRequestError(404, "NOT_FOUND");
      }
      const members = await database.teamMember.findMany({
        where: { teamId },
        select: { id: true, name: true, preferredRole: true },
        orderBy: { name: "asc" },
      });
      return privateJson(members);
    });
  }

  function listPairings(request: Request) {
    return handle(request, async (userId) => {
      const tournamentId = requiredParameter(
        new URL(request.url).searchParams,
        "tournamentId"
      );
      const access = await requireTeamReadContext(userId, tournamentId);
      if (access.kind === "PARTICIPANT") {
        const teamId = access.participant.teamId;
        const pairings = await database.pairing.findMany({
          where: {
            tournamentId,
            isChampionship: false,
            OR: [{ prosecutionId: teamId }, { defenseId: teamId }],
          },
          select: {
            id: true,
            roundNumber: true,
            prosecutionId: true,
            defenseId: true,
            room: true,
          },
          orderBy: [{ roundNumber: "asc" }, { room: "asc" }],
        });
        const teamIds = [
          ...new Set(
            pairings.flatMap((pairing) => [
              pairing.prosecutionId,
              pairing.defenseId,
            ])
          ),
        ];
        const teams = await database.team.findMany({
          where: { id: { in: teamIds }, tournamentId },
          select: { id: true, teamNumber: true, name: true },
        });
        const teamMap = new Map(teams.map((team) => [team.id, team]));
        if (
          pairings.some(
            (pairing) =>
              pairing.prosecutionId === pairing.defenseId ||
              !teamMap.has(pairing.prosecutionId) ||
              !teamMap.has(pairing.defenseId)
          )
        ) {
          throw new AuthorizationError("AUTHORIZATION_CONFLICT");
        }
        return privateJson(
          pairings.map((pairing) => ({
            ...pairing,
            ownSide: pairing.prosecutionId === teamId ? "P" : "D",
            prosecutionTeam: teamMap.get(pairing.prosecutionId) ?? null,
            defenseTeam: teamMap.get(pairing.defenseId) ?? null,
          }))
        );
      }
      const [pairings, teams] = await Promise.all([
        database.pairing.findMany({
          where: { tournamentId, isChampionship: false },
          select: {
            id: true,
            roundNumber: true,
            prosecutionId: true,
            defenseId: true,
            room: true,
            prosecutionAllLossPenalty: true,
            defenseAllLossPenalty: true,
            presidingJudgeName: true,
            scoringJudgeNames: true,
          },
          orderBy: [{ roundNumber: "asc" }, { room: "asc" }],
        }),
        database.team.findMany({
          where: { tournamentId },
          select: {
            id: true,
            teamNumber: true,
            name: true,
          },
        }),
      ]);
      const teamMap = new Map(teams.map((team) => [team.id, team]));
      return privateJson(
        pairings.map((pairing) => ({
          ...pairing,
          prosecutionTeam: teamMap.get(pairing.prosecutionId) ?? null,
          defenseTeam: teamMap.get(pairing.defenseId) ?? null,
        }))
      );
    });
  }

  function listBallots(request: Request) {
    return handle(request, async (userId) => {
      const searchParams = new URL(request.url).searchParams;
      const ballotId = searchParams.get("id");
      const pairingId = searchParams.get("pairingId");
      const tournamentId = searchParams.get("tournamentId");
      if ([ballotId, pairingId, tournamentId].filter(Boolean).length !== 1) {
        throw new ProtectedReadRequestError(400, "INVALID_REQUEST");
      }

      if (ballotId) {
        await policy.requireResourceTournamentAdmin({
          userId,
          resource: { type: "BALLOT", id: ballotId },
        });
        const ballot = await database.ballot.findUnique({
          where: { id: ballotId },
          select: {
            id: true,
            pairingId: true,
            judgeName: true,
            provenance: true,
            lifecycleStatus: true,
            submitted: true,
            pairing: { select: { tournamentId: true } },
            scores: {
              select: {
                side: true,
                category: true,
                slot: true,
                value: true,
                comment: true,
              },
            },
            awardNominations: {
              select: {
                category: true,
                side: true,
                rank: true,
                studentName: true,
              },
            },
            revisions: {
              select: {
                revisionNumber: true,
                actorRole: true,
                action: true,
                lifecycleStatus: true,
                reason: true,
                createdAt: true,
              },
              orderBy: { revisionNumber: "desc" },
            },
          },
        });
        if (!ballot) throw new ProtectedReadRequestError(404, "NOT_FOUND");
        const { revisions, ...projected } = ballot;
        return privateJson({
          ...projected,
          revisionNumber: revisions[0]?.revisionNumber ?? 0,
          revisionHistory: revisions,
        });
      }

      if (pairingId) {
        await policy.requireResourceTournamentAdmin({
          userId,
          resource: { type: "PAIRING", id: pairingId },
        });
      } else {
        await requireTournamentAdmin(userId, tournamentId!);
      }
      const ballots = await database.ballot.findMany({
        where: pairingId
          ? { pairingId }
          : { pairing: { tournamentId: tournamentId! } },
        select: {
          id: true,
          pairingId: true,
          judgeName: true,
          prosecutionTotal: true,
          defenseTotal: true,
          winnerTeamId: true,
          margin: true,
          provenance: true,
          lifecycleStatus: true,
          submitted: true,
          revisions: {
            select: { revisionNumber: true },
            orderBy: { revisionNumber: "desc" },
            take: 1,
          },
        },
        orderBy: { createdAt: "desc" },
      });
      return privateJson(
        ballots.map(({ revisions, ...ballot }) => ({
          ...ballot,
          revisionNumber: revisions[0]?.revisionNumber ?? 0,
        }))
      );
    });
  }

  function getStandings(request: Request) {
    return handle(request, async (userId) => {
      const tournamentId = requiredParameter(
        new URL(request.url).searchParams,
        "tournamentId"
      );
      await requireTournamentAdmin(userId, tournamentId);
      return privateJson(
        standingsPayload(await loadTournamentForStandings(tournamentId))
      );
    });
  }

  function getAwards(request: Request) {
    return handle(request, async (userId) => {
      const tournamentId = requiredParameter(
        new URL(request.url).searchParams,
        "tournamentId"
      );
      await requireTournamentAdmin(userId, tournamentId);
      const [pairings, teams] = await Promise.all([
        database.pairing.findMany({
          where: { tournamentId, isChampionship: false },
          select: { id: true },
        }),
        database.team.findMany({
          where: { tournamentId },
          select: { id: true, teamNumber: true, name: true },
        }),
      ]);
      const ballots = await database.ballot.findMany({
        where: {
          pairingId: { in: pairings.map(({ id }) => id) },
          submitted: true,
          lifecycleStatus: "SUBMITTED",
        },
        select: {
          awardNominations: {
            select: {
              category: true,
              studentName: true,
              side: true,
              teamId: true,
              points: true,
            },
          },
        },
      });
      const teamMap = new Map(teams.map((team) => [team.id, team]));
      const standingsMap = new Map<
        string,
        {
          category: string;
          studentName: string;
          side: string;
          teamNumber: string;
          teamName: string;
          points: number;
          nominations: number;
        }
      >();
      for (const ballot of ballots) {
        for (const award of ballot.awardNominations) {
          const key = [
            award.category,
            award.studentName.trim().toLowerCase(),
            award.side,
            award.teamId ?? "",
          ].join("|");
          const team = award.teamId ? teamMap.get(award.teamId) : null;
          const current = standingsMap.get(key) ?? {
            category: award.category,
            studentName: award.studentName,
            side: award.side,
            teamNumber: team?.teamNumber ?? "",
            teamName: team?.name ?? "",
            points: 0,
            nominations: 0,
          };
          current.points += award.points;
          current.nominations += 1;
          standingsMap.set(key, current);
        }
      }
      const standings = Array.from(standingsMap.values()).sort(
        (a, b) =>
          a.category.localeCompare(b.category) ||
          b.points - a.points ||
          b.nominations - a.nominations ||
          a.studentName.localeCompare(b.studentName)
      );
      return privateJson(standings);
    });
  }

  function exportBallots(request: Request) {
    return handle(request, async (userId) => {
      const tournamentId = requiredParameter(
        new URL(request.url).searchParams,
        "tournamentId"
      );
      await requireTournamentAdmin(userId, tournamentId);
      const pairings = await database.pairing.findMany({
        where: { tournamentId, isChampionship: false },
        select: {
          roundNumber: true,
          room: true,
          prosecutionId: true,
          defenseId: true,
          ballots: {
            where: { submitted: true, lifecycleStatus: "SUBMITTED" },
            select: {
              id: true,
              judgeName: true,
              prosecutionTotal: true,
              defenseTotal: true,
              winnerTeamId: true,
              margin: true,
            },
          },
        },
        orderBy: [{ roundNumber: "asc" }, { room: "asc" }],
      });
      const rows: unknown[][] = [[
        "round",
        "room",
        "judgeName",
        "prosecutionTeamId",
        "defenseTeamId",
        "prosecutionTotal",
        "defenseTotal",
        "winnerTeamId",
        "margin",
        "ballotId",
      ]];
      for (const pairing of pairings) {
        for (const ballot of pairing.ballots) {
          rows.push([
            pairing.roundNumber,
            pairing.room ?? "",
            ballot.judgeName,
            pairing.prosecutionId,
            pairing.defenseId,
            ballot.prosecutionTotal ?? "",
            ballot.defenseTotal ?? "",
            ballot.winnerTeamId ?? "",
            ballot.margin ?? "",
            ballot.id,
          ]);
        }
      }
      return privateCsv(
        rows.map((row) => row.map(csvEscape).join(",")).join("\n"),
        "numt-ballots.csv"
      );
    });
  }

  function exportStandings(request: Request) {
    return handle(request, async (userId) => {
      const tournamentId = requiredParameter(
        new URL(request.url).searchParams,
        "tournamentId"
      );
      await requireTournamentAdmin(userId, tournamentId);
      const tournament = await loadTournamentForStandings(tournamentId);
      const calculation = calculateTournamentStandings(tournament);
      const teamNumbers = Object.fromEntries(
        tournament.teams.map((team) => [team.id, team.teamNumber])
      );
      const metricHeaders = calculation.metadata.usesCS
        ? ["PD", "CS", "S"]
        : ["OAP", "PD", "S"];
      const rows = [
        [
          "rank",
          "teamNumber",
          "teamName",
          "rankingFormulaVersion",
          "rankingWins",
          "rawWins",
          "allLossPenaltyCount",
          "rawLosses",
          ...metricHeaders,
          "opponents",
        ],
        ...rankStandings(calculation).map(({ rank, standing }) => {
          const metrics = calculation.metadata.usesCS
            ? [
                standing.PD,
                "CS" in standing ? standing.CS : "",
                standing.S.toFixed(6),
              ]
            : [
                "OAP" in standing ? standing.OAP : "",
                standing.PD,
                standing.S,
              ];
          return [
            rank,
            standing.teamNumber,
            standing.teamName ?? "",
            calculation.version,
            standing.rankingWins,
            standing.rawWins,
            standing.allLossPenaltyCount,
            standing.rawLosses,
            ...metrics,
            standing.opponents
              .map((opponentId) => teamNumbers[opponentId] ?? "")
              .filter(Boolean)
              .join("; "),
          ];
        }),
      ];
      return privateCsv(
        rows.map((row) => row.map(csvEscape).join(",")).join("\n"),
        "numt-standings.csv"
      );
    });
  }

  function getChampionship(request: Request) {
    return handle(request, async (userId) => {
      const tournamentId = requiredParameter(
        new URL(request.url).searchParams,
        "tournamentId"
      );
      await requireTournamentAdmin(userId, tournamentId);
      // More than one final would make the displayed result arbitrary.
      const finals = await database.pairing.count({
        where: { tournamentId, isChampionship: true },
      });
      if (finals > 1) {
        throw new ProtectedReadRequestError(409, "CHAMPIONSHIP_CONFLICT");
      }
      const [teams, pairing] = await Promise.all([
        database.team.findMany({
          where: { tournamentId },
          select: { id: true, teamNumber: true, name: true },
        }),
        database.pairing.findFirst({
          where: { tournamentId, isChampionship: true },
          select: {
            id: true,
            prosecutionId: true,
            defenseId: true,
            ballots: {
              where: { submitted: true, lifecycleStatus: "SUBMITTED" },
              select: {
                id: true,
                judgeName: true,
                prosecutionTotal: true,
                defenseTotal: true,
                winnerTeamId: true,
                provenance: true,
                lifecycleStatus: true,
                submitted: true,
                revisions: {
                  select: { revisionNumber: true },
                  orderBy: { revisionNumber: "desc" },
                  take: 1,
                },
                scores: {
                  select: {
                    side: true,
                    category: true,
                    slot: true,
                    value: true,
                  },
                },
              },
              orderBy: { createdAt: "asc" },
            },
          },
        }),
      ]);
      return privateJson({
        teams: teams.sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber)),
        pairing: pairing
          ? {
              ...pairing,
              ballots: pairing.ballots.map(({ revisions, ...ballot }) => ({
                ...ballot,
                revisionNumber: revisions[0]?.revisionNumber ?? 0,
              })),
            }
          : null,
      });
    });
  }

  function getRoster(request: Request) {
    return handle(request, async (userId) => {
      const searchParams = new URL(request.url).searchParams;
      const pairingId = requiredParameter(searchParams, "pairingId");
      const teamId = requiredParameter(searchParams, "teamId");
      const side = requiredParameter(searchParams, "side");
      if (side !== "P" && side !== "D") {
        throw new ProtectedReadRequestError(400, "INVALID_REQUEST");
      }
      const pairing = await database.pairing.findUnique({
        where: { id: pairingId },
        select: {
          tournamentId: true,
          prosecutionId: true,
          defenseId: true,
        },
      });
      if (!pairing) throw new ProtectedReadRequestError(404, "NOT_FOUND");
      const access = await requireTeamReadContext(userId, pairing.tournamentId);
      const expectedTeamId = side === "P" ? pairing.prosecutionId : pairing.defenseId;
      if (teamId !== expectedTeamId) {
        throw new ProtectedReadRequestError(404, "NOT_FOUND");
      }
      if (
        access.kind === "PARTICIPANT" &&
        access.participant.teamId !== teamId
      ) {
        throw new ProtectedReadRequestError(404, "NOT_FOUND");
      }
      if (pairing.prosecutionId === pairing.defenseId) {
        throw new ProtectedReadRequestError(404, "NOT_FOUND");
      }
      const pairingTeams = await database.team.findMany({
        where: {
          id: { in: [pairing.prosecutionId, pairing.defenseId] },
          tournamentId: pairing.tournamentId,
        },
        select: { id: true },
      });
      if (pairingTeams.length !== 2) {
        throw new ProtectedReadRequestError(404, "NOT_FOUND");
      }
      const assignments = await database.roundRoleAssignment.findMany({
        where: { pairingId, teamId, side },
        select: {
          memberId: true,
          role: true,
          witnessSlot: true,
        },
        orderBy: [{ witnessSlot: "asc" }, { role: "asc" }],
      });
      return Response.json(assignments, {
        headers: {
          ...privateHeaders,
          ETag: roundRosterVersion(assignments),
        },
      });
    });
  }

  // Participant-facing Judge feedback source for one submitted Ballot. ADMIN of
  // the Ballot's tournament only. The projection is comments-only by
  // construction: score values, totals, winner, margin, and award nominations
  // are never selected, so no response can carry them. The recipient team is
  // chosen client-side from this projection and is not an authorization input.
  function getBallotFeedback(request: Request) {
    return handle(request, async (userId) => {
      const ballotId = requiredParameter(new URL(request.url).searchParams, "id");
      await policy.requireResourceTournamentAdmin({
        userId,
        resource: { type: "BALLOT", id: ballotId },
      });
      const ballot = await database.ballot.findUnique({
        where: { id: ballotId },
        select: {
          id: true,
          judgeName: true,
          lifecycleStatus: true,
          submitted: true,
          generalComments: true,
          scores: { select: { side: true, category: true, slot: true, comment: true } },
          pairing: {
            select: {
              tournamentId: true,
              roundNumber: true,
              isChampionship: true,
              prosecutionId: true,
              defenseId: true,
              tournament: { select: { name: true, format: true } },
              roleAssignments: {
                select: {
                  teamId: true,
                  side: true,
                  role: true,
                  witnessSlot: true,
                  member: { select: { teamId: true, name: true } },
                },
              },
            },
          },
        },
      });
      if (!ballot) throw new ProtectedReadRequestError(404, "NOT_FOUND");
      // Feedback is distributed only from final Ballots.
      if (ballot.lifecycleStatus !== "SUBMITTED" || !ballot.submitted) {
        throw new ProtectedReadRequestError(409, "BALLOT_NOT_SUBMITTED");
      }
      const { pairing } = ballot;
      const format = pairing.tournament.format;
      if (format !== "4v4" && format !== "6v6") {
        throw new ProtectedReadRequestError(409, "UNSUPPORTED_FORMAT");
      }
      const teams = await database.team.findMany({
        where: {
          id: { in: [pairing.prosecutionId, pairing.defenseId] },
          tournamentId: pairing.tournamentId,
        },
        select: { id: true, teamNumber: true, name: true },
      });
      const prosecutionTeam = teams.find((team) => team.id === pairing.prosecutionId);
      const defenseTeam = teams.find((team) => team.id === pairing.defenseId);
      if (!prosecutionTeam || !defenseTeam || prosecutionTeam.id === defenseTeam.id) {
        throw new ProtectedReadRequestError(409, "DATA_CONFLICT");
      }
      return privateJson({
        tournamentName: pairing.tournament.name,
        format,
        roundNumber: pairing.roundNumber,
        isChampionship: pairing.isChampionship,
        prosecutionTeam,
        defenseTeam,
        judgeName: ballot.judgeName,
        lifecycleStatus: ballot.lifecycleStatus,
        roleAssignments: judgeRosterProjection({
          prosecutionId: pairing.prosecutionId,
          defenseId: pairing.defenseId,
          tournament: { format },
          roleAssignments: pairing.roleAssignments,
        }),
        comments: ballot.scores
          .filter(
            (score) =>
              (score.side === "P" || score.side === "D") &&
              typeof score.comment === "string" &&
              score.comment.trim() !== ""
          )
          .map((score) => ({
            side: score.side,
            category: score.category,
            slot: score.slot,
            comment: score.comment,
          })),
        generalComments: ballot.generalComments ?? "",
      });
    });
  }

  return {
    listTournaments,
    listTeams,
    listTeamMembers,
    listPairings,
    listBallots,
    getBallotFeedback,
    getStandings,
    getAwards,
    exportBallots,
    exportStandings,
    getChampionship,
    getRoster,
  };
}
