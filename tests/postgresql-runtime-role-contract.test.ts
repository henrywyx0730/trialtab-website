import assert from "node:assert/strict";
import test from "node:test";

import { PrismaNeon } from "@prisma/adapter-neon";

import { PrismaClient as NativePostgresqlPrismaClient } from "../app/generated/prisma-postgresql/client";
import type { ApplicationPrismaClient } from "../lib/database/application-prisma";
import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import {
  assertPostgresqlConcurrencyCatalogCounts,
  POSTGRESQL_CONCURRENCY_CATALOG_QUERY,
  type PostgresqlConcurrencyCatalogCounts,
} from "./support/postgresql-concurrency-harness";
import {
  POSTGRESQL_APPLICATION_TABLES,
} from "./support/postgresql-test-baseline";
import {
  POSTGRESQL_RUNTIME_ROLE_ATTRIBUTE_QUERY,
  POSTGRESQL_RUNTIME_ROLE_PRIVILEGE_QUERY,
  assertPostgresqlRuntimeRolePrivileges,
  isPostgresqlRuntimeRoleRunEnabled,
  parsePostgresqlRuntimeRoleTarget,
  verifyPostgresqlRuntimeRoleTarget,
  withPostgresqlReadOnlyTransaction,
  type PostgresqlReadOnlyTransactionClient,
  type PostgresqlRuntimeRoleAttributeRow,
  type PostgresqlRuntimeRoleTablePrivilegeRow,
  type PostgresqlRuntimeRoleTarget,
} from "./support/postgresql-runtime-role-target";

const enabled = isPostgresqlRuntimeRoleRunEnabled(process.env);
const target = enabled ? parsePostgresqlRuntimeRoleTarget(process.env) : null;
const rollbackMarker = "RUNTIME_ROLE_CONTRACT_ROLLBACK";

function directClient(url: string): ApplicationPrismaClient {
  const adapter = new PrismaNeon({ connectionString: url });
  return new NativePostgresqlPrismaClient({
    adapter,
  }) as unknown as ApplicationPrismaClient;
}

function pooledClient(runtimeTarget: PostgresqlRuntimeRoleTarget) {
  return createApplicationPrismaClient({
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: runtimeTarget.runtimeUrl,
  });
}

async function sanitized<T>(stage: string, operation: () => Promise<T>) {
  try {
    return await operation();
  } catch {
    throw new Error(`PostgreSQL runtime-role ${stage} failed.`);
  }
}

function databaseErrorCodes(error: unknown) {
  const codes = new Set<string>();
  const pending: unknown[] = [error];
  const visited = new Set<object>();
  while (pending.length > 0 && visited.size < 32) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    for (const key of ["code", "sqlState", "sqlstate", "originalCode"]) {
      const value = Reflect.get(current, key);
      if (typeof value === "string" && /^[A-Z0-9]{5}$/u.test(value)) {
        codes.add(value);
      }
    }
    for (const key of ["cause", "meta", "driverAdapterError", "originalError"]) {
      const nested = Reflect.get(current, key);
      if (nested && typeof nested === "object") pending.push(nested);
    }
  }
  return codes;
}

async function expectPermissionDenied(operation: () => Promise<unknown>) {
  try {
    await operation();
  } catch (error) {
    const codes = databaseErrorCodes(error);
    if (codes.has("42501") || codes.has("P1010")) return;
    throw new Error("PostgreSQL runtime-role denial returned an unexpected error.");
  }
  throw new Error("PostgreSQL runtime-role prohibited operation was permitted.");
}

async function expectTransactionalPermissionDenied(
  database: ApplicationPrismaClient,
  statement: string
) {
  try {
    await database.$transaction(async (transaction) => {
      await transaction.$executeRawUnsafe(statement);
      throw new Error("PROHIBITED_OPERATION_WAS_PERMITTED");
    });
  } catch (error) {
    const codes = databaseErrorCodes(error);
    if (codes.has("42501") || codes.has("P1010")) return;
    if (error instanceof Error && error.message === "PROHIBITED_OPERATION_WAS_PERMITTED") {
      throw new Error("PostgreSQL runtime-role prohibited operation was permitted.");
    }
    throw new Error("PostgreSQL runtime-role denial returned an unexpected error.");
  }
  throw new Error("PostgreSQL runtime-role prohibited operation was permitted.");
}

async function loadAndVerifyPrivilegeContract(
  database: PostgresqlReadOnlyTransactionClient,
  runtimeTarget: PostgresqlRuntimeRoleTarget
) {
  await verifyPostgresqlRuntimeRoleTarget(database, runtimeTarget);
  const roles = await database.$queryRawUnsafe<PostgresqlRuntimeRoleAttributeRow[]>(
    POSTGRESQL_RUNTIME_ROLE_ATTRIBUTE_QUERY
  );
  const tablePrivileges = await database.$queryRawUnsafe<
    PostgresqlRuntimeRoleTablePrivilegeRow[]
  >(POSTGRESQL_RUNTIME_ROLE_PRIVILEGE_QUERY);
  if (roles.length !== 1 || !roles[0]) {
    throw new Error("PostgreSQL runtime-role attributes are invalid.");
  }
  assertPostgresqlRuntimeRolePrivileges({
    role: roles[0],
    tablePrivileges,
  });

  const tables = await database.$queryRawUnsafe<Array<{ table_name: string }>>(`
    SELECT "tablename"::text AS "table_name"
    FROM "pg_catalog"."pg_tables"
    WHERE "schemaname" = 'public'
    ORDER BY "tablename" ASC
  `);
  assert.deepEqual(
    tables.map(({ table_name }) => table_name),
    [...POSTGRESQL_APPLICATION_TABLES, "_prisma_migrations"].sort()
  );
  const catalog = await database.$queryRawUnsafe<
    PostgresqlConcurrencyCatalogCounts[]
  >(POSTGRESQL_CONCURRENCY_CATALOG_QUERY);
  assertPostgresqlConcurrencyCatalogCounts(catalog[0]);

  for (const table of POSTGRESQL_APPLICATION_TABLES) {
    const rows = await database.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*)::bigint AS count FROM "${table}"`
    );
    assert.ok(typeof rows[0]?.count === "bigint");
  }

  await expectPermissionDenied(() =>
    database.$queryRawUnsafe(`SELECT COUNT(*) FROM "_prisma_migrations"`)
  );
}

async function requireEmptyApplicationDatabase(
  database: ApplicationPrismaClient
) {
  for (const table of POSTGRESQL_APPLICATION_TABLES) {
    const rows = await database.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*)::bigint AS count FROM "${table}"`
    );
    if (rows[0]?.count !== BigInt(0)) {
      throw new Error(
        "Disposable PostgreSQL runtime-role application data is not empty."
      );
    }
  }
}

test(
  "actual Beta runtime role satisfies the read-only identity and privilege contract",
  { skip: !target },
  async () => {
    assert.ok(target);
    const pooled = pooledClient(target);
    const direct = directClient(target.directUrl);
    try {
      await sanitized("pooled contract verification", () =>
        withPostgresqlReadOnlyTransaction(pooled, (transaction) =>
          loadAndVerifyPrivilegeContract(transaction, target)
        )
      );
      await sanitized("direct contract verification", () =>
        withPostgresqlReadOnlyTransaction(direct, (transaction) =>
          loadAndVerifyPrivilegeContract(transaction, target)
        )
      );
    } finally {
      await Promise.allSettled([pooled.$disconnect(), direct.$disconnect()]);
    }
  }
);

test(
  "disposable Beta runtime role permits nested Ballot writes and rejects prohibited operations",
  { skip: target?.accessMode !== "disposable-write" },
  async () => {
    assert.ok(target);
    assert.equal(target.accessMode, "disposable-write");
    const database = pooledClient(target);
    try {
      await sanitized("disposable target verification", async () => {
        await withPostgresqlReadOnlyTransaction(database, (transaction) =>
          loadAndVerifyPrivilegeContract(transaction, target)
        );
        await requireEmptyApplicationDatabase(database);
      });

      await expectTransactionalPermissionDenied(
        database,
        `CREATE SCHEMA "trialtab_runtime_role_prohibited"`
      );
      await expectTransactionalPermissionDenied(
        database,
        `TRUNCATE TABLE "JudgeConflict"`
      );

      await assert.rejects(
        database.$transaction(async (transaction) => {
          await transaction.tournament.create({
            data: {
              id: "runtime-role-contract-tournament",
              name: "Runtime Role Contract",
              rounds: 4,
              format: "4v4",
            },
          });
          await transaction.team.createMany({
            data: [
              {
                id: "runtime-role-contract-team-p",
                tournamentId: "runtime-role-contract-tournament",
                teamNumber: "901",
              },
              {
                id: "runtime-role-contract-team-d",
                tournamentId: "runtime-role-contract-tournament",
                teamNumber: "902",
              },
            ],
          });
          await transaction.pairing.create({
            data: {
              id: "runtime-role-contract-pairing",
              tournamentId: "runtime-role-contract-tournament",
              roundNumber: 1,
              prosecutionId: "runtime-role-contract-team-p",
              defenseId: "runtime-role-contract-team-d",
            },
          });
          await transaction.ballot.create({
            data: {
              id: "runtime-role-contract-ballot",
              pairingId: "runtime-role-contract-pairing",
              judgeName: "Runtime Role Contract Judge",
              provenance: "ADMIN_PAPER",
              lifecycleStatus: "DRAFT",
              submitted: false,
              scores: {
                createMany: {
                  data: [
                    {
                      side: "P",
                      category: "opening",
                      slot: null,
                      value: 8,
                      comment: "Prosecution opening",
                    },
                    {
                      side: "D",
                      category: "opening",
                      slot: null,
                      value: 7,
                      comment: "Defense opening",
                    },
                  ],
                },
              },
            },
          });
          await transaction.ballot.update({
            where: { id: "runtime-role-contract-ballot" },
            data: {
              generalComments: "Updated inside rollback-only contract test",
              scores: {
                deleteMany: {},
                createMany: {
                  data: [
                    {
                      side: "P",
                      category: "opening",
                      slot: null,
                      value: 9,
                      comment: "Updated prosecution opening",
                    },
                    {
                      side: "D",
                      category: "opening",
                      slot: null,
                      value: 8,
                      comment: "Updated defense opening",
                    },
                  ],
                },
              },
            },
          });
          assert.equal(
            await transaction.score.count({
              where: { ballotId: "runtime-role-contract-ballot" },
            }),
            2
          );
          await transaction.score.deleteMany({
            where: { ballotId: "runtime-role-contract-ballot" },
          });
          await transaction.ballot.delete({
            where: { id: "runtime-role-contract-ballot" },
          });
          await transaction.pairing.delete({
            where: { id: "runtime-role-contract-pairing" },
          });
          throw new Error(rollbackMarker);
        }),
        new RegExp(rollbackMarker, "u")
      );

      await requireEmptyApplicationDatabase(database);
      await verifyPostgresqlRuntimeRoleTarget(database, target);
    } finally {
      await database.$disconnect();
    }
  }
);

