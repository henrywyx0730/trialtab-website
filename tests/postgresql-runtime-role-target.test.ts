import assert from "node:assert/strict";
import test from "node:test";

import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";
import {
  POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES,
  POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002,
  PostgresqlRuntimeRoleTargetError,
  assertPostgresqlRuntimeRolePrivileges,
  isPostgresqlRuntimeRoleRunEnabled,
  parsePostgresqlRuntimeRoleTarget,
  verifyPostgresqlRuntimeRoleTarget,
  withPostgresqlReadOnlyTransaction,
  type PostgresqlRuntimeRolePrivilegeSnapshot,
} from "./support/postgresql-runtime-role-target";

const persistentBranchId = "br-sweet-bonus-b8zw7grz";
const disposableBranchId = "br-runtime-contract-12345678";
const role = "trialtab_beta_runtime_01";
const directHost = "ep-runtime-contract.us-east-2.aws.neon.tech";
const pooledHost = "ep-runtime-contract-pooler.us-east-2.aws.neon.tech";

function environment(
  mode: "read-only" | "disposable-write" = "read-only"
) {
  const databaseName =
    mode === "read-only" ? "neondb" : "trialtab_runtime_contract_beta_01";
  const branchId =
    mode === "read-only" ? persistentBranchId : disposableBranchId;
  return {
    TRIALTAB_RUNTIME_ROLE_DATABASE_URL:
      `postgresql://${role}:pooled-secret@${pooledHost}/${databaseName}` +
      "?sslmode=verify-full&channel_binding=require",
    TRIALTAB_RUNTIME_ROLE_DIRECT_URL:
      `postgresql://${role}:direct-secret@${directHost}/${databaseName}` +
      "?sslmode=verify-full&channel_binding=require",
    TRIALTAB_RUNTIME_ROLE_EXPECTED_DATABASE: databaseName,
    TRIALTAB_RUNTIME_ROLE_EXPECTED_DIRECT_HOST: directHost,
    TRIALTAB_RUNTIME_ROLE_EXPECTED_ROLE: role,
    TRIALTAB_RUNTIME_ROLE_EXPECTED_BRANCH_ID: branchId,
    TRIALTAB_RUNTIME_ROLE_EXPECTED_DATA_PARTITION: "beta",
    TRIALTAB_RUNTIME_ROLE_CONTRACT_MODE: mode,
    TRIALTAB_RUNTIME_ROLE_CONFIRMATION:
      mode === "read-only"
        ? `READ_ONLY_RUNTIME_ROLE:${databaseName}@${branchId}`
        : `DISPOSABLE_RUNTIME_ROLE_WRITE:${databaseName}@${branchId}`,
  };
}

test("runtime-role targets distinguish persistent read-only and disposable write authorization", () => {
  assert.deepEqual(parsePostgresqlRuntimeRoleTarget(environment()), {
    accessMode: "read-only",
    branchId: persistentBranchId,
    dataPartition: "beta",
    databaseName: "neondb",
    directHost,
    directUrl: environment().TRIALTAB_RUNTIME_ROLE_DIRECT_URL,
    role,
    runtimeUrl: environment().TRIALTAB_RUNTIME_ROLE_DATABASE_URL,
  });
  assert.deepEqual(
    parsePostgresqlRuntimeRoleTarget(environment("disposable-write")),
    {
      accessMode: "disposable-write",
      branchId: disposableBranchId,
      dataPartition: "beta",
      databaseName: "trialtab_runtime_contract_beta_01",
      directHost,
      directUrl:
        environment("disposable-write").TRIALTAB_RUNTIME_ROLE_DIRECT_URL,
      role,
      runtimeUrl:
        environment("disposable-write").TRIALTAB_RUNTIME_ROLE_DATABASE_URL,
    }
  );
});

test("runtime-role execution is disabled only when every authorization variable is absent", () => {
  assert.equal(isPostgresqlRuntimeRoleRunEnabled({}), false);
  assert.equal(isPostgresqlRuntimeRoleRunEnabled(environment()), true);
  assert.throws(
    () =>
      isPostgresqlRuntimeRoleRunEnabled({
        TRIALTAB_RUNTIME_ROLE_DATABASE_URL:
          environment().TRIALTAB_RUNTIME_ROLE_DATABASE_URL,
      }),
    PostgresqlRuntimeRoleTargetError
  );
});

test("runtime-role targets reject wrong identities, unsafe writes, and weakened connections", () => {
  const invalid = [
    { ...environment(), TRIALTAB_RUNTIME_ROLE_EXPECTED_ROLE: "neondb_owner" },
    {
      ...environment(),
      TRIALTAB_RUNTIME_ROLE_EXPECTED_DATA_PARTITION: "official",
    },
    {
      ...environment(),
      TRIALTAB_RUNTIME_ROLE_CONFIRMATION:
        `READ_ONLY_RUNTIME_ROLE:neondb@${disposableBranchId}`,
    },
    {
      ...environment("disposable-write"),
      TRIALTAB_RUNTIME_ROLE_EXPECTED_DATABASE: "neondb",
    },
    {
      ...environment("disposable-write"),
      TRIALTAB_RUNTIME_ROLE_EXPECTED_BRANCH_ID: persistentBranchId,
      TRIALTAB_RUNTIME_ROLE_CONFIRMATION:
        `DISPOSABLE_RUNTIME_ROLE_WRITE:trialtab_runtime_contract_beta_01@${persistentBranchId}`,
    },
    {
      ...environment(),
      TRIALTAB_RUNTIME_ROLE_DIRECT_URL:
        `postgresql://${role}:secret@${directHost}/neondb?sslmode=require&channel_binding=require`,
    },
    {
      ...environment(),
      TRIALTAB_RUNTIME_ROLE_DATABASE_URL:
        `${environment().TRIALTAB_RUNTIME_ROLE_DATABASE_URL}&options=-c%20role%3Dneondb_owner`,
    },
    {
      ...environment(),
      TRIALTAB_RUNTIME_ROLE_DATABASE_URL:
        environment().TRIALTAB_RUNTIME_ROLE_DIRECT_URL,
    },
  ];

  for (const value of invalid) {
    assert.throws(
      () => parsePostgresqlRuntimeRoleTarget(value),
      PostgresqlRuntimeRoleTargetError
    );
  }
});

test("runtime-role configuration errors never disclose credentials or endpoints", () => {
  const invalid = environment();
  invalid.TRIALTAB_RUNTIME_ROLE_DIRECT_URL =
    "postgresql://trialtab_beta_runtime_01:must-not-leak@localhost/neondb?sslmode=verify-full";
  assert.throws(
    () => parsePostgresqlRuntimeRoleTarget(invalid),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(
        error.message,
        /must-not-leak|localhost|postgresql:|trialtab_beta_runtime_01/u
      );
      return true;
    }
  );
});

test("runtime-role identity verification requires the exact canonical Beta marker and role", async () => {
  const target = parsePostgresqlRuntimeRoleTarget(environment());
  const marker = createPostgresqlDatabaseIdentityComment({
    databaseName: target.databaseName,
    branchId: target.branchId,
    dataPartition: "beta",
  });
  let query = "";
  await assert.doesNotReject(() =>
    verifyPostgresqlRuntimeRoleTarget(
      {
        async $queryRawUnsafe(sql: string) {
          query = sql;
          return [{
            database_name: target.databaseName,
            role_name: target.role,
            identity_marker: marker,
          }];
        },
      },
      target
    )
  );
  assert.match(query, /shobj_description/u);

  for (const override of [
    { database_name: "other" },
    { role_name: "neondb_owner" },
    { identity_marker: null },
    {
      identity_marker: createPostgresqlDatabaseIdentityComment({
        databaseName: target.databaseName,
        branchId: target.branchId,
        dataPartition: "official",
      }),
    },
  ]) {
    await assert.rejects(
      verifyPostgresqlRuntimeRoleTarget(
        {
          async $queryRawUnsafe() {
            return [{
              database_name: target.databaseName,
              role_name: target.role,
              identity_marker: marker,
              ...override,
            }];
          },
        },
        target
      ),
      PostgresqlRuntimeRoleTargetError
    );
  }
});

test("runtime-role table privileges match current application operations", () => {
  // Since 0003, Judge deletion removes only an unreferenced, never-claimed
  // roster entry; Team Roster management edits participants and removes only
  // an unreferenced one. The 0002 map stays frozen for the 0002-only tools.
  assert.deepEqual(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES, {
    ...POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002,
    Judge: ["SELECT", "INSERT", "DELETE"],
    TeamMember: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    UserPassword: ["SELECT", "INSERT", "UPDATE"],
    RegistrationForm: ["SELECT", "INSERT", "UPDATE"],
    RegistrationSubmission: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  });
  // Only the two operations Team Roster needs were added; Team itself still
  // cannot be deleted by the runtime role.
  assert.deepEqual(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002.TeamMember, ["SELECT", "INSERT"]);
  assert.deepEqual(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES.Team, ["SELECT", "INSERT", "UPDATE"]);
  assert.ok(Object.isFrozen(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002));
  assert.deepEqual(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002, {
    ActivationCredential: ["SELECT", "INSERT", "UPDATE"],
    AdminBootstrapGrant: ["SELECT", "INSERT", "UPDATE"],
    AuthenticationChallenge: ["SELECT", "INSERT", "UPDATE"],
    AwardNomination: ["SELECT", "INSERT", "DELETE"],
    Ballot: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    BallotRevision: ["SELECT", "INSERT"],
    InvitationDeliveryAttempt: ["SELECT", "INSERT", "UPDATE"],
    InvitationDeliveryProviderEvent: ["SELECT", "INSERT"],
    Judge: ["SELECT", "INSERT"],
    JudgeAssignment: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    JudgeConflict: ["SELECT"],
    Pairing: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    RoundRoleAssignment: ["SELECT", "INSERT", "DELETE"],
    Score: ["SELECT", "INSERT", "DELETE"],
    Session: ["SELECT", "INSERT", "UPDATE"],
    Team: ["SELECT", "INSERT", "UPDATE"],
    TeamMember: ["SELECT", "INSERT"],
    Tournament: ["SELECT", "INSERT"],
    TournamentIdentity: ["SELECT", "INSERT", "UPDATE"],
    TournamentMembership: ["SELECT", "INSERT", "DELETE"],
    TournamentRoleGrant: ["SELECT", "INSERT", "DELETE"],
    User: ["SELECT", "INSERT"],
    UserAccount: ["SELECT"],
    UserEmail: ["SELECT", "INSERT"],
  });
  // 0005 adds UserPassword; a password is created and replaced, never deleted.
  assert.equal(Object.hasOwn(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002, "UserPassword"), false);
});

function validPrivilegeSnapshot(): PostgresqlRuntimeRolePrivilegeSnapshot {
  const tablePrivileges = Object.entries(
    POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES
  ).map(([table_name, privileges]) => ({
    table_name,
    select: (privileges as readonly string[]).includes("SELECT"),
    insert: (privileges as readonly string[]).includes("INSERT"),
    update: (privileges as readonly string[]).includes("UPDATE"),
    delete: (privileges as readonly string[]).includes("DELETE"),
    truncate: false,
    references: false,
    trigger: false,
    maintain: false,
  }));
  tablePrivileges.push({
    table_name: "_prisma_migrations",
    select: false,
    insert: false,
    update: false,
    delete: false,
    truncate: false,
    references: false,
    trigger: false,
    maintain: false,
  });
  return {
    role: {
      role_name: role,
      can_login: true,
      inherit: false,
      superuser: false,
      create_database: false,
      create_role: false,
      replication: false,
      bypass_rls: false,
      neon_superuser_member: false,
      database_connect: true,
      database_temporary: false,
      database_create: false,
      schema_usage: true,
      schema_create: false,
    },
    tablePrivileges,
  };
}

test("runtime-role privilege assertions reject missing, excessive, and administrative authority", () => {
  const valid = validPrivilegeSnapshot();
  assert.doesNotThrow(() => assertPostgresqlRuntimeRolePrivileges(valid));

  const migrationRead = structuredClone(valid);
  migrationRead.tablePrivileges.find(
    ({ table_name }) => table_name === "_prisma_migrations"
  )!.select = true;
  assert.throws(
    () => assertPostgresqlRuntimeRolePrivileges(migrationRead),
    PostgresqlRuntimeRoleTargetError
  );

  const missingInsert = structuredClone(valid);
  missingInsert.tablePrivileges.find(
    ({ table_name }) => table_name === "Ballot"
  )!.insert = false;
  assert.throws(
    () => assertPostgresqlRuntimeRolePrivileges(missingInsert),
    PostgresqlRuntimeRoleTargetError
  );

  const excessUpdate = structuredClone(valid);
  excessUpdate.tablePrivileges.find(
    ({ table_name }) => table_name === "UserEmail"
  )!.update = true;
  assert.throws(
    () => assertPostgresqlRuntimeRolePrivileges(excessUpdate),
    PostgresqlRuntimeRoleTargetError
  );

  const schemaCreate = structuredClone(valid);
  schemaCreate.role.schema_create = true;
  assert.throws(
    () => assertPostgresqlRuntimeRolePrivileges(schemaCreate),
    PostgresqlRuntimeRoleTargetError
  );

  const missingTable = structuredClone(valid);
  missingTable.tablePrivileges.pop();
  assert.throws(
    () => assertPostgresqlRuntimeRolePrivileges(missingTable),
    PostgresqlRuntimeRoleTargetError
  );
});

test("read-only contract operations begin only after PostgreSQL confirms transaction protection", async () => {
  const events: string[] = [];
  const database = {
    async $transaction<T>(
      callback: (transaction: {
        $executeRawUnsafe(statement: string): Promise<number>;
        $queryRawUnsafe<T>(statement: string): Promise<T>;
      }) => Promise<T>
    ) {
      events.push("begin");
      return callback({
        async $executeRawUnsafe(statement: string) {
          events.push(statement);
          return 0;
        },
        async $queryRawUnsafe<T>(statement: string) {
          events.push(statement);
          return [{ transaction_read_only: "on" }] as T;
        },
      });
    },
  };

  const result = await withPostgresqlReadOnlyTransaction(database, async () => {
    events.push("contract");
    return "verified";
  });
  assert.equal(result, "verified");
  assert.deepEqual(events, [
    "begin",
    "SET TRANSACTION READ ONLY",
    "SHOW transaction_read_only",
    "contract",
  ]);
});

test("read-only contract fails closed when PostgreSQL does not confirm protection", async () => {
  let contractReached = false;
  const database = {
    async $transaction<T>(
      callback: (transaction: {
        $executeRawUnsafe(statement: string): Promise<number>;
        $queryRawUnsafe<T>(statement: string): Promise<T>;
      }) => Promise<T>
    ) {
      return callback({
        async $executeRawUnsafe() {
          return 0;
        },
        async $queryRawUnsafe<T>() {
          return [{ transaction_read_only: "off" }] as T;
        },
      });
    },
  };

  await assert.rejects(
    withPostgresqlReadOnlyTransaction(database, async () => {
      contractReached = true;
    }),
    PostgresqlRuntimeRoleTargetError
  );
  assert.equal(contractReached, false);
});

