import "server-only";

import { prisma } from "@/lib/prisma";

import { loadActivationEncryptionKeyring } from "./activation-keyring.server";
import { createActivationCredentialLifecycleService } from "./activation-credential-lifecycle";

export const activationCredentialLifecycleService =
  createActivationCredentialLifecycleService({
    database: prisma,
    getKeyring: loadActivationEncryptionKeyring,
  });
