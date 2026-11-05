import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { AuthorizationError } from "../lib/authorization/authorization";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

async function withDatabase(run: (database: PrismaClient) => Promise<void>) {
  const temporary = createDisposableTestDatabase("trialtab-role-grants-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  try {
    await database.tournament.create({
      data: {
        id: "tournament-a",
        name: "Tournament A",
        rounds: 4,
        format: "4v4",
      },
    });
    await database.user.create({ data: { id: "user-a" } });
    await run(database);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
}

async function rejectsForbidden(operation: Promise<unknown>) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof AuthorizationError);
    assert.equal(error.code, "FORBIDDEN");
    return true;
  });
}

test("role grants are independent, tournament-scoped authority", async () => {
  await withDatabase(async (database) => {
    const membership = await database.tournamentMembership.create({
      data: {
        id: "membership-a",
        userId: "user-a",
        tournamentId: "tournament-a",
        role: "ADMIN",
      },
    });
    const policy = createAuthorizationPolicyService({ database });

    await rejectsForbidden(
      policy.requireTournamentAdmin({
        userId: "user-a",
        tournamentId: "tournament-a",
      })
    );

    await database.tournamentRoleGrant.createMany({
      data: [
        { id: "grant-admin", membershipId: membership.id, role: "ADMIN" },
        { id: "grant-judge", membershipId: membership.id, role: "JUDGE" },
      ],
    });

    assert.equal(
      (
        await policy.requireTournamentAdmin({
          userId: "user-a",
          tournamentId: "tournament-a",
        })
      ).membershipId,
      membership.id
    );

    await database.tournamentRoleGrant.delete({
      where: {
        membershipId_role: { membershipId: membership.id, role: "ADMIN" },
      },
    });

    await rejectsForbidden(
      policy.requireTournamentAdmin({
        userId: "user-a",
        tournamentId: "tournament-a",
      })
    );
    assert.equal(
      (
        await policy.requireTournamentRole({
          userId: "user-a",
          tournamentId: "tournament-a",
          allowedRoles: ["JUDGE"],
        })
      ).membershipId,
      membership.id
    );

    await database.tournamentMembership.delete({ where: { id: membership.id } });
    assert.equal(await database.tournamentRoleGrant.count(), 0);
    await rejectsForbidden(
      policy.requireTournamentRole({
        userId: "user-a",
        tournamentId: "tournament-a",
        allowedRoles: ["JUDGE"],
      })
    );
  });
});

test("the additive SQLite migration backfills each legacy membership exactly once", () => {
  const temporary = createDisposableTestDatabase("trialtab-role-grant-migration-");
  const sqlite = temporary.openDatabase();
  try {
    sqlite.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE "User" ("id" TEXT NOT NULL PRIMARY KEY);
      CREATE TABLE "Tournament" ("id" TEXT NOT NULL PRIMARY KEY);
      CREATE TABLE "TournamentMembership" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "tournamentId" TEXT NOT NULL,
        "role" TEXT NOT NULL,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE
      );
      INSERT INTO "User" ("id") VALUES ('admin'), ('judge');
      INSERT INTO "Tournament" ("id") VALUES ('tournament-a');
      INSERT INTO "TournamentMembership" ("id", "userId", "tournamentId", "role") VALUES
        ('membership-admin', 'admin', 'tournament-a', 'ADMIN'),
        ('membership-judge', 'judge', 'tournament-a', 'JUDGE');
    `);
    sqlite.exec(
      readFileSync(
        "prisma/migrations/20261104000000_add_tournament_role_grants/migration.sql",
        "utf8"
      )
    );

    assert.deepEqual(
      sqlite
        .prepare(
          `SELECT "membershipId", "role" FROM "TournamentRoleGrant" ORDER BY "membershipId"`
        )
        .all(),
      [
        { membershipId: "membership-admin", role: "ADMIN" },
        { membershipId: "membership-judge", role: "JUDGE" },
      ]
    );
  } finally {
    sqlite.close();
    temporary.cleanup();
  }
});
