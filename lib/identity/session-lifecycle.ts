import type { Prisma, PrismaClient, Session, SessionRevokeReason } from "../../app/generated/prisma/client";
import { computeSessionTokenVerifier, generateSessionToken, SESSION_ABSOLUTE_LIFETIME_MS, SESSION_IDLE_LIFETIME_MS, SESSION_REFRESH_INTERVAL_MS, SessionSecurityError, sessionInvalidReason, sessionTime, type SessionErrorCode } from "./session";

export type SessionMetadata = Omit<Session, "tokenVerifier">;
function metadata(row: Session): SessionMetadata {
  return { id: row.id, userId: row.userId, createdAt: row.createdAt, lastSeenAt: row.lastSeenAt, idleExpiresAt: row.idleExpiresAt, absoluteExpiresAt: row.absoluteExpiresAt, revokedAt: row.revokedAt, revokeReason: row.revokeReason };
}

async function storeOperation<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof SessionSecurityError) throw error;
    // Do not retain Prisma causes: query diagnostics may contain secret verifiers.
    throw new SessionSecurityError("SESSION_STORE_FAILED");
  }
}

function reasonIsValid(reason: SessionRevokeReason) {
  if (!["LOGOUT", "LOGOUT_ALL", "ACCOUNT_DISABLED", "SECURITY_ROTATION"].includes(reason)) throw new SessionSecurityError("INVALID_SESSION");
}

export async function revokeSessionInTransaction(
  database: Prisma.TransactionClient,
  input: { sessionId: string; reason: SessionRevokeReason; now: Date }
) {
  const time = sessionTime(input.now);
  reasonIsValid(input.reason);
  const existing = await database.session.findUnique({
    where: { id: input.sessionId },
  });
  if (!existing) throw new SessionSecurityError("INVALID_SESSION");
  const revokedAt = new Date(Math.max(time, existing.createdAt.getTime()));
  const result = await database.session.updateMany({
    where: { id: existing.id, revokedAt: null },
    data: { revokedAt, revokeReason: input.reason },
  });
  const row = await database.session.findUniqueOrThrow({
    where: { id: existing.id },
  });
  return {
    kind: result.count === 1 ? ("REVOKED" as const) : ("ALREADY_REVOKED" as const),
    session: metadata(row),
  };
}

// Future challenge consumption can compose session insertion in its own transaction.
// This trusted primitive must never receive proof directly from an HTTP caller.
export async function createSessionInTransaction(database: Prisma.TransactionClient, input: {userId: string; now: Date}) {
  return storeOperation(async () => {
    const time = sessionTime(input.now);
    const user = await database.user.findUnique({ where: {id: input.userId}, select: {id: true, status: true} });
    if (!user) throw new SessionSecurityError("INVALID_SESSION");
    if (user.status !== "ACTIVE") throw new SessionSecurityError("ACCOUNT_DISABLED");
    const token = generateSessionToken();
    const idleExpiresAt = new Date(time + SESSION_IDLE_LIFETIME_MS);
    const absoluteExpiresAt = new Date(time + SESSION_ABSOLUTE_LIFETIME_MS);
    sessionTime(absoluteExpiresAt);
    const row = await database.session.create({data: { userId: user.id, tokenVerifier: new Uint8Array(computeSessionTokenVerifier(token)), createdAt: input.now, lastSeenAt: input.now, idleExpiresAt, absoluteExpiresAt }});
    return { token, session: metadata(row) };
  });
}

export type SessionResolution = {kind: "VALID"; session: SessionMetadata; user: {id: string; status: "ACTIVE"}; refreshed: boolean} | {kind: "UNAUTHENTICATED"; reason: SessionErrorCode};

export function createSessionLifecycleService({database}: {database: PrismaClient}) {
  return {
    createForUser(input: {userId: string; now: Date}) {
      return storeOperation(() => database.$transaction(tx => createSessionInTransaction(tx, input)));
    },
    resolveToken(input: {token?: string | null; now: Date; refresh?: boolean}): Promise<SessionResolution> {
      return storeOperation(async () => {
        const time = sessionTime(input.now);
        let verifier: Uint8Array<ArrayBuffer>;
        try { verifier = new Uint8Array(computeSessionTokenVerifier(input.token ?? "")); }
        catch { return {kind: "UNAUTHENTICATED", reason: "INVALID_SESSION"}; }
        let row = await database.session.findUnique({where: {tokenVerifier: verifier}, include: {user: {select: {id: true, status: true}}}});
        if (!row) return {kind: "UNAUTHENTICATED", reason: "INVALID_SESSION"};
        let invalid = sessionInvalidReason(row, row.user, input.now);
        if (invalid) return {kind: "UNAUTHENTICATED", reason: invalid};
        let refreshed = false;
        if (input.refresh !== false && time - row.lastSeenAt.getTime() >= SESSION_REFRESH_INTERVAL_MS) {
          const expiry = new Date(Math.min(time + SESSION_IDLE_LIFETIME_MS, row.absoluteExpiresAt.getTime()));
          const updated = await database.session.updateMany({
            where: {id: row.id, revokedAt: null, lastSeenAt: {lte: new Date(time - SESSION_REFRESH_INTERVAL_MS)}, idleExpiresAt: {gt: input.now, lte: expiry}, absoluteExpiresAt: {gt: input.now}, user: {status: "ACTIVE"}},
            data: {lastSeenAt: input.now, idleExpiresAt: expiry},
          });
          refreshed = updated.count === 1;
          row = await database.session.findUnique({where: {id: row.id}, include: {user: {select: {id: true, status: true}}}});
          if (!row) return {kind: "UNAUTHENTICATED", reason: "INVALID_SESSION"};
          invalid = sessionInvalidReason(row, row.user, input.now);
          if (invalid) return {kind: "UNAUTHENTICATED", reason: invalid};
        }
        return {kind: "VALID", session: metadata(row), user: {id: row.user.id, status: "ACTIVE"}, refreshed};
      });
    },
    revoke(input: {sessionId: string; reason: SessionRevokeReason; now: Date}) {
      return storeOperation(() =>
        database.$transaction((transaction) =>
          revokeSessionInTransaction(transaction, input)
        )
      );
    },
    revokeAllForUser(input: {userId: string; reason: SessionRevokeReason; now: Date}) {
      return storeOperation(() => database.$transaction(async tx => {
        const time = sessionTime(input.now); reasonIsValid(input.reason);
        // Revoke every unrevoked device visible in this transaction's snapshot.
        // A session established after that boundary is a separate authentication.
        const rows = await tx.session.findMany({where: {userId: input.userId, revokedAt: null}, select: {id: true, createdAt: true}});
        let revokedCount = 0;
        for (const row of rows) {
          const result = await tx.session.updateMany({where: {id: row.id, userId: input.userId, revokedAt: null}, data: {revokedAt: new Date(Math.max(time, row.createdAt.getTime())), revokeReason: input.reason}});
          revokedCount += result.count;
        }
        return {revokedCount};
      }));
    },
  };
}
