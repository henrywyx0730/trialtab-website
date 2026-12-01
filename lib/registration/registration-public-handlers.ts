import type { PrismaClient } from "@/app/generated/prisma/client";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import { readBoundedJsonObject } from "@/lib/identity/authentication-http-security";

import {
  ABSOLUTE_MAX_MEMBERS,
  SLUG_PATTERN,
  errorResponse,
  generateGroupKey,
  parseMember,
  privateJson,
  reject,
  type RegistrationRateLimiter,
} from "./registration-validation";

export function createPublicRegistrationHandlers(dependencies: {
  database: PrismaClient;
  operationNow: () => Date;
  rateLimit: RegistrationRateLimiter;
}) {
  async function readPublicForm(_request: Request, slugParam: string) {
    try {
      const slug = slugParam.trim().toLowerCase();
      if (!SLUG_PATTERN.test(slug)) {
        reject("FORM_NOT_FOUND");
      }
      const form = await dependencies.database.registrationForm.findUnique({
        where: { slug },
        select: {
          slug: true,
          status: true,
          minTeamSize: true,
          maxTeamSize: true,
          tournament: {
            select: { name: true, format: true, rounds: true },
          },
        },
      });
      if (!form) {
        reject("FORM_NOT_FOUND");
      }
      return privateJson(
        {
          tournament: form.tournament,
          form: {
            slug: form.slug,
            status: form.status,
            minTeamSize: form.minTeamSize,
            maxTeamSize: form.maxTeamSize,
          },
        },
        200
      );
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function submitPublicRegistration(request: Request, slugParam: string) {
    try {
      const slug = slugParam.trim().toLowerCase();
      if (!SLUG_PATTERN.test(slug)) {
        reject("FORM_NOT_FOUND");
      }

      const now = dependencies.operationNow();
      const limitCheck = await dependencies.rateLimit(request, slug, now);
      if (!limitCheck.allowed) {
        reject(
          "RATE_LIMITED",
          "Too many submissions from this network. Please wait a few minutes and try again."
        );
      }

      const input = await readBoundedJsonObject(request, 64 * 1024);

      const registrationType = input.registrationType;
      if (registrationType !== "FULL_TEAM" && registrationType !== "FREE_AGENT") {
        reject("INVALID_REQUEST", "Please choose Full Team or Free Agent.");
      }

      if (
        !Array.isArray(input.members) ||
        input.members.length === 0 ||
        input.members.length > ABSOLUTE_MAX_MEMBERS
      ) {
        reject("INVALID_REQUEST", "Please enter participant information.");
      }
      if (registrationType === "FREE_AGENT" && input.members.length !== 1) {
        reject(
          "INVALID_REQUEST",
          "A Free Agent registration has exactly one participant."
        );
      }

      const members = input.members.map((raw, index) => parseMember(raw, index));
      const seenEmails = new Set<string>();
      for (const member of members) {
        if (seenEmails.has(member.normalizedEmail)) {
          reject(
            "INVALID_REQUEST",
            `The email ${member.displayEmail} is used more than once. Each member needs their own email.`
          );
        }
        seenEmails.add(member.normalizedEmail);
      }

      const result = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          const form = await tx.registrationForm.findUnique({
            where: { slug },
            select: {
              id: true,
              tournamentId: true,
              status: true,
              minTeamSize: true,
              maxTeamSize: true,
            },
          });
          if (!form) {
            reject("FORM_NOT_FOUND");
          }
          if (form.status !== "OPEN") {
            reject(
              "REGISTRATION_CLOSED",
              "Registration is currently closed for this tournament."
            );
          }

          if (
            registrationType === "FULL_TEAM" &&
            (members.length < form.minTeamSize || members.length > form.maxTeamSize)
          ) {
            reject(
              "INVALID_REQUEST",
              `A Full Team must have ${form.minTeamSize}-${form.maxTeamSize} members.`
            );
          }

          const duplicates = await tx.registrationSubmission.findMany({
            where: {
              tournamentId: form.tournamentId,
              normalizedEmail: { in: members.map((m) => m.normalizedEmail) },
            },
            select: { displayEmail: true },
          });
          if (duplicates.length > 0) {
            reject(
              "ALREADY_REGISTERED",
              `Already registered for this tournament: ${duplicates
                .map((d) => d.displayEmail)
                .join(", ")}. Contact the tournament organizer if you need to make changes.`
            );
          }

          let groupKey: string | null = null;
          if (registrationType === "FULL_TEAM") {
            for (let attempt = 0; attempt < 10; attempt += 1) {
              const candidate = generateGroupKey();
              const collision = await tx.registrationSubmission.findFirst({
                where: { tournamentId: form.tournamentId, teamJoinCode: candidate },
                select: { id: true },
              });
              if (!collision) {
                groupKey = candidate;
                break;
              }
            }
            if (!groupKey) {
              throw new Error("Could not allocate an internal team key.");
            }
          }

          // Members keep the order the captain entered them in.
          const baseTime = now.getTime();
          for (const [index, member] of members.entries()) {
            await tx.registrationSubmission.create({
              data: {
                registrationFormId: form.id,
                tournamentId: form.tournamentId,
                displayEmail: member.displayEmail,
                normalizedEmail: member.normalizedEmail,
                chineseName: member.chineseName,
                englishName: member.englishName,
                certificateName: member.certificateName,
                gender: member.gender,
                graduationYear: member.graduationYear,
                phone: member.phone,
                parentPhone: member.parentPhone,
                counselorSupport: member.counselorSupport,
                mockTrialExperience: member.mockTrialExperience,
                preferredRole: member.preferredRole,
                school: member.school,
                wechatId: member.wechatId,
                registrationType,
                teamJoinCode: groupKey,
                teamName: null,
                englishScoreType: member.englishScoreType,
                englishScoreRaw: member.englishScoreRaw,
                englishScoreNormalized: member.englishScoreNormalized,
                createdAt: new Date(baseTime + index),
              },
            });
          }

          return {
            registrationType,
            memberCount: members.length,
            members: members.map((m) => ({
              chineseName: m.chineseName,
              englishName: m.englishName,
              displayEmail: m.displayEmail,
            })),
            minTeamSize: form.minTeamSize,
            maxTeamSize: form.maxTeamSize,
          };
        }
      );

      return privateJson(result, 201);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    readPublicForm,
    submitPublicRegistration,
  };
}
