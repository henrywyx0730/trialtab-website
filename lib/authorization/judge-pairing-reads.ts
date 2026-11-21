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

const rosterRoleOrder = new Map([
  ["opening", 0],
  ["witness", 1],
  ["direct_attorney", 2],
  ["cross_attorney", 3],
  ["closing", 4],
]);

type JudgePairingRoster = Readonly<{
  prosecutionId: string;
  defenseId: string;
  tournament: Readonly<{ format: string }>;
  roleAssignments: readonly Readonly<{
    // Present for Judge and roster-editing reads, which need the selected
    // TeamMember to preselect it; omitted by comments-only feedback reads.
    memberId?: string;
    teamId: string;
    side: string;
    role: string;
    witnessSlot: number | null;
    member: Readonly<{ teamId: string; name: string }>;
  }>[];
}>;

// Judges see only participant names that are unambiguous and belong to the
// correct team for that side. Any invalid row (wrong team or side, bad slot,
// blank name) and every row of a duplicated role is omitted, so the Ballot
// shows "Unassigned participant" for that field instead of a guessed or
// cross-team name. Omitting keeps the Judge's Ballot usable on tournament day;
// a corrupt roster row never blocks scoring.
export function judgeRosterProjection(pairing: JudgePairingRoster) {
  if (pairing.tournament.format !== "4v4" && pairing.tournament.format !== "6v6") {
    return [];
  }
  const witnessCount = pairing.tournament.format === "6v6" ? 3 : 2;
  const valid = pairing.roleAssignments.flatMap((assignment) => {
    const expectedTeamId =
      assignment.side === "P"
        ? pairing.prosecutionId
        : assignment.side === "D"
          ? pairing.defenseId
          : null;
    const slotValid =
      assignment.role === "opening" || assignment.role === "closing"
        ? assignment.witnessSlot === null
        : Number.isSafeInteger(assignment.witnessSlot) &&
          assignment.witnessSlot !== null &&
          assignment.witnessSlot >= 1 &&
          assignment.witnessSlot <= witnessCount;
    const participantName = assignment.member.name.trim();
    if (
      !expectedTeamId ||
      assignment.teamId !== expectedTeamId ||
      assignment.member.teamId !== expectedTeamId ||
      !rosterRoleOrder.has(assignment.role) ||
      !slotValid ||
      !participantName
    ) {
      return [];
    }
    return [
      {
        side: assignment.side as "P" | "D",
        role: assignment.role,
        witnessSlot: assignment.witnessSlot,
        participantName,
        ...(assignment.memberId ? { memberId: assignment.memberId } : {}),
      },
    ];
  });
  const roleKey = (assignment: (typeof valid)[number]) =>
    `${assignment.side}:${assignment.role}:${assignment.witnessSlot ?? "none"}`;
  const occurrences = new Map<string, number>();
  for (const assignment of valid) {
    occurrences.set(roleKey(assignment), (occurrences.get(roleKey(assignment)) ?? 0) + 1);
  }
  return valid
    .filter((assignment) => occurrences.get(roleKey(assignment)) === 1)
    .sort(
      (a, b) =>
        (a.side === b.side ? 0 : a.side === "P" ? -1 : 1) ||
        (rosterRoleOrder.get(a.role)! - rosterRoleOrder.get(b.role)!) ||
        ((a.witnessSlot ?? 0) - (b.witnessSlot ?? 0))
    );
}

function judgeTeamMemberProjection(
  pairing: Readonly<{ prosecutionId: string; defenseId: string }>,
  members: readonly Readonly<{
    id: string;
    teamId: string;
    name: string;
    preferredRole: string | null;
  }>[]
) {
  const preferredRole = (value: string | null) =>
    value === "Attorney" || value === "Witness" || value === "Both" ? value : null;
  return (["P", "D"] as const).flatMap((side) => {
    const teamId = side === "P" ? pairing.prosecutionId : pairing.defenseId;
    const seen = new Set<string>();
    return members.flatMap((member) => {
      const name = member.name.trim();
      if (member.teamId !== teamId || !name || seen.has(name)) return [];
      seen.add(name);
      return [
        { id: member.id, side, name, preferredRole: preferredRole(member.preferredRole) },
      ];
    });
  });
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
                tournament: { select: { format: true } },
                roleAssignments: {
                  select: {
                    memberId: true,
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
        // Award and participant candidates: the imported members of the two
        // teams in each assigned pairing. The member ID (needed to record a
        // Round roster selection), name, and stated preferred role are
        // projected; notes and every other team's members stay server-side.
        const members = await tx.teamMember.findMany({
          where: { teamId: { in: teamIds }, team: { tournamentId } },
          select: { id: true, teamId: true, name: true, preferredRole: true },
          orderBy: [{ name: "asc" }],
        });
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
          roleAssignments: judgeRosterProjection(pairing),
          teamMembers: judgeTeamMemberProjection(pairing, members),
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
