import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import {
  ACL_RECOVERY_CONFIRMATION,
  ACL_RECOVERY_DATA_TABLES,
  ACL_RECOVERY_MIGRATIONS,
  ACL_RECOVERY_QUERIES,
  ACL_RECOVERY_REHEARSAL_ROLLBACK,
  ACL_RECOVERY_TABLE_PRIVILEGES,
  aclRecoveryDataQuery,
  type AclRecoveryDatabase,
  type AclRecoveryMatrixRow,
  type AclRecoveryQueryClient,
} from "../scripts/postgresql/runtime-acl-recovery";
import {
  PB_ACL_CONFIRMATION,
  PB_CONTROLLED_HOST_ATTESTATION,
  PB_EXPECTED_OTHER_ACLS,
  PB_EXPECTED_RUNTIME_ATTRIBUTES,
  PB_IDENTITY_MARKER,
  PB_MIGRATE_CONFIRMATION,
  PB_OWNER_DEFAULT_ACL,
  PB_PRE_CATALOG,
  PB_PRE_TABLES,
  PB_QUERIES,
  PB_RUNTIME_GRANT_STATEMENT,
  PB_REQUIRED_HOST,
  PB_TARGET,
  PB_TARGET_COMPLETE_ACL,
  PB_WRITE_FREE_ATTESTATION,
  PbMigrationError,
  formatPbMigrationFailure,
  parsePbArguments,
  pbMigrationChildEnvironment,
  pbTypedPhrase,
  resolvePbConfig,
  runPersistentBetaMigration,
  type PbBaseline,
  type PbCheckpointRecord,
  type PbLocalMigrations,
  type PbMigrationResult,
  type PbActivity,
  type PbState,
  PB_INTEGRITY_DIGESTS,
  PB_INTEGRITY_FILES,
  PB_MIGRATION_ENTRIES,
  createPbOutcomeGuard,
  migrationOutcomeReason,
  runProcessGroup,
} from "../scripts/postgresql/persistent-beta-migration";
import { POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002 as POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES } from "./support/postgresql-runtime-role-target";

const OWNER = PB_TARGET.ownerRole;
const RUNTIME = PB_TARGET.runtimeRole;
const TABLE = PB_TARGET.table;
const ENDPOINT_ID = "ep-sweet-bonus-a1b2c3d4";
const HOST = `${ENDPOINT_ID}.c-2.us-east-1.aws.neon.tech`;
const CHECKPOINT_ID = "br-checkpoint-pre-0002-a1b2";
const CHECKPOINT_ENDPOINT = "ep-checkpoint-e5f6a7b8";
const CHECKPOINT_HOST = `${CHECKPOINT_ENDPOINT}.c-2.us-east-1.aws.neon.tech`;
const PASSWORD = "npg_SyntheticOwnerSecret7";
const API_KEY = "napi_synthetic_pb_key_0123456789";
const T0 = Date.parse("2026-11-06T10:00:00.000Z");
const minutes = (value: number) => new Date(T0 + value * 60_000);
const PRIVILEGES = ACL_RECOVERY_TABLE_PRIVILEGES;

// ---------------------------------------------------------------------------
// Independent literal expectations (B.6.10a audit and the B.6.9 baseline of a
// child of Persistent Beta). Fixtures are built from these literals, never
// from the values the implementation pins.
// ---------------------------------------------------------------------------

const LITERAL_MARKER =
  '{"kind":"trialtab.database.identity","version":1,"databaseName":"neondb","branchId":"br-sweet-bonus-b8zw7grz","dataPartition":"beta"}';
const LITERAL_PRE_TABLES = [
  "ActivationCredential", "AdminBootstrapGrant", "AuthenticationChallenge", "AwardNomination", "Ballot",
  "BallotRevision", "InvitationDeliveryAttempt", "InvitationDeliveryProviderEvent", "Judge", "JudgeAssignment",
  "JudgeConflict", "Pairing", "RoundRoleAssignment", "Score", "Session", "Team", "TeamMember", "Tournament",
  "TournamentIdentity", "TournamentMembership", "User", "UserAccount", "UserEmail", "_prisma_migrations",
];
const LITERAL_OWNER_DEFAULT_ACL =
  "neondb_owner|neondb_owner|DELETE|plain,neondb_owner|neondb_owner|INSERT|plain,neondb_owner|neondb_owner|MAINTAIN|plain," +
  "neondb_owner|neondb_owner|REFERENCES|plain,neondb_owner|neondb_owner|SELECT|plain,neondb_owner|neondb_owner|TRIGGER|plain," +
  "neondb_owner|neondb_owner|TRUNCATE|plain,neondb_owner|neondb_owner|UPDATE|plain";
const LITERAL_COMPLETE_ACL =
  `${LITERAL_OWNER_DEFAULT_ACL},trialtab_beta_runtime_01|neondb_owner|DELETE|plain,` +
  "trialtab_beta_runtime_01|neondb_owner|INSERT|plain,trialtab_beta_runtime_01|neondb_owner|SELECT|plain";
const LITERAL_OTHER_ACLS = [
  {
    scope: "database",
    object: "neondb",
    acl: "PUBLIC|neondb_owner|CONNECT|plain,neon_superuser|neondb_owner|CONNECT|plain,neon_superuser|neondb_owner|CREATE|plain," +
      "neon_superuser|neondb_owner|TEMPORARY|plain,neondb_owner|neondb_owner|CONNECT|plain,neondb_owner|neondb_owner|CREATE|plain," +
      "neondb_owner|neondb_owner|TEMPORARY|plain,trialtab_beta_runtime_01|neondb_owner|CONNECT|plain",
  },
  { scope: "default", object: "cloud_admin|public|S", acl: "{neon_superuser=r*w*U*/cloud_admin}" },
  { scope: "default", object: "cloud_admin|public|r", acl: "{neon_superuser=a*r*w*d*D*m*/cloud_admin}" },
  { scope: "membership", object: "trialtab_beta_runtime_01>neondb_owner", acl: "admin=t,inherit=f,set=f,grantor=cloud_admin" },
  {
    scope: "namespace",
    object: "public",
    acl: "PUBLIC|pg_database_owner|USAGE|plain,pg_database_owner|pg_database_owner|CREATE|plain," +
      "pg_database_owner|pg_database_owner|USAGE|plain,trialtab_beta_runtime_01|pg_database_owner|USAGE|plain",
  },
];
const LITERAL_RUNTIME_ATTRIBUTES = {
  role_name: "trialtab_beta_runtime_01", can_login: true, inherit: false, superuser: false, create_database: false,
  create_role: false, replication: false, bypass_rls: false, neon_superuser_member: false, database_connect: true,
  database_temporary: false, database_create: false, schema_usage: true, schema_create: false,
};

// ---------------------------------------------------------------------------
// Synthetic database states
// ---------------------------------------------------------------------------

function contract(table: string): readonly string[] {
  if (table === "_prisma_migrations") return [];
  return POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES[table as keyof typeof POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES];
}

function row(table: string, held: readonly string[]): AclRecoveryMatrixRow {
  const has = (p: string) => held.includes(p);
  return {
    table_name: table,
    select: has("SELECT"),
    insert: has("INSERT"),
    update: has("UPDATE"),
    delete: has("DELETE"),
    truncate: has("TRUNCATE"),
    references: has("REFERENCES"),
    trigger: has("TRIGGER"),
    maintain: has("MAINTAIN"),
    any_column_select: has("SELECT"),
    any_column_insert: has("INSERT"),
    any_column_update: has("UPDATE"),
    any_column_references: has("REFERENCES"),
  } as AclRecoveryMatrixRow;
}

const acl = (entries: string[]) => [...entries].sort().join(",");
const ownerAcl = () => PRIVILEGES.map((p) => `${OWNER}|${OWNER}|${p}|plain`);
const runtimeAcl = (privileges: readonly string[]) => privileges.map((p) => `${RUNTIME}|${OWNER}|${p}|plain`);

function relation(table: string, explicit: boolean, runtime: readonly string[]) {
  return { relation: table, kind: "r", owner: OWNER, explicit_acl: explicit, acl: acl([...ownerAcl(), ...runtimeAcl(runtime)]) };
}

// The Persistent Beta state observed in the B.6.10a audit.
function preState(): PbState {
  const tables = [...LITERAL_PRE_TABLES];
  const data: PbState["data"] = {};
  for (const table of tables) {
    const count =
      table === "TournamentMembership" || table === "Tournament" || table === "User" || table === "UserEmail" ||
      table === "AdminBootstrapGrant" || table === "_prisma_migrations"
        ? "1"
        : table === "Session" || table === "AuthenticationChallenge"
          ? "3"
          : "0";
    data[table] = { row_count: count, fingerprint: `fp-${table}-v1` };
  }
  return structuredClone({
    server: { server_version_num: 180006, database_name: "neondb", role_name: OWNER, session_role: OWNER },
    identity: { database_name: "neondb", role_name: OWNER, identity_marker: LITERAL_MARKER },
    catalog: {
      tables: tables.join(","),
      application_index_count: 51,
      migration_index_count: 1,
      foreign_key_count: 30,
      enum_count: 17,
      check_count: 38,
    },
    migrations: [{ name: ACL_RECOVERY_MIGRATIONS[0]!.name, checksum: ACL_RECOVERY_MIGRATIONS[0]!.checksum, finished: true, not_rolled_back: true, applied_steps: 1 }],
    relationAcls: tables.map((t) =>
      t === "_prisma_migrations"
        ? { relation: t, kind: "r", owner: OWNER, explicit_acl: false, acl: LITERAL_OWNER_DEFAULT_ACL }
        : relation(t, true, contract(t))
    ),
    otherAcls: structuredClone(LITERAL_OTHER_ACLS),
    ownerMemberships: [
      { scope: "membership", object: "neon_superuser>neondb_owner", acl: "admin=f,inherit=t,set=t,grantor=cloud_admin" },
      { scope: "membership", object: "trialtab_beta_runtime_01>neondb_owner", acl: "admin=t,inherit=f,set=f,grantor=cloud_admin" },
    ],
    runtimeMatrix: tables.map((t) => row(t, contract(t))),
    ownerMatrix: tables.map((t) => row(t, PRIVILEGES)),
    runtimeAttributes: { ...LITERAL_RUNTIME_ATTRIBUTES },
    ownerAttributes: { ...LITERAL_RUNTIME_ATTRIBUTES, role_name: OWNER, inherit: true, create_database: true, create_role: true, replication: true, bypass_rls: true, neon_superuser_member: true, database_create: true, database_temporary: true, schema_create: true },
    extras: [{ kind: "extension", name: "plpgsql" }],
    memberships: [{ role: "ADMIN", count: 1 }],
    roleGrants: null,
    data,
  }) as PbState;
}

const sortedInsert = <T,>(list: T[], item: T, key: (value: T) => string) =>
  [...list, item].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

// What PostgreSQL holds after 0002: new table with the owner's default ACL,
// no runtime privilege, one backfilled ADMIN grant, a second history row.
function applyMigration(state: PbState): PbState {
  const next = structuredClone(state);
  next.catalog = { ...next.catalog, tables: [...ACL_RECOVERY_DATA_TABLES].join(","), application_index_count: 54, foreign_key_count: 31 };
  next.migrations.push({ name: ACL_RECOVERY_MIGRATIONS[1]!.name, checksum: ACL_RECOVERY_MIGRATIONS[1]!.checksum, finished: true, not_rolled_back: true, applied_steps: 1 });
  next.relationAcls = sortedInsert(next.relationAcls, { relation: TABLE, kind: "r", owner: OWNER, explicit_acl: false, acl: LITERAL_OWNER_DEFAULT_ACL }, (r) => r.relation);
  next.runtimeMatrix = sortedInsert(next.runtimeMatrix, row(TABLE, []), (r) => r.table_name);
  next.ownerMatrix = sortedInsert(next.ownerMatrix, row(TABLE, PRIVILEGES), (r) => r.table_name);
  next.roleGrants = { grants: 1, memberships: 1, exact_legacy_grants: 1, orphan_grants: 0, memberships_without_grant: 0, admin_grants: 1, non_admin_grants: 0, duplicate_grants: 0 };
  next.data = { ...next.data, [TABLE]: { row_count: "1", fingerprint: "fp-grant-v1" }, _prisma_migrations: { row_count: "2", fingerprint: "fp-migrations-v2" } };
  return next;
}

function applyGrant(state: PbState) {
  const target = state.relationAcls.find((r) => r.relation === TABLE)!;
  target.explicit_acl = true;
  target.acl = acl([...ownerAcl(), ...runtimeAcl(["SELECT", "INSERT", "DELETE"])]);
  Object.assign(state.runtimeMatrix.find((r) => r.table_name === TABLE)!, row(TABLE, ["SELECT", "INSERT", "DELETE"]));
}

const completeState = () => {
  const state = applyMigration(preState());
  applyGrant(state);
  return state;
};

// ---------------------------------------------------------------------------
// Fake PostgreSQL (Prisma 7.8.0 + adapter-neon semantics) and Neon API
// ---------------------------------------------------------------------------

type Transaction = { view: PbState; readOnly: boolean; xid: boolean; isolation: string };
type ServerOptions = {
  onGrant?: (state: PbState) => void;
  failCommit?: boolean;
  failQuery?: (query: string) => unknown;
  activity?: (read: number) => Partial<PbActivity>;
  // Force what SHOW transaction_isolation reports (default: the real level).
  reportIsolation?: string;
  loseConnectionOnRollback?: boolean;
};

class FakeServer {
  state: PbState;
  events: string[] = [];
  statements: string[] = [];
  clients = 0;
  disconnects = 0;
  activityReads = 0;
  isolationStatements = 0;
  constructor(state: PbState, readonly options: ServerOptions = {}) {
    this.state = structuredClone(state);
  }
  get commits() {
    return this.events.filter((event) => event === "commit" || event === "commit-ack-lost").length;
  }
}

class FakeClient implements AclRecoveryDatabase {
  private session: { transaction: Transaction | null; alive: boolean } = { transaction: null, alive: true };
  destroyed = false;
  constructor(private readonly server: FakeServer) {}

  private answer(query: string, values: unknown[]): unknown {
    if (this.destroyed) throw new Error("fake: client used after $disconnect");
    if (!this.session.alive) throw Object.assign(new Error("Connection terminated"), { code: "ECONNRESET" });
    const injected = this.server.options.failQuery?.(query);
    if (injected) throw injected;
    const t = this.session.transaction;
    const s = t?.view ?? this.server.state;
    const q = ACL_RECOVERY_QUERIES;
    if (query === q.server) return [s.server];
    if (query === q.identity) return [s.identity];
    if (query === q.readOnlyCheck) return [{ transaction_read_only: t?.readOnly ? "on" : "off" }];
    if (query === PB_QUERIES.isolation) {
      return [{ transaction_isolation: this.server.options.reportIsolation ?? t?.isolation ?? "read committed" }];
    }
    if (query === q.transactionId) return [{ no_transaction_id: !t?.xid }];
    if (query === q.catalog) return [s.catalog];
    if (query === q.migrations) return s.migrations;
    if (query === q.relationAcls) return s.relationAcls;
    if (query === q.otherAcls) {
      if (values[0] === RUNTIME) return s.otherAcls;
      if (values[0] === OWNER) return [...s.otherAcls.filter((e) => e.scope !== "membership"), ...s.ownerMemberships];
      throw new Error("unexpected role");
    }
    if (query === q.matrix) return values[0] === RUNTIME ? s.runtimeMatrix : s.ownerMatrix;
    if (query === q.attributes) return [values[0] === RUNTIME ? s.runtimeAttributes : s.ownerAttributes];
    if (query === PB_QUERIES.extras) return s.extras;
    if (query === PB_QUERIES.memberships) return s.memberships;
    if (query === PB_QUERIES.roleGrants) {
      if (!s.roleGrants) throw new Error('relation "TournamentRoleGrant" does not exist');
      return [s.roleGrants];
    }
    if (query === PB_QUERIES.activity) {
      assert.deepEqual(values, [RUNTIME, OWNER, APPLICATION_NAME]);
      this.server.activityReads += 1;
      return [{
        runtime_sessions: 0, other_owner_sessions: 0, own_tool_sessions: 1, other_sessions: 0,
        prepared_transactions: 0, advisory_locks: 0, ...this.server.options.activity?.(this.server.activityReads),
      }];
    }
    for (const table of ACL_RECOVERY_DATA_TABLES) {
      if (query === aclRecoveryDataQuery(table)) {
        if (!s.data[table]) throw new Error("relation does not exist");
        return [s.data[table]];
      }
    }
    throw new Error(`unexpected query ${query.slice(0, 40)}`);
  }

  private client(): AclRecoveryQueryClient {
    return {
      $queryRawUnsafe: async <T,>(query: string, ...values: unknown[]) => structuredClone(this.answer(query, values)) as T,
      $executeRawUnsafe: async (statement: string) => {
        this.server.statements.push(statement);
        if (this.destroyed || !this.session.alive) throw Object.assign(new Error("Connection terminated"), { code: "ECONNRESET" });
        const t = this.session.transaction;
        if (statement === "SET TRANSACTION READ ONLY") {
          t!.readOnly = true;
          return 0;
        }
        if (statement === "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY") {
          t!.readOnly = true;
          t!.isolation = "repeatable read";
          this.server.isolationStatements += 1;
          return 0;
        }
        if (statement.startsWith("SET LOCAL ")) return 0;
        if (statement === ACL_RECOVERY_REHEARSAL_ROLLBACK) {
          if (this.server.options.loseConnectionOnRollback) {
            this.session = { transaction: null, alive: false };
            throw Object.assign(new Error("Connection terminated"), { code: "ECONNRESET" });
          }
          this.server.events.push("explicit-rollback");
          this.session.transaction = null;
          return 0;
        }
        if (statement === PB_RUNTIME_GRANT_STATEMENT) {
          const target = t?.view ?? this.server.state;
          if (!t) this.server.events.push("autocommit");
          if (t?.readOnly) throw Object.assign(new Error("read only"), { code: "25006" });
          if (t) t.xid = true;
          applyGrant(target);
          this.server.options.onGrant?.(target);
          return 0;
        }
        throw new Error("unexpected statement");
      },
    };
  }

  $queryRawUnsafe<T>(query: string, ...values: unknown[]) {
    return this.client().$queryRawUnsafe<T>(query, ...values);
  }
  $executeRawUnsafe(query: string) {
    return this.client().$executeRawUnsafe(query);
  }

  async $transaction<T>(operation: (transaction: AclRecoveryQueryClient) => Promise<T>): Promise<T> {
    if (this.destroyed) throw new Error("fake: client used after $disconnect");
    this.session.transaction = { view: structuredClone(this.server.state), readOnly: false, xid: false, isolation: "read committed" };
    this.server.events.push("begin");
    let result: T;
    try {
      result = await operation(this.client());
    } catch (error) {
      const t = this.session.transaction;
      if (t) this.server.events.push(t.xid ? "rollback" : "rollback-read-only");
      this.session.transaction = null;
      throw error;
    }
    const t = this.session.transaction;
    this.session.transaction = null;
    if (!t) {
      this.server.events.push("commit-no-transaction");
      return result;
    }
    if (this.server.options.failCommit && t.xid) {
      this.server.state = t.view;
      this.server.events.push("commit-ack-lost");
      throw Object.assign(new Error("socket closed"), { code: "ECONNRESET" });
    }
    this.server.state = t.view;
    this.server.events.push(t.xid ? "commit" : "commit-read-only");
    return result;
  }

  async $disconnect() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.server.disconnects += 1;
  }
}

function databases(pb: FakeServer, checkpoint?: FakeServer) {
  const connections: string[] = [];
  return {
    pb,
    checkpoint,
    connections,
    connect: async (connectionString: string) => {
      connections.push(connectionString);
      const host = new URL(connectionString).hostname;
      const server = host === HOST ? pb : host === CHECKPOINT_HOST && checkpoint ? checkpoint : null;
      if (!server) throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
      server.clients += 1;
      return new FakeClient(server);
    },
  };
}

type Branch = Record<string, unknown>;
function neon(overrides: { pb?: Branch; checkpoint?: Branch | null; endpoints?: Record<string, unknown[]>; status?: number } = {}) {
  const calls: string[] = [];
  const branches: Record<string, Branch | null> = {
    [PB_TARGET.branchId]: {
      id: PB_TARGET.branchId, project_id: PB_TARGET.projectId, parent_id: PB_TARGET.parentBranchId,
      name: PB_TARGET.branchName, current_state: "ready", created_at: "2026-11-03T18:00:00Z", protected: false,
      ...overrides.pb,
    },
    [CHECKPOINT_ID]: overrides.checkpoint === null ? null : {
      id: CHECKPOINT_ID, project_id: PB_TARGET.projectId, parent_id: PB_TARGET.branchId,
      name: "persistent-beta-pre-0002-20261106T1005Z", current_state: "ready",
      created_at: minutes(5).toISOString(), protected: true, parent_lsn: "0/ABCDEF", parent_timestamp: minutes(5).toISOString(),
      ...overrides.checkpoint,
    },
  };
  const endpoints: Record<string, unknown[]> = {
    [PB_TARGET.branchId]: [{ id: ENDPOINT_ID, host: HOST, project_id: PB_TARGET.projectId, branch_id: PB_TARGET.branchId, type: "read_write" }],
    [CHECKPOINT_ID]: [{ id: CHECKPOINT_ENDPOINT, host: CHECKPOINT_HOST, project_id: PB_TARGET.projectId, branch_id: CHECKPOINT_ID, type: "read_only" }],
    ...overrides.endpoints,
  };
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (overrides.status) return new Response("{}", { status: overrides.status });
    const match = /\/projects\/([^/]+)\/branches\/([^/]+)(\/endpoints)?$/u.exec(url);
    if (!match || match[1] !== PB_TARGET.projectId) return new Response("{}", { status: 404 });
    if (match[3]) return Response.json({ endpoints: endpoints[match[2]!] ?? [] });
    const branch = branches[match[2]!];
    return branch ? Response.json({ branch }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { impl, calls, branches, endpoints };
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

const APPLICATION_NAME = "trialtab-pb-migration-0123456789ab";
const LITERAL_INTEGRITY_DIGESTS: Record<string, string> = {
  "lib/database/postgresql-database-identity.ts": "f36840637bd68996655d4854afadee2eb9d419f66d2a3a06a2ab028309ab77f7",
  "node_modules/@prisma/config/dist/index.js": "1a7606a3891da2927d1de4bd41e578dd30799508b005ef76e731a95a421ce8eb",
  "node_modules/@prisma/engines/dist/index.js": "d182f6810a123ac2b40bf70944b814f3669155d91a60ebb5164866a8682bbd00",
  "node_modules/@prisma/engines/package.json": "784a712ce257b17064fded59957b8001104fa3760339c0c5c52c462e4f874e60",
  "node_modules/@prisma/engines/schema-engine-darwin-arm64": "59cb8708e6871db327b4b2e231846a9f6af3fdc44a5a8f2d251f79b87e4506db",
  "node_modules/prisma/build/child.js": "237ba8edc4bc636f9045ca89a7b349faf845c235c03bcefcbb6c67a297da021d",
  "node_modules/prisma/build/index.js": "0367633ed980170cac67d10f9c4fecbc495806d3465af2bf5b8018bf1232470d",
  "node_modules/prisma/build/prisma_schema_build_bg.wasm": "9952b9c4a41e134e6d8b3306bd1d7e4058b63749d8f743bdcd0408c6d35616b0",
  "node_modules/prisma/config.js": "c1bf15f0ca63cc6059e4725fc3dd7a207ae3c0269a3b71d7a8049d6a296d2e71",
  "node_modules/prisma/package.json": "d98a88695435d693b66c27d9e8e1b083fc5e544890ce2bdfe755b9f90846e35b",
  "prisma/postgresql/migrations/migration_lock.toml": "1db17a8d051aa136110736752c5e1f8b7ed92b6ea8e803112fbbe2497047c210",
  "prisma/postgresql/prisma.migrate.config.ts": "21e91d63e70d13cf0206e04e0e77700bd8107095305cbc1c3548ab44c0cad298",
  "prisma/postgresql/schema.prisma": "9bc206178d3c2895314cb26332beec0ec886c9951f8a8c17184d22b256ddb5d2",
  "scripts/postgresql/migrate-deploy.ts": "a32829c4ab77ba5fd11701d8525227cc596f3ebf89b6068d23113d5925a82c14",
  "scripts/postgresql/migration-registry.ts": "6bd2537b85312acccdd976729a4bd1893ca2235447a227a03c42c3d411c58a26",
  "scripts/postgresql/migration-target.ts": "538b0dccbc52df3355fd0c0a904bf69749fcbfe807961e180aa6155fb311a2c3",
  "tsconfig.json": "e8dd007231551d97a6a05d752655c3c08e84418a049de329147cb2c15233acfb",
};
const LITERAL_INTEGRITY_FILES = Object.keys(LITERAL_INTEGRITY_DIGESTS).sort();
const localFixture = (): PbLocalMigrations => ({
  directories: ["0001_complete_foundation", "0002_add_tournament_role_grants"],
  checksums: {
    "0001_complete_foundation": "75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef",
    "0002_add_tournament_role_grants": "144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e",
  },
  lockProvider: "postgresql",
  migrationEntries: [
    "0001_complete_foundation/migration.sql",
    "0002_add_tournament_role_grants/migration.sql",
    "migration_lock.toml",
  ],
  fileDigests: { ...LITERAL_INTEGRITY_DIGESTS },
  prismaVersion: "7.8.0",
});
const LOCAL: PbLocalMigrations = localFixture();

function environment(overrides: Record<string, string | undefined> = {}) {
  return {
    PATH: "/usr/bin",
    HOME: "/home/operator",
    TRIALTAB_PB_MIGRATION_PROJECT_ID: PB_TARGET.projectId,
    TRIALTAB_PB_MIGRATION_BRANCH_ID: PB_TARGET.branchId,
    TRIALTAB_PB_MIGRATION_PARENT_BRANCH_ID: PB_TARGET.parentBranchId,
    TRIALTAB_PB_MIGRATION_DATABASE: PB_TARGET.databaseName,
    TRIALTAB_PB_MIGRATION_OWNER_ROLE: OWNER,
    TRIALTAB_PB_MIGRATION_RUNTIME_ROLE: RUNTIME,
    TRIALTAB_PB_MIGRATION_ENDPOINT_ID: ENDPOINT_ID,
    TRIALTAB_PB_MIGRATION_HOST: HOST,
    ...overrides,
  } as Record<string, string | undefined>;
}

function envFor(mode: string) {
  if (mode === "migrate") return environment({ TRIALTAB_PB_MIGRATION_CONFIRM: PB_MIGRATE_CONFIRMATION });
  if (mode === "acl-rehearse" || mode === "acl-apply") return environment({ TRIALTAB_PB_MIGRATION_CONFIRM: PB_ACL_CONFIRMATION });
  if (mode === "checkpoint-verify") {
    return environment({
      TRIALTAB_PB_MIGRATION_CHECKPOINT_BRANCH_ID: CHECKPOINT_ID,
      TRIALTAB_PB_MIGRATION_CHECKPOINT_ENDPOINT_ID: CHECKPOINT_ENDPOINT,
      TRIALTAB_PB_MIGRATION_CHECKPOINT_HOST: CHECKPOINT_HOST,
    });
  }
  return environment();
}

type Migration = (pb: FakeServer) => PbMigrationResult;
const successfulMigration: Migration = (pb) => {
  pb.state = applyMigration(pb.state);
  return { code: 0, signal: null };
};

type RunOptions = {
  mode: string;
  db: ReturnType<typeof databases>;
  baseline?: PbBaseline | unknown;
  checkpoint?: PbCheckpointRecord | unknown;
  env?: Record<string, string | undefined>;
  now?: Date | (() => Date);
  typed?: string[];
  // Runs after the n-th confirmation prompt is answered (0-based).
  onConfirm?: (index: number) => void;
  fetch?: ReturnType<typeof neon>;
  migration?: Migration;
  local?: PbLocalMigrations | (() => PbLocalMigrations);
  host?: { platform: string; arch: string };
  // false: the fake supervisor reports a spawn that never produced a process.
  spawned?: boolean;
};

async function run(options: RunOptions) {
  const lines: string[] = [];
  const prompts: string[] = [];
  const migrationCalls: Array<Readonly<Record<string, string>>> = [];
  let connectionsAtMigration: number | null = null;
  const sleeps: number[] = [];
  let savedBaseline: PbBaseline | null = null;
  let savedCheckpoint: PbCheckpointRecord | null = null;
  const typed = [...(options.typed ?? defaultTyped(options.mode))];
  const fetchFake = options.fetch ?? neon();
  const promise = runPersistentBetaMigration({
    mode: options.mode,
    environment: options.env ?? envFor(options.mode),
    readSecrets: async () => ({ ownerPassword: PASSWORD, neonApiKey: API_KEY }),
    confirm: async (prompt) => {
      prompts.push(prompt);
      const answer = typed.shift() ?? "";
      options.onConfirm?.(prompts.length - 1);
      return answer;
    },
    connect: options.db.connect,
    fetchImpl: fetchFake.impl,
    localMigrations: async () => structuredClone(typeof options.local === "function" ? options.local() : options.local ?? LOCAL),
    applicationName: APPLICATION_NAME,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    loadBaseline: options.mode === "preflight" ? undefined : async () => structuredClone(options.baseline),
    saveBaseline: options.mode === "preflight" ? async (b) => { savedBaseline = structuredClone(b); } : undefined,
    loadCheckpoint: options.mode === "dry-run" || options.mode === "migrate" ? async () => structuredClone(options.checkpoint) : undefined,
    saveCheckpoint: options.mode === "checkpoint-verify" ? async (r) => { savedCheckpoint = structuredClone(r); } : undefined,
    // The tool runs only on the operator's macOS arm64 host. Tests exercise its logic on any
    // CI host by reporting that host; refusal of other hosts has its own test below.
    host: () => options.host ?? PB_REQUIRED_HOST,
    runGuardedMigration: async (env, onStarted) => {
      migrationCalls.push(env);
      if (options.spawned !== false) onStarted();
      connectionsAtMigration = options.db.connections.length;
      return (options.migration ?? successfulMigration)(options.db.pb);
    },
    now: () => (typeof options.now === "function" ? options.now() : options.now ?? defaultNow(options.mode)),
    log: (line) => lines.push(line),
  });
  const result = await promise.then(
    (outcome) => ({ outcome, error: null as PbMigrationError | null }),
    (error: unknown) => ({ outcome: null, error: error as PbMigrationError })
  );
  return { ...result, lines, prompts, sleeps, migrationCalls, connectionsAtMigration: connectionsAtMigration as number | null, savedBaseline: savedBaseline as PbBaseline | null, savedCheckpoint: savedCheckpoint as PbCheckpointRecord | null, neon: fetchFake };
}

function defaultTyped(mode: string) {
  if (mode === "migrate") return [PB_WRITE_FREE_ATTESTATION, PB_CONTROLLED_HOST_ATTESTATION, pbTypedPhrase("migrate")];
  if (mode === "acl-rehearse" || mode === "acl-apply") return [pbTypedPhrase(mode)];
  return [];
}

function defaultNow(mode: string) {
  if (mode === "preflight") return minutes(0);
  if (mode === "checkpoint-verify") return minutes(6);
  return minutes(15);
}

function assertFailure(error: PbMigrationError | null, stage: string, writes: string, reason?: string | RegExp) {
  assert.ok(error instanceof PbMigrationError, `expected PbMigrationError, got ${String(error)}`);
  assert.equal(error.stage, stage);
  assert.equal(error.writes, writes);
  if (typeof reason === "string") assert.equal(error.reason, reason);
  else if (reason) assert.match(error.reason, reason);
}

const grants = (server: FakeServer) => server.statements.filter((s) => s === PB_RUNTIME_GRANT_STATEMENT);

// Real preflight + checkpoint-verify, as the operator would run them.
async function prepared(pbState = preState()) {
  const pb = new FakeServer(pbState);
  const checkpoint = new FakeServer(pbState);
  const db = databases(pb, checkpoint);
  const preflight = await run({ mode: "preflight", db });
  assert.equal(preflight.error, null, preflight.error ? formatPbMigrationFailure(preflight.error) : "");
  const baseline = preflight.savedBaseline!;
  const verified = await run({ mode: "checkpoint-verify", db, baseline });
  assert.equal(verified.error, null, verified.error ? formatPbMigrationFailure(verified.error) : "");
  return { pb, checkpoint, db, baseline, checkpointRecord: verified.savedCheckpoint! };
}

async function migrated() {
  const context = await prepared();
  const result = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord });
  assert.equal(result.outcome, "MIGRATE_PASS", result.error ? formatPbMigrationFailure(result.error) : "");
  return context;
}

// ---------------------------------------------------------------------------
// Pins and configuration
// ---------------------------------------------------------------------------

test("target, statements, and authorizations are pinned and distinct from the disposable tools", () => {
  assert.deepEqual({ ...PB_TARGET }, {
    projectId: "broad-water-07781056",
    branchId: "br-sweet-bonus-b8zw7grz",
    branchName: "persistent-beta-20261103",
    parentBranchId: "br-steep-violet-b83z6msb",
    databaseName: "neondb",
    ownerRole: "neondb_owner",
    runtimeRole: "trialtab_beta_runtime_01",
    dataPartition: "beta",
    table: "TournamentRoleGrant",
  });
  assert.equal(PB_RUNTIME_GRANT_STATEMENT, 'GRANT SELECT, INSERT, DELETE ON TABLE "public"."TournamentRoleGrant" TO "trialtab_beta_runtime_01"');
  assert.doesNotMatch(PB_RUNTIME_GRANT_STATEMENT, /REVOKE|neondb_owner|UPDATE|TRUNCATE|REFERENCES|TRIGGER|MAINTAIN/u);
  assert.equal(PB_MIGRATE_CONFIRMATION, "MIGRATE-0002:neondb@br-sweet-bonus-b8zw7grz");
  assert.equal(PB_ACL_CONFIRMATION, "RUNTIME-GRANT:trialtab_beta_runtime_01:TournamentRoleGrant@neondb@br-sweet-bonus-b8zw7grz");
  assert.notEqual(PB_ACL_CONFIRMATION, ACL_RECOVERY_CONFIRMATION);
  assert.equal(pbTypedPhrase("migrate"), "MIGRATE 0002 br-sweet-bonus-b8zw7grz");
  assert.equal(pbTypedPhrase("acl-rehearse"), "REHEARSE RUNTIME-GRANT br-sweet-bonus-b8zw7grz");
  assert.equal(pbTypedPhrase("acl-apply"), "APPLY RUNTIME-GRANT br-sweet-bonus-b8zw7grz");
  assert.equal(PB_TARGET_COMPLETE_ACL.split(",").length, 11);
});

test("configuration rejects every non-pinned target, forbidden variable, and misplaced authorization", () => {
  assert.doesNotThrow(() => resolvePbConfig("preflight", environment()));
  const cases: Array<[string, Record<string, string | undefined>, string]> = [
    ["preflight", { TRIALTAB_PB_MIGRATION_BRANCH_ID: "br-small-butterfly-b8p5kh9q" }, "env.TRIALTAB_PB_MIGRATION_BRANCH_ID"],
    ["preflight", { TRIALTAB_PB_MIGRATION_BRANCH_ID: "br-steep-violet-b83z6msb" }, "env.TRIALTAB_PB_MIGRATION_BRANCH_ID"],
    ["preflight", { TRIALTAB_PB_MIGRATION_PROJECT_ID: "other-project" }, "env.TRIALTAB_PB_MIGRATION_PROJECT_ID"],
    ["preflight", { TRIALTAB_PB_MIGRATION_RUNTIME_ROLE: OWNER }, "env.TRIALTAB_PB_MIGRATION_RUNTIME_ROLE"],
    ["preflight", { TRIALTAB_PB_MIGRATION_HOST: `${ENDPOINT_ID}-pooler.c-2.us-east-1.aws.neon.tech` }, "env.endpoint"],
    ["preflight", { TRIALTAB_PB_MIGRATION_HOST: CHECKPOINT_HOST }, "env.endpoint"],
    ["preflight", { TRIALTAB_PB_MIGRATION_PASSWORD: "x" }, "env.unexpected-variable"],
    ["preflight", { PGPASSWORD: "x" }, "env.forbidden-variable"],
    ["preflight", { PGOPTIONS: "-c search_path=x" }, "env.forbidden-variable"],
    ["preflight", { NODE_OPTIONS: "--require x" }, "env.forbidden-variable"],
    ["preflight", { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, "env.forbidden-variable"],
    ["preflight", { https_proxy: "http://proxy" }, "env.forbidden-variable"],
    ["preflight", { TRIALTAB_POSTGRES_DIRECT_URL: "postgresql://x" }, "env.forbidden-variable"],
    ["preflight", { DATABASE_URL: "postgresql://x" }, "env.forbidden-variable"],
    ["preflight", { TRIALTAB_PB_MIGRATION_CONFIRM: PB_MIGRATE_CONFIRMATION }, "env.TRIALTAB_PB_MIGRATION_CONFIRM-not-allowed"],
    ["dry-run", { TRIALTAB_PB_MIGRATION_CONFIRM: PB_MIGRATE_CONFIRMATION }, "env.TRIALTAB_PB_MIGRATION_CONFIRM-not-allowed"],
    ["migrate", {}, "env.TRIALTAB_PB_MIGRATION_CONFIRM"],
    ["migrate", { TRIALTAB_PB_MIGRATION_CONFIRM: PB_ACL_CONFIRMATION }, "env.TRIALTAB_PB_MIGRATION_CONFIRM"],
    ["acl-apply", { TRIALTAB_PB_MIGRATION_CONFIRM: PB_MIGRATE_CONFIRMATION }, "env.TRIALTAB_PB_MIGRATION_CONFIRM"],
    ["acl-apply", { TRIALTAB_PB_MIGRATION_CONFIRM: ACL_RECOVERY_CONFIRMATION }, "env.TRIALTAB_PB_MIGRATION_CONFIRM"],
    ["preflight", { TRIALTAB_PB_MIGRATION_CHECKPOINT_BRANCH_ID: CHECKPOINT_ID }, "env.checkpoint-not-allowed"],
    ["deploy", {}, "mode"],
  ];
  for (const [mode, overrides, reason] of cases) {
    assert.throws(
      () => resolvePbConfig(mode, environment(overrides)),
      (error: unknown) => error instanceof PbMigrationError && error.stage === "CONFIG_INVALID" && error.reason === reason,
      `${mode} ${JSON.stringify(overrides)}`
    );
  }
  for (const branch of [PB_TARGET.branchId, PB_TARGET.parentBranchId, "br-small-butterfly-b8p5kh9q"]) {
    assert.throws(() => resolvePbConfig("checkpoint-verify", { ...envFor("checkpoint-verify"), TRIALTAB_PB_MIGRATION_CHECKPOINT_BRANCH_ID: branch }), /./u);
  }
  assert.throws(() => resolvePbConfig("checkpoint-verify", { ...envFor("checkpoint-verify"), TRIALTAB_PB_MIGRATION_CHECKPOINT_HOST: HOST }), /./u);
});

test("the guarded migration child gets only allowlisted variables and the URL never appears in arguments", () => {
  const config = resolvePbConfig("migrate", envFor("migrate"));
  const child = pbMigrationChildEnvironment(config, "p@ss word", { ...envFor("migrate"), SECRET_OTHER: "x" });
  assert.deepEqual(Object.keys(child).sort(), [
    "CHECKPOINT_DISABLE", "HOME", "PATH",
    "TRIALTAB_POSTGRES_DIRECT_URL", "TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID", "TRIALTAB_POSTGRES_EXPECTED_DATABASE",
    "TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION", "TRIALTAB_POSTGRES_EXPECTED_HOST", "TRIALTAB_POSTGRES_EXPECTED_ROLE",
    "TRIALTAB_POSTGRES_MIGRATION_CONFIRM", "TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT",
  ]);
  const url = new URL(child.TRIALTAB_POSTGRES_DIRECT_URL!);
  assert.equal(url.hostname, HOST);
  assert.equal(decodeURIComponent(url.username), OWNER);
  assert.equal(decodeURIComponent(url.password), "p@ss word");
  assert.equal(url.searchParams.get("sslmode"), "require");
  assert.equal(child.TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID, PB_TARGET.branchId);
  assert.equal(child.CHECKPOINT_DISABLE, "1");
  assert.equal(url.searchParams.get("application_name"), null, "Prisma's sessions are never tagged as the tool's own");
  assert.equal(child.TRIALTAB_POSTGRES_MIGRATION_CONFIRM, `staging:neondb@${HOST}`);
  // The guarded workflow's own target guard accepts exactly this environment.
  return import("../scripts/postgresql/migration-target").then(({ resolvePostgresqlMigrationTarget }) => {
    const target = resolvePostgresqlMigrationTarget(child);
    assert.equal(target.branchId, PB_TARGET.branchId);
    assert.equal(target.dataPartition, "beta");
  });
});

test("local migration drift and Neon identity failures stop the run before any database connection", async () => {
  for (const local of [
    { ...LOCAL, directories: [...LOCAL.directories, "0003_extra"] },
    { ...LOCAL, checksums: { ...LOCAL.checksums, "0002_add_tournament_role_grants": "0".repeat(64) } },
    { ...LOCAL, lockProvider: "sqlite" },
    { ...LOCAL, migrationEntries: [...LOCAL.migrationEntries, ".DS_Store"] },
    { ...LOCAL, migrationEntries: [...LOCAL.migrationEntries, "0003_extra/migration.sql"] },
    { ...LOCAL, prismaVersion: "7.9.0" },
    { ...LOCAL, fileDigests: { ...LOCAL.fileDigests, "scripts/postgresql/migrate-deploy.ts": "unreadable" } },
    { ...LOCAL, fileDigests: { ...LOCAL.fileDigests, "extra/file.ts": "b".repeat(64) } },
    { ...LOCAL, fileDigests: { ...LOCAL.fileDigests, "tsconfig.json": "9".repeat(64) } },
    { ...LOCAL, fileDigests: { ...LOCAL.fileDigests, "node_modules/@prisma/engines/schema-engine-darwin-arm64": "8".repeat(64) } },
  ]) {
    const db = databases(new FakeServer(preState()));
    const result = await run({ mode: "preflight", db, local });
    assertFailure(result.error, "LOCAL_MIGRATION_MISMATCH", "none");
    assert.equal(result.neon.calls.length, 0);
    assert.equal(db.connections.length, 0);
  }
  const neonCases: Array<[ReturnType<typeof neon>, string, string]> = [
    [neon({ pb: { parent_id: "br-other-parent-1234" } }), "NEON_BRANCH_VERIFICATION_FAILED", "parent-id"],
    [neon({ pb: { name: "main" } }), "NEON_BRANCH_VERIFICATION_FAILED", "branch-name"],
    [neon({ pb: { current_state: "init" } }), "NEON_BRANCH_VERIFICATION_FAILED", "branch-state"],
    [neon({ pb: { project_id: "other" } }), "NEON_BRANCH_VERIFICATION_FAILED", "project-id"],
    [neon({ status: 401 }), "NEON_BRANCH_VERIFICATION_FAILED", "authentication"],
    [neon({ endpoints: { [PB_TARGET.branchId]: [] } }), "NEON_ENDPOINT_VERIFICATION_FAILED", "endpoint-not-found"],
    [neon({ endpoints: { [PB_TARGET.branchId]: [{ id: ENDPOINT_ID, host: HOST, project_id: PB_TARGET.projectId, branch_id: PB_TARGET.branchId, type: "read_only" }] } }), "NEON_ENDPOINT_VERIFICATION_FAILED", "endpoint-type"],
    [neon({ endpoints: { [PB_TARGET.branchId]: [{ id: ENDPOINT_ID, host: CHECKPOINT_HOST, project_id: PB_TARGET.projectId, branch_id: PB_TARGET.branchId, type: "read_write" }] } }), "NEON_ENDPOINT_VERIFICATION_FAILED", "endpoint-host"],
    [neon({ endpoints: { [PB_TARGET.branchId]: [{ id: ENDPOINT_ID, host: HOST, project_id: PB_TARGET.projectId, branch_id: CHECKPOINT_ID, type: "read_write" }] } }), "NEON_ENDPOINT_VERIFICATION_FAILED", "foreign-endpoint"],
  ];
  for (const [fetchFake, stage, reason] of neonCases) {
    const db = databases(new FakeServer(preState()));
    const result = await run({ mode: "preflight", db, fetch: fetchFake });
    assertFailure(result.error, stage, "none", reason);
    assert.equal(db.connections.length, 0, reason);
  }
});

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

test("preflight accepts only the exact audited state, is read-only, and does not claim a write freeze", async () => {
  const pb = new FakeServer(preState());
  const result = await run({ mode: "preflight", db: databases(pb) });
  assert.equal(result.outcome, "PREFLIGHT_PASS");
  assert.deepEqual(pb.events, ["begin", "rollback-read-only"]);
  assert.equal(pb.commits, 0);
  assert.deepEqual(grants(pb), []);
  assert.ok(result.savedBaseline);
  assert.equal(result.savedBaseline!.capturedAt, minutes(0).toISOString());
  assert.ok(result.lines.some((line) => line.includes("never proof of a write freeze")));
  assert.ok(result.lines.includes("pb-migration: PREFLIGHT PASS (read-only; no write statement sent; a write freeze is NOT verified by this step)"));
});

test("preflight rejects every deviation from the audited Persistent Beta state", async () => {
  const cases: Array<[string, (s: PbState) => void]> = [
    ["already-migrated", (s) => { s.migrations.push({ ...s.migrations[0]!, name: "0002_add_tournament_role_grants" }); }],
    ["already-migrated", (s) => { s.migrations.push({ ...s.migrations[0]!, name: "0002_add_tournament_role_grants", finished: false }); }],
    ["migrations.0001_complete_foundation.checksum", (s) => { s.migrations[0]!.checksum = "0".repeat(64); }],
    ["identity.marker", (s) => { (s.identity as { identity_marker: string | null }).identity_marker = s.identity.identity_marker!.replace(PB_TARGET.branchId, "br-small-butterfly-b8p5kh9q"); }],
    ["catalog.application_index_count", (s) => { s.catalog.application_index_count = 52; }],
    ["catalog.foreign_key_count", (s) => { s.catalog.foreign_key_count = 31; }],
    ["memberships.length", (s) => { s.memberships.push({ role: "JUDGE", count: 1 }); }],
    ["memberships.0.count", (s) => { s.memberships[0]!.count = 2; }],
    ["extras.event_trigger", (s) => { s.extras.unshift({ kind: "event_trigger", name: "ddl_watch" }); }],
    ["extras.policy", (s) => { s.extras.push({ kind: "policy", name: "Ballot.p" }); }],
    ["extras.row_security", (s) => { s.extras.push({ kind: "row_security", name: "Ballot" }); }],
    ["extras.publication", (s) => { s.extras.push({ kind: "publication", name: "all_tables" }); }],
    ["extras.rule", (s) => { s.extras.push({ kind: "rule", name: "Ballot.r" }); }],
    ["extras.trigger", (s) => { s.extras.push({ kind: "trigger", name: "Ballot.t" }); }],
    ["extras.extension-not-allowlisted", (s) => { s.extras.push({ kind: "extension", name: "dblink" }); }],
    ["otherAcls.length", (s) => { s.otherAcls.push({ scope: "default", object: "neondb_owner|public|r", acl: "{trialtab_beta_runtime_01=arwd/neondb_owner}" }); }],
    ["otherAcls.length", (s) => { s.otherAcls.push({ scope: "column", object: "User.id", acl: "{trialtab_beta_runtime_01=w/neondb_owner}" }); }],
    ["otherAcls.trialtab_beta_runtime_01_neondb_owner.object", (s) => { s.otherAcls.find((e) => e.scope === "membership")!.object = "pg_write_all_data>trialtab_beta_runtime_01"; }],
    ["runtimeAttributes.inherit", (s) => { s.runtimeAttributes.inherit = true; }],
    ["ownerAttributes", (s) => { s.ownerAttributes.superuser = true; }],
    ["runtimeMatrix.Ballot.truncate", (s) => { s.runtimeMatrix.find((r) => r.table_name === "Ballot")!.truncate = true; }],
    ["ownerMatrix.Team.trigger", (s) => { s.ownerMatrix.find((r) => r.table_name === "Team")!.trigger = false; }],
    ["relationAcls.Team.acl", (s) => { s.relationAcls.find((r) => r.relation === "Team")!.acl += `,PUBLIC|${OWNER}|SELECT|plain`; }],
    ["data.TournamentMembership.count", (s) => { s.data.TournamentMembership!.row_count = "2"; }],
    ["server.session", (s) => { s.server.session_role = RUNTIME; }],
  ];
  for (const [reason, mutate] of cases) {
    const state = preState();
    mutate(state);
    const pb = new FakeServer(state);
    const result = await run({ mode: "preflight", db: databases(pb) });
    assert.equal(result.outcome, null, reason);
    assert.ok(result.error instanceof PbMigrationError, reason);
    assert.ok(["PREFLIGHT_STATE_MISMATCH", "IDENTITY_MISMATCH"].includes(result.error.stage), reason);
    assert.equal(result.error.reason, reason);
    assert.equal(result.error.writes, "none");
    assert.equal(result.savedBaseline, null);
    assert.deepEqual(grants(pb), []);
  }
});

// ---------------------------------------------------------------------------
// Checkpoint
// ---------------------------------------------------------------------------

test("checkpoint-verify requires a separately created child checkpoint identical to the baseline", async () => {
  const context = await prepared();
  assert.equal(context.checkpointRecord.checkpoint.branchId, CHECKPOINT_ID);
  assert.equal(context.checkpointRecord.checkpoint.parentId, PB_TARGET.branchId);
  assert.equal(context.checkpointRecord.checkpoint.endpointType, "read_only");
  assert.equal(context.checkpointRecord.baselineDigest, context.baseline.stateDigest);
  assert.equal(context.checkpoint.commits + context.pb.commits, 0);

  const cases: Array<[string, ReturnType<typeof neon> | null, ((s: PbState) => void) | null, ((s: PbState) => void) | null]> = [
    ["checkpoint-parent", neon({ checkpoint: { parent_id: PB_TARGET.parentBranchId } }), null, null],
    ["checkpoint-before-baseline", neon({ checkpoint: { created_at: minutes(-1).toISOString() } }), null, null],
    ["checkpoint-name", neon({ checkpoint: { name: "backup" } }), null, null],
    ["checkpoint-state", neon({ checkpoint: { current_state: "init" } }), null, null],
    ["http-404", neon({ checkpoint: null }), null, null],
    ["foreign-endpoint", neon({ endpoints: { [CHECKPOINT_ID]: [{ id: CHECKPOINT_ENDPOINT, host: CHECKPOINT_HOST, project_id: PB_TARGET.projectId, branch_id: PB_TARGET.branchId, type: "read_only" }] } }), null, null],
    ["checkpoint.data.Ballot.fingerprint", null, (s) => { s.data.Ballot!.fingerprint = "fp-other"; }, null],
    ["unchanged.data.Session.fingerprint", null, null, (s) => { s.data.Session!.fingerprint = "fp-signed-in"; }],
  ];
  for (const [reason, fetchFake, mutateCheckpoint, mutateLive] of cases) {
    const fresh = await prepared();
    if (mutateCheckpoint) mutateCheckpoint(fresh.checkpoint.state);
    if (mutateLive) mutateLive(fresh.pb.state);
    const result = await run({ mode: "checkpoint-verify", db: fresh.db, baseline: fresh.baseline, ...(fetchFake ? { fetch: fetchFake } : {}) });
    assert.equal(result.outcome, null, reason);
    assert.equal(result.error!.reason, reason);
    assert.equal(result.savedCheckpoint, null, reason);
    assert.equal(result.error!.writes, "none");
  }
});

// ---------------------------------------------------------------------------
// Dry run and write-free window
// ---------------------------------------------------------------------------

test("dry-run checks every migrate precondition and never writes or runs the migration", async () => {
  const context = await prepared();
  const before = context.pb.events.length;
  const result = await run({ mode: "dry-run", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord });
  assert.equal(result.outcome, "DRY_RUN_PASS");
  assert.equal(result.migrationCalls.length, 0);
  assert.equal(result.prompts.length, 0);
  assert.deepEqual(context.pb.events.slice(before), ["begin", "rollback-read-only"]);
  assert.equal(context.pb.commits, 0);
  assert.ok(result.lines.includes("pb-migration: DRY RUN PASS (read-only; no write statement sent; migration not run)"));
});

test("the write-free window needs an aged, unchanged baseline; zero sessions alone never passes", async () => {
  const context = await prepared();
  const base = { db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord };
  for (const mode of ["dry-run", "migrate"] as const) {
    assertFailure((await run({ ...base, mode, now: minutes(9) })).error, "WRITE_FREE_WINDOW_INVALID", "none", "baseline-too-recent");
    assertFailure((await run({ ...base, mode, now: minutes(12 * 60 + 1) })).error, "WRITE_FREE_WINDOW_INVALID", "none", "baseline-too-old");
  }
  const busy = await prepared();
  busy.pb.options.activity = () => ({ runtime_sessions: 1 });
  const withSessions = await run({ mode: "migrate", db: busy.db, baseline: busy.baseline, checkpoint: busy.checkpointRecord });
  assertFailure(withSessions.error, "WRITE_FREE_WINDOW_INVALID", "none", "runtime-sessions-present");
  assert.equal(withSessions.migrationCalls.length, 0);

  // A sign-in during the window changes Session even with zero sessions now.
  const quietButWritten = await prepared();
  quietButWritten.pb.state.data.Session!.fingerprint = "fp-new-session";
  const written = await run({ mode: "migrate", db: quietButWritten.db, baseline: quietButWritten.baseline, checkpoint: quietButWritten.checkpointRecord });
  assertFailure(written.error, "BASELINE_MISMATCH", "none", "unchanged.data.Session.fingerprint");
  assert.equal(written.migrationCalls.length, 0);
  assert.equal(written.prompts.length, 0);
});

test("migrate requires a checkpoint record bound to this baseline and still present at Neon", async () => {
  const context = await prepared();
  const other = structuredClone(context.checkpointRecord) as { baselineDigest: string };
  other.baselineDigest = "f".repeat(64);
  assertFailure((await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: other })).error, "CHECKPOINT_RECORD_INVALID", "none", "checkpoint.baseline");
  assertFailure((await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: undefined })).error, "CHECKPOINT_RECORD_INVALID", "none", "checkpoint.format");
  const gone = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, fetch: neon({ checkpoint: null }) });
  assertFailure(gone.error, "CHECKPOINT_VERIFICATION_FAILED", "none", "http-404");
  const recreated = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, fetch: neon({ checkpoint: { created_at: minutes(7).toISOString() } }) });
  assertFailure(recreated.error, "CHECKPOINT_VERIFICATION_FAILED", "none", "checkpoint-changed");
  for (const result of [gone, recreated]) assert.equal(result.migrationCalls.length, 0);
});

// ---------------------------------------------------------------------------
// Migrate
// ---------------------------------------------------------------------------

test("migrate runs the guarded 0002 deploy exactly once and verifies it on a new connection", async () => {
  const context = await prepared();
  const result = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord });
  assert.equal(result.outcome, "MIGRATE_PASS", result.error ? formatPbMigrationFailure(result.error) : "");
  assert.equal(result.migrationCalls.length, 1);
  assert.equal(result.migrationCalls[0]!.TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID, PB_TARGET.branchId);
  assert.equal(new URL(result.migrationCalls[0]!.TRIALTAB_POSTGRES_DIRECT_URL!).hostname, HOST);
  assert.equal(result.prompts.length, 3);
  assert.match(result.prompts[1]!, /CONTROLLED-HOST br-sweet-bonus-b8zw7grz/u);
  assert.match(result.prompts[0]!, /WRITE-FREE br-sweet-bonus-b8zw7grz/u);
  assert.equal(context.db.connections.length, result.connectionsAtMigration! + 1, "verification uses one new connection after the migration");
  assert.equal(new URL(context.db.connections.at(-1)!).hostname, HOST);
  assert.deepEqual(grants(context.pb), [], "no runtime GRANT in the migrate step");
  const runtime = context.pb.state.runtimeMatrix.find((r) => r.table_name === TABLE)!;
  assert.equal(runtime.select || runtime.insert || runtime.delete, false);
  assert.ok(result.lines.some((line) => line.includes("runtime has NO access")));
});

test("migrate refuses wrong confirmations and an already-migrated database without running anything", async () => {
  for (const typed of [["write free", pbTypedPhrase("migrate")], [PB_WRITE_FREE_ATTESTATION, "MIGRATE 0002"]]) {
    const context = await prepared();
    const result = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, typed });
    assertFailure(result.error, "CONFIRMATION_REJECTED", "none");
    assert.equal(result.migrationCalls.length, 0);
  }
  const context = await migrated();
  const again = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord });
  assertFailure(again.error, "PREFLIGHT_STATE_MISMATCH", "none", "already-migrated");
  assert.equal(again.migrationCalls.length, 0);
});

test("an ambiguous migration outcome stops with writes=unknown and is never retried", async () => {
  const outcomes: Array<[Migration, string]> = [
    [() => ({ code: 1, signal: null }), "migration-exit-1"],
    [(pb) => { pb.state = applyMigration(pb.state); return { code: 1, signal: null }; }, "migration-exit-1"],
    [() => ({ code: null, signal: "SIGTERM" }), "migration-signal-SIGTERM"],
    [() => ({ code: null, signal: null, error: true }), "migration-process-error"],
    [() => { throw new Error("spawn failed"); }, "migration-process-error"],
  ];
  for (const [migration, reason] of outcomes) {
    const context = await prepared();
    const result = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, migration });
    assertFailure(result.error, "MIGRATION_OUTCOME_UNKNOWN", "unknown", reason);
    assert.equal(result.migrationCalls.length, 1, "never retried");
    assert.equal(context.db.connections.length, result.connectionsAtMigration, "no further connection after an ambiguous outcome");
    assert.match(formatPbMigrationFailure(result.error), /action=run-validate-read-only-before-anything-else/u);
  }
});

test("a migration that exits 0 but leaves the wrong state is reported as committed, never retried", async () => {
  const wrong: Array<[string, (s: PbState) => void]> = [
    ["roleGrants.grants", (s) => { s.roleGrants!.grants = 2; s.roleGrants!.non_admin_grants = 1; }],
    ["roleGrants.exact_legacy_grants", (s) => { s.roleGrants!.exact_legacy_grants = 0; }],
    ["data.Ballot.fingerprint", (s) => { s.data.Ballot!.fingerprint = "fp-changed"; }],
    ["catalog.application_index_count", (s) => { s.catalog.application_index_count = 55; }],
    ["runtimeMatrix.TournamentRoleGrant.any_column_select", (s) => { Object.assign(s.runtimeMatrix.find((r) => r.table_name === TABLE)!, row(TABLE, ["SELECT"])); }],
    ["relationAcls.TournamentRoleGrant.explicit_acl", (s) => { s.relationAcls.find((r) => r.relation === TABLE)!.explicit_acl = true; }],
    ["ownerMatrix.TournamentRoleGrant.maintain", (s) => { s.ownerMatrix.find((r) => r.table_name === TABLE)!.maintain = false; }],
    ["migrations.0002_add_tournament_role_grants.checksum", (s) => { s.migrations[1]!.checksum = "1".repeat(64); }],
    ["identity.marker", (s) => { (s.identity as { identity_marker: string | null }).identity_marker = null; }],
  ];
  for (const [reason, mutate] of wrong) {
    const context = await prepared();
    const result = await run({
      mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord,
      migration: (pb) => { pb.state = applyMigration(pb.state); mutate(pb.state); return { code: 0, signal: null }; },
    });
    assert.equal(result.outcome, null, reason);
    assert.ok(["POST_MIGRATION_VERIFICATION_FAILED", "IDENTITY_MISMATCH"].includes(result.error!.stage), reason);
    assert.equal(result.error!.writes, "committed", reason);
    assert.equal(result.error!.reason, reason);
    assert.equal(result.migrationCalls.length, 1);
  }
});

// ---------------------------------------------------------------------------
// Runtime ACL
// ---------------------------------------------------------------------------

test("acl-rehearse grants once, rolls back with acknowledgement, and verifies on a new connection", async () => {
  const context = await migrated();
  const before = structuredClone(context.pb.state);
  const result = await run({ mode: "acl-rehearse", db: context.db, baseline: context.baseline, now: minutes(30) });
  assert.equal(result.outcome, "ACL_REHEARSAL_PASS", result.error ? formatPbMigrationFailure(result.error) : "");
  assert.equal(grants(context.pb).length, 1);
  assert.ok(context.pb.events.includes("explicit-rollback"));
  assert.equal(context.pb.commits, 0);
  assert.deepEqual(context.pb.state, before);
  assert.ok(result.lines.some((line) => line.includes("write_connection=CLOSED verification_connection=NEW")));
});

test("acl-apply commits only the exact runtime GRANT and postflight then passes in a new process", async () => {
  const context = await migrated();
  const apply = await run({ mode: "acl-apply", db: context.db, baseline: context.baseline, now: minutes(40) });
  assert.equal(apply.outcome, "ACL_APPLY_PASS", apply.error ? formatPbMigrationFailure(apply.error) : "");
  assert.equal(grants(context.pb).length, 1);
  assert.equal(context.pb.commits, 1);
  const target = context.pb.state.relationAcls.find((r) => r.relation === TABLE)!;
  assert.equal(target.acl, PB_TARGET_COMPLETE_ACL);
  assert.deepEqual(context.pb.state.ownerMatrix.find((r) => r.table_name === TABLE), row(TABLE, PRIVILEGES));
  const postflight = await run({ mode: "postflight", db: context.db, baseline: context.baseline, now: minutes(50) });
  assert.equal(postflight.outcome, "POSTFLIGHT_PASS");
  assert.ok(postflight.lines.some((line) => line.includes("NOT AUTHORIZED BY THIS RESULT") && line.includes("ad7577f")));
  // A second apply is refused: the state is no longer "migrated, ACL pending".
  const again = await run({ mode: "acl-apply", db: context.db, baseline: context.baseline, now: minutes(55) });
  assertFailure(again.error, "ACL_STATE_MISMATCH", "none");
  assert.equal(grants(context.pb).length, 1);
});

test("acl-apply rolls back on any unexpected privilege or change and leaves the database unchanged", async () => {
  const cases: Array<[string, (s: PbState) => void]> = [
    ["runtimeMatrix.TournamentRoleGrant.update", (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.update = true; }],
    ["runtimeMatrix.TournamentRoleGrant.any_column_references", (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.any_column_references = true; }],
    ["ownerMatrix.TournamentRoleGrant.truncate", (s) => { s.ownerMatrix.find((r) => r.table_name === TABLE)!.truncate = false; }],
    ["relationAcls.TournamentRoleGrant.acl", (s) => { s.relationAcls.find((r) => r.relation === TABLE)!.acl += `,PUBLIC|${OWNER}|SELECT|plain`; }],
    ["runtimeMatrix.Score.update", (s) => { s.runtimeMatrix.find((r) => r.table_name === "Score")!.update = true; }],
    ["data.User.fingerprint", (s) => { s.data.User!.fingerprint = "fp-x"; }],
  ];
  for (const [reason, mutate] of cases) {
    const context = await migrated();
    context.pb.options.onGrant = mutate;
    const before = structuredClone(context.pb.state);
    const result = await run({ mode: "acl-apply", db: context.db, baseline: context.baseline, now: minutes(40) });
    assertFailure(result.error, "ACL_VERIFICATION_FAILED", "not-committed", reason);
    assert.equal(context.pb.commits, 0, reason);
    assert.deepEqual(context.pb.state, before, reason);
  }
});

test("ACL commit and rollback ambiguity is unknown, never PASS, never retried", async () => {
  const lostCommit = await migrated();
  lostCommit.pb.options.failCommit = true;
  const commit = await run({ mode: "acl-apply", db: lostCommit.db, baseline: lostCommit.baseline, now: minutes(40) });
  assertFailure(commit.error, "COMMIT_OUTCOME_UNKNOWN", "unknown", "connectivity");
  assert.equal(grants(lostCommit.pb).length, 1);

  const lostRollback = await migrated();
  lostRollback.pb.options.loseConnectionOnRollback = true;
  const rollback = await run({ mode: "acl-rehearse", db: lostRollback.db, baseline: lostRollback.baseline, now: minutes(40) });
  assertFailure(rollback.error, "ROLLBACK_VERIFICATION_FAILED", "unknown", "rollback-unacknowledged");
  assert.ok(!rollback.lines.some((line) => line.includes("REHEARSAL PASS")));
  assert.equal(grants(lostRollback.pb).length, 1);
});

test("ACL steps refuse the pre-migration state and runtime sessions", async () => {
  const context = await prepared();
  const early = await run({ mode: "acl-apply", db: context.db, baseline: context.baseline });
  assertFailure(early.error, "ACL_STATE_MISMATCH", "none");
  assert.deepEqual(grants(context.pb), []);
  const busy = await migrated();
  busy.pb.options.activity = () => ({ runtime_sessions: 2 });
  const result = await run({ mode: "acl-apply", db: busy.db, baseline: busy.baseline, now: minutes(40) });
  assertFailure(result.error, "WRITE_FREE_WINDOW_INVALID", "none", "runtime-sessions-present");
  assert.deepEqual(grants(busy.pb), []);
});

// ---------------------------------------------------------------------------
// Postflight and validate
// ---------------------------------------------------------------------------

test("postflight fails unless the full final state is exact", async () => {
  const pending = await migrated();
  assertFailure((await run({ mode: "postflight", db: pending.db, baseline: pending.baseline })).error, "POSTFLIGHT_FAILED", "none", "relationAcls.TournamentRoleGrant.acl");
  const changed = await migrated();
  await run({ mode: "acl-apply", db: changed.db, baseline: changed.baseline, now: minutes(40) });
  changed.pb.state.data.Score!.fingerprint = "fp-changed";
  assertFailure((await run({ mode: "postflight", db: changed.db, baseline: changed.baseline })).error, "POSTFLIGHT_FAILED", "none", "data.Score.fingerprint");
});

test("validate reports the phase read-only, including a recorded failed migration", async () => {
  const context = await prepared();
  const phases: string[] = [];
  const check = async (state: PbState) => {
    const pb = new FakeServer(state);
    const result = await run({ mode: "validate", db: databases(pb), baseline: context.baseline });
    assert.equal(pb.commits, 0);
    assert.deepEqual(grants(pb), []);
    phases.push(result.outcome ?? `${result.error!.stage}:${result.error!.reason}`);
  };
  await check(preState());
  const failed = preState();
  failed.migrations.push({ ...failed.migrations[0]!, name: "0002_add_tournament_role_grants", checksum: ACL_RECOVERY_MIGRATIONS[1]!.checksum, finished: false });
  await check(failed);
  await check(applyMigration(preState()));
  await check(completeState());
  const odd = completeState();
  odd.data.Team!.fingerprint = "fp-odd";
  await check(odd);
  assert.deepEqual(phases, [
    "VALIDATE_PRE_MIGRATION",
    "VALIDATE_MIGRATION_FAILED_RECORDED",
    "VALIDATE_MIGRATED_ACL_PENDING",
    "VALIDATE_COMPLETE",
    "VALIDATION_UNEXPECTED_STATE:data.Team.fingerprint",
  ]);
});

// ---------------------------------------------------------------------------
// Secrets, baselines, and CLI
// ---------------------------------------------------------------------------

test("output and failures never contain the password, API key, or a connection string", async () => {
  const context = await migrated();
  const results = [
    await run({ mode: "acl-apply", db: context.db, baseline: context.baseline, now: minutes(40) }),
    await run({ mode: "postflight", db: context.db, baseline: context.baseline }),
    await run({ mode: "preflight", db: databases(new FakeServer(preState()), undefined), fetch: neon({ status: 500 }) }),
  ];
  for (const result of results) {
    const text = [...result.lines, ...result.prompts, result.error ? formatPbMigrationFailure(result.error) : ""].join("\n");
    for (const forbidden of [PASSWORD, API_KEY, encodeURIComponent(PASSWORD), "postgresql://", "npg_", "napi_"]) {
      assert.ok(!text.includes(forbidden), `leaked ${forbidden}`);
    }
  }
  assert.equal(
    formatPbMigrationFailure(new Error(`postgresql://${OWNER}:${PASSWORD}@${HOST}/neondb`)),
    "pb-migration: FAIL stage=CONFIG_INVALID reason=unexpected-error writes=unknown action=run-validate-read-only-before-anything-else\n"
  );
});

test("baselines are tamper-evident and bound to the exact endpoint", async () => {
  const context = await prepared();
  const tampered = structuredClone(context.baseline) as { state: PbState };
  tampered.state.data.Ballot!.fingerprint = "fp-edited";
  assertFailure((await run({ mode: "dry-run", db: context.db, baseline: tampered, checkpoint: context.checkpointRecord })).error, "BASELINE_INVALID", "none", "baseline.digest");
  const otherEndpoint = { ...envFor("dry-run"), TRIALTAB_PB_MIGRATION_ENDPOINT_ID: "ep-other-11112222", TRIALTAB_PB_MIGRATION_HOST: "ep-other-11112222.c-2.us-east-1.aws.neon.tech" };
  assertFailure((await run({ mode: "dry-run", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, env: otherEndpoint })).error, "BASELINE_INVALID", "none", "baseline.target");
  const runtimeBaseline = { format: "trialtab.runtime-acl-recovery.baseline", version: 1 };
  assertFailure((await run({ mode: "postflight", db: context.db, baseline: runtimeBaseline })).error, "BASELINE_INVALID", "none", "baseline.format");
});

test("arguments are exact per mode and paths must be absolute and outside the repository", () => {
  assert.deepEqual(parsePbArguments(["dry-run", "--baseline", "/tmp/pb-b.json", "--checkpoint", "/tmp/pb-c.json"]).mode, "dry-run");
  for (const argv of [
    ["migrate", "--baseline", "/tmp/pb-b.json"],
    ["preflight", "--baseline", "/tmp/pb-b.json"],
    ["postflight", "--baseline", "relative.json"],
    ["postflight", "--baseline", `${process.cwd()}/baseline.json`],
    ["validate", "--baseline", "/tmp/a", "--baseline", "/tmp/b"],
    ["deploy", "--baseline", "/tmp/a"],
  ]) {
    assert.throws(() => parsePbArguments(argv), PbMigrationError, argv.join(" "));
  }
});

function runCli(args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/postgresql/persistent-beta-migration.ts", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...environment(), ...extraEnv } as unknown as NodeJS.ProcessEnv,
    input: "",
  });
}

test("CLI fails closed without a TTY and without valid arguments, before any network call", () => {
  const noTty = runCli(["postflight", "--baseline", "/tmp/trialtab-pb-test-missing.json"]);
  assert.equal(noTty.status, 1);
  // Since 0003 is committed, this 0002-only runner refuses the checkout at its
  // local migration check, before reading the baseline or any network call. On any
  // host other than macOS arm64 (for example CI) it refuses the host even earlier.
  const onRequiredHost =
    process.platform === PB_REQUIRED_HOST.platform && process.arch === PB_REQUIRED_HOST.arch;
  const refusal = onRequiredHost ? "migration-directories" : "platform";
  assert.match(noTty.stderr, new RegExp(`^pb-migration: FAIL stage=LOCAL_MIGRATION_MISMATCH reason=${refusal} writes=none\\n$`, "u"));
  const badArgs = runCli(["migrate"]);
  assert.match(badArgs.stderr, /^pb-migration: FAIL stage=CONFIG_INVALID reason=arguments writes=none\n$/u);
  const forbidden = runCli(["validate", "--baseline", "/tmp/x.json"], { PGPASSWORD: "secret" });
  // The forbidden-variable check runs after the host check, so other hosts refuse the host first.
  assert.match(
    forbidden.stderr,
    onRequiredHost
      ? /^pb-migration: FAIL stage=CONFIG_INVALID reason=env\.forbidden-variable writes=none\n$/u
      : /^pb-migration: FAIL stage=LOCAL_MIGRATION_MISMATCH reason=platform writes=none\n$/u
  );
  for (const result of [noTty, badArgs, forbidden]) {
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /acl-recovery:/u);
  }
});

// ---------------------------------------------------------------------------
// Hardening (independent review M1-M4, L2-L4)
// ---------------------------------------------------------------------------

test("pinned implementation values equal the independent literal evidence", () => {
  assert.equal(PB_IDENTITY_MARKER, LITERAL_MARKER);
  assert.deepEqual([...PB_PRE_TABLES], LITERAL_PRE_TABLES);
  assert.equal(PB_OWNER_DEFAULT_ACL, LITERAL_OWNER_DEFAULT_ACL);
  assert.equal(PB_TARGET_COMPLETE_ACL, LITERAL_COMPLETE_ACL);
  assert.deepEqual(JSON.parse(JSON.stringify(PB_EXPECTED_OTHER_ACLS)), LITERAL_OTHER_ACLS);
  assert.deepEqual({ ...PB_EXPECTED_RUNTIME_ATTRIBUTES }, LITERAL_RUNTIME_ATTRIBUTES);
  assert.deepEqual({ ...PB_PRE_CATALOG }, {
    application_index_count: 51, migration_index_count: 1, foreign_key_count: 30, enum_count: 17, check_count: 38,
  });
  assert.equal(PB_WRITE_FREE_ATTESTATION, "WRITE-FREE br-sweet-bonus-b8zw7grz");
  assert.equal(PB_CONTROLLED_HOST_ATTESTATION, "CONTROLLED-HOST br-sweet-bonus-b8zw7grz");
});

type Prepared = Awaited<ReturnType<typeof prepared>>;

test("migrate re-verifies everything after the confirmations and never starts Prisma if anything changed", async () => {
  const changes: Array<[string, string, string, (context: Prepared, neonFake: ReturnType<typeof neon>) => void]> = [
    ["sign-in", "BASELINE_MISMATCH", "unchanged.data.AuthenticationChallenge.fingerprint", (c) => {
      c.pb.state.data.Session!.fingerprint = "fp-signed-in";
      c.pb.state.data.AuthenticationChallenge!.fingerprint = "fp-otp";
    }],
    ["other write", "BASELINE_MISMATCH", "unchanged.data.Team.fingerprint", (c) => { c.pb.state.data.Team!.fingerprint = "fp-team"; }],
    ["runtime session", "WRITE_FREE_WINDOW_INVALID", "runtime-sessions-present", (c) => { c.pb.options.activity = () => ({ runtime_sessions: 1 }); }],
    ["prepared transaction", "WRITE_FREE_WINDOW_INVALID", "prepared-transactions-present", (c) => { c.pb.options.activity = () => ({ prepared_transactions: 1 }); }],
    ["advisory lock", "WRITE_FREE_WINDOW_INVALID", "advisory-locks-present", (c) => { c.pb.options.activity = () => ({ advisory_locks: 1 }); }],
    ["checkpoint written", "CHECKPOINT_VERIFICATION_FAILED", "checkpoint.data.Ballot.fingerprint", (c) => { c.checkpoint.state.data.Ballot!.fingerprint = "fp-x"; }],
    ["endpoint moved", "NEON_ENDPOINT_VERIFICATION_FAILED", "endpoint-host", (_c, n) => {
      n.endpoints[PB_TARGET.branchId] = [{ id: ENDPOINT_ID, host: `${ENDPOINT_ID}.c-3.us-east-1.aws.neon.tech`, project_id: PB_TARGET.projectId, branch_id: PB_TARGET.branchId, type: "read_write" }];
    }],
    ["branch changed", "NEON_BRANCH_VERIFICATION_FAILED", "branch-changed-since-baseline", (_c, n) => { n.branches[PB_TARGET.branchId]!.protected = true; }],
    ["checkpoint endpoint changed", "CHECKPOINT_VERIFICATION_FAILED", "checkpoint-endpoint-changed", (_c, n) => {
      n.endpoints[CHECKPOINT_ID] = [{ id: CHECKPOINT_ENDPOINT, host: CHECKPOINT_HOST, project_id: PB_TARGET.projectId, branch_id: CHECKPOINT_ID, type: "read_write" }];
    }],
  ];
  for (const [label, stage, reason, change] of changes) {
    const context = await prepared();
    const neonFake = neon();
    const result = await run({
      mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, fetch: neonFake,
      onConfirm: (index) => { if (index === 2) change(context, neonFake); },
    });
    assert.equal(result.prompts.length, 3, label);
    assertFailure(result.error, stage, "none", reason);
    assert.equal(result.migrationCalls.length, 0, `${label}: Prisma never started`);
    assert.equal(context.pb.commits, 0, label);
  }
});

test("a baseline that expires while the prompts are open stops migrate before Prisma starts", async () => {
  const context = await prepared();
  let clock = minutes(15);
  const result = await run({
    mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord,
    now: () => clock,
    onConfirm: (index) => { if (index === 2) clock = minutes(12 * 60 + 5); },
  });
  assertFailure(result.error, "WRITE_FREE_WINDOW_INVALID", "none", "baseline-too-old");
  assert.equal(result.migrationCalls.length, 0);
});

test("a PostgreSQL minor update is tolerated; a major-version change stops every comparison", async () => {
  const context = await prepared();
  context.pb.state.server.server_version_num = 180007;
  context.checkpoint.state.server.server_version_num = 180007;
  assert.equal((await run({ mode: "dry-run", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord })).outcome, "DRY_RUN_PASS");
  assert.equal((await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord })).outcome, "MIGRATE_PASS");
  context.pb.state.server.server_version_num = 180008;
  assert.equal((await run({ mode: "acl-apply", db: context.db, baseline: context.baseline, now: minutes(40) })).outcome, "ACL_APPLY_PASS");
  context.pb.state.server.server_version_num = 180009;
  assert.equal((await run({ mode: "postflight", db: context.db, baseline: context.baseline })).outcome, "POSTFLIGHT_PASS");
  context.pb.state.server.server_version_num = 190001;
  assertFailure((await run({ mode: "postflight", db: context.db, baseline: context.baseline })).error, "POSTFLIGHT_FAILED", "none", "server.major-version-changed");

  const major = await prepared();
  major.pb.state.server.server_version_num = 190000;
  const dry = await run({ mode: "dry-run", db: major.db, baseline: major.baseline, checkpoint: major.checkpointRecord });
  assertFailure(dry.error, "BASELINE_MISMATCH", "none", "server.major-version-changed");
  major.checkpoint.state.server.server_version_num = 190000;
  const dry2 = await run({ mode: "dry-run", db: major.db, baseline: major.baseline, checkpoint: major.checkpointRecord });
  assertFailure(dry2.error, "CHECKPOINT_VERIFICATION_FAILED", "none", "server.major-version-changed");
});

test("prepared transactions stop preflight, every write mode, and recovery decisions", async () => {
  const pb = new FakeServer(preState(), { activity: () => ({ prepared_transactions: 1 }) });
  const preflight = await run({ mode: "preflight", db: databases(pb) });
  assertFailure(preflight.error, "PREFLIGHT_STATE_MISMATCH", "none", "prepared-transactions-present");
  assert.equal(preflight.savedBaseline, null);
  const pending = await migrated();
  pending.pb.options.activity = () => ({ prepared_transactions: 1 });
  assertFailure((await run({ mode: "acl-apply", db: pending.db, baseline: pending.baseline, now: minutes(40) })).error, "WRITE_FREE_WINDOW_INVALID", "none", "prepared-transactions-present");
  assert.deepEqual(grants(pending.pb), []);
});

test("validate never classifies while a migration session, advisory lock, or prepared transaction remains", async () => {
  const context = await prepared();
  for (const [activity, reason] of [
    [{ other_owner_sessions: 1 }, "other-owner-sessions-present"],
    [{ advisory_locks: 1 }, "advisory-locks-present"],
    [{ prepared_transactions: 1 }, "prepared-transactions-present"],
    [{ runtime_sessions: 1 }, "runtime-sessions-present"],
  ] as const) {
    const pb = new FakeServer(preState(), { activity: () => activity });
    const result = await run({ mode: "validate", db: databases(pb), baseline: context.baseline });
    assert.equal(result.outcome, null, "never PRE_MIGRATION while activity remains");
    assertFailure(result.error, "VALIDATION_UNEXPECTED_STATE", "none", reason);
  }
});

test("every interrupted, timed-out, or surviving migration process is an unknown outcome, never retried", async () => {
  const outcomes: Array<[PbMigrationResult, string]> = [
    [{ code: null, signal: "SIGTERM", timedOut: true }, "migration-timeout"],
    [{ code: null, signal: "SIGTERM", interrupted: "SIGINT" }, "migration-interrupted-SIGINT"],
    [{ code: null, signal: "SIGTERM", interrupted: "SIGTERM" }, "migration-interrupted-SIGTERM"],
    [{ code: 0, signal: null, descendantsOutlivedWrapper: true }, "migration-descendants-outlived-wrapper"],
    [{ code: null, signal: "SIGKILL", timedOut: true, survivors: true }, "migration-processes-survived"],
    [{ code: 0, signal: null, survivors: true }, "migration-processes-survived"],
    [{ code: 0, signal: null, deadlineExceeded: true }, "migration-supervision-deadline-exceeded"],
  ];
  for (const [outcome, reason] of outcomes) {
    assert.equal(migrationOutcomeReason(outcome), reason);
    const context = await prepared();
    const result = await run({
      mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord,
      migration: (pb) => { pb.state = applyMigration(pb.state); return outcome; },
    });
    assertFailure(result.error, "MIGRATION_OUTCOME_UNKNOWN", "unknown", reason);
    assert.equal(result.migrationCalls.length, 1);
    assert.equal(context.db.connections.length, result.connectionsAtMigration, "no inspection is attempted by migrate itself");
  }
  assert.equal(migrationOutcomeReason({ code: 0, signal: null }), null);
});

// Real child processes on this host (macOS here; the same POSIX process-group
// semantics apply on Linux).
const GRANDCHILD = `require("fs").writeFileSync(process.argv[2], String(process.pid));
if (process.argv[3] === "ignore-term") process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);`;
const WRAPPER = `const { spawn } = require("child_process");
spawn(process.execPath, [require("path").join(__dirname, "grandchild.cjs"), process.argv[2], process.argv[3] || ""], { stdio: "ignore" });
if (process.argv[4] === "exit-now") setTimeout(() => process.exit(0), 300); else setInterval(() => {}, 1000);`;

// Every fixture process runs from, or names in its arguments, a unique
// mkdtemp marker. Cleanup kills only processes whose command line contains
// one of this file's markers, so it never touches an unrelated or reused PID,
// and it runs from t.after() even when an assertion fails.
const fixtureMarkers = new Set<string>();

function processesWithMarker(marker: string): number[] {
  const listing = execFileSync("ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8" });
  return listing.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/u.exec(line);
    if (!match) return [];
    const pid = Number(match[1]);
    return pid !== process.pid && match[2]!.includes(marker) ? [pid] : [];
  });
}

function killMarkedProcesses(marker: string) {
  for (const pid of processesWithMarker(marker)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

after(() => {
  for (const marker of fixtureMarkers) killMarkedProcesses(marker);
  for (const pid of prismaLeaders) killVerifiedPrismaValidateGroup(pid);
});

async function newMarker(prefix: string, t: { after(fn: () => void): void }) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const marker = directory.split("/").at(-1)!;
  fixtureMarkers.add(marker);
  t.after(() => killMarkedProcesses(marker));
  return { directory, marker };
}

async function processFixture(t: { after(fn: () => void): void }) {
  const { directory, marker } = await newMarker("trialtab-pb-group-", t);
  await writeFile(join(directory, "grandchild.cjs"), GRANDCHILD);
  await writeFile(join(directory, "wrapper.cjs"), WRAPPER);
  return { directory, marker };
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function grandchildPid(directory: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      return Number(await readFile(join(directory, "pid"), "utf8"));
    } catch {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
    }
  }
  throw new Error("grandchild did not start");
}

const groupOptions = (directory: string, args: string[], signalSource = new EventEmitter()) => ({
  command: process.execPath,
  args: [join(directory, "wrapper.cjs"), join(directory, "pid"), ...args],
  cwd: directory,
  env: { PATH: process.env.PATH ?? "" },
  timeoutMs: 60_000,
  graceMs: 1_000,
  settleMs: 500,
  signalSource,
});

const PROCESS_TEST = { timeout: 30_000 };

test("process group: a timeout terminates the wrapper and every descendant", PROCESS_TEST, async (t) => {
  const { directory, marker } = await processFixture(t);
  const result = await runProcessGroup({ ...groupOptions(directory, []), timeoutMs: 1_000 });
  const pid = await grandchildPid(directory);
  assert.equal(result.timedOut, true);
  assert.equal(result.survivors, false);
  assert.equal(isAlive(pid), false, "the grandchild (the schema engine's position) is gone");
  assert.deepEqual(processesWithMarker(marker), [], "no wrapper or grandchild remains");
  assert.equal(migrationOutcomeReason(result), "migration-timeout");
});

test("process group: SIGINT and SIGTERM terminate the whole tree and are reported as interrupted", PROCESS_TEST, async (t) => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const { directory, marker } = await processFixture(t);
    const source = new EventEmitter();
    const running = runProcessGroup(groupOptions(directory, [], source));
    const pid = await grandchildPid(directory);
    source.emit(signal);
    const result = await running;
    assert.equal(result.interrupted, signal);
    assert.equal(result.survivors, false);
    assert.equal(isAlive(pid), false);
    assert.deepEqual(processesWithMarker(marker), []);
    assert.equal(source.listenerCount(signal), 0, "signal handlers are removed afterwards");
    assert.equal(migrationOutcomeReason(result), `migration-interrupted-${signal}`);
  }
});

test("process group: a descendant that ignores SIGTERM is escalated to SIGKILL", PROCESS_TEST, async (t) => {
  const { directory, marker } = await processFixture(t);
  const source = new EventEmitter();
  const running = runProcessGroup(groupOptions(directory, ["ignore-term"], source));
  const pid = await grandchildPid(directory);
  source.emit("SIGTERM");
  const result = await running;
  assert.equal(result.survivors, false);
  assert.equal(isAlive(pid), false);
  assert.deepEqual(processesWithMarker(marker), []);
});

test("process group: a wrapper that exits while a descendant still runs is not a success", PROCESS_TEST, async (t) => {
  const { directory, marker } = await processFixture(t);
  const result = await runProcessGroup(groupOptions(directory, ["", "exit-now"]));
  const pid = await grandchildPid(directory);
  assert.equal(result.code, 0);
  assert.equal(result.descendantsOutlivedWrapper, true);
  assert.equal(result.survivors, false);
  assert.equal(isAlive(pid), false);
  assert.deepEqual(processesWithMarker(marker), []);
  assert.equal(migrationOutcomeReason(result), "migration-descendants-outlived-wrapper");
});

test("process group: a hard deadline ends supervision even if termination never takes effect", PROCESS_TEST, async (t) => {
  const { marker } = await newMarker("trialtab-pb-deadline-", t);
  const started = Date.now();
  let leader: number | null = null;
  const result = await runProcessGroup({
    command: process.execPath,
    args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);", marker],
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 200,
    graceMs: 100,
    settleMs: 100,
    hardDeadlineMs: 800,
    signalSource: new EventEmitter(),
    processApi: { kill: () => undefined }, // signals never take effect
    onSpawn: (pid) => {
      leader = pid;
    },
  });
  assert.ok(Date.now() - started < 5_000, "supervision is bounded");
  assert.equal(result.deadlineExceeded, true);
  assert.equal(result.survivors, true);
  assert.notEqual(migrationOutcomeReason(result), null, "never a success");
  assert.ok(leader !== null && processesWithMarker(marker).includes(leader), "the unkillable leader is still ours to clean up");
});

test("process group: after a deadline failure the supervising process can exit while the leader survives", PROCESS_TEST, async (t) => {
  const { directory, marker } = await newMarker("trialtab-pb-unref-", t);
  const script = join(directory, "supervise.mts");
  const tool = join(process.cwd(), "scripts/postgresql/persistent-beta-migration.ts");
  await writeFile(
    script,
    [
      'import { EventEmitter } from "node:events";',
      `import { runProcessGroup } from ${JSON.stringify(tool)};`,
      "const marker = process.argv[2]!;",
      "const result = await runProcessGroup({",
      '  command: process.execPath, args: ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000);", marker],',
      '  cwd: process.cwd(), env: { PATH: process.env.PATH ?? "" },',
      "  timeoutMs: 200, graceMs: 100, settleMs: 100, hardDeadlineMs: 800, signalSource: new EventEmitter(),",
      "  processApi: { kill: () => undefined },",
      "  onSpawn: (pid) => process.stdout.write(`leader=${pid}\\n`),",
      "});",
      "process.stdout.write(`deadline=${result.deadlineExceeded} survivors=${result.survivors}\\n`);",
      "// No process.exit(): the event loop must drain by itself.",
      "",
    ].join("\n")
  );
  const supervisor = spawnSync(process.execPath, ["--import", "tsx", script, marker], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 20_000,
    env: { PATH: process.env.PATH ?? "", HOME: directory } as unknown as NodeJS.ProcessEnv,
  });
  assert.equal(supervisor.error, undefined, "the supervising process exited on its own");
  assert.equal(supervisor.status, 0, supervisor.stderr.slice(0, 400));
  assert.match(supervisor.stdout, /deadline=true survivors=true/u);
  const leader = Number(/leader=(\d+)/u.exec(supervisor.stdout)?.[1]);
  assert.ok(processesWithMarker(marker).includes(leader), "the leader outlived the supervisor (cleaned up by marker)");
});

test("process group: survivors after SIGKILL, unsupported platforms, and clean exits", PROCESS_TEST, async () => {
  const stuck = await runProcessGroup({
    command: process.execPath, args: ["-e", "process.exit(0)"], cwd: process.cwd(), env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000, graceMs: 200, settleMs: 100, signalSource: new EventEmitter(),
    processApi: { kill: () => undefined }, // the group never disappears
  });
  assert.equal(stuck.survivors, true);
  assert.equal(migrationOutcomeReason(stuck), "migration-processes-survived");
  const windows = await runProcessGroup({ ...groupOptions(process.cwd(), []), platform: "win32" });
  assert.equal(windows.error, true);
  const clean = await runProcessGroup({
    command: process.execPath, args: ["-e", "process.exit(0)"], cwd: process.cwd(), env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000, graceMs: 500, settleMs: 200, signalSource: new EventEmitter(),
  });
  assert.equal(migrationOutcomeReason(clean), null);
});

test("process group: this tool passes the migration URL only through the environment, never as an argument", PROCESS_TEST, async (t) => {
  const { directory } = await newMarker("trialtab-pb-argv-", t);
  const secretUrl = `postgresql://${OWNER}:${PASSWORD}@${HOST}/neondb?sslmode=require`;
  const script = `require("fs").writeFileSync(process.argv[2], JSON.stringify({ argv: process.argv, env: process.env.TRIALTAB_POSTGRES_DIRECT_URL }));`;
  await writeFile(join(directory, "probe.cjs"), script);
  const result = await runProcessGroup({
    command: process.execPath, args: [join(directory, "probe.cjs"), join(directory, "out.json")], cwd: directory,
    env: { PATH: process.env.PATH ?? "", TRIALTAB_POSTGRES_DIRECT_URL: secretUrl },
    timeoutMs: 60_000, graceMs: 500, settleMs: 200, signalSource: new EventEmitter(),
  });
  assert.equal(migrationOutcomeReason(result), null);
  const observed = JSON.parse(await readFile(join(directory, "out.json"), "utf8")) as { argv: string[]; env: string };
  assert.equal(observed.env, secretUrl);
  assert.ok(observed.argv.every((argument) => !argument.includes(PASSWORD)));
});

test("migrate output warns about the Prisma argument exposure without printing any secret", async () => {
  const context = await prepared();
  const result = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord });
  assert.equal(result.outcome, "MIGRATE_PASS");
  assert.ok(result.lines.some((line) => line.includes("schema engine as a process argument")));
  const text = [...result.lines, ...result.prompts].join("\n");
  for (const forbidden of [PASSWORD, API_KEY, encodeURIComponent(PASSWORD), "postgresql://"]) {
    assert.ok(!text.includes(forbidden), `leaked ${forbidden}`);
  }
  assert.ok(result.lines.some((line) => line.includes("after-confirmation checks=PASS")));
});

// ---------------------------------------------------------------------------
// H1: Prisma's checkpoint process
// ---------------------------------------------------------------------------

test("installed Prisma 7.8.0: CHECKPOINT_DISABLE stops the only detached checkpoint fork", async () => {
  const cli = await readFile("node_modules/prisma/build/index.js", "utf8");
  const manifest = JSON.parse(await readFile("node_modules/prisma/package.json", "utf8")) as { version: string };
  assert.equal(manifest.version, "7.8.0", "re-review this test if Prisma changes");
  // The dispatcher runs the checkpoint check for every command (migrate deploy included)...
  assert.ok(cli.includes("let c=this.cmds[a];if(c){let u=CZe({schemaPathFromConfig:n.schema,baseDir:o})"));
  // ...and that check returns before forking when CHECKPOINT_DISABLE is set.
  assert.ok(cli.includes("async function CZe({schemaPathFromConfig:e,baseDir:r}){if(process.env.CHECKPOINT_DISABLE)return"));
  // The fork: build/child.js, detached, with the whole environment.
  assert.ok(cli.includes("function spawn(e){return child_process.fork(childPath,[JSON.stringify(e)],getForkOpts(e))}"));
  assert.ok(cli.includes('function getForkOpts(e){return e.unref===!0?{detached:!0,stdio:process.env.CHECKPOINT_DEBUG_STDOUT?"inherit":"ignore",env:process.env}'));
  assert.equal(cli.split("detached:!0").length - 1, 1, "the checkpoint fork is the only detached:true literal");
  // The other detached spawns belong to the browser-opening helper (xdg-open/open), not migrate deploy.
  for (const marker of ["c.detached=!0", "a.detached=!0"]) {
    let index = cli.indexOf(marker);
    while (index >= 0) {
      assert.ok(cli.slice(Math.max(0, index - 600), index).includes("xdg-open"), marker);
      index = cli.indexOf(marker, index + 1);
    }
  }
  const config = resolvePbConfig("migrate", envFor("migrate"));
  assert.equal(pbMigrationChildEnvironment(config, PASSWORD, envFor("migrate")).CHECKPOINT_DISABLE, "1");
});

// Responses are held open until release(), so a checkpoint process that
// reached the sink is still running and can be inspected.
async function telemetrySink(t: { after(fn: () => void): void }) {
  const requests: string[] = [];
  const held: ServerResponse[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    held.push(response);
  });
  const release = () => {
    for (const response of held.splice(0)) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    }
  };
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  t.after(() => {
    release();
    server.closeAllConnections();
    server.close();
  });
  const address = server.address() as { port: number };
  return { requests, release, endpoint: `http://127.0.0.1:${address.port}` };
}

function processGroupsWithMarker(marker: string): Array<{ pid: number; pgid: number }> {
  const listing = execFileSync("ps", ["-A", "-ww", "-o", "pid=,pgid=,command="], { encoding: "utf8" });
  return listing.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    if (!match || Number(match[1]) === process.pid || !match[3]!.includes(marker)) return [];
    return [{ pid: Number(match[1]), pgid: Number(match[2]) }];
  });
}

const PRISMA_VALIDATE_ARGS = ["node_modules/prisma/build/index.js", "validate", "--config", "prisma/postgresql/prisma.validation.config.ts"];

// The real-CLI leader carries no marker (only its environment does), so its
// PID is recorded at spawn. Cleanup signals that PID's group only while the
// PID still leads its own group and runs exactly this test's command, so a
// reused PID or any unrelated process is never touched.
const prismaLeaders = new Set<number>();

function killVerifiedPrismaValidateGroup(pid: number): boolean {
  let row: string;
  try {
    row = execFileSync("ps", ["-ww", "-o", "pgid=,command=", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return false; // Already gone.
  }
  const match = /^(\d+)\s+(.*)$/u.exec(row);
  if (!match || Number(match[1]) !== pid) return false;
  if (match[2] !== [process.execPath, ...PRISMA_VALIDATE_ARGS].join(" ")) return false;
  try {
    process.kill(-pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

async function runPrismaValidate(
  t: { after(fn: () => void): void },
  env: Record<string, string>,
  onSpawn?: (pid: number) => void
) {
  let leader: number | null = null;
  t.after(() => {
    if (leader !== null) killVerifiedPrismaValidateGroup(leader);
  });
  return runProcessGroup({
    command: process.execPath,
    args: PRISMA_VALIDATE_ARGS,
    cwd: process.cwd(),
    env,
    timeoutMs: 60_000,
    graceMs: 2_000,
    settleMs: 1_000,
    signalSource: new EventEmitter(),
    onSpawn: (pid) => {
      leader = pid;
      prismaLeaders.add(pid);
      onSpawn?.(pid);
    },
  });
}

test("real-CLI cleanup never signals a process that is not this test's Prisma leader", PROCESS_TEST, async (t) => {
  const { marker } = await newMarker("trialtab-pb-cleanup-identity-", t);
  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);", marker], {
    detached: true,
    stdio: "ignore",
  });
  unrelated.unref();
  assert.ok(await waitFor(() => processesWithMarker(marker).includes(unrelated.pid!), 5_000));
  // It leads its own group, like the Prisma leader, but runs another command.
  assert.equal(killVerifiedPrismaValidateGroup(unrelated.pid!), false);
  assert.equal(killVerifiedPrismaValidateGroup(process.pid), false);
  assert.ok(processesWithMarker(marker).includes(unrelated.pid!), "the unrelated process was not signalled");
});

async function waitFor(condition: () => boolean, ms: number) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !condition()) await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  return condition();
}

test("real Prisma CLI: without CHECKPOINT_DISABLE a detached checkpoint process escapes supervision; with it, none starts", { timeout: 90_000 }, async (t) => {
  // Everything stays on this host: the telemetry endpoint is a local server and
  // HOME is a throwaway directory, so Prisma's cache is not touched.
  const sink = await telemetrySink(t);
  const control = await newMarker("trialtab-pb-checkpoint-control-", t);
  let leader: number | null = null;
  const controlResult = await runPrismaValidate(
    t,
    {
      PATH: process.env.PATH ?? "",
      HOME: control.directory,
      PRISMA_TELEMETRY_ENDPOINT: sink.endpoint,
      PRISMA_TELEMETRY_INFORMATION: control.marker,
    },
    (pid) => {
      leader = pid;
    }
  );
  assert.equal(migrationOutcomeReason(controlResult), null, "the supervisor cannot see the escaped process");
  assert.ok(
    await waitFor(() => sink.requests.some((url) => url.includes(control.marker)), 15_000),
    "negative control: the detached checkpoint process ran"
  );
  // The sink is still holding its response, so the checkpoint process is alive:
  // it is not the leader and not in the leader's (supervised) process group.
  assert.ok(leader !== null);
  const escaped = processGroupsWithMarker(control.marker);
  assert.ok(escaped.length > 0, "the checkpoint process is still running");
  for (const { pid, pgid } of escaped) {
    assert.notEqual(pid, leader);
    assert.notEqual(pgid, leader, "negative control: the checkpoint process runs outside the supervised group");
  }
  sink.release();

  const disabled = await newMarker("trialtab-pb-checkpoint-disabled-", t);
  const disabledResult = await runPrismaValidate(t, {
    PATH: process.env.PATH ?? "",
    HOME: disabled.directory,
    PRISMA_TELEMETRY_ENDPOINT: sink.endpoint,
    PRISMA_TELEMETRY_INFORMATION: disabled.marker,
    CHECKPOINT_DISABLE: "1",
  });
  assert.equal(migrationOutcomeReason(disabledResult), null);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 3_000));
  assert.ok(!sink.requests.some((url) => url.includes(disabled.marker)), "no checkpoint request");
  assert.deepEqual(processesWithMarker(disabled.marker), [], "no unsupervised checkpoint process");
});

// ---------------------------------------------------------------------------
// M1: local file integrity
// ---------------------------------------------------------------------------

test("the integrity pins are unchanged, and the 0002-only runner refuses a checkout containing 0003", async () => {
  assert.deepEqual([...PB_INTEGRITY_FILES], LITERAL_INTEGRITY_FILES);
  assert.deepEqual([...PB_MIGRATION_ENTRIES], [
    "0001_complete_foundation/migration.sql",
    "0002_add_tournament_role_grants/migration.sql",
    "migration_lock.toml",
  ]);
  const { readLocalMigrations, assertLocalMigrations } = await import("../scripts/postgresql/persistent-beta-migration");
  const real = await readLocalMigrations();
  assert.equal(real.prismaVersion, "7.8.0");
  // The reviewed digests stay pinned to the 0002 checkout. This runner applied
  // 0002 to Persistent Beta once; later migrations go through the registry-
  // driven deploy, so a checkout containing 0003 is refused, never re-pinned.
  assert.deepEqual({ ...PB_INTEGRITY_DIGESTS }, LITERAL_INTEGRITY_DIGESTS);
  assert.ok(real.directories.includes("0003_add_judge_identity_retirement"));
  assert.throws(
    () => assertLocalMigrations(real),
    (error: unknown) =>
      error instanceof Error &&
      "stage" in error &&
      (error as { stage: unknown }).stage === "LOCAL_MIGRATION_MISMATCH" &&
      "reason" in error &&
      (error as { reason: unknown }).reason === "migration-directories"
  );
  // The exact 0002 checkout still passes: only the directory set differs.
  const later = [
    "0003_add_judge_identity_retirement",
    "0004_allow_draft_score_without_value",
    "0005_add_user_passwords",
    "0006_add_tournament_registrations",
    "0007_add_tournament_status",
    "0008_add_registration_participant_details",
  ];
  assert.ok(real.directories.includes("0008_add_registration_participant_details"));
  assert.doesNotThrow(() =>
    assertLocalMigrations({
      ...real,
      directories: real.directories.filter((name) => !later.includes(name)),
      checksums: Object.fromEntries(
        Object.entries(real.checksums).filter(([name]) => !later.includes(name))
      ),
      migrationEntries: real.migrationEntries.filter(
        (entry) => !later.some((name) => entry.startsWith(`${name}/`))
      ),
      fileDigests: { ...LITERAL_INTEGRITY_DIGESTS },
    })
  );
});

test("a checkout or edit while the prompts are open stops migrate before Prisma starts", async () => {
  const edits: Array<[string, (local: PbLocalMigrations) => PbLocalMigrations, RegExp]> = [
    ["runner edited", (l) => ({ ...l, fileDigests: { ...l.fileDigests, "scripts/postgresql/migrate-deploy.ts": "c".repeat(64) } }), /^digest\.scripts_postgresql_migrate-deploy\.ts$/u],
    ["registry edited", (l) => ({ ...l, fileDigests: { ...l.fileDigests, "scripts/postgresql/migration-registry.ts": "9".repeat(64) } }), /^digest\.scripts_postgresql_migration-registry\.ts$/u],
    ["schema edited", (l) => ({ ...l, fileDigests: { ...l.fileDigests, "prisma/postgresql/schema.prisma": "d".repeat(64) } }), /^digest\.prisma_postgresql_schema\.prisma$/u],
    ["Prisma reinstalled", (l) => ({ ...l, fileDigests: { ...l.fileDigests, "node_modules/prisma/build/index.js": "e".repeat(64) } }), /^digest\.node_modules_prisma_build_index\.js$/u],
    ["engine replaced", (l) => ({ ...l, fileDigests: { ...l.fileDigests, "node_modules/@prisma/engines/schema-engine-darwin-arm64": "7".repeat(64) } }), /^digest\.node_modules__prisma_engines_schema-engine-darwin-arm64$/u],
    ["0002 edited", (l) => ({ ...l, checksums: { ...l.checksums, "0002_add_tournament_role_grants": "f".repeat(64) } }), /^checksum\.0002_add_tournament_role_grants$/u],
    ["0003 added", (l) => ({ ...l, directories: [...l.directories, "0003_more"], migrationEntries: [...l.migrationEntries, "0003_more/migration.sql"] }), /^migration-directories$/u],
    ["stray file", (l) => ({ ...l, migrationEntries: [...l.migrationEntries, "notes.txt"] }), /^migration-entries$/u],
  ];
  for (const [label, edit, reason] of edits) {
    const context = await prepared();
    let current = localFixture();
    const result = await run({
      mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord,
      local: () => current,
      onConfirm: (index) => { if (index === 2) current = edit(current); },
    });
    assertFailure(result.error, "LOCAL_MIGRATION_MISMATCH", "none", reason);
    assert.equal(result.migrationCalls.length, 0, `${label}: Prisma never started`);
  }
});

test("the local files are re-read after every post-prompt network check, immediately before Prisma starts", async () => {
  const context = await prepared();
  const fetchFake = neon();
  const neonCallsAtLocalRead: number[] = [];
  let neonCallsAtMigration: number | null = null;
  let neonCallsAfterPrompts: number | null = null;
  const result = await run({
    mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, fetch: fetchFake,
    local: () => {
      neonCallsAtLocalRead.push(fetchFake.calls.length);
      return localFixture();
    },
    onConfirm: (index) => { if (index === 2) neonCallsAfterPrompts = fetchFake.calls.length; },
    migration: (pb) => {
      neonCallsAtMigration = fetchFake.calls.length;
      return successfulMigration(pb);
    },
  });
  assert.equal(result.outcome, "MIGRATE_PASS");
  assert.ok(neonCallsAtMigration! > neonCallsAfterPrompts!, "the Neon checks were repeated after the prompts");
  assert.equal(neonCallsAtLocalRead.at(-1), neonCallsAtMigration, "no Neon call between the last local read and Prisma");
});

// ---------------------------------------------------------------------------
// L-b: operator host
// ---------------------------------------------------------------------------

test("every mode refuses any host but darwin/arm64 before reading files, Neon, or the database", async () => {
  const context = await prepared();
  const hosts = [
    { platform: "linux", arch: "arm64" },
    { platform: "linux", arch: "x64" },
    { platform: "darwin", arch: "x64" }, // includes x64 Node under Rosetta
    { platform: "win32", arch: "x64" },
  ];
  for (const host of hosts) {
    for (const mode of ["preflight", "checkpoint-verify", "dry-run", "migrate", "acl-rehearse", "acl-apply", "postflight", "validate"]) {
      let localReads = 0;
      const connectionsBefore = context.db.connections.length;
      const result = await run({
        mode, db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, host,
        local: () => {
          localReads += 1;
          return localFixture();
        },
      });
      assertFailure(result.error, "LOCAL_MIGRATION_MISMATCH", "none", "platform");
      assert.equal(localReads, 0, `${mode} ${host.platform}/${host.arch}`);
      assert.equal(result.neon.calls.length, 0);
      assert.equal(context.db.connections.length, connectionsBefore);
      assert.equal(result.migrationCalls.length, 0);
    }
  }
  const allowed = await run({
    mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord,
    host: { platform: "darwin", arch: "arm64" },
  });
  assert.equal(allowed.outcome, "MIGRATE_PASS");
});

// ---------------------------------------------------------------------------
// L-c: pre-spawn validation versus migration process start
// ---------------------------------------------------------------------------

test("local_files=PASS follows the final re-check, and migration_process=STARTED marks the actual spawn", async () => {
  const has = (lines: string[], text: string) => lines.filter((line) => line.includes(text)).length;
  const at = (lines: string[], text: string) => lines.findIndex((line) => line.includes(text));

  const passing = await prepared();
  const pass = await run({ mode: "migrate", db: passing.db, baseline: passing.baseline, checkpoint: passing.checkpointRecord });
  assert.equal(pass.outcome, "MIGRATE_PASS");
  assert.equal(pass.lines.filter((line) => line.includes("checks=PASS") && line.includes("local files")).length, 0);
  assert.ok(at(pass.lines, "after-confirmation checks=PASS") < at(pass.lines, "local_files=PASS"));
  assert.ok(at(pass.lines, "local_files=PASS") < at(pass.lines, "pre_spawn_checks=PASS"));
  assert.ok(at(pass.lines, "pre_spawn_checks=PASS") < at(pass.lines, "migration_process=STARTED"));
  assert.equal(has(pass.lines, "migration_process=STARTED"), 1);

  // A stale checkout found by the final re-check: no PASS claim, no process.
  const stale = await prepared();
  let current = localFixture();
  const staleRun = await run({
    mode: "migrate", db: stale.db, baseline: stale.baseline, checkpoint: stale.checkpointRecord,
    local: () => current,
    onConfirm: (index) => {
      if (index === 2) current = { ...current, fileDigests: { ...current.fileDigests, "tsconfig.json": "6".repeat(64) } };
    },
  });
  assertFailure(staleRun.error, "LOCAL_MIGRATION_MISMATCH", "none");
  assert.equal(has(staleRun.lines, "after-confirmation checks=PASS"), 1);
  assert.equal(has(staleRun.lines, "local_files=PASS"), 0);
  assert.equal(has(staleRun.lines, "pre_spawn_checks=PASS"), 0);
  assert.equal(has(staleRun.lines, "migration_process=STARTED"), 0);

  // Interrupted and failed runs after a real spawn still say STARTED.
  const failures: Migration[] = [
    () => ({ code: null, signal: null, interrupted: "SIGINT" }),
    () => ({ code: 1, signal: null }),
    () => ({ code: null, signal: null, timedOut: true }),
  ];
  for (const migration of failures) {
    const context = await prepared();
    const result = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord, migration });
    assertFailure(result.error, "MIGRATION_OUTCOME_UNKNOWN", "unknown");
    assert.equal(has(result.lines, "migration_process=STARTED"), 1);
  }

  // A spawn that never produced a process: unknown, but no STARTED line.
  const unspawned = await prepared();
  const spawnError = await run({
    mode: "migrate", db: unspawned.db, baseline: unspawned.baseline, checkpoint: unspawned.checkpointRecord,
    spawned: false, migration: () => ({ code: null, signal: null, error: true }),
  });
  assertFailure(spawnError.error, "MIGRATION_OUTCOME_UNKNOWN", "unknown", "migration-process-error");
  assert.equal(has(spawnError.lines, "pre_spawn_checks=PASS"), 1);
  assert.equal(has(spawnError.lines, "migration_process=STARTED"), 0);
});

test("process group: onSpawn fires once for a real process and never for a failed spawn", PROCESS_TEST, async () => {
  const spawned: number[] = [];
  const ok = await runProcessGroup({
    command: process.execPath, args: ["-e", "process.exit(0)"], cwd: process.cwd(), env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000, graceMs: 500, settleMs: 200, signalSource: new EventEmitter(),
    onSpawn: (pid) => spawned.push(pid),
  });
  assert.equal(migrationOutcomeReason(ok), null);
  assert.equal(spawned.length, 1);
  assert.ok(spawned[0]! > 0);

  const missing: number[] = [];
  const failed = await runProcessGroup({
    command: "/nonexistent/trialtab-pb-no-such-binary", args: [], cwd: process.cwd(), env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000, graceMs: 500, settleMs: 200, signalSource: new EventEmitter(),
    onSpawn: (pid) => missing.push(pid),
  });
  assert.equal(migrationOutcomeReason(failed), "migration-process-error");
  assert.deepEqual(missing, []);
});

// ---------------------------------------------------------------------------
// M3: owner-session isolation
// ---------------------------------------------------------------------------

test("every tool connection is tagged and only untagged owner sessions count as unexpected", async () => {
  const context = await prepared();
  context.pb.options.activity = () => ({ own_tool_sessions: 3 });
  const result = await run({ mode: "migrate", db: context.db, baseline: context.baseline, checkpoint: context.checkpointRecord });
  assert.equal(result.outcome, "MIGRATE_PASS");
  for (const connection of context.db.connections) {
    assert.equal(new URL(connection).searchParams.get("application_name"), APPLICATION_NAME);
  }
  assert.equal(new URL(result.migrationCalls[0]!.TRIALTAB_POSTGRES_DIRECT_URL!).searchParams.get("application_name"), null);
});

test("an unexpected owner session blocks migrate (before and after the prompts) and acl-apply", async () => {
  const before = await prepared();
  before.pb.options.activity = () => ({ other_owner_sessions: 1 });
  const early = await run({ mode: "migrate", db: before.db, baseline: before.baseline, checkpoint: before.checkpointRecord });
  assertFailure(early.error, "WRITE_FREE_WINDOW_INVALID", "none", "other-owner-sessions-present");
  assert.equal(early.prompts.length, 0);
  assert.equal(early.migrationCalls.length, 0);

  const during = await prepared();
  const late = await run({
    mode: "migrate", db: during.db, baseline: during.baseline, checkpoint: during.checkpointRecord,
    onConfirm: (index) => { if (index === 2) during.pb.options.activity = () => ({ other_owner_sessions: 1 }); },
  });
  assertFailure(late.error, "WRITE_FREE_WINDOW_INVALID", "none", "other-owner-sessions-present");
  assert.equal(late.migrationCalls.length, 0);

  const pending = await migrated();
  pending.pb.options.activity = () => ({ other_owner_sessions: 1 });
  const acl = await run({ mode: "acl-apply", db: pending.db, baseline: pending.baseline, now: minutes(40) });
  assertFailure(acl.error, "WRITE_FREE_WINDOW_INVALID", "none", "other-owner-sessions-present");
  assert.deepEqual(grants(pending.pb), []);
});

test("a session that appears while the ACL prompt is open stops the GRANT inside the transaction", async () => {
  const arrivals: Array<[Partial<PbActivity>, string]> = [
    [{ other_owner_sessions: 1 }, "activity.other-owner-sessions-present"],
    [{ runtime_sessions: 1 }, "activity.runtime-sessions-present"],
    [{ advisory_locks: 1 }, "activity.advisory-locks-present"],
    [{ prepared_transactions: 1 }, "activity.prepared-transactions-present"],
  ];
  for (const mode of ["acl-rehearse", "acl-apply"] as const) {
    for (const [activity, reason] of arrivals) {
      const context = await migrated();
      const before = structuredClone(context.pb.state);
      const result = await run({
        mode, db: context.db, baseline: context.baseline, now: minutes(40),
        onConfirm: () => { context.pb.options.activity = () => activity; },
      });
      assertFailure(result.error, "ACL_VERIFICATION_FAILED", "not-committed", reason);
      assert.equal(result.prompts.length, 1, `${mode} ${reason}: the pre-prompt check passed`);
      assert.deepEqual(grants(context.pb), [], `${mode} ${reason}: the GRANT was never sent`);
      assert.equal(context.pb.commits, 0);
      assert.deepEqual(context.pb.state, before);
    }
  }
});

test("after the migration, lingering sessions are awaited read-only within a bound, then must be gone", async () => {
  const lingering = await prepared();
  let migratedAt: number | null = null;
  lingering.pb.options.activity = (read) => (migratedAt !== null && read <= migratedAt + 2 ? { other_owner_sessions: 1, advisory_locks: 1 } : {});
  const passed = await run({
    mode: "migrate", db: lingering.db, baseline: lingering.baseline, checkpoint: lingering.checkpointRecord,
    migration: (pb) => {
      migratedAt = pb.activityReads;
      pb.state = applyMigration(pb.state);
      return { code: 0, signal: null };
    },
  });
  assert.equal(passed.outcome, "MIGRATE_PASS");
  assert.deepEqual(passed.sleeps, [2_000, 2_000]);

  const stuck = await prepared();
  let done = false;
  stuck.pb.options.activity = () => (done ? { other_owner_sessions: 1 } : {});
  const failed = await run({
    mode: "migrate", db: stuck.db, baseline: stuck.baseline, checkpoint: stuck.checkpointRecord,
    migration: (pb) => {
      done = true;
      pb.state = applyMigration(pb.state);
      return { code: 0, signal: null };
    },
  });
  assertFailure(failed.error, "POST_MIGRATION_VERIFICATION_FAILED", "committed", "other-owner-sessions-present");
  assert.equal(failed.sleeps.length, 4, "bounded: five read-only snapshots in total");
  assert.equal(failed.migrationCalls.length, 1, "never retried");
});

// ---------------------------------------------------------------------------
// REPEATABLE READ snapshots and the CLI outcome guard
// ---------------------------------------------------------------------------

test("read-only snapshots run in REPEATABLE READ and the level is confirmed on the server", async () => {
  const pb = new FakeServer(preState());
  const result = await run({ mode: "preflight", db: databases(pb) });
  assert.equal(result.outcome, "PREFLIGHT_PASS");
  assert.equal(pb.isolationStatements, 1);
  assert.equal(pb.statements[0], "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
  const downgraded = new FakeServer(preState(), { reportIsolation: "read committed" });
  const refused = await run({ mode: "preflight", db: databases(downgraded) });
  assertFailure(refused.error, "PREFLIGHT_STATE_MISMATCH", "none", "read-only.isolation");
});

test("the CLI outcome guard owes writes=unknown whenever a spawned run ends without OUTCOME or FAIL", () => {
  const untouched = createPbOutcomeGuard();
  assert.equal(untouched.exitLine(), null, "nothing is owed before the spawn");
  assert.deepEqual(untouched.signalAction("SIGINT"), { exit: true, line: null });

  const guard = createPbOutcomeGuard();
  guard.spawnStarted();
  assert.deepEqual(guard.signalAction("SIGINT"), { exit: false, line: null }, "the supervisor handles signals while it runs");
  guard.spawnFinished();
  assert.match(guard.signalAction("SIGTERM").line!, /^pb-migration: FAIL stage=MIGRATION_OUTCOME_UNKNOWN reason=interrupted-SIGTERM writes=unknown action=run-validate-read-only-before-anything-else\n$/u);
  assert.match(guard.exitLine()!, /reason=ended-without-definitive-result writes=unknown/u);
  guard.reported();
  assert.equal(guard.exitLine(), null);
});

// ---------------------------------------------------------------------------
// M4 SQL file
// ---------------------------------------------------------------------------

test("the M4 disposable-branch SQL is exactly the tool's six query groups, in order, and strictly read-only", async () => {
  const sql = await readFile("scripts/postgresql/persistent-beta-sql-verification.sql", "utf8");
  const bindings: Record<string, string> = {
    "$1::name": "'trialtab_beta_runtime_01'::name",
    "$2::name": "'neondb_owner'::name",
    "$3::text": "'trialtab-pb-sql-verification'::text",
  };
  const bind = (text: string, values: Record<string, string>) =>
    Object.entries(values).reduce((result, [placeholder, value]) => result.split(placeholder).join(value), text);
  const groups = [
    PB_QUERIES.extras,
    PB_QUERIES.memberships,
    PB_QUERIES.roleGrants,
    bind(PB_QUERIES.activity, bindings),
    bind(ACL_RECOVERY_QUERIES.otherAcls, { "$1::name": "'neondb_owner'::name" }),
    bind(ACL_RECOVERY_QUERIES.attributes, { "$1::name": "'neondb_owner'::name" }),
  ];
  let position = -1;
  for (const query of groups) {
    const index = sql.indexOf(`${query};\n`);
    assert.ok(index > position, `in order: ${query.slice(0, 40)}`);
    position = index;
  }
  assert.match(sql, /br-small-butterfly-b8p5kh9q/u);
  assert.doesNotMatch(sql, /\$\d/u, "no unbound parameter");

  // psql meta-commands: only these exact lines, ON_ERROR_STOP before BEGIN.
  const lines = sql.split("\n");
  for (const line of lines.filter((candidate) => candidate.startsWith("\\"))) {
    assert.match(line, /^\\(set ON_ERROR_STOP on|pset pager off|echo '[^'\\]*')$/u, line);
  }
  assert.ok(lines.indexOf("\\set ON_ERROR_STOP on") < lines.findIndex((line) => line.startsWith("BEGIN")));

  // SQL body with comments, meta lines, and literals removed.
  const body = lines.filter((line) => !line.startsWith("--") && !line.startsWith("\\")).join("\n");
  const syntax = body.replace(/'(?:[^']|'')*'/gu, "''").replace(/"(?:[^"]|"")*"/gu, '""');
  assert.doesNotMatch(syntax, /\\/u, "no backslash command outside the allowlisted lines");
  assert.doesNotMatch(syntax, /\$[A-Za-z_]*\$/u, "no dollar-quoted (dynamic) bodies");
  assert.doesNotMatch(
    syntax,
    /\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE|COPY|COMMIT|ABORT|VACUUM|ANALYZE|CLUSTER|REINDEX|LOCK|SET|RESET|DO|CALL|EXECUTE|PREPARE|DEALLOCATE|LISTEN|NOTIFY|UNLISTEN|DISCARD|SAVEPOINT|RELEASE|INTO|TEMP|TEMPORARY|UNLOGGED|COMMENT|SECURITY)\b/iu
  );
  assert.doesNotMatch(
    syntax,
    /\b(set_config|pg_terminate_backend|pg_cancel_backend|pg_advisory\w*|pg_try_advisory\w*|dblink\w*|lo_\w+|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_reload_conf|pg_sleep\w*|nextval|setval|txid_current|pg_current_xact_id|query_to_xml|query_to_json\w*|format_type_execute)\s*\(/iu
  );

  // Exactly: BEGIN READ ONLY, the transaction-ID check, six groups, the final check, ROLLBACK.
  const statements = syntax.split(";").map((statement) => statement.trim()).filter(Boolean);
  const stripLiterals = (text: string) =>
    text.replace(/'(?:[^']|'')*'/gu, "''").replace(/"(?:[^"]|"")*"/gu, '""').trim();
  assert.deepEqual(statements, [
    "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY",
    "SELECT pg_catalog.pg_current_xact_id_if_assigned() IS NULL AS no_transaction_id",
    ...groups.map(stripLiterals),
    stripLiterals(
      "SELECT current_setting('transaction_read_only') AS transaction_read_only,\n" +
        "  pg_catalog.pg_current_xact_id_if_assigned() IS NULL AS no_transaction_id"
    ),
    "ROLLBACK",
  ]);
  assert.match(sql, /\nROLLBACK;\n\\echo '[^']*'\n$/u, "ends with ROLLBACK");
});
