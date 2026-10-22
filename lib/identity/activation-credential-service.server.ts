import "server-only";

import { prisma } from "@/lib/prisma.server";

import { loadActivationEncryptionKeyring } from "./activation-keyring.server";
import { createActivationCredentialLifecycleService } from "./activation-credential-lifecycle";

export const activationCredentialLifecycleService =
  createActivationCredentialLifecycleService({
    database: prisma,
    getKeyring: loadActivationEncryptionKeyring,
  });
