import assert from "node:assert/strict";
import test from "node:test";

import {
  isPostgresqlConcurrencyRunEnabled,
  PostgresqlConcurrencyTargetError,
  parsePostgresqlConcurrencyTarget,
  verifyPostgresqlConcurrencyTarget,
} from "./support/postgresql-concurrency-target";
import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";

const databaseName = "trialtab_concurrency_october";
const directHost = "ep-trialtab-concurrency.us-east-2.aws.neon.tech";
const pooledHost = "ep-trialtab-concurrency-pooler.us-east-2.aws.neon.tech";
const role = "trialtab_concurrency_runner";
const branchId = "br-trialtab-concurrency-12345678";
const runtimeUrl =
  `postgresql://${role}:runtime-secret@${pooledHost}/${databaseName}?sslmode=require&channel_binding=require`;
const directUrl =
  `postgresql://${role}:direct-secret@${directHost}/${databaseName}?sslmode=require&channel_binding=require`;

function authorizedEnvironment() {
  return {
    TRIALTAB_CONCURRENCY_DATABASE_URL: runtimeUrl,
    TRIALTAB_CONCURRENCY_DIRECT_URL: directUrl,
    TRIALTAB_CONCURRENCY_EXPECTED_DATABASE: databaseName,
    TRIALTAB_CONCURRENCY_EXPECTED_DIRECT_HOST: directHost,
    TRIALTAB_CONCURRENCY_EXPECTED_ROLE: role,
    TRIALTAB_CONCURRENCY_EXPECTED_BRANCH_ID: branchId,
    TRIALTAB_CONCURRENCY_EXPECTED_DATA_PARTITION: "beta",
    TRIALTAB_CONCURRENCY_CONFIRM_WRITES:
      `CONCURRENCY_TEST:${databaseName}@${branchId}`,
  };
}

test("concurrency targets require exact pooled, direct, role, branch, and partition authorization", () => {
  assert.deepEqual(parsePostgresqlConcurrencyTarget(authorizedEnvironment()), {
    branchId,
    dataPartition: "beta",
    databaseName,
    directHost,
    directUrl,
    role,
    runtimeUrl,
  });
});

test("concurrency execution is disabled only when every authorization variable is absent", () => {
  assert.equal(isPostgresqlConcurrencyRunEnabled({}), false);
  assert.equal(
    isPostgresqlConcurrencyRunEnabled(authorizedEnvironment()),
    true
  );
  assert.throws(
    () =>
      isPostgresqlConcurrencyRunEnabled({
        TRIALTAB_CONCURRENCY_DATABASE_URL: runtimeUrl,
      }),
    PostgresqlConcurrencyTargetError
  );
});

test("concurrency targets reject staging, production, old PoC, and ambiguous configuration", () => {
  const invalid = [
    {},
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_EXPECTED_DATABASE: "neondb",
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_EXPECTED_DATABASE: "trialtab_poc_schema_01",
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_EXPECTED_ROLE: "neondb_owner",
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_EXPECTED_BRANCH_ID: "main",
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_EXPECTED_DATA_PARTITION: "official",
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_CONFIRM_WRITES:
        `CONCURRENCY_TEST:${databaseName}@br-somewhere-else-12345678`,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DIRECT_URL: runtimeUrl,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DATABASE_URL: directUrl,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DIRECT_URL:
        `postgresql://${role}:secret@ep-other.us-east-2.aws.neon.tech/${databaseName}?sslmode=require`,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DIRECT_URL:
        `postgresql://${role}:secret@${directHost}/${databaseName}?sslmode=require`,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DATABASE_URL:
        `postgresql://${role}:secret@${pooledHost}/${databaseName}?sslmode=require`,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DATABASE_URL: `${runtimeUrl}&channel_binding=require`,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DATABASE_URL: `${runtimeUrl}&connect_timeout=10`,
    },
    {
      ...authorizedEnvironment(),
      TRIALTAB_CONCURRENCY_DATABASE_URL:
        `${runtimeUrl}&options=-c%20trialtab.data_partition%3Dbeta`,
    },
  ];

  for (const environment of invalid) {
    assert.throws(
      () => parsePostgresqlConcurrencyTarget(environment),
      PostgresqlConcurrencyTargetError
    );
  }
});

function identityComment(
  overrides: Partial<{
    databaseName: string;
    branchId: string;
    dataPartition: "official" | "beta";
  }> = {}
) {
  return createPostgresqlDatabaseIdentityComment({
    databaseName,
    branchId,
    dataPartition: "beta",
    ...overrides,
  });
}

test("live concurrency target verification requires one exact database identity comment", async () => {
  const target = parsePostgresqlConcurrencyTarget(authorizedEnvironment());
  let query = "";
  const verified = {
    async $queryRawUnsafe(sql: string) {
      query = sql;
      return [{
        database_name: databaseName,
        role_name: role,
        identity_marker: identityComment(),
      }];
    },
  };
  await assert.doesNotReject(() =>
    verifyPostgresqlConcurrencyTarget(verified, target)
  );
  assert.match(query, /shobj_description/u);
  assert.doesNotMatch(query, /pg_db_role_setting/u);

  for (const override of [
    { database_name: "neondb" },
    { role_name: "neondb_owner" },
    { identity_marker: null },
    { identity_marker: "not-json" },
    {
      identity_marker: identityComment({
        databaseName: "trialtab_concurrency_inherited",
      }),
    },
    {
      identity_marker: identityComment({
        branchId: "br-other-branch-12345678",
      }),
    },
    { identity_marker: identityComment({ dataPartition: "official" }) },
  ]) {
    await assert.rejects(
      verifyPostgresqlConcurrencyTarget(
        {
          async $queryRawUnsafe() {
            return [{
              database_name: databaseName,
              role_name: role,
              identity_marker: identityComment(),
              ...override,
            }];
          },
        },
        target
      ),
      PostgresqlConcurrencyTargetError
    );
  }
});

test("target verification does not infer client TLS from Neon proxy backend metadata", async () => {
  const target = parsePostgresqlConcurrencyTarget(authorizedEnvironment());
  const queries: string[] = [];

  await assert.doesNotReject(() =>
    verifyPostgresqlConcurrencyTarget(
      {
        async $queryRawUnsafe(query: string) {
          queries.push(query);
          return [{
            database_name: databaseName,
            role_name: role,
            identity_marker: identityComment(),
          }];
        },
      },
      target
    )
  );

  assert.equal(queries.length, 1);
  assert.doesNotMatch(queries[0], /pg_stat_ssl/u);
  assert.match(target.directUrl, /sslmode=require&channel_binding=require$/u);
  assert.match(target.runtimeUrl, /sslmode=require&channel_binding=require$/u);
});

test("concurrency target errors never disclose connection credentials", () => {
  const environment = authorizedEnvironment();
  environment.TRIALTAB_CONCURRENCY_DIRECT_URL =
    `postgresql://${role}:must-not-leak@localhost/${databaseName}?sslmode=require`;
  assert.throws(
    () => parsePostgresqlConcurrencyTarget(environment),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /must-not-leak|localhost|postgresql:/u);
      return true;
    }
  );
});
