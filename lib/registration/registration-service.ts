import type { PrismaClient } from "@/app/generated/prisma/client";
import { createAuthorizationPolicyService } from "@/lib/authorization/authorization-policy";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import { readBoundedJsonObject } from "@/lib/identity/authentication-http-security";

import { createPublicRegistrationHandlers } from "./registration-public-handlers";
import { createRegistrationSyncHandler } from "./registration-sync-handler";
import {
  ABSOLUTE_MAX_MEMBERS,
  createInMemoryRateLimiter,
  errorResponse,
  loadAdminRegistrationsPayload,
  normalizeSlug,
  privateJson,
  reject,
  requiredId,
  serializeSubmission,
  type RegistrationRateLimiter,
} from "./registration-validation";
import {
  DEFAULT_MAX_TEAM_SIZE,
  DEFAULT_MIN_TEAM_SIZE,
  formatFreeAgentGroupOverride,
  parseFreeAgentGroupOverride,
  planCodeBasedTeamFormation,
} from "./team-formation";

export type { RegistrationRateLimiter };

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

export type RegistrationHandlerDependencies = {
  database: PrismaClient;
  authenticateRead: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  authenticateMutation: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  now?: () => Date;
  rateLimit?: RegistrationRateLimiter;
};

export function createRegistrationHandlers(
  dependencies: RegistrationHandlerDependencies
) {
  const operationNow = () => dependencies.now?.() ?? new Date();
  const rateLimit = dependencies.rateLimit ?? createInMemoryRateLimiter();

  const { readPublicForm, submitPublicRegistration } =
    createPublicRegistrationHandlers({
      database: dependencies.database,
      operationNow,
      rateLimit,
    });

  const syncAdminRegistrationsToTeams = createRegistrationSyncHandler({
    database: dependencies.database,
    authenticateMutation: dependencies.authenticateMutation,
    operationNow,
  });

  async function readAdminRegistrations(request: Request) {
    try {
      const actor = await dependencies.authenticateRead(
        request,
        operationNow()
      );
      const tournamentId = requiredId(
        new URL(request.url).searchParams.get("tournamentId")
      );
      const payload = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        return loadAdminRegistrationsPayload(tx, tournamentId);
      });
      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function configureAdminRegistrationForm(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      const slug = normalizeSlug(input.slug);
      const status = input.status;
      if (status !== "OPEN" && status !== "CLOSED") {
        reject("INVALID_REQUEST", "Status must be OPEN or CLOSED.");
      }

      const minTeamSize =
        input.minTeamSize === undefined
          ? DEFAULT_MIN_TEAM_SIZE
          : Number(input.minTeamSize);
      const maxTeamSize =
        input.maxTeamSize === undefined
          ? DEFAULT_MAX_TEAM_SIZE
          : Number(input.maxTeamSize);

      if (
        !Number.isSafeInteger(minTeamSize) ||
        !Number.isSafeInteger(maxTeamSize) ||
        minTeamSize < 1 ||
        maxTeamSize < minTeamSize ||
        maxTeamSize > ABSOLUTE_MAX_MEMBERS
      ) {
        reject(
          "INVALID_REQUEST",
          "Team size bounds must be integers between 1 and 20 with min <= max."
        );
      }

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({
            userId: actor.userId,
            tournamentId,
          });

          const existing = await tx.registrationForm.findUnique({
            where: { tournamentId },
            select: { id: true, status: true },
          });
          if (existing?.status === "LOCKED") {
            reject(
              "FORM_LOCKED",
              "This registration form has been synced to Official Teams and locked."
            );
          }

          const slugConflict = await tx.registrationForm.findUnique({
            where: { slug },
            select: { tournamentId: true },
          });
          if (slugConflict && slugConflict.tournamentId !== tournamentId) {
            reject(
              "SLUG_IN_USE",
              "That registration URL slug is already used by another tournament."
            );
          }

          if (existing) {
            await tx.registrationForm.update({
              where: { id: existing.id },
              data: { slug, status, minTeamSize, maxTeamSize },
            });
          } else {
            await tx.registrationForm.create({
              data: { tournamentId, slug, status, minTeamSize, maxTeamSize },
            });
          }

          return loadAdminRegistrationsPayload(tx, tournamentId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function mutateAdminSubmission(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      const action = input.action;
      if (
        action !== "UPDATE_SUBMISSION" &&
        action !== "DELETE_SUBMISSION" &&
        action !== "MOVE_FREE_AGENT" &&
        action !== "RESET_FREE_AGENT_GROUPS"
      ) {
        reject("INVALID_REQUEST", "Unsupported action.");
      }

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({
            userId: actor.userId,
            tournamentId,
          });

          const form = await tx.registrationForm.findUnique({
            where: { tournamentId },
            select: {
              id: true,
              status: true,
              minTeamSize: true,
              maxTeamSize: true,
            },
          });

          if (form?.status === "LOCKED") {
            reject(
              "FORM_LOCKED",
              "Cannot edit submissions after syncing to Official Teams."
            );
          }

          if (action === "RESET_FREE_AGENT_GROUPS") {
            await tx.registrationSubmission.updateMany({
              where: {
                tournamentId,
                registrationType: "FREE_AGENT",
                assignedTeamId: null,
              },
              data: { teamName: null },
            });
            return loadAdminRegistrationsPayload(tx, tournamentId);
          }

          const submissionId = requiredId(input.submissionId, "submissionId");
          const submission = await tx.registrationSubmission.findUnique({
            where: { id: submissionId },
          });

          if (!submission || submission.tournamentId !== tournamentId) {
            reject("SUBMISSION_NOT_FOUND");
          }
          if (submission.assignedTeamId) {
            reject(
              "FORM_LOCKED",
              "This submission has already been synced to an official Team."
            );
          }

          if (action === "MOVE_FREE_AGENT") {
            if (submission.registrationType !== "FREE_AGENT") {
              reject(
                "INVALID_REQUEST",
                "Only Free Agent submissions can be moved between Free-Agent teams."
              );
            }
            const targetGroupNumber = Number(input.targetGroupNumber);
            if (
              !Number.isSafeInteger(targetGroupNumber) ||
              targetGroupNumber < 1 ||
              targetGroupNumber > 200
            ) {
              reject(
                "INVALID_REQUEST",
                "Target group number must be an integer between 1 and 200."
              );
            }

            // Snapshot current auto-grouped Free Agents before applying the first
            // manual move so moving one player never reshuffles other teams.
            const freeAgents = await tx.registrationSubmission.findMany({
              where: {
                tournamentId,
                registrationType: "FREE_AGENT",
                assignedTeamId: null,
              },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            });
            const hasManual = freeAgents.some(
              (row) => parseFreeAgentGroupOverride(row.teamName) !== null
            );
            if (!hasManual) {
              const plan = planCodeBasedTeamFormation(
                freeAgents.map(serializeSubmission),
                {
                  minTeamSize: form?.minTeamSize ?? DEFAULT_MIN_TEAM_SIZE,
                  maxTeamSize: form?.maxTeamSize ?? DEFAULT_MAX_TEAM_SIZE,
                }
              );
              for (const team of plan.freeAgentTeams) {
                const tag = formatFreeAgentGroupOverride(team.groupNumber);
                await tx.registrationSubmission.updateMany({
                  where: {
                    id: { in: team.members.map((m) => m.record.id) },
                  },
                  data: { teamName: tag },
                });
              }
            }

            await tx.registrationSubmission.update({
              where: { id: submission.id },
              data: {
                teamName: formatFreeAgentGroupOverride(targetGroupNumber),
              },
            });
            return loadAdminRegistrationsPayload(tx, tournamentId);
          }

          if (action === "DELETE_SUBMISSION") {
            await tx.registrationSubmission.delete({
              where: { id: submission.id },
            });
            return loadAdminRegistrationsPayload(tx, tournamentId);
          }

          let nextOverride = submission.englishScoreOverride;
          if ("englishScoreOverride" in input) {
            if (
              input.englishScoreOverride === null ||
              input.englishScoreOverride === ""
            ) {
              nextOverride = null;
            } else {
              const parsed = Number(input.englishScoreOverride);
              if (
                !Number.isSafeInteger(parsed) ||
                parsed < 0 ||
                parsed > 100
              ) {
                reject(
                  "INVALID_REQUEST",
                  "English score override must be an integer between 0 and 100."
                );
              }
              nextOverride = parsed;
            }
          }

          await tx.registrationSubmission.update({
            where: { id: submission.id },
            data: { englishScoreOverride: nextOverride },
          });

          return loadAdminRegistrationsPayload(tx, tournamentId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    readPublicForm,
    submitPublicRegistration,
    readAdminRegistrations,
    configureAdminRegistrationForm,
    mutateAdminSubmission,
    syncAdminRegistrationsToTeams,
  };
}
