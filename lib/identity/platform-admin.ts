import type { PrismaClient } from "@/app/generated/prisma/client";

import {
  InvalidAuthenticationEmailError,
  normalizeAuthenticationEmail,
} from "./user-email";

export const PLATFORM_ADMIN_EMAILS_ENV_VAR = "TRIALTAB_PLATFORM_ADMIN_EMAILS";

// Parses a comma-, semicolon-, or newline-separated allowlist of platform owner
// emails from the environment. Fails closed (empty set) when unset or blank.
export function parsePlatformAdminEmails(
  raw: string | undefined
): ReadonlySet<string> {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return new Set();
  }
  const allowed = new Set<string>();
  for (const part of raw.split(/[,;\n\r]+/u)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const { normalizedEmail } = normalizeAuthenticationEmail(trimmed);
      allowed.add(normalizedEmail);
    } catch (error) {
      if (error instanceof InvalidAuthenticationEmailError) continue;
      throw error;
    }
  }
  return allowed;
}

export async function isPlatformAdminUser(
  database: Pick<PrismaClient, "userEmail">,
  userId: string,
  environment: Readonly<Record<string, string | undefined>> = process.env
): Promise<boolean> {
  const allowlist = parsePlatformAdminEmails(
    environment[PLATFORM_ADMIN_EMAILS_ENV_VAR]
  );
  if (allowlist.size === 0) return false;

  const emails = await database.userEmail.findMany({
    where: {
      userId,
      user: { status: "ACTIVE" },
    },
    select: {
      normalizedEmail: true,
      verifiedAt: true,
    },
  });

  return emails.some(
    (item) => item.verifiedAt !== null && allowlist.has(item.normalizedEmail)
  );
}
