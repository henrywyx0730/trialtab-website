import "server-only";

import { resolveAuthenticatedRequest } from "./csrf-service.server";

export async function getSessionUser(request: Request, now = new Date()) {
  try {
    const context = await resolveAuthenticatedRequest(request, now);
    return context.user;
  } catch {
    return null;
  }
}

export async function requireAuthenticatedUser(
  request: Request,
  now = new Date()
) {
  const context = await resolveAuthenticatedRequest(request, now);
  return context.user;
}
