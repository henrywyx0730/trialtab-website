import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresqlConcurrencyTargetError,
  parsePostgresqlConcurrencyTarget,
  verifyPostgresqlConcurrencyTarget,
} from "./support/postgresql-concurrency-target";

const databaseName = "trialtab_concurrency_october";
const directHost = "ep-trialtab-concurrency.us-east-2.aws.neon.tech";
const pooledHost = "ep-trialtab-concurrency-pooler.us-east-2.aws.neon.tech";
const role = "trialtab_concurrency_runner";
const branchId = "br-trialtab-concurrency-12345678";
const runtimeUrl =
  `postgresql://${role}:runtime-secret@${pooledHost}/${databaseName}?sslmode=require`;
const directUrl =
  `postgresql://${role}:direct-secret@${directHost}/${databaseName}?sslmode=require`;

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

test("live concurrency target verification requires database-owned branch and partition markers", async () => {
  const target = parsePostgresqlConcurrencyTarget(authorizedEnvironment());
  const verified = {
    async $queryRawUnsafe() {
      return [{
        database_name: databaseName,
        role_name: role,
        branch_id: branchId,
        branch_marker_count: 1,
        data_partition: "beta",
        partition_marker_count: 1,
      }];
    },
  };
  await assert.doesNotReject(() =>
    verifyPostgresqlConcurrencyTarget(verified, target)
  );

  for (const override of [
    { database_name: "neondb" },
    { role_name: "neondb_owner" },
    { branch_id: "br-other-branch-12345678" },
    { branch_marker_count: 0 },
    { data_partition: "official" },
    { partition_marker_count: 2 },
  ]) {
    await assert.rejects(
      verifyPostgresqlConcurrencyTarget(
        {
          async $queryRawUnsafe() {
            return [{
              database_name: databaseName,
              role_name: role,
              branch_id: branchId,
              branch_marker_count: 1,
              data_partition: "beta",
              partition_marker_count: 1,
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
