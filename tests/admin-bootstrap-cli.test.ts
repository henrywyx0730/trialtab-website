import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAdminBootstrapGrantService } from "../lib/identity/admin-bootstrap-lifecycle";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

import {
  AdminBootstrapCliError,
  parseAdminBootstrapCliArguments,
  runAdminBootstrapCli,
} from "../lib/identity/admin-bootstrap-cli";

const tournamentId = "tournament-1";
const email = "Admin@Example.test";

test("admin bootstrap CLI accepts only the explicit create command and required flags", () => {
  assert.deepEqual(
    parseAdminBootstrapCliArguments([
      "create",
      "--tournament-id",
      tournamentId,
      "--email",
      email,
    ]),
    { command: "create", tournamentId, email }
  );
  assert.deepEqual(
    parseAdminBootstrapCliArguments([
      "create",
      "--email",
      email,
      "--tournament-id",
      tournamentId,
    ]),
    { command: "create", tournamentId, email }
  );
});

test("admin bootstrap CLI rejects missing, duplicate, unknown, role, force, and positional arguments", () => {
  const invalidArguments = [
    [],
    ["create"],
    ["create", "--tournament-id", tournamentId],
    ["create", "--email", email],
    ["create", "--tournament-id", "", "--email", email],
    [
      "create",
      "--tournament-id",
      tournamentId,
      "--tournament-id",
      "other",
      "--email",
      email,
    ],
    ["create", "--tournament-id", tournamentId, "--email", email, "extra"],
    ["create", "--tournament-id", tournamentId, "--email", email, "--force"],
    [
      "create",
      "--tournament-id",
      tournamentId,
      "--email",
      email,
      "--role",
      "ADMIN",
    ],
    ["complete", "--tournament-id", tournamentId, "--email", email],
  ];

  for (const input of invalidArguments) {
    assert.throws(
      () => parseAdminBootstrapCliArguments(input),
      AdminBootstrapCliError,
      JSON.stringify(input)
    );
  }
});

test("trusted CLI prints the raw selector exactly once and only after grant creation", async () => {
  const selector = Buffer.alloc(32, 41).toString("base64url");
  const output: string[] = [];
  const calls: unknown[] = [];

  await runAdminBootstrapCli({
    argv: [
      "create",
      "--tournament-id",
      tournamentId,
      "--email",
      email,
    ],
    createGrant: async (input) => {
      calls.push(input);
      return {
        selector,
        grant: {
          id: "grant-1",
          tournamentId,
          expiresAt: new Date("2030-01-02T03:34:05.000Z"),
        },
      };
    },
    writeOutput(line) {
      output.push(line);
    },
  });

  assert.deepEqual(calls, [{ tournamentId, email }]);
  assert.equal(output.join("\n").match(new RegExp(selector, "g"))?.length, 1);
  assert.match(output.join("\n"), /transfer.*securely/i);
  assert.doesNotMatch(output.join("\n"), /verifier|otp|api.?key/i);
});

test("CLI entrypoint requires configured database and exposes no force or role bypass", () => {
  const source = readFileSync("scripts/admin-bootstrap.ts", "utf8");
  assert.match(source, /process\.env\.DATABASE_URL/);
  assert.match(source, /createAdminBootstrapGrantService/);
  assert.match(source, /runAdminBootstrapCli/);
  assert.match(source, /\$disconnect/);
  assert.doesNotMatch(source, /--force|--role|accessCode|activeTournamentId|dev\.db/);
});

test("CLI runner invokes the real grant service only against an injected disposable database", async () => {
  const temporary = createDisposableTestDatabase("numt-admin-bootstrap-cli-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  try {
    await database.tournament.create({
      data: { id: tournamentId, name: "CLI Tournament", rounds: 4, format: "4v4" },
    });
    const service = createAdminBootstrapGrantService({ database });
    const output: string[] = [];
    await runAdminBootstrapCli({
      argv: [
        "create",
        "--tournament-id",
        tournamentId,
        "--email",
        email,
      ],
      createGrant: (input) => service.create({ ...input, now: new Date("2030-01-02T03:04:05.000Z") }),
      writeOutput(line) {
        output.push(line);
      },
    });
    assert.equal(await database.adminBootstrapGrant.count(), 1);
    assert.match(output.join("\n"), /Bootstrap selector: [A-Za-z0-9_-]{43}/);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});
