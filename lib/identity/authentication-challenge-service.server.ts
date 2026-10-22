import "server-only";

import { prisma } from "@/lib/prisma.server";

import { createAuthenticationChallengeLifecycleService } from "./authentication-challenge-lifecycle";
import { loadAuthenticationOtpKeyring } from "./authentication-otp-keyring.server";

export const authenticationChallengeLifecycleService =
  createAuthenticationChallengeLifecycleService({
    database: prisma,
    getKeyring: loadAuthenticationOtpKeyring,
  });
