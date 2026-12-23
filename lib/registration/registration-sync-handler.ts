import type { PrismaClient } from "@/app/generated/prisma/client";
import { createAuthorizationPolicyService } from "@/lib/authorization/authorization-policy";
import {
  grantParticipantTeamAccessInTransaction,
  TeamAccessError,
} from "@/lib/authorization/team-access";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import { readBoundedJsonObject } from "@/lib/identity/authentication-http-security";

import {
  errorResponse,
  formatTeamMemberNotes,
  loadAdminRegistrationsPayload,
  privateJson,
  reject,
  requiredId,
  serializeSubmission,
} from "./registration-validation";
import {
  planCodeBasedTeamFormation,
  type CodeBasedRegistrationRecord,
} from "./team-formation";

export function createRegistrationSyncHandler(dependencies: {
  database: PrismaClient;
  authenticateMutation: (
    request: Request,
    now?: Date
  ) => Promise<Readonly<{ userId: string; sessionId: string }>>;
  operationNow: () => Date;
}) {
  return async function syncAdminRegistrationsToTeams(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        dependencies.operationNow()
      );
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      const startingTeamNumber =
        input.startingTeamNumber === undefined
          ? 1
          : Number(input.startingTeamNumber);

      if (
        !Number.isSafeInteger(startingTeamNumber) ||
        startingTeamNumber < 1 ||
        startingTeamNumber > 99999
      ) {
        reject(
          "INVALID_REQUEST",
          "Starting team number must be an integer between 1 and 99999."
        );
      }

      const result = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({
            userId: actor.userId,
            tournamentId,
          });

          const [form, rawSubmissions, existingTeams] = await Promise.all([
            tx.registrationForm.findUnique({
              where: { tournamentId },
              select: {
                id: true,
                status: true,
                minTeamSize: true,
                maxTeamSize: true,
              },
            }),
            tx.registrationSubmission.findMany({
              where: { tournamentId },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            }),
            tx.team.findMany({
              where: { tournamentId },
              select: { teamNumber: true },
            }),
          ]);

          if (!form) {
            reject("FORM_NOT_FOUND", "Configure a registration form first.");
          }
          if (form.status === "LOCKED") {
            reject(
              "FORM_LOCKED",
              "Registrations have already been synced and locked."
            );
          }
          if (rawSubmissions.length === 0) {
            reject("NO_SUBMISSIONS", "There are no registrations to sync.");
          }

          const submissions = rawSubmissions.map(serializeSubmission);
          const plan = planCodeBasedTeamFormation(submissions, {
            minTeamSize: form.minTeamSize,
            maxTeamSize: form.maxTeamSize,
          });

          const badFullTeams = plan.fullTeams.filter(
            (team) => team.status !== "READY"
          );
          if (badFullTeams.length > 0) {
            const summary = badFullTeams
              .map(
                (team) =>
                  `${team.members[0].englishName} (${team.members.length})`
              )
              .join(", ");
            reject(
              "INCOMPLETE_TEAMS",
              `Every Full Team must have ${form.minTeamSize}-${form.maxTeamSize} members before syncing. Full Teams led by: ${summary}.`
            );
          }

          if (plan.unparsedFreeAgents.length > 0) {
            reject(
              "UNPARSED_ENGLISH_LEVELS",
              `${plan.unparsedFreeAgents.length} Free Agent(s) need an English score override before syncing.`
            );
          }

          const badFreeAgentTeams = plan.freeAgentTeams.filter(
            (team) => team.status !== "READY"
          );
          if (badFreeAgentTeams.length > 0) {
            reject(
              "INCOMPLETE_FREE_AGENT_POOL",
              `Free Agent pool has fewer than ${form.minTeamSize} members and cannot form a valid Team yet.`
            );
          }

          const usedTeamNumbers = new Set(
            existingTeams.map((team) => team.teamNumber.trim())
          );
          let nextNumber = startingTeamNumber;
          const allocateTeamNumber = () => {
            while (usedTeamNumbers.has(String(nextNumber))) {
              nextNumber += 1;
            }
            const assigned = String(nextNumber);
            usedTeamNumbers.add(assigned);
            nextNumber += 1;
            return assigned;
          };

          const createdTeams: Array<{
            id: string;
            teamNumber: string;
            memberCount: number;
            source: "FULL_TEAM" | "FREE_AGENT";
          }> = [];
          let syncedMemberCount = 0;

          const now = dependencies.operationNow();
          let grantedCaptainAccessCount = 0;

          // Teams are simply numbered (Team 1, Team 2, ...); no team names.
          const createOfficialTeam = async (
            members: readonly CodeBasedRegistrationRecord[],
            source: "FULL_TEAM" | "FREE_AGENT"
          ) => {
            const teamNumber = allocateTeamNumber();
            const createdTeam = await tx.team.create({
              data: { tournamentId, teamNumber, name: null },
              select: { id: true, teamNumber: true },
            });

            await tx.teamMember.createMany({
              data: members.map((member) => ({
                teamId: createdTeam.id,
                name: `${member.englishName} (${member.chineseName})`,
                preferredRole: member.preferredRole,
                notes: formatTeamMemberNotes(member),
              })),
            });

            await tx.registrationSubmission.updateMany({
              where: { id: { in: members.map((member) => member.id) } },
              data: { assignedTeamId: createdTeam.id },
            });

            // Auto-grant Team Portal access to the Full Team captain (first member).
            if (source === "FULL_TEAM" && members[0]) {
              const captain = members[0];
              try {
                await grantParticipantTeamAccessInTransaction(tx, {
                  tournamentId,
                  teamId: createdTeam.id,
                  email: captain.displayEmail,
                  displayName: `${captain.englishName} (${captain.chineseName})`,
                  now,
                });
                grantedCaptainAccessCount += 1;
              } catch (error) {
                if (
                  !(error instanceof TeamAccessError) ||
                  (error.code !== "ACCOUNT_DISABLED" &&
                    error.code !== "ALREADY_ASSIGNED_OTHER_TEAM")
                ) {
                  throw error;
                }
              }
            }

            createdTeams.push({
              id: createdTeam.id,
              teamNumber: createdTeam.teamNumber,
              memberCount: members.length,
              source,
            });
            syncedMemberCount += members.length;
          };

          for (const team of plan.fullTeams) {
            await createOfficialTeam(team.members, "FULL_TEAM");
          }
          for (const team of plan.freeAgentTeams) {
            await createOfficialTeam(
              team.members.map((member) => member.record),
              "FREE_AGENT"
            );
          }

          await tx.registrationForm.update({
            where: { id: form.id },
            data: { status: "LOCKED" },
          });

          const state = await loadAdminRegistrationsPayload(tx, tournamentId);
          return {
            syncedTeamCount: createdTeams.length,
            syncedMemberCount,
            grantedCaptainAccessCount,
            createdTeams,
            state,
          };
        }
      );

      return privateJson(result, 200);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
