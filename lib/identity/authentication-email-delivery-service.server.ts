import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticationChallengeLifecycleService } from "./authentication-challenge-service.server";
import { createAuthenticationEmailDeliveryService } from "./authentication-email-delivery";
import { createE2eAuthenticationEmailSender } from "./e2e-email-sink.server";
import { createConfiguredResendAuthenticationEmailSender } from "./resend-authentication-email-sender.server";

export function createConfiguredAuthenticationEmailDeliveryService(
  environment: NodeJS.ProcessEnv = process.env
) {
  return createAuthenticationEmailDeliveryService({
    database: prisma,
    challenges: authenticationChallengeLifecycleService,
    getSender: () =>
      createE2eAuthenticationEmailSender(environment) ??
      createConfiguredResendAuthenticationEmailSender(environment),
  });
}
