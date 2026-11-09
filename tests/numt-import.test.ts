import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";
import {
  NumtImportError,
  createNumtImportService,
  type NumtImportExpectation,
} from "../lib/tournaments/numt-import";
import {
  NumtImportCliError,
  parseNumtImportCliArguments,
  runNumtImportCli,
} from "../lib/tournaments/numt-import-cli";
import {
  parseNumtImportCsv,
  validateNumtImportSource,
  type NumtImportSourceFiles,
} from "../lib/tournaments/numt-import-source";
import { PERSISTENT_BETA_TARGET } from "../scripts/beta-test-tournament-database";
import {
  NumtImportDatabaseConfigurationError,
  numtImportTargetConfirmation,
  resolveNumtImportDatabaseConfiguration,
  verifyNumtImportDatabase,
} from "../scripts/numt-import-database";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

const csv = (text: string) => new TextEncoder().encode(text);

// Synthetic fixtures only.
const FILES: NumtImportSourceFiles = {
  teams: csv("team_number,team_name\n101,Fixture Academy\n102,\n103,Fixture High\n104,Fixture Prep\n"),
  participants: csv(
    "team_number,participant_name,preferred_role\n" +
      "101,Fixture Student One,Attorney\n101,Fixture Student Two,witness\n102,Fixture Student Three,\n" +
      "103,Fixture Student Four,Both\n104,\"Fixture Student, Five\",\n"
  ),
  judges: csv("judge_name,invitation_email,can_judge_final\nFixture Judge One,Judge.One@Example.test,yes\nFixture Judge Two,judge.two@example.test,no\n"),
  pairings: csv("round,prosecution_team_number,defense_team_number\n1,101,102\n1,103,104\n2,101,103\n2,102,104\n"),
};
const PERSONAL = ["Fixture Student", "Fixture Judge", "example.test", "Judge.One", "Fixture Academy"];

function assertNoPersonalData(text: string) {
  for (const value of PERSONAL) assert.ok(!text.includes(value), `output must not include ${value}`);
}

// ---------------------------------------------------------------------------
// CSV and source validation
// ---------------------------------------------------------------------------

test("CSV parsing is strict UTF-8 RFC 4180 with bounded failures", () => {
  const parsed = parseNumtImportCsv(csv('﻿a,b\r\n"x, ""y""",z\r\n\r\n1,2'));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.header, ["a", "b"]);
  assert.deepEqual(parsed.rows.map(({ line, fields }) => [line, fields]), [[2, ['x, "y"', "z"]], [4, ["1", "2"]]]);
  for (const [text, code] of [
    ["a,b\n\"x", "INVALID_CSV"],
    ["a,b\nx\"y,1", "INVALID_CSV"],
    ["a,b\n\"x\"y,1", "INVALID_CSV"],
    ["a,b\n\"multi\nline\",1", "INVALID_CSV"],
    ["a,b\nx\u0007,1", "INVALID_CSV"],
    ["", "EMPTY_FILE"],
  ] as const) {
    const result = parseNumtImportCsv(csv(text));
    assert.equal(result.ok, false, text);
    if (!result.ok) assert.equal(result.code, code, text);
  }
  const invalidUtf8 = parseNumtImportCsv(new Uint8Array([0x61, 0x0a, 0xff, 0xfe]));
  assert.ok(!invalidUtf8.ok && invalidUtf8.code === "INVALID_UTF8");
  const tooLarge = parseNumtImportCsv(new Uint8Array(1024 * 1024 + 1));
  assert.ok(!tooLarge.ok && tooLarge.code === "FILE_TOO_LARGE");
});

test("source validation rejects duplicates, unknown teams, bad values, and impossible pairings", () => {
  const context = { rounds: 2, existingTeamNumbers: new Set(["900"]) };
  assert.ok(validateNumtImportSource(FILES, context).ok);
  const cases: Array<[NumtImportSourceFiles, string, number, string]> = [
    [{ teams: csv("team_number\n101\n 101 \n") }, "teams", 3, "DUPLICATE_TEAM"],
    [{ teams: csv("team_number\n10/1\n") }, "teams", 2, "INVALID_VALUE"],
    [{ teams: csv("team_number,extra\n101,x\n") }, "teams", 1, "UNKNOWN_COLUMN"],
    [{ teams: csv("team_name\nx\n") }, "teams", 1, "MISSING_COLUMN"],
    [{ teams: csv("team_number,team_number\n1,2\n") }, "teams", 1, "DUPLICATE_COLUMN"],
    [{ teams: csv("team_number,team_name\n101\n") }, "teams", 2, "WRONG_FIELD_COUNT"],
    [{ participants: csv("team_number,participant_name\n555,Fixture Student\n") }, "participants", 2, "UNKNOWN_TEAM"],
    [{ participants: csv("team_number,participant_name\n900,Fixture  Student\n900,fixture student\n") }, "participants", 3, "DUPLICATE_PARTICIPANT"],
    [{ participants: csv("team_number,participant_name,preferred_role\n900,Fixture Student,Judge\n") }, "participants", 2, "INVALID_VALUE"],
    [{ participants: csv("team_number,participant_name\n900,\n") }, "participants", 2, "REQUIRED_VALUE_MISSING"],
    [{ judges: csv("judge_name,invitation_email\nFixture Judge,A@Example.test\nOther Fixture,a@example.test\n") }, "judges", 3, "DUPLICATE_JUDGE_EMAIL"],
    [{ judges: csv("judge_name,invitation_email\nFixture Judge,not-an-email\n") }, "judges", 2, "INVALID_VALUE"],
    [{ judges: csv("judge_name,invitation_email,can_judge_final\nFixture Judge,a@example.test,maybe\n") }, "judges", 2, "INVALID_VALUE"],
    [{ pairings: csv("round,prosecution_team_number,defense_team_number\n3,900,900\n") }, "pairings", 2, "ROUND_OUT_OF_RANGE"],
    [{ pairings: csv("round,prosecution_team_number,defense_team_number\n1,900,900\n") }, "pairings", 2, "SAME_TEAM_BOTH_SIDES"],
    [{ pairings: csv("round,prosecution_team_number,defense_team_number\n1,900,555\n") }, "pairings", 2, "UNKNOWN_TEAM"],
    [{ pairings: csv("round,prosecution_team_number,defense_team_number\nx,900,555\n") }, "pairings", 2, "INVALID_VALUE"],
    [{ teams: FILES.teams, pairings: csv("round,prosecution_team_number,defense_team_number\n1,101,102\n1,101,103\n") }, "pairings", 3, "TEAM_DOUBLE_BOOKED"],
    [{ teams: FILES.teams, pairings: csv("round,prosecution_team_number,defense_team_number\n1,101,102\n2,102,101\n") }, "pairings", 3, "REMATCH"],
    [{ teams: FILES.teams, pairings: csv("round,prosecution_team_number,defense_team_number\n1,101,102\n1,101,102\n") }, "pairings", 3, "DUPLICATE_PAIRING"],
  ];
  for (const [files, file, line, code] of cases) {
    const result = validateNumtImportSource(files, context);
    assert.equal(result.ok, false, code);
    if (!result.ok) {
      assert.ok(result.issues.some((found) => found.file === file && found.line === line && found.code === code), `${code}: ${JSON.stringify(result.issues)}`);
      assertNoPersonalData(JSON.stringify(result.issues));
    }
  }
});

// ---------------------------------------------------------------------------
// Service on disposable SQLite databases built from the committed migrations
// ---------------------------------------------------------------------------

async function withDatabase<T>(run: (client: PrismaClient, tournamentId: string) => Promise<T>, options: { formula?: "opponent_adjusted_v2" | "legacy_v1" } = {}) {
  const temporary = createDisposableTestDatabase("trialtab-numt-import-");
  deployCommittedMigrations(process.cwd(), temporary);
  const client = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });
  try {
    const tournament = await client.tournament.create({
      data: { name: "Fixture Fall Invitational", rounds: 2, format: "4v4", rankingFormulaVersion: options.formula ?? "opponent_adjusted_v2" },
    });
    return await run(client, tournament.id);
  } finally {
    await client.$disconnect();
    temporary.cleanup();
  }
}

async function counts(client: PrismaClient) {
  const [tournaments, teams, members, judges, identities, pairings, credentials, deliveries, ballots, assignments] = await Promise.all([
    client.tournament.count(), client.team.count(), client.teamMember.count(), client.judge.count(),
    client.tournamentIdentity.count(), client.pairing.count(), client.activationCredential.count(),
    client.invitationDeliveryAttempt.count(), client.ballot.count(), client.judgeAssignment.count(),
  ]);
  return { tournaments, teams, members, judges, identities, pairings, credentials, deliveries, ballots, assignments };
}

const expectation = (tournamentId: string): NumtImportExpectation => ({ tournamentId, format: "4v4", rounds: 2 });

async function rejectsWith(code: string, action: () => Promise<unknown>) {
  await assert.rejects(action, (error: unknown) => error instanceof NumtImportError && error.code === code);
}

test("dry run writes nothing; apply writes exactly the plan; a second run is a no-op", async () => {
  await withDatabase(async (client, tournamentId) => {
    const service = createNumtImportService({ database: client, backend: "sqlite" });
    const before = await counts(client);
    const plan = await service.plan(expectation(tournamentId), FILES);
    assert.deepEqual(await counts(client), before, "plan wrote nothing");
    assert.deepEqual(
      Object.fromEntries(Object.entries(plan.create).map(([kind, list]) => [kind, list.length])),
      { teams: 4, participants: 5, judges: 2, pairings: 4 }
    );
    assert.equal(plan.conflicts.length, 0);
    assert.match(plan.digest, /^[0-9a-f]{64}$/u);
    assert.equal((await service.plan(expectation(tournamentId), FILES)).digest, plan.digest, "plan is deterministic");

    const applied = await service.apply(expectation(tournamentId), FILES, plan.digest);
    assert.deepEqual(applied.created, { teams: 4, participants: 5, judges: 2, pairings: 4 });
    const after = await counts(client);
    assert.deepEqual(after, { ...before, teams: 4, members: 5, judges: 2, identities: 2, pairings: 4 });
    // Judges are staged only: no credential, no delivery attempt, no assignment.
    assert.equal(after.credentials, 0);
    assert.equal(after.deliveries, 0);
    assert.equal(after.assignments, 0);
    const identities = await client.tournamentIdentity.findMany({ select: { type: true, claimedByUserId: true, contactEmail: true } });
    assert.deepEqual(identities.map(({ type, claimedByUserId }) => [type, claimedByUserId]), [["JUDGE", null], ["JUDGE", null]]);
    assert.ok(identities.some(({ contactEmail }) => contactEmail === "Judge.One@Example.test"));
    const finalFlags = await client.judge.findMany({ select: { canJudgeFinal: true }, orderBy: { name: "asc" } });
    assert.deepEqual(finalFlags.map(({ canJudgeFinal }) => canJudgeFinal), [true, false]);
    const member = await client.teamMember.findFirst({ where: { name: "Fixture Student, Five" } });
    assert.ok(member, "quoted comma preserved");

    // Second run: everything already present; applying it writes nothing.
    const second = await service.plan(expectation(tournamentId), FILES);
    assert.deepEqual(Object.values(second.create).map((list) => list.length), [0, 0, 0, 0]);
    assert.deepEqual(second.unchanged, { teams: 4, participants: 5, judges: 2, pairings: 4 });
    const noOp = await service.apply(expectation(tournamentId), FILES, second.digest);
    assert.deepEqual(noOp.created, { teams: 0, participants: 0, judges: 0, pairings: 0 });
    assert.deepEqual(await counts(client), after);

    // The first digest no longer describes the database: refused, nothing written.
    await rejectsWith("PLAN_CHANGED", () => service.apply(expectation(tournamentId), FILES, plan.digest));
    assert.deepEqual(await counts(client), after);

    const verified = await service.verify(expectation(tournamentId), FILES);
    assert.equal(verified.reconciled, true);
    assert.deepEqual(verified.present, { teams: 4, participants: 5, judges: 2, pairings: 4 });
    assert.equal(verified.fingerprint.preliminaryPairingCount, 4);
  });
});

test("existing rows that differ are conflicts and are never overwritten", async () => {
  const conflicting: Array<[string, (client: PrismaClient, tournamentId: string) => Promise<void>, string]> = [
    ["team name", async (client, tournamentId) => { await client.team.create({ data: { tournamentId, teamNumber: "101", name: "Other Name" } }); }, "TEAM_EXISTS_WITH_DIFFERENT_NAME"],
    ["member role", async (client, tournamentId) => {
      const team = await client.team.create({ data: { tournamentId, teamNumber: "101", name: "Fixture Academy" } });
      await client.teamMember.create({ data: { teamId: team.id, name: "fixture student one", preferredRole: "Witness" } });
    }, "PARTICIPANT_EXISTS_WITH_DIFFERENT_ROLE"],
    ["judge email", async (client, tournamentId) => {
      const judge = await client.judge.create({ data: { tournamentId, name: "Different Fixture", accessCode: "x".repeat(43) } });
      await client.tournamentIdentity.create({ data: { tournamentId, type: "JUDGE", judgeId: judge.id, contactEmail: "judge.one@example.test" } });
    }, "JUDGE_EMAIL_EXISTS_WITH_DIFFERENT_DETAILS"],
    ["legacy judge", async (client, tournamentId) => {
      await client.judge.create({ data: { tournamentId, name: "Fixture Judge Two", accessCode: "y".repeat(43) } });
    }, "JUDGE_NAME_EXISTS_WITHOUT_IDENTITY"],
    ["pairing", async (client, tournamentId) => {
      const a = await client.team.create({ data: { tournamentId, teamNumber: "101", name: "Fixture Academy" } });
      const b = await client.team.create({ data: { tournamentId, teamNumber: "104", name: "Fixture Prep" } });
      await client.pairing.create({ data: { tournamentId, roundNumber: 1, prosecutionId: a.id, defenseId: b.id } });
    }, "PAIRING_CONFLICTS_WITH_EXISTING"],
  ];
  for (const [label, seed, code] of conflicting) {
    await withDatabase(async (client, tournamentId) => {
      await seed(client, tournamentId);
      const service = createNumtImportService({ database: client, backend: "sqlite" });
      const before = await counts(client);
      const snapshotBefore = JSON.stringify(await client.team.findMany({ include: { members: true } }));
      const plan = await service.plan(expectation(tournamentId), FILES);
      assert.ok(plan.conflicts.some((conflict) => conflict.code === code), `${label}: ${JSON.stringify(plan.conflicts)}`);
      await rejectsWith("IMPORT_CONFLICT", () => service.apply(expectation(tournamentId), FILES, plan.digest));
      assert.deepEqual(await counts(client), before, `${label}: nothing written`);
      assert.equal(JSON.stringify(await client.team.findMany({ include: { members: true } })), snapshotBefore, `${label}: nothing overwritten`);
    });
  }
});

test("matching existing rows are kept, unrelated existing rows are untouched", async () => {
  await withDatabase(async (client, tournamentId) => {
    const team = await client.team.create({ data: { tournamentId, teamNumber: "101", name: "Fixture Academy" } });
    await client.teamMember.create({ data: { teamId: team.id, name: "Fixture  Student One", preferredRole: "Attorney" } });
    const unrelated = await client.team.create({ data: { tournamentId, teamNumber: "900", name: "Unrelated Fixture" } });
    const service = createNumtImportService({ database: client, backend: "sqlite" });
    const plan = await service.plan(expectation(tournamentId), FILES);
    assert.equal(plan.unchanged.teams, 1);
    assert.equal(plan.unchanged.participants, 1);
    await service.apply(expectation(tournamentId), FILES, plan.digest);
    assert.equal(await client.team.count(), 5);
    assert.ok(await client.team.findUnique({ where: { id: unrelated.id } }));
    assert.equal((await client.team.findUnique({ where: { id: team.id } }))?.name, "Fixture Academy");
  });
});

test("wrong tournament, configuration, or formula is refused before planning", async () => {
  await withDatabase(async (client, tournamentId) => {
    const service = createNumtImportService({ database: client, backend: "sqlite" });
    await rejectsWith("TOURNAMENT_NOT_FOUND", () => service.plan({ ...expectation(tournamentId), tournamentId: "missing" }, FILES));
    await rejectsWith("TOURNAMENT_CONFIGURATION_MISMATCH", () => service.plan({ ...expectation(tournamentId), rounds: 4 }, FILES));
    await rejectsWith("TOURNAMENT_CONFIGURATION_MISMATCH", () => service.plan({ ...expectation(tournamentId), format: "6v6" }, FILES));
    assert.equal(await client.tournament.count(), 1, "never creates a Tournament");
  });
  await withDatabase(async (client, tournamentId) => {
    const service = createNumtImportService({ database: client, backend: "sqlite" });
    await rejectsWith("TOURNAMENT_FORMULA_UNSUPPORTED", () => service.plan(expectation(tournamentId), FILES));
  }, { formula: "legacy_v1" });
});

test("a failure part-way through apply leaves no partial business changes", async () => {
  await withDatabase(async (client, tournamentId) => {
    const service = createNumtImportService({ database: client, backend: "sqlite" });
    const plan = await service.plan(expectation(tournamentId), FILES);
    const before = await counts(client);
    let memberWrites = 0;
    const failing = {
      $transaction: (operation: (tx: never) => Promise<unknown>, options?: object) =>
        client.$transaction(async (tx) => {
          const wrapped = new Proxy(tx, {
            get(target, property, receiver) {
              const value = Reflect.get(target, property, receiver);
              if (property !== "teamMember") return value;
              return new Proxy(value as object, {
                get(delegate, method, inner) {
                  const fn = Reflect.get(delegate, method, inner);
                  if (method !== "create") return fn;
                  return async (...args: unknown[]) => {
                    memberWrites += 1;
                    if (memberWrites === 3) throw new Error("injected storage failure");
                    return (fn as (...a: unknown[]) => unknown).apply(delegate, args);
                  };
                },
              });
            },
          });
          return operation(wrapped as never);
        }, options as never),
    };
    const broken = createNumtImportService({ database: failing as never, backend: "sqlite" });
    await assert.rejects(() => broken.apply(expectation(tournamentId), FILES, plan.digest), /injected storage failure/u);
    assert.equal(memberWrites, 3);
    assert.deepEqual(await counts(client), before, "teams and earlier members were rolled back");
    // The real service still applies the same reviewed plan afterwards.
    await service.apply(expectation(tournamentId), FILES, plan.digest);
  });
});

test("Official and Beta mirrors share business identifiers, never database IDs", async () => {
  const results: Array<{ digest: string; teamIds: string[]; pairingKeys: string[] }> = [];
  for (let index = 0; index < 2; index += 1) {
    await withDatabase(async (client, tournamentId) => {
      const service = createNumtImportService({ database: client, backend: "sqlite" });
      const plan = await service.plan(expectation(tournamentId), { teams: FILES.teams, participants: FILES.participants, pairings: FILES.pairings });
      const applied = await service.apply(expectation(tournamentId), { teams: FILES.teams, participants: FILES.participants, pairings: FILES.pairings }, plan.digest);
      const teams = await client.team.findMany({ select: { id: true, teamNumber: true } });
      const byId = new Map(teams.map((team) => [team.id, team.teamNumber]));
      const pairings = await client.pairing.findMany();
      results.push({
        digest: applied.fingerprint.structureDigest,
        teamIds: teams.map(({ id }) => id).sort(),
        pairingKeys: pairings.map((pairing) => `${pairing.roundNumber}:${byId.get(pairing.prosecutionId)}:${byId.get(pairing.defenseId)}`).sort(),
      });
    });
  }
  assert.equal(results[0]!.digest, results[1]!.digest);
  assert.deepEqual(results[0]!.pairingKeys, results[1]!.pairingKeys);
  assert.equal(results[0]!.teamIds.filter((id) => results[1]!.teamIds.includes(id)).length, 0, "no shared database IDs");
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

test("CLI defaults to a dry run and requires the reviewed digest to apply", () => {
  const base = ["--environment", "beta", "--tournament-id", "t-1", "--expect-format", "4v4", "--expect-rounds", "4", "--teams", "teams.csv"];
  assert.equal(parseNumtImportCliArguments(base).mode, "plan");
  assert.equal(parseNumtImportCliArguments(["verify", ...base]).mode, "verify");
  const digest = "a".repeat(64);
  assert.equal(parseNumtImportCliArguments(["apply", ...base, "--confirm-plan", digest]).confirmPlan, digest);
  for (const argv of [
    ["apply", ...base],
    ["apply", ...base, "--confirm-plan", "abc"],
    [...base, "--confirm-plan", digest],
    ["delete", ...base],
    base.filter((value) => value !== "--teams" && value !== "teams.csv"),
    [...base.slice(0, 2), "--tournament-id", " t-1", ...base.slice(4)],
    base.map((value) => (value === "beta" ? "production" : value)),
    base.map((value) => (value === "4" ? "0" : value)),
    [...base, "--teams", "again.csv"],
    [...base, "--unknown", "x"],
    ["plan", ...base, "--expect-structure", digest],
  ]) {
    assert.throws(() => parseNumtImportCliArguments(argv), NumtImportCliError, JSON.stringify(argv));
  }
});

test("CLI output contains counts, team numbers and line numbers only", async () => {
  await withDatabase(async (client, tournamentId) => {
    const service = createNumtImportService({ database: client, backend: "sqlite" });
    const paths: Record<string, NumtImportSourceFiles[keyof NumtImportSourceFiles]> = {
      "teams.csv": FILES.teams, "participants.csv": FILES.participants, "judges.csv": FILES.judges, "pairings.csv": FILES.pairings,
    };
    const run = async (argv: string[]) => {
      const lines: string[] = [];
      const ok = await runNumtImportCli({
        args: parseNumtImportCliArguments(argv),
        service,
        readFile: async (path) => paths[path]!,
        writeOutput: (line) => lines.push(line),
      });
      return { ok, text: lines.join("\n") };
    };
    const base = ["--environment", "beta", "--tournament-id", tournamentId, "--expect-format", "4v4", "--expect-rounds", "2",
      "--teams", "teams.csv", "--participants", "participants.csv", "--judges", "judges.csv", "--pairings", "pairings.csv"];
    const planned = await run(base);
    assert.equal(planned.ok, true);
    assert.match(planned.text, /Mode: plan \(dry run, no writes\)/u);
    assert.match(planned.text, /Will create: teams=4 participants=5 judges=2 pairings=4/u);
    assert.match(planned.text, /create round 1 pairing 101 v 102 \(pairings line 2\)/u);
    assert.match(planned.text, /Judge invitations: none sent/u);
    assertNoPersonalData(planned.text);
    const digest = /Plan digest: ([0-9a-f]{64})/u.exec(planned.text)![1]!;
    const applied = await run(["apply", ...base, "--confirm-plan", digest]);
    assert.equal(applied.ok, true);
    assert.match(applied.text, /Created: teams=4 participants=5 judges=2 pairings=4/u);
    assertNoPersonalData(applied.text);
    const verified = await run(["verify", ...base]);
    assert.match(verified.text, /Result: RECONCILED \(read-only\)/u);
    const structure = /Structure digest: ([0-9a-f]{64})/u.exec(verified.text)![1]!;
    assert.match((await run(["verify", ...base, "--expect-structure", structure])).text, /Mirror structure: MATCHES/u);
    assert.match((await run(["verify", ...base, "--expect-structure", "b".repeat(64)])).text, /Mirror structure: DIFFERS[\s\S]*NOT_RECONCILED/u);
    paths["bad.csv"] = csv("team_number,participant_name\n555,Fixture Student Secret\n");
    const invalid = await run([...base.slice(0, 8), "--participants", "bad.csv"]);
    assert.equal(invalid.ok, false);
    assert.match(invalid.text, /SOURCE_INVALID[\s\S]*issue participants line 2 column team_number UNKNOWN_TEAM/u);
    assertNoPersonalData(invalid.text);
  });
});

// ---------------------------------------------------------------------------
// Target guard (fake credentials only; no connection is opened)
// ---------------------------------------------------------------------------

const betaHost = PERSISTENT_BETA_TARGET.host;
const pooled = (host: string) => host.replace(/^([^.]+)\./u, "$1-pooler.");
const officialHost = "ep-fixture-official-a1b2c3d4.c-14.us-east-1.aws.neon.tech";

function betaEnvironment(overrides: Record<string, string | undefined> = {}) {
  const { role, databaseName: database, branchId } = PERSISTENT_BETA_TARGET;
  return {
    DATABASE_URL: "",
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${role}:not-a-real-secret@${pooled(betaHost)}/${database}?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${role}:not-a-real-secret@${betaHost}/${database}?sslmode=require`,
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: database,
    TRIALTAB_POSTGRES_EXPECTED_HOST: betaHost,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: role,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: branchId,
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "beta",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:${database}@${betaHost}`,
    TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM: `staging:beta:${branchId}:${database}@${betaHost}:tournament-beta`,
    ...overrides,
  };
}

function officialEnvironment(overrides: Record<string, string | undefined> = {}) {
  const role = "trialtab_official_runtime_01";
  const database = "neondb";
  const branchId = "br-fixture-official-a1b2c3d4";
  return {
    DATABASE_URL: "",
    TRIALTAB_APPLICATION_MODE: "official",
    TRIALTAB_DATA_PARTITION: "official",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://trialtab.org",
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.trialtab.org",
    NUMT_PUBLIC_APP_ORIGIN: "https://trialtab.org",
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${role}:not-a-real-secret@${pooled(officialHost)}/${database}?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${role}:not-a-real-secret@${officialHost}/${database}?sslmode=require`,
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "production",
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: database,
    TRIALTAB_POSTGRES_EXPECTED_HOST: officialHost,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: role,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: branchId,
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "official",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `production:${database}@${officialHost}`,
    TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM: `production:official:${branchId}:${database}@${officialHost}:tournament-official`,
    ...overrides,
  };
}

test("the target guard accepts only the exact named environment, database and Tournament", () => {
  const beta = resolveNumtImportDatabaseConfiguration(betaEnvironment(), { environment: "beta", tournamentId: "tournament-beta" });
  assert.equal(beta.backend === "postgresql" && beta.branchId, PERSISTENT_BETA_TARGET.branchId);
  assert.equal(numtImportTargetConfirmation(beta as never, "tournament-beta"), betaEnvironment().TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM);
  const official = resolveNumtImportDatabaseConfiguration(officialEnvironment(), { environment: "official", tournamentId: "tournament-official" });
  assert.equal(official.backend === "postgresql" && official.dataPartition, "official");

  const rejects = (environment: Record<string, string | undefined>, request: { environment: "beta" | "official"; tournamentId: string }) =>
    assert.throws(() => resolveNumtImportDatabaseConfiguration(environment, request), NumtImportDatabaseConfigurationError);
  // Wrong Tournament ID in the confirmation, or the other environment.
  rejects(betaEnvironment(), { environment: "beta", tournamentId: "tournament-other" });
  rejects(betaEnvironment(), { environment: "official", tournamentId: "tournament-beta" });
  rejects(officialEnvironment(), { environment: "beta", tournamentId: "tournament-official" });
  rejects(betaEnvironment({ TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM: undefined }), { environment: "beta", tournamentId: "tournament-beta" });
  // Application mode must agree.
  rejects(betaEnvironment({ TRIALTAB_APPLICATION_MODE: "official" }), { environment: "beta", tournamentId: "tournament-beta" });
  rejects(officialEnvironment({ TRIALTAB_DATA_PARTITION: "beta" }), { environment: "official", tournamentId: "tournament-official" });
  // Vercel runtime, owner role, forbidden branches, Beta data under Official.
  rejects(betaEnvironment({ VERCEL: "1" }), { environment: "beta", tournamentId: "tournament-beta" });
  for (const branchId of ["br-steep-violet-b83z6msb", "br-misty-feather-b89fp502"]) {
    rejects(betaEnvironment({
      TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: branchId,
      TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM: `staging:beta:${branchId}:neondb@${betaHost}:tournament-beta`,
    }), { environment: "beta", tournamentId: "tournament-beta" });
  }
  rejects(officialEnvironment({
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: PERSISTENT_BETA_TARGET.branchId,
    TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM: `production:official:${PERSISTENT_BETA_TARGET.branchId}:neondb@${officialHost}:tournament-official`,
  }), { environment: "official", tournamentId: "tournament-official" });
  rejects(betaEnvironment({
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://neondb_owner:not-a-real-secret@${pooled(betaHost)}/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://neondb_owner:not-a-real-secret@${betaHost}/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: "neondb_owner",
  }), { environment: "beta", tournamentId: "tournament-beta" });
  rejects(betaEnvironment({ TRIALTAB_DATABASE_BACKEND: "sqlite" }), { environment: "beta", tournamentId: "tournament-beta" });
});

test("the connected database must carry its own identity marker and the import privileges", async () => {
  const configuration = resolveNumtImportDatabaseConfiguration(betaEnvironment(), { environment: "beta", tournamentId: "tournament-beta" });
  const marker = (overrides: { branchId?: string; dataPartition?: "beta" | "official"; role?: string } = {}) => ({
    database_name: PERSISTENT_BETA_TARGET.databaseName,
    role_name: overrides.role ?? PERSISTENT_BETA_TARGET.role,
    identity_marker: createPostgresqlDatabaseIdentityComment({
      databaseName: PERSISTENT_BETA_TARGET.databaseName,
      branchId: overrides.branchId ?? PERSISTENT_BETA_TARGET.branchId,
      dataPartition: overrides.dataPartition ?? "beta",
    }),
  });
  const database = (rows: unknown[], privileges: Record<string, boolean> | null = null) => ({
    async $queryRawUnsafe<T>(query: string): Promise<T> {
      if (query.includes("shobj_description")) return rows as T;
      if (query.includes("has_table_privilege")) {
        const all = Object.fromEntries([...query.matchAll(/AS "([A-Za-z]+_[A-Z]+)"/gu)].map(([, name]) => [name, true]));
        return [{ ...all, ...(privileges ?? {}) }] as T;
      }
      throw new Error("unexpected query");
    },
  });
  await verifyNumtImportDatabase(database([marker()]), configuration);
  for (const rows of [[], [marker({ branchId: "br-misty-feather-b89fp502" })], [marker({ dataPartition: "official" })], [marker({ role: "neondb_owner" })], [marker(), marker()]]) {
    await assert.rejects(verifyNumtImportDatabase(database(rows), configuration), NumtImportDatabaseConfigurationError);
  }
  await assert.rejects(verifyNumtImportDatabase(database([marker()], { TournamentIdentity_INSERT: false }), configuration), NumtImportDatabaseConfigurationError);
});
