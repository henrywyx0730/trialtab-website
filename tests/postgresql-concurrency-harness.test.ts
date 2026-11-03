import assert from "node:assert/strict";
import test from "node:test";

import {
  assertPostgresqlConcurrencyCatalogCounts,
  assertOwnedFixtureIds,
  connectPostgresqlConcurrencyParticipants,
  createPostgresqlConcurrencyRunScope,
  createTransactionBarrierDatabase,
  createTransactionDiagnostic,
  databaseErrorCode,
  databaseErrorDetails,
  DeterministicBarrier,
  ownedFixtureId,
  POSTGRESQL_CONCURRENCY_CATALOG_QUERY,
  POSTGRESQL_CONCURRENCY_SCENARIOS,
  POSTGRESQL_CONCURRENCY_TIMING,
  recordTransactionHttpOutcome,
  runEvidencePreservingScenario,
} from "./support/postgresql-concurrency-harness";

test("catalog verification separates application and Prisma migration indexes", () => {
  assert.match(
    POSTGRESQL_CONCURRENCY_CATALOG_QUERY,
    /"tablename" <> '_prisma_migrations'/u
  );
  assert.match(
    POSTGRESQL_CONCURRENCY_CATALOG_QUERY,
    /"tablename" = '_prisma_migrations'/u
  );
  const valid = {
    enum_count: BigInt(17),
    application_index_count: BigInt(51),
    migration_index_count: BigInt(1),
    foreign_key_count: BigInt(30),
    check_count: BigInt(38),
  };
  assert.doesNotThrow(() => assertPostgresqlConcurrencyCatalogCounts(valid));
  assert.throws(
    () =>
      assertPostgresqlConcurrencyCatalogCounts({
        ...valid,
        application_index_count: BigInt(52),
      }),
    /catalog is invalid/u
  );
  assert.throws(
    () =>
      assertPostgresqlConcurrencyCatalogCounts({
        ...valid,
        migration_index_count: BigInt(0),
      }),
    /catalog is invalid/u
  );
  assert.throws(
    () =>
      assertPostgresqlConcurrencyCatalogCounts({
        ...valid,
        migration_index_count: BigInt(2),
      }),
    /catalog is invalid/u
  );
});

test("the PostgreSQL concurrency matrix defines all ten required races", () => {
  assert.deepEqual(
    POSTGRESQL_CONCURRENCY_SCENARIOS.map(({ number }) => number),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );
  assert.equal(
    new Set(POSTGRESQL_CONCURRENCY_SCENARIOS.map(({ slug }) => slug)).size,
    10
  );
  for (const scenario of POSTGRESQL_CONCURRENCY_SCENARIOS) {
    for (const value of [
      scenario.initialState,
      scenario.operations,
      scenario.synchronizationPoint,
      scenario.permittedOutcomes,
      scenario.forbiddenStates,
      scenario.finalInvariants,
      scenario.retryExpectation,
      scenario.cleanupOwnership,
    ]) {
      assert.ok(
        value.length > 20,
        `${scenario.slug} must document its executable contract`
      );
    }
  }
});

test("the artificial barrier expires before the test-only transaction budget", () => {
  assert.ok(
    POSTGRESQL_CONCURRENCY_TIMING.barrierTimeoutMs <
      POSTGRESQL_CONCURRENCY_TIMING.transactionTimeoutMs
  );
  assert.ok(
    POSTGRESQL_CONCURRENCY_TIMING.transactionMaxWaitMs <
      POSTGRESQL_CONCURRENCY_TIMING.transactionTimeoutMs
  );
});

test("deterministic barriers release only after unique participants arrive", async () => {
  const barrier = new DeterministicBarrier(2, 1_000);
  let firstReleased = false;
  const first = barrier.wait("first").then(() => {
    firstReleased = true;
  });
  await Promise.resolve();
  assert.equal(firstReleased, false);
  await Promise.all([first, barrier.wait("second")]);
  assert.equal(firstReleased, true);
  await barrier.wait("retry-after-release");
});

test("deterministic barriers reject duplicate participants and bounded timeouts", async () => {
  const duplicate = new DeterministicBarrier(2, 1_000);
  const first = duplicate.wait("same");
  await assert.rejects(duplicate.wait("same"), /participant is invalid/u);
  await assert.rejects(first, /participant is invalid/u);

  const timeout = new DeterministicBarrier(2, 20);
  await assert.rejects(timeout.wait("only"), /timed out/u);
});

test("the transaction wrapper pauses before first write and records isolation and codes", async () => {
  const events: string[] = [];
  const barrier = new DeterministicBarrier(2, 1_000);
  type RecordTransaction = {
    record: {
      findUnique(): Promise<null>;
      create(): Promise<{ id: string }>;
    };
  };
  const makeDatabase = (label: string, code?: string) => ({
    async $transaction(
      operation: (transaction: RecordTransaction) => Promise<unknown>,
      options?: { isolationLevel?: string }
    ) {
      events.push(`${label}:transaction:${options?.isolationLevel}`);
      return operation({
        record: {
          async findUnique() {
            events.push(`${label}:read`);
            return null;
          },
          async create() {
            events.push(`${label}:write`);
            if (code) throw Object.assign(new Error("sanitized"), { code });
            return { id: label };
          },
        },
      });
    },
  });
  const diagnostics = [
    createTransactionDiagnostic("a"),
    createTransactionDiagnostic("b"),
  ];
  const databases = [
    createTransactionBarrierDatabase({
      database: makeDatabase("a"),
      barrier,
      label: "a",
      diagnostic: diagnostics[0],
    }),
    createTransactionBarrierDatabase({
      database: makeDatabase("b", "P2034"),
      barrier,
      label: "b",
      diagnostic: diagnostics[1],
    }),
  ];
  const results = await Promise.allSettled(
    databases.map((database) =>
      database.$transaction(
        async (transaction) => {
          await transaction.record.findUnique();
          return transaction.record.create();
        },
        { isolationLevel: "Serializable" }
      )
    )
  );
  assert.deepEqual(
    results.map(({ status }) => status).sort(),
    ["fulfilled", "rejected"]
  );
  assert.deepEqual(diagnostics[0].isolationLevels, ["Serializable"]);
  assert.deepEqual(diagnostics[1].errorCodes, ["P2034"]);
  assert.deepEqual(diagnostics[1].errorFamilies, ["serialization-conflict"]);
  assert.deepEqual(
    diagnostics[0].events.map(({ stage }) => stage),
    [
      "transaction-acquisition-start",
      "transaction-callback-entry",
      "authoritative-reads-complete",
      "barrier-entry",
      "barrier-release",
      "first-write-start",
      "first-write-complete",
      "transaction-callback-complete",
      "transaction-committed",
    ]
  );
  assert.deepEqual(
    diagnostics[1].events.map(({ stage }) => stage),
    [
      "transaction-acquisition-start",
      "transaction-callback-entry",
      "authoritative-reads-complete",
      "barrier-entry",
      "barrier-release",
      "first-write-start",
      "transaction-rolled-back",
    ]
  );
  assert.ok(
    diagnostics.flatMap(({ events }) => events).every(({ elapsedMs }) => elapsedMs >= 0)
  );
  assert.ok(events.indexOf("a:read") < events.indexOf("a:write"));
  assert.ok(events.indexOf("b:read") < events.indexOf("b:write"));
});

test("the transaction wrapper can synchronize after an authoritative read", async () => {
  const barrier = new DeterministicBarrier(2, 1_000);
  const events: string[] = [];
  type ReadTransaction = {
    judge: { findUnique(): Promise<{ id: string }> };
    membership: { deleteMany(): Promise<{ count: number }> };
  };
  const run = (label: string) => {
    const diagnostic = createTransactionDiagnostic(label);
    const database = createTransactionBarrierDatabase({
      database: {
        async $transaction(operation: (transaction: ReadTransaction) => Promise<unknown>) {
          return operation({
            judge: {
              async findUnique() {
                events.push(`${label}:read`);
                return { id: label };
              },
            },
            membership: {
              async deleteMany() {
                events.push(`${label}:write`);
                return { count: 1 };
              },
            },
          });
        },
      },
      barrier,
      label,
      diagnostic,
      synchronizationPoint: {
        kind: "delegate-operation",
        delegate: "judge",
        operation: "findUnique",
        phase: "after",
      },
    });
    return database.$transaction(async (transaction) => {
      await transaction.judge.findUnique();
      return transaction.membership.deleteMany();
    });
  };

  await Promise.all([run("first"), run("second")]);
  assert.ok(events.indexOf("first:read") < events.indexOf("first:write"));
  assert.ok(events.indexOf("second:read") < events.indexOf("second:write"));
});

test("database errors are sanitized through nested Prisma and SQLSTATE causes", () => {
  assert.equal(databaseErrorCode({ code: "P2034" }), "P2034");
  assert.equal(databaseErrorCode({ cause: { sqlState: "40001" } }), "40001");
  assert.deepEqual(
    databaseErrorDetails({
      meta: {
        driverAdapterError: {
          cause: {
            kind: "TransactionWriteConflict",
            originalCode: "40001",
            originalMessage: "must remain private",
          },
        },
      },
    }),
    { family: "serialization-conflict", codes: ["40001"] }
  );
  assert.deepEqual(
    databaseErrorDetails({
      error: { user_facing_error: { error_code: "P2028" } },
    }),
    { family: "transaction-timeout", codes: ["P2028"] }
  );
  assert.equal(databaseErrorCode(new Error("credential-bearing text")), null);
});

test("transaction diagnostics retain nested errors and final HTTP mapping", async () => {
  const diagnostic = createTransactionDiagnostic("nested-commit-error");
  const barrier = new DeterministicBarrier(1, 1_000);
  await barrier.wait("pre-released");
  const database = createTransactionBarrierDatabase({
    database: {
      async $transaction(
        operation: (transaction: object) => Promise<unknown>,
        options?: { isolationLevel?: string }
      ) {
        void options;
        await operation({});
        throw {
          meta: {
            driverAdapterError: {
              cause: {
                kind: "TransactionWriteConflict",
                originalCode: "40001",
                originalMessage: "must remain private",
              },
            },
          },
        };
      },
    },
    barrier,
    label: "nested-commit-error",
    diagnostic,
  });

  await assert.rejects(
    database.$transaction(async () => ({ ok: true }), {
      isolationLevel: "Serializable",
    })
  );
  recordTransactionHttpOutcome(diagnostic, {
    status: 503,
    error: "SERVICE_UNAVAILABLE",
  });

  assert.deepEqual(diagnostic.errorCodes, ["40001"]);
  assert.deepEqual(diagnostic.errorFamilies, ["serialization-conflict"]);
  assert.deepEqual(
    diagnostic.events.map(({ stage }) => stage),
    [
      "transaction-acquisition-start",
      "transaction-callback-entry",
      "transaction-callback-complete",
      "transaction-commit-failed",
      "http-response",
    ]
  );
  const failed = diagnostic.events.find(
    ({ stage }) => stage === "transaction-commit-failed"
  );
  assert.deepEqual(failed?.errorCodes, ["40001"]);
  assert.equal(failed?.retryableSerializable, true);
  const response = diagnostic.events.at(-1);
  assert.equal(response?.httpStatus, 503);
  assert.equal(response?.httpError, "SERVICE_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(diagnostic), /must remain private/u);
});

test("race participants finish independent connection startup before transactions begin", async () => {
  const events: string[] = [];
  const releases: Array<() => void> = [];
  const databases = ["first", "second"].map((label) => ({
    async $connect() {
      events.push(`${label}:connect-start`);
      await new Promise<void>((resolve) => releases.push(resolve));
      events.push(`${label}:connect-complete`);
    },
    async $disconnect() {
      events.push(`${label}:disconnect`);
    },
  }));

  let connected = false;
  const preparation = connectPostgresqlConcurrencyParticipants(databases).then(() => {
    connected = true;
  });
  await Promise.resolve();

  assert.deepEqual(events, ["first:connect-start", "second:connect-start"]);
  assert.equal(connected, false);
  releases[0]();
  await Promise.resolve();
  assert.equal(connected, false);
  releases[1]();
  await preparation;
  assert.equal(connected, true);
  assert.deepEqual(events, [
    "first:connect-start",
    "second:connect-start",
    "first:connect-complete",
    "second:connect-complete",
  ]);
});

test("participant startup failure disconnects every independently created client", async () => {
  const disconnected: string[] = [];
  const databases = [
    {
      async $connect() {},
      async $disconnect() {
        disconnected.push("connected-client");
      },
    },
    {
      async $connect() {
        throw Object.assign(new Error("sanitized startup failure"), {
          code: "P1001",
        });
      },
      async $disconnect() {
        disconnected.push("failed-client");
      },
    },
  ];

  await assert.rejects(
    connectPostgresqlConcurrencyParticipants(databases),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P1001"
  );
  assert.deepEqual(disconnected.sort(), ["connected-client", "failed-client"]);
});

test("run-scoped cleanup rejects foreign IDs and preserves evidence after failure", async () => {
  const scope = createPostgresqlConcurrencyRunScope("cleanup");
  const owned = ownedFixtureId(scope, "judge");
  assert.doesNotThrow(() => assertOwnedFixtureIds(scope, [owned]));
  assert.throws(
    () => assertOwnedFixtureIds(scope, [owned, "foreign-row"]),
    /unowned ID/u
  );

  let cleanupCalls = 0;
  let preserved: string | null = null;
  await assert.rejects(
    runEvidencePreservingScenario({
      scope,
      execute: async () => {
        throw new Error("assertion failure");
      },
      cleanup: async () => {
        cleanupCalls += 1;
      },
      onPreserved(value) {
        preserved = value;
      },
    }),
    /assertion failure/u
  );
  assert.equal(cleanupCalls, 0);
  assert.equal(preserved, scope);
});

test("successful evidence-preserving scenarios clean only after assertions finish", async () => {
  const order: string[] = [];
  const result = await runEvidencePreservingScenario({
    scope: createPostgresqlConcurrencyRunScope("success"),
    execute: async () => {
      order.push("assertions");
      return 42;
    },
    cleanup: async () => {
      order.push("cleanup");
    },
  });
  assert.equal(result, 42);
  assert.deepEqual(order, ["assertions", "cleanup"]);
});
