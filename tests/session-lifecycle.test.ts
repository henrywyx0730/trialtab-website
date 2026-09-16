import assert from "node:assert/strict";
import test from "node:test";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../app/generated/prisma/client";
import type { Prisma } from "../app/generated/prisma/client";
import { createSessionInTransaction, createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { SESSION_ABSOLUTE_LIFETIME_MS, SESSION_IDLE_LIFETIME_MS, SESSION_REFRESH_INTERVAL_MS, generateSessionToken } from "../lib/identity/session";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

const now = new Date("2030-01-01T00:00:00Z");
async function fixture(run: (database: PrismaClient, service: ReturnType<typeof createSessionLifecycleService>) => Promise<void>) {
  const temporary = createDisposableTestDatabase("numt-session-service-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });
  try {
    await database.user.createMany({ data: [{ id: "a" }, { id: "b" }, { id: "disabled", status: "DISABLED", disabledAt: now }] });
    await run(database, createSessionLifecycleService({ database }));
  } finally { await database.$disconnect(); temporary.cleanup(); }
}

test("session creation uses fresh tokens, no plaintext persistence, and multiple devices", async () => fixture(async (db, service) => {
  const first = await service.createForUser({ userId: "a", now });
  const second = await service.createForUser({ userId: "a", now });
  assert.notEqual(first.token, second.token);
  assert.equal(first.session.lastSeenAt.getTime(), now.getTime());
  assert.equal(first.session.idleExpiresAt.getTime(), now.getTime() + SESSION_IDLE_LIFETIME_MS);
  assert.equal(first.session.absoluteExpiresAt.getTime(), now.getTime() + SESSION_ABSOLUTE_LIFETIME_MS);
  assert.ok(!("tokenVerifier" in first.session));
  const stored = await db.session.findMany();
  assert.equal(stored.length, 2);
  assert.ok(!JSON.stringify(stored).includes(first.token));
  await assert.rejects(service.createForUser({ userId: "disabled", now }), { code: "ACCOUNT_DISABLED" });
  await assert.rejects(service.createForUser({ userId: "unknown", now }), { code: "INVALID_SESSION" });
}));

test("session lookup fails closed at exact expiry and for revoked or disabled users", async () => fixture(async (db, service) => {
  const issued = await service.createForUser({ userId: "a", now });
  assert.equal((await service.resolveToken({ token: issued.token, now })).kind, "VALID");
  for (const token of [null, "malformed", generateSessionToken()]) assert.equal((await service.resolveToken({ token, now })).kind, "UNAUTHENTICATED");
  assert.equal((await service.resolveToken({ token: issued.token, now: issued.session.idleExpiresAt })).kind, "UNAUTHENTICATED");
  await db.session.update({ where: { id: issued.session.id }, data: { idleExpiresAt: issued.session.absoluteExpiresAt } });
  assert.equal((await service.resolveToken({ token: issued.token, now: issued.session.absoluteExpiresAt })).kind, "UNAUTHENTICATED");
  await db.user.update({ where: { id: "a" }, data: { status: "DISABLED", disabledAt: now } });
  const disabled = await service.resolveToken({ token: issued.token, now });
  assert.equal(disabled.kind, "UNAUTHENTICATED");
  if (disabled.kind === "UNAUTHENTICATED") assert.equal(disabled.reason, "ACCOUNT_DISABLED");
}));

test("idle refresh is throttled, bounded, and never revives expired sessions", async () => fixture(async (db, service) => {
  const issued = await service.createForUser({ userId: "a", now });
  const before = await db.session.findUniqueOrThrow({ where: { id: issued.session.id } });
  await service.resolveToken({ token: issued.token, now: new Date(now.getTime() + SESSION_REFRESH_INTERVAL_MS - 1) });
  assert.deepEqual(await db.session.findUniqueOrThrow({ where: { id: before.id } }), before);
  const at = new Date(now.getTime() + SESSION_REFRESH_INTERVAL_MS);
  const refreshed = await service.resolveToken({ token: issued.token, now: at });
  assert.equal(refreshed.kind, "VALID");
  if (refreshed.kind === "VALID") { assert.equal(refreshed.refreshed, true); assert.equal(refreshed.session.lastSeenAt.getTime(), at.getTime()); }
  await db.session.update({ where: { id: before.id }, data: { lastSeenAt: new Date(before.absoluteExpiresAt.getTime() - 60 * 60 * 1000), idleExpiresAt: before.absoluteExpiresAt } });
  const nearEnd = new Date(before.absoluteExpiresAt.getTime() - 30 * 60 * 1000);
  const capped = await service.resolveToken({ token: issued.token, now: nearEnd });
  assert.equal(capped.kind, "VALID");
  if (capped.kind === "VALID") assert.equal(capped.session.idleExpiresAt.getTime(), before.absoluteExpiresAt.getTime());
  const end = await db.session.findUniqueOrThrow({ where: { id: before.id } });
  await service.resolveToken({ token: issued.token, now: before.absoluteExpiresAt });
  assert.deepEqual(await db.session.findUniqueOrThrow({ where: { id: before.id } }), end);
}));

test("revocation is idempotent, terminal, and logout-all is user-scoped", async () => fixture(async (db, service) => {
  const a1 = await service.createForUser({ userId: "a", now });
  const a2 = await service.createForUser({ userId: "a", now });
  const b = await service.createForUser({ userId: "b", now });
  const first = await service.revoke({ sessionId: a1.session.id, reason: "LOGOUT", now });
  const again = await service.revoke({ sessionId: a1.session.id, reason: "SECURITY_ROTATION", now: new Date(now.getTime() + 1) });
  assert.equal(first.kind, "REVOKED");
  assert.equal(again.kind, "ALREADY_REVOKED");
  assert.equal((await db.session.findUniqueOrThrow({ where: { id: a1.session.id } })).revokeReason, "LOGOUT");
  assert.equal((await service.resolveToken({ token: a1.token, now })).kind, "UNAUTHENTICATED");
  await service.revokeAllForUser({ userId: "a", reason: "LOGOUT_ALL", now });
  assert.equal((await service.resolveToken({ token: a2.token, now })).kind, "UNAUTHENTICATED");
  assert.equal((await service.resolveToken({ token: b.token, now })).kind, "VALID");
}));

test("concurrent refresh and revocation cannot regress or revive a session", async () => fixture(async (db, service) => {
  const issued = await service.createForUser({ userId: "a", now });
  const earlier = new Date(now.getTime() + 30 * 60 * 1000);
  const later = new Date(now.getTime() + 45 * 60 * 1000);
  await Promise.all([service.resolveToken({ token: issued.token, now: earlier }), service.resolveToken({ token: issued.token, now: later })]);
  const after = await db.session.findUniqueOrThrow({ where: { id: issued.session.id } });
  assert.equal(after.lastSeenAt.getTime(), later.getTime());
  await service.resolveToken({ token: issued.token, now: earlier });
  assert.deepEqual(await db.session.findUniqueOrThrow({ where: { id: after.id } }), after);
  await Promise.all([service.revoke({ sessionId: after.id, reason: "LOGOUT", now: later }), service.resolveToken({ token: issued.token, now: new Date(later.getTime() + 30 * 60 * 1000) })]);
  assert.equal((await service.resolveToken({ token: issued.token, now: later })).kind, "UNAUTHENTICATED");
}));

test("trusted session insertion composes atomically and rolls back with its caller", async () => fixture(async (db) => {
  await assert.rejects(db.$transaction(async tx => {
    await createSessionInTransaction(tx, {userId: "a", now});
    throw new Error("Controlled rollback");
  }), /Controlled rollback/);
  assert.equal(await db.session.count(), 0);
  const issued = await db.$transaction(tx => createSessionInTransaction(tx, {userId: "a", now}));
  assert.equal(await db.session.count(), 1);
  assert.ok(issued.token);
}));

test("disabled/revoked reads never refresh and failures expose no database causes", async () => fixture(async (db, service) => {
  const issued = await service.createForUser({userId: "a", now});
  await db.user.update({where: {id: "a"}, data: {status: "DISABLED", disabledAt: now}});
  const before = await db.session.findUniqueOrThrow({where: {id: issued.session.id}});
  await service.resolveToken({token: issued.token, now: new Date(now.getTime() + SESSION_REFRESH_INTERVAL_MS)});
  assert.deepEqual(await db.session.findUniqueOrThrow({where: {id: before.id}}), before);
  await assert.rejects(service.createForUser({userId: "a", now: new Date(NaN)}), error => {
    assert.ok(error instanceof Error);
    assert.ok(!("cause" in error));
    assert.ok(!JSON.stringify(error).includes(issued.token));
    return true;
  });
}));

test("logout-all racing with resolution leaves every existing device revoked", async () => fixture(async (db, service) => {
  const first = await service.createForUser({userId: "a", now});
  const second = await service.createForUser({userId: "a", now});
  const later = new Date(now.getTime() + SESSION_REFRESH_INTERVAL_MS);
  await Promise.all([
    service.resolveToken({token: first.token, now: later}),
    service.revokeAllForUser({userId: "a", now: later, reason: "LOGOUT_ALL"}),
    service.resolveToken({token: second.token, now: later}),
  ]);
  assert.equal(await db.session.count({where: {userId: "a", revokedAt: null}}),0);
  assert.equal((await service.resolveToken({token: first.token, now: later})).kind,"UNAUTHENTICATED");
  assert.equal((await service.resolveToken({token: second.token, now: later})).kind,"UNAUTHENTICATED");
}));

test("verifier-collision/store errors fail closed without leaking query diagnostics", async () => {
  const transaction = {
    user: {findUnique: async () => ({id: "a", status: "ACTIVE"})},
    session: {create: async () => { throw new Error("Controlled sensitive database diagnostic"); }},
  } as unknown as Prisma.TransactionClient;
  await assert.rejects(createSessionInTransaction(transaction,{userId: "a",now}), error => {
    assert.ok(error instanceof Error);
    assert.equal((error as {code?: string}).code,"SESSION_STORE_FAILED");
    assert.ok(!("cause" in error));
    assert.doesNotMatch(error.message,/Controlled|sensitive|diagnostic/);
    return true;
  });
});

test("revocation includes committed sessions newer than the caller clock", async () => fixture(async (db, service) => {
  const newer = new Date(now.getTime() + 60_000);
  const current = await service.createForUser({userId:"a",now:newer});
  const device = await service.createForUser({userId:"a",now:newer});
  const one = await service.revoke({sessionId:current.session.id,reason:"LOGOUT",now});
  assert.equal(one.kind,"REVOKED");
  await service.revokeAllForUser({userId:"a",reason:"LOGOUT_ALL",now});
  assert.equal(await db.session.count({where:{userId:"a",revokedAt:null}}),0);
  assert.equal((await service.resolveToken({token:device.token,now:newer})).kind,"UNAUTHENTICATED");
  const revoked = await db.session.findUniqueOrThrow({where:{id:device.session.id}});
  assert.ok(revoked.revokedAt && revoked.revokedAt.getTime() >= revoked.createdAt.getTime());
}));
