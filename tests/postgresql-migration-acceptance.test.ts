// Synthetic tests for the PostgreSQL migration acceptance harness. These
// exercise the target guard, snapshot comparison, and runtime ACL without any
// database connection. No real credential or endpoint is present.

import assert from "node:assert/strict";
import test from "node:test";

import {
  EXPECTED_POST_MIGRATION_TABLES,
  EXPECTED_PRE_MIGRATION_TABLES,
  MIGRATION_ACCEPTANCE_ERROR_CATEGORIES,
  MIGRATION_ACCEPTANCE_STAGES,
  MigrationAcceptanceError,
  MigrationAcceptanceDiagnosticError,
  NEW_MIGRATION_TABLE,
  assertMigrationBackfillAcceptance,
  assertMigrationCatalogAcceptance,
  assertMigrationAcceptance,
  assertRuntimeGrantAcl,
  applyRuntimeGrantAcl,
  formatMigrationAcceptanceFailure,
  migrationEnvironmentForTarget,
  prepareSyntheticFixtures,
  requiredRolesCovered,
  resolveMigrationAcceptanceTarget,
  runGuardedMigration,
  runMigrationAcceptanceCli,
  runMigrationAcceptanceStage,
  verifyEffectiveRuntimePrivileges,
  verifyBranchParentViaNeonApi,
  type MigrationAcceptanceStage,
  type MigrationSnapshot,
} from "../scripts/postgresql/migration-acceptance";

const childBranchId = "br-migration-acceptance-123456";
const childHost = "ep-child-clearance.us-east-1.aws.neon.tech";

function acceptanceEnvironment(overrides: Record<string, string | undefined> = {}) {
  return {
    TRIALTAB_MIGRATION_ACCEPTANCE_BRANCH_ID: childBranchId,
    TRIALTAB_MIGRATION_ACCEPTANCE_PARENT_BRANCH_ID: "br-sweet-bonus-b8zw7grz",
    TRIALTAB_MIGRATION_ACCEPTANCE_PROJECT_ID: "broad-water-07781056",
    TRIALTAB_MIGRATION_ACCEPTANCE_NEON_API_KEY: "synthetic-neon-api-key",
    TRIALTAB_MIGRATION_ACCEPTANCE_HOST: childHost,
    TRIALTAB_MIGRATION_ACCEPTANCE_DATABASE: "neondb",
    TRIALTAB_MIGRATION_ACCEPTANCE_PARTITION: "beta",
    TRIALTAB_MIGRATION_ACCEPTANCE_ROLE: "neondb_owner",
    TRIALTAB_MIGRATION_ACCEPTANCE_RUNTIME_ROLE: "trialtab_beta_runtime_01",
    TRIALTAB_MIGRATION_ACCEPTANCE_DIRECT_URL:
      `postgresql://neondb_owner:synthetic@${childHost}/neondb?sslmode=require`,
    TRIALTAB_MIGRATION_ACCEPTANCE_CONFIRM: `ACCEPTANCE:neondb@${childBranchId}`,
    TRIALTAB_MIGRATION_ACCEPTANCE_PARENT_CONFIRM:
      `PARENT:${childBranchId}:br-sweet-bonus-b8zw7grz`,
    ...overrides,
  };
}

function preSnapshot(): MigrationSnapshot {
  const tableCounts = Object.fromEntries(
    EXPECTED_PRE_MIGRATION_TABLES.map((table, index) => [table, index + 1])
  );
  return {
    tableCounts,
    memberships: [
      { id: "m-admin", userId: "u-admin", tournamentId: "t-1", role: "ADMIN" },
      { id: "m-judge", userId: "u-judge", tournamentId: "t-1", role: "JUDGE" },
      {
        id: "m-participant",
        userId: "u-participant",
        tournamentId: "t-1",
        role: "PARTICIPANT",
      },
    ],
    migrationNames: ["0001_complete_foundation"],
    roleGrants: [],
  };
}

function acceptedPostSnapshot(pre: MigrationSnapshot): MigrationSnapshot {
  return {
    tableCounts: {
      ...pre.tableCounts,
      [NEW_MIGRATION_TABLE]: pre.memberships.length,
    },
    memberships: pre.memberships,
    migrationNames: ["0001_complete_foundation", "0002_add_tournament_role_grants"],
    roleGrants: pre.memberships.map(({ id, role }) => ({
      membershipId: id,
      role,
    })),
  };
}

test("acceptance target accepts the exact new child branch and Beta partition", () => {
  const target = resolveMigrationAcceptanceTarget(acceptanceEnvironment());
  assert.equal(target.branchId, childBranchId);
  assert.equal(target.directHost, childHost);
  assert.equal(target.databaseName, "neondb");
  assert.equal(target.dataPartition, "beta");
  assert.equal(target.role, "neondb_owner");
  assert.equal(target.runtimeRole, "trialtab_beta_runtime_01");
});

test("acceptance target requires the exact runtime ACL role", () => {
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_RUNTIME_ROLE: "neondb_owner",
        })
      ),
    MigrationAcceptanceError
  );
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_RUNTIME_ROLE: undefined,
        })
      ),
    MigrationAcceptanceError
  );
});

test("acceptance target rejects the Persistent Beta branch", () => {
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_BRANCH_ID: "br-sweet-bonus-b8zw7grz",
          TRIALTAB_MIGRATION_ACCEPTANCE_CONFIRM:
            "ACCEPTANCE:neondb@br-sweet-bonus-b8zw7grz",
        })
      ),
    MigrationAcceptanceError
  );
});

test("acceptance target rejects the previous disposable branch", () => {
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_BRANCH_ID: "br-cold-brook-b8fp04vp",
          TRIALTAB_MIGRATION_ACCEPTANCE_CONFIRM:
            "ACCEPTANCE:neondb@br-cold-brook-b8fp04vp",
        })
      ),
    MigrationAcceptanceError
  );
});

test("acceptance target rejects Official partition and non-neondb database", () => {
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_PARTITION: "official",
        })
      ),
    MigrationAcceptanceError
  );
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_DATABASE: "otherdb",
        })
      ),
    MigrationAcceptanceError
  );
});

test("acceptance target fails closed on missing variables and mismatched confirmation", () => {
  assert.throws(() => resolveMigrationAcceptanceTarget({}), MigrationAcceptanceError);
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({ TRIALTAB_MIGRATION_ACCEPTANCE_CONFIRM: "wrong" })
      ),
    MigrationAcceptanceError
  );
});

test("acceptance target rejects pooled hosts and non-TLS URLs", () => {
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_HOST: "ep-child-pooler.us-east-1.aws.neon.tech",
        })
      ),
    MigrationAcceptanceError
  );
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_DIRECT_URL:
            `postgresql://neondb_owner:synthetic@${childHost}/neondb`,
        })
      ),
    MigrationAcceptanceError
  );
});

test("migrationEnvironmentForTarget reuses the guarded workflow variables", () => {
  const target = resolveMigrationAcceptanceTarget(acceptanceEnvironment());
  const environment = migrationEnvironmentForTarget(target);
  assert.equal(environment.TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID, childBranchId);
  assert.equal(environment.TRIALTAB_POSTGRES_EXPECTED_HOST, childHost);
  assert.equal(environment.TRIALTAB_POSTGRES_EXPECTED_DATABASE, "neondb");
  assert.equal(environment.TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION, "beta");
  assert.equal(environment.TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT, "staging");
  assert.equal(
    environment.TRIALTAB_POSTGRES_MIGRATION_CONFIRM,
    `staging:neondb@${childHost}`
  );
});

test("acceptance passes when history, counts, and grants are preserved", () => {
  const pre = preSnapshot();
  assert.doesNotThrow(() =>
    assertMigrationAcceptance(pre, acceptedPostSnapshot(pre))
  );
});

test("acceptance rejects a changed legacy table count", () => {
  const pre = preSnapshot();
  const post = acceptedPostSnapshot(pre);
  assert.throws(
    () =>
      assertMigrationAcceptance(pre, {
        ...post,
        tableCounts: { ...post.tableCounts, Ballot: post.tableCounts.Ballot + 1 },
      }),
    MigrationAcceptanceError
  );
});

test("acceptance rejects a missing or wrong-role grant", () => {
  const pre = preSnapshot();
  assert.throws(
    () =>
      assertMigrationAcceptance(pre, {
        ...acceptedPostSnapshot(pre),
        roleGrants: [],
      }),
    MigrationAcceptanceError
  );
  assert.throws(
    () =>
      assertMigrationAcceptance(pre, {
        ...acceptedPostSnapshot(pre),
        roleGrants: [
          { membershipId: "m-admin", role: "JUDGE" },
          { membershipId: "m-judge", role: "JUDGE" },
          { membershipId: "m-participant", role: "PARTICIPANT" },
        ],
      }),
    MigrationAcceptanceError
  );
});

test("acceptance rejects extra or duplicate grants", () => {
  const pre = preSnapshot();
  assert.throws(
    () =>
      assertMigrationAcceptance(pre, {
        ...acceptedPostSnapshot(pre),
        roleGrants: [
          ...acceptedPostSnapshot(pre).roleGrants,
          { membershipId: "m-extra", role: "ADMIN" },
        ],
      }),
    MigrationAcceptanceError
  );
  assert.throws(
    () =>
      assertMigrationAcceptance(pre, {
        ...acceptedPostSnapshot(pre),
        roleGrants: [
          { membershipId: "m-admin", role: "ADMIN" },
          { membershipId: "m-admin", role: "ADMIN" },
          { membershipId: "m-judge", role: "JUDGE" },
        ],
      }),
    MigrationAcceptanceError
  );
});

test("acceptance rejects a missing 0002 migration record", () => {
  const pre = preSnapshot();
  assert.throws(
    () =>
      assertMigrationAcceptance(pre, {
        ...acceptedPostSnapshot(pre),
        migrationNames: ["0001_complete_foundation"],
      }),
    MigrationAcceptanceError
  );
});

test("runtime ACL allows only SELECT, INSERT, DELETE on TournamentRoleGrant", () => {
  assert.doesNotThrow(() =>
    assertRuntimeGrantAcl({
      [NEW_MIGRATION_TABLE]: ["SELECT", "INSERT", "DELETE"],
    })
  );
  for (const extra of [
    "UPDATE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
    "MAINTAIN",
  ]) {
    assert.throws(
      () =>
        assertRuntimeGrantAcl({
          [NEW_MIGRATION_TABLE]: ["SELECT", "INSERT", "DELETE", extra],
        }),
      MigrationAcceptanceError
    );
  }
  assert.throws(() => assertRuntimeGrantAcl({}), MigrationAcceptanceError);
});

test("runtime ACL application is atomic and targets only the runtime role", async () => {
  const target = resolveMigrationAcceptanceTarget(acceptanceEnvironment());
  const statements: string[] = [];
  let transactions = 0;

  await applyRuntimeGrantAcl(
    {
      async $transaction(operation) {
        transactions += 1;
        return operation({
          async $executeRawUnsafe(query) {
            statements.push(query);
            return 0;
          },
        });
      },
    },
    target
  );

  assert.equal(transactions, 1);
  assert.equal(statements.length, 2);
  for (const statement of statements) {
    assert.match(statement, /"trialtab_beta_runtime_01"/u);
    assert.doesNotMatch(statement, /"neondb_owner"/u);
  }
  assert.match(statements[0] ?? "", /^GRANT SELECT, INSERT, DELETE/u);
  assert.match(
    statements[1] ?? "",
    /^REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN/u
  );
});

test("runtime ACL verification parameterizes the runtime role and table identity", async () => {
  const target = resolveMigrationAcceptanceTarget(acceptanceEnvironment());
  let capturedQuery = "";
  let capturedValues: readonly unknown[] = [];

  await verifyEffectiveRuntimePrivileges(
    {
      async $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T> {
        capturedQuery = query;
        capturedValues = values;
        return [
          { privilege: "SELECT", granted: true },
          { privilege: "INSERT", granted: true },
          { privilege: "DELETE", granted: true },
          { privilege: "UPDATE", granted: false },
          { privilege: "TRUNCATE", granted: false },
          { privilege: "REFERENCES", granted: false },
          { privilege: "TRIGGER", granted: false },
          { privilege: "MAINTAIN", granted: false },
        ] as T;
      },
    },
    target
  );

  assert.match(capturedQuery, /has_table_privilege\(\$1, \$2,/u);
  assert.deepEqual(capturedValues, [
    "trialtab_beta_runtime_01",
    'public."TournamentRoleGrant"',
  ]);
  assert.doesNotMatch(capturedQuery, /trialtab_beta_runtime_01|neondb_owner/u);
});

test("post-migration table list is the pre list plus the new table", () => {
  assert.equal(EXPECTED_PRE_MIGRATION_TABLES.length, 23);
  assert.equal(EXPECTED_POST_MIGRATION_TABLES.length, 24);
  assert.deepEqual(
    [...EXPECTED_POST_MIGRATION_TABLES].sort(),
    [...EXPECTED_PRE_MIGRATION_TABLES, NEW_MIGRATION_TABLE].sort()
  );
});

test("acceptance target rejects an unknown parent branch and a mismatched parent confirmation", () => {
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_PARENT_BRANCH_ID: "br-unknown-parent-0000",
        })
      ),
    MigrationAcceptanceError
  );
  assert.throws(
    () =>
      resolveMigrationAcceptanceTarget(
        acceptanceEnvironment({
          TRIALTAB_MIGRATION_ACCEPTANCE_PARENT_CONFIRM: "PARENT:wrong:wrong",
        })
      ),
    MigrationAcceptanceError
  );
});

test("requiredRolesCovered distinguishes complete from incomplete legacy coverage", () => {
  assert.equal(
    requiredRolesCovered([
      { id: "a", userId: "u1", tournamentId: "t", role: "ADMIN" },
      { id: "b", userId: "u2", tournamentId: "t", role: "JUDGE" },
      { id: "c", userId: "u3", tournamentId: "t", role: "PARTICIPANT" },
    ]),
    true
  );
  assert.equal(
    requiredRolesCovered([
      { id: "a", userId: "u1", tournamentId: "t", role: "ADMIN" },
    ]),
    false
  );
  assert.equal(requiredRolesCovered([]), false);
});

test("acceptance rejects an empty membership set (empty backfill proves nothing)", () => {
  const pre: MigrationSnapshot = {
    tableCounts: Object.fromEntries(
      EXPECTED_PRE_MIGRATION_TABLES.map((table) => [table, 0])
    ),
    memberships: [],
    migrationNames: ["0001_complete_foundation"],
    roleGrants: [],
  };
  assert.throws(
    () => assertMigrationAcceptance(pre, acceptedPostSnapshot(pre)),
    MigrationAcceptanceError
  );
});

test("verifyBranchParentViaNeonApi accepts the exact parent from Neon metadata", async () => {
  await assert.doesNotReject(() =>
    verifyBranchParentViaNeonApi(
      {
        projectId: "broad-water-07781056",
        apiKey: "synthetic",
        branchId: childBranchId,
        expectedParentId: "br-sweet-bonus-b8zw7grz",
      },
      (async () =>
        new Response(
          JSON.stringify({
            branch: {
              id: childBranchId,
              parent_id: "br-sweet-bonus-b8zw7grz",
            },
          }),
          { status: 200 }
        )) as unknown as typeof fetch
    )
  );
});

test("verifyBranchParentViaNeonApi fails closed on wrong parent, wrong branch, or API failure", async () => {
  const wrongParent = (async () =>
    new Response(
      JSON.stringify({
        branch: { id: childBranchId, parent_id: "br-other-00000000" },
      }),
      { status: 200 }
    )) as unknown as typeof fetch;
  await assert.rejects(
    () =>
      verifyBranchParentViaNeonApi(
        {
          projectId: "p",
          apiKey: "k",
          branchId: childBranchId,
          expectedParentId: "br-sweet-bonus-b8zw7grz",
        },
        wrongParent
      ),
    MigrationAcceptanceError
  );

  const wrongBranch = (async () =>
    new Response(
      JSON.stringify({
        branch: {
          id: "br-other-00000000",
          parent_id: "br-sweet-bonus-b8zw7grz",
        },
      }),
      { status: 200 }
    )) as unknown as typeof fetch;
  await assert.rejects(
    () =>
      verifyBranchParentViaNeonApi(
        {
          projectId: "p",
          apiKey: "k",
          branchId: childBranchId,
          expectedParentId: "br-sweet-bonus-b8zw7grz",
        },
        wrongBranch
      ),
    MigrationAcceptanceError
  );

  const apiFailure = (async () =>
    new Response("{}", { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    () =>
      verifyBranchParentViaNeonApi(
        {
          projectId: "p",
          apiKey: "k",
          branchId: childBranchId,
          expectedParentId: "br-sweet-bonus-b8zw7grz",
        },
        apiFailure
      ),
    MigrationAcceptanceError
  );
});

test("verifyBranchParentViaNeonApi rejects missing or malformed branch envelopes", async () => {
  const malformedBodies: unknown[] = [
    {},
    { id: childBranchId, parent_id: "br-sweet-bonus-b8zw7grz" },
    { branch: null },
    { branch: [] },
    { branch: {} },
    { branch: { id: 42, parent_id: "br-sweet-bonus-b8zw7grz" } },
    { branch: { id: childBranchId, parent_id: 42 } },
  ];

  for (const body of malformedBodies) {
    await assert.rejects(
      () =>
        verifyBranchParentViaNeonApi(
          {
            projectId: "p",
            apiKey: "k",
            branchId: childBranchId,
            expectedParentId: "br-sweet-bonus-b8zw7grz",
          },
          (async () => Response.json(body)) as typeof fetch
        ),
      MigrationAcceptanceError
    );
  }
});

async function capturedFailure(
  stage: MigrationAcceptanceStage,
  persistentWritesMayHaveOccurred: boolean,
  error: unknown = new Error("synthetic failure")
) {
  try {
    await runMigrationAcceptanceStage(
      stage,
      persistentWritesMayHaveOccurred,
      async () => {
        throw error;
      }
    );
  } catch (caught) {
    assert.ok(caught instanceof MigrationAcceptanceDiagnosticError);
    return caught;
  }
  assert.fail("Expected a stage diagnostic failure.");
}

test("diagnostic stages are stable and allowlisted", () => {
  assert.deepEqual(MIGRATION_ACCEPTANCE_STAGES, [
    "CONFIG_INVALID",
    "NEON_PARENT_VERIFICATION_FAILED",
    "DATABASE_CONNECT_FAILED",
    "INHERITED_MARKER_MISMATCH",
    "PRE_SNAPSHOT_FAILED",
    "FIXTURE_PREPARATION_FAILED",
    "CHILD_MARKER_UPDATE_FAILED",
    "GUARDED_MIGRATION_FAILED",
    "RUNTIME_ACL_APPLY_FAILED",
    "RUNTIME_ACL_VERIFY_FAILED",
    "BACKFILL_VERIFICATION_FAILED",
    "CATALOG_VERIFICATION_FAILED",
    "POSTFLIGHT_FAILED",
  ]);
  assert.deepEqual(MIGRATION_ACCEPTANCE_ERROR_CATEGORIES, [
    "CONFIGURATION",
    "AUTHENTICATION",
    "TIMEOUT",
    "CONNECTIVITY",
    "UPSTREAM_RESPONSE",
    "IDENTITY_MISMATCH",
    "READ_FAILED",
    "TRANSACTION_FAILED",
    "WRITE_FAILED",
    "SUBPROCESS_FAILED",
    "AUTHORIZATION_MISMATCH",
    "BACKFILL_MISMATCH",
    "CATALOG_MISMATCH",
    "UNKNOWN",
  ]);
});

test("missing configuration reports CONFIG_INVALID and exits non-zero", async () => {
  let output = "";
  const exitCode = await runMigrationAcceptanceCli(
    () =>
      runMigrationAcceptanceStage("CONFIG_INVALID", false, () => {
        resolveMigrationAcceptanceTarget({});
      }),
    (message) => {
      output += message;
    }
  );
  assert.equal(exitCode, 1);
  assert.match(output, /stage=CONFIG_INVALID/u);
  assert.match(output, /category=CONFIGURATION/u);
  assert.match(output, /persistent_writes=not-indicated/u);
});

test("Neon 401, timeout, and wrong parent share a safe parent-verification stage", async () => {
  const cases: Array<{
    category: string;
    fetchImpl: typeof fetch;
  }> = [
    {
      category: "AUTHENTICATION",
      fetchImpl: (async () =>
        new Response("unauthorized", { status: 401 })) as typeof fetch,
    },
    {
      category: "TIMEOUT",
      fetchImpl: (async () => {
        throw Object.assign(new Error("synthetic-api-key timeout"), {
          cause: { code: "ETIMEDOUT" },
        });
      }) as typeof fetch,
    },
    {
      category: "IDENTITY_MISMATCH",
      fetchImpl: (async () =>
        Response.json({
          branch: {
            id: childBranchId,
            parent_id: "br-wrong-parent-000000",
          },
        })) as typeof fetch,
    },
  ];
  for (const { category, fetchImpl } of cases) {
    const failure = await (async () => {
      try {
        await runMigrationAcceptanceStage(
          "NEON_PARENT_VERIFICATION_FAILED",
          false,
          () =>
            verifyBranchParentViaNeonApi(
              {
                projectId: "synthetic-project",
                apiKey: "synthetic-api-key",
                branchId: childBranchId,
                expectedParentId: "br-sweet-bonus-b8zw7grz",
              },
              fetchImpl
            )
        );
      } catch (error) {
        assert.ok(error instanceof MigrationAcceptanceDiagnosticError);
        return error;
      }
      assert.fail("Expected Neon parent verification to fail.");
    })();
    const message = formatMigrationAcceptanceFailure(failure);
    assert.match(message, /stage=NEON_PARENT_VERIFICATION_FAILED/u);
    assert.match(message, new RegExp(`category=${category}`, "u"));
    assert.doesNotMatch(message, /synthetic-api-key|unauthorized|timeout/u);
  }
});

test("connection, marker, migration, ACL, and postflight failures retain their exact stages", async () => {
  for (const stage of [
    "DATABASE_CONNECT_FAILED",
    "INHERITED_MARKER_MISMATCH",
    "GUARDED_MIGRATION_FAILED",
    "RUNTIME_ACL_APPLY_FAILED",
    "RUNTIME_ACL_VERIFY_FAILED",
    "POSTFLIGHT_FAILED",
  ] as const) {
    const writes = ![
      "DATABASE_CONNECT_FAILED",
      "INHERITED_MARKER_MISMATCH",
    ].includes(stage);
    const failure = await capturedFailure(stage, writes);
    assert.equal(failure.failure.stage, stage);
    assert.equal(failure.failure.persistentWritesMayHaveOccurred, writes);
  }
});

test("a guarded migration subprocess failure is sanitized and not retried", async () => {
  let invocations = 0;
  const failure = await (async () => {
    try {
      await runMigrationAcceptanceStage(
        "GUARDED_MIGRATION_FAILED",
        true,
        () =>
          runGuardedMigration(
            { TRIALTAB_POSTGRES_DIRECT_URL: "synthetic-secret-url" },
            async () => {
              invocations += 1;
              return 1;
            }
          )
      );
    } catch (error) {
      assert.ok(error instanceof MigrationAcceptanceDiagnosticError);
      return error;
    }
    assert.fail("Expected guarded migration failure.");
  })();
  assert.equal(invocations, 1);
  const message = formatMigrationAcceptanceFailure(failure);
  assert.match(message, /stage=GUARDED_MIGRATION_FAILED/u);
  assert.match(message, /category=SUBPROCESS_FAILED/u);
  assert.doesNotMatch(message, /synthetic-secret-url/u);
});

test("fixture transaction failures are classified and use only the transaction client", async () => {
  let transactionCalls = 0;
  let transactionWrites = 0;
  const database = {
    async $transaction<T>(
      operation: (transaction: {
        $executeRawUnsafe(query: string): Promise<unknown>;
      }) => Promise<T>
    ) {
      transactionCalls += 1;
      return operation({
        async $executeRawUnsafe() {
          transactionWrites += 1;
          throw new Error("synthetic-password fixture failure");
        },
      });
    },
  };

  const failure = await (async () => {
    try {
      await runMigrationAcceptanceStage(
        "FIXTURE_PREPARATION_FAILED",
        true,
        () => prepareSyntheticFixtures(database, [], true)
      );
    } catch (error) {
      assert.ok(error instanceof MigrationAcceptanceDiagnosticError);
      return error;
    }
    assert.fail("Expected fixture preparation to fail.");
  })();
  assert.equal(transactionCalls, 1);
  assert.equal(transactionWrites, 1);
  assert.equal(failure.failure.persistentWritesMayHaveOccurred, true);
  assert.doesNotMatch(
    formatMigrationAcceptanceFailure(failure),
    /synthetic-password/u
  );
});

test("catalog and backfill mismatches receive distinct diagnostics", async () => {
  const pre = preSnapshot();
  const catalogMismatch = acceptedPostSnapshot(pre);
  const backfillMismatch = acceptedPostSnapshot(pre);
  const catalogFailure = await (async () => {
    try {
      await runMigrationAcceptanceStage(
        "CATALOG_VERIFICATION_FAILED",
        true,
        () =>
          assertMigrationCatalogAcceptance(pre, {
            ...catalogMismatch,
            migrationNames: ["0001_complete_foundation"],
          })
      );
    } catch (error) {
      assert.ok(error instanceof MigrationAcceptanceDiagnosticError);
      return error;
    }
    assert.fail("Expected catalog verification to fail.");
  })();
  const backfillFailure = await (async () => {
    try {
      await runMigrationAcceptanceStage(
        "BACKFILL_VERIFICATION_FAILED",
        true,
        () =>
          assertMigrationBackfillAcceptance(pre, {
            ...backfillMismatch,
            roleGrants: [],
          })
      );
    } catch (error) {
      assert.ok(error instanceof MigrationAcceptanceDiagnosticError);
      return error;
    }
    assert.fail("Expected backfill verification to fail.");
  })();
  assert.match(
    formatMigrationAcceptanceFailure(catalogFailure),
    /stage=CATALOG_VERIFICATION_FAILED/u
  );
  assert.match(
    formatMigrationAcceptanceFailure(backfillFailure),
    /stage=BACKFILL_VERIFICATION_FAILED/u
  );
});

test("diagnostics never include raw exceptions, API keys, passwords, URLs, or headers", async () => {
  const secrets = [
    "neon_api_key_secret",
    "database-password-secret",
    "postgresql://owner:database-password-secret@host/neondb",
    "Authorization: Bearer neon_api_key_secret",
  ];
  const failure = await capturedFailure(
    "DATABASE_CONNECT_FAILED",
    false,
    new Error(secrets.join(" "))
  );
  const message = formatMigrationAcceptanceFailure(failure);
  for (const secret of secrets) assert.doesNotMatch(message, new RegExp(secret));
  assert.match(message, /stage=DATABASE_CONNECT_FAILED/u);
});

test("a partial-write failure is not retried and the CLI remains non-zero", async () => {
  let attempts = 0;
  let output = "";
  const exitCode = await runMigrationAcceptanceCli(
    () =>
      runMigrationAcceptanceStage("CHILD_MARKER_UPDATE_FAILED", true, () => {
        attempts += 1;
        throw new Error("ambiguous write outcome");
      }),
    (message) => {
      output += message;
    }
  );
  assert.equal(attempts, 1);
  assert.equal(exitCode, 1);
  assert.match(output, /persistent_writes=possible/u);
  assert.match(output, /operator_investigation=required/u);
});
