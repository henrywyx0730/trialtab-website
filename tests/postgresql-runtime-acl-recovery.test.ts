// Synthetic tests for the B.6.9 runtime ACL-only recovery tool. No database,
// network, credential, or endpoint is used: a fake transactional database and
// a fake Neon API stand in for both.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";
import {
  ACL_RECOVERY_APPLICATION_TABLES,
  ACL_RECOVERY_CONFIRMATION,
  ACL_RECOVERY_DATA_TABLES,
  ACL_RECOVERY_ENVIRONMENT_VARIABLES,
  ACL_RECOVERY_EXPECTED_RUNTIME_ENTRIES,
  ACL_RECOVERY_MIGRATIONS,
  ACL_RECOVERY_QUERIES,
  ACL_RECOVERY_REHEARSAL_ROLLBACK,
  ACL_RECOVERY_STATEMENTS,
  ACL_RECOVERY_TABLE_PRIVILEGES,
  ACL_RECOVERY_TARGET,
  AclRecoveryError,
  OWNER_ACL_REPAIR,
  OWNER_ACL_REPAIR_CONFIRMATION,
  OWNER_ACL_REPAIR_STATEMENT,
  RUNTIME_ACL_REPAIR,
  aclRecoveryDataQuery,
  aclRecoveryErrorReason,
  aclRecoveryTypedPhrase,
  assertBaselineOutputAvailable,
  assertBaselinePath,
  assertOnlyOwnerTargetAclChanged,
  assertOnlyTargetAclChanged,
  classifyAclRecoveryError,
  extractPostgresqlSqlstate,
  createAclRecoveryBaseline,
  formatAclRecoveryFailure,
  ownerConnectionString,
  parseAclRecoveryArguments,
  readAclRecoveryStateReadOnly,
  readHiddenLine,
  resolveAclRecoveryConfig,
  runAclRecovery,
  type AclRecoveryBaseline,
  type AclRecoveryDatabase,
  type AclRecoveryMatrixRow,
  type AclRecoveryQueryClient,
  type AclRecoveryState,
  type AclRepairProfile,
} from "../scripts/postgresql/runtime-acl-recovery";
import { POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002 as POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES } from "./support/postgresql-runtime-role-target";

const RUNTIME = ACL_RECOVERY_TARGET.runtimeRole;
const OWNER = ACL_RECOVERY_TARGET.ownerRole;
const TABLE = ACL_RECOVERY_TARGET.table;
const ENDPOINT_ID = "ep-small-butterfly-a1b2c3d4";
const HOST = `${ENDPOINT_ID}.c-2.us-east-1.aws.neon.tech`;
const PASSWORD = "npg_SyntheticOwnerSecret9";
const API_KEY = "napi_synthetic_api_key_0123456789";

function environment(overrides: Record<string, string | undefined> = {}) {
  const base: Record<string, string | undefined> = {
    TRIALTAB_ACL_RECOVERY_PROJECT_ID: "broad-water-07781056",
    TRIALTAB_ACL_RECOVERY_BRANCH_ID: "br-small-butterfly-b8p5kh9q",
    TRIALTAB_ACL_RECOVERY_PARENT_BRANCH_ID: "br-sweet-bonus-b8zw7grz",
    TRIALTAB_ACL_RECOVERY_DATABASE: "neondb",
    TRIALTAB_ACL_RECOVERY_OWNER_ROLE: "neondb_owner",
    TRIALTAB_ACL_RECOVERY_RUNTIME_ROLE: "trialtab_beta_runtime_01",
    TRIALTAB_ACL_RECOVERY_ENDPOINT_ID: ENDPOINT_ID,
    TRIALTAB_ACL_RECOVERY_HOST: HOST,
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(base).filter(([, value]) => value !== undefined)
  ) as Record<string, string>;
}

const writeEnvironment = (overrides: Record<string, string | undefined> = {}) =>
  environment({ TRIALTAB_ACL_RECOVERY_CONFIRM: ACL_RECOVERY_CONFIRMATION, ...overrides });

// ---------------------------------------------------------------------------
// Synthetic healthy state (pre-repair)
// ---------------------------------------------------------------------------

const PRIVILEGE_LETTERS = ACL_RECOVERY_TABLE_PRIVILEGES;

function matrixRow(table: string, held: readonly string[]): AclRecoveryMatrixRow {
  const row = Object.fromEntries(
    PRIVILEGE_LETTERS.map((privilege) => [privilege.toLowerCase(), held.includes(privilege)])
  ) as Record<string, boolean>;
  return {
    table_name: table,
    ...row,
    any_column_select: held.includes("SELECT"),
    any_column_insert: held.includes("INSERT"),
    any_column_update: held.includes("UPDATE"),
    any_column_references: held.includes("REFERENCES"),
  } as AclRecoveryMatrixRow;
}

function runtimeContract(table: string): readonly string[] {
  if (table === "_prisma_migrations") return [];
  return POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES[
    table as keyof typeof POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES
  ];
}

function aclEntries(grantee: string, privileges: readonly string[]) {
  return privileges.map((privilege) => `${grantee}|${OWNER}|${privilege}|plain`);
}

function aclString(entries: string[]) {
  return [...entries].sort().join(",");
}

function healthyState(options: { ownerTargetPrivileges?: readonly string[] } = {}): AclRecoveryState {
  const ownerTarget = options.ownerTargetPrivileges ?? PRIVILEGE_LETTERS;
  return {
    server: {
      server_version_num: 170005,
      database_name: "neondb",
      role_name: OWNER,
      session_role: OWNER,
    },
    identity: {
      database_name: "neondb",
      role_name: OWNER,
      identity_marker: createPostgresqlDatabaseIdentityComment({
        databaseName: "neondb",
        branchId: ACL_RECOVERY_TARGET.branchId,
        dataPartition: "beta",
      }),
    },
    catalog: {
      tables: ACL_RECOVERY_DATA_TABLES.join(","),
      application_index_count: 54,
      migration_index_count: 1,
      foreign_key_count: 31,
      enum_count: 17,
      check_count: 38,
    },
    migrations: ACL_RECOVERY_MIGRATIONS.map(({ name, checksum }) => ({
      name,
      checksum,
      finished: true,
      not_rolled_back: true,
      applied_steps: 1,
    })),
    data: Object.fromEntries(
      ACL_RECOVERY_DATA_TABLES.map((table) => [
        table,
        {
          row_count: table === TABLE ? "4" : table === "_prisma_migrations" ? "2" : "3",
          fingerprint: createHash("md5").update(table).digest("hex"),
        },
      ])
    ),
    relationAcls: ACL_RECOVERY_DATA_TABLES.map((table) => ({
      relation: table,
      kind: "r",
      owner: OWNER,
      explicit_acl: true,
      acl: aclString([
        ...aclEntries(OWNER, table === TABLE ? ownerTarget : PRIVILEGE_LETTERS),
        ...(table === TABLE ? [] : aclEntries(RUNTIME, runtimeContract(table))),
      ]),
    })),
    otherAcls: [
      { scope: "database", object: "neondb", acl: `${OWNER}|${OWNER}|CONNECT|grantable` },
      { scope: "namespace", object: "public", acl: `${RUNTIME}|${OWNER}|USAGE|plain` },
    ],
    runtimeMatrix: ACL_RECOVERY_DATA_TABLES.map((table) =>
      matrixRow(table, table === TABLE ? [] : runtimeContract(table))
    ),
    ownerMatrix: ACL_RECOVERY_DATA_TABLES.map((table) =>
      matrixRow(table, table === TABLE ? ownerTarget : PRIVILEGE_LETTERS)
    ),
    runtimeAttributes: {
      role_name: RUNTIME,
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
  };
}

// Correct PostgreSQL semantics of the two pinned statements, applied to state.
function correctGrant(state: AclRecoveryState) {
  const row = state.runtimeMatrix.find(({ table_name }) => table_name === TABLE)!;
  Object.assign(row, { select: true, insert: true, delete: true, any_column_select: true, any_column_insert: true });
  const acl = state.relationAcls.find(({ relation }) => relation === TABLE)!;
  // A GRANT on a NULL relacl materializes the owner default entries first, so
  // the normalized entries are unchanged and relacl becomes explicit.
  acl.explicit_acl = true;
  acl.acl = aclString([...acl.acl.split(",").filter(Boolean), ...aclEntries(RUNTIME, ["SELECT", "INSERT", "DELETE"])]);
}

function correctRevoke(state: AclRecoveryState) {
  const row = state.runtimeMatrix.find(({ table_name }) => table_name === TABLE)!;
  Object.assign(row, {
    update: false,
    truncate: false,
    references: false,
    trigger: false,
    maintain: false,
    any_column_update: false,
    any_column_references: false,
  });
  const acl = state.relationAcls.find(({ relation }) => relation === TABLE)!;
  acl.acl = aclString(
    acl.acl
      .split(",")
      .filter(
        (entry) =>
          !/^trialtab_beta_runtime_01\|[^|]+\|(UPDATE|TRUNCATE|REFERENCES|TRIGGER|MAINTAIN)\|/u.test(entry)
      )
  );
}

function repairedState(options?: { ownerTargetPrivileges?: readonly string[] }) {
  const state = healthyState(options);
  correctGrant(state);
  correctRevoke(state);
  return state;
}

// ---------------------------------------------------------------------------
// Fake PostgreSQL server reached through Prisma 7.8.0 + @prisma/adapter-neon 7.8.0
// ---------------------------------------------------------------------------
//
// Modelled on the installed runtime, not on an ideal client:
// - Every connect() is a new PrismaClient with its own pool. The pool reuses an
//   idle session, and pg-pool keeps any session that is still queryable.
// - $transaction sends BEGIN on a pooled session. Inside an already-open
//   transaction PostgreSQL only warns, and the old transaction continues.
// - Callback resolves: Prisma sends COMMIT. Callback throws: Prisma sends
//   ROLLBACK, swallows any ROLLBACK failure, releases the session to the pool
//   (still inside the transaction if ROLLBACK failed), and rethrows the
//   original error object.
// - COMMIT or ROLLBACK with no open transaction only warns.
// - A write outside a transaction autocommits.
// - $disconnect ends the pool; the server aborts any open transaction.

type FakeTransaction = { view: AclRecoveryState; readOnly: boolean; transactionIdAssigned: boolean };
// wroteInTransaction: the current $transaction call sent a write statement.
type FakeSession = { id: number; transaction: FakeTransaction | null; alive: boolean; wroteInTransaction?: boolean };

type FakeOptions = {
  onOwnerGrant?: (state: AclRecoveryState) => void;
  onGrant?: (state: AclRecoveryState) => void;
  onRevoke?: (state: AclRecoveryState) => void;
  failCommit?: boolean;
  // Return an error to make that query reject (as the Prisma client would).
  failQuery?: (query: string, view: { readOnly: boolean; inTransaction: boolean }) => unknown;
  // Prisma's own ROLLBACK fails while the session stays queryable, so the
  // session goes back to the pool still inside the transaction.
  failPrismaRollback?: (transaction: FakeTransaction) => boolean;
  // The connection drops while the rehearsal's explicit ROLLBACK is in flight.
  loseConnectionOnExplicitRollback?: boolean;
  // The explicit ROLLBACK returns an error but the session stays queryable,
  // so the transaction is still open.
  failExplicitRollback?: boolean;
  // Defensive: $transaction rejects with this error instead of the one the
  // callback threw. Prisma 7.8.0 rethrows the original error; this proves the
  // tool never mistakes a foreign error for its own rehearsal sentinel.
  replaceCallbackError?: unknown;
  // Return an error to make the n-th connect() (1-based) fail.
  failConnect?: (attempt: number) => unknown;
};

function connectionLost() {
  return Object.assign(new Error("Connection terminated unexpectedly"), { code: "ECONNRESET" });
}

class FakeDatabase {
  state: AclRecoveryState;
  events: string[] = [];
  statements: string[] = [];
  // connect:<n> and disconnect:<n>, in order.
  lifecycle: string[] = [];
  clients: FakeClient[] = [];
  disconnected = 0;
  sessionCount = 0;
  readonly options: FakeOptions;

  constructor(state: AclRecoveryState, options: FakeOptions = {}) {
    this.state = state;
    this.options = options;
  }

  connect(): FakeClient {
    const client = new FakeClient(this, this.clients.length + 1);
    this.clients.push(client);
    this.lifecycle.push(`connect:${client.id}`);
    return client;
  }

  // Write transactions that reached COMMIT (a fresh, independent read never
  // commits anything).
  get commits() {
    return this.events.filter((event) => event === "commit" || event === "commit-ack-lost").length;
  }
}

// Read through a function so TypeScript does not keep the pre-callback narrowing.
function wroteDuringTransaction(session: FakeSession) {
  return session.wroteInTransaction === true;
}

class FakeClient implements AclRecoveryDatabase {
  private idle: FakeSession[] = [];
  destroyed = false;

  constructor(
    private readonly server: FakeDatabase,
    readonly id: number
  ) {}

  private checkout(): FakeSession {
    if (this.destroyed) throw new Error("fake: client used after $disconnect");
    return this.idle.pop() ?? { id: ++this.server.sessionCount, transaction: null, alive: true };
  }

  private release(session: FakeSession) {
    if (session.alive && !this.destroyed) this.idle.push(session);
  }

  private query(session: FakeSession): AclRecoveryQueryClient {
    const server = this.server;
    const answer = (query: string, values: unknown[]): unknown => {
      if (!session.alive) throw connectionLost();
      const transaction = session.transaction;
      const injected = server.options.failQuery?.(query, {
        readOnly: transaction?.readOnly ?? false,
        inTransaction: transaction !== null,
      });
      if (injected) throw injected;
      const state = transaction?.view ?? server.state;
      const q = ACL_RECOVERY_QUERIES;
      if (query === q.server) return [state.server];
      if (query === q.identity) return [state.identity];
      if (query === q.readOnlyCheck) return [{ transaction_read_only: transaction?.readOnly ? "on" : "off" }];
      if (query === q.transactionId) return [{ no_transaction_id: !transaction?.transactionIdAssigned }];
      if (query === q.catalog) return [state.catalog];
      if (query === q.migrations) return state.migrations;
      if (query === q.relationAcls) return state.relationAcls;
      if (query === q.otherAcls) {
        assert.deepEqual(values, [RUNTIME]);
        return state.otherAcls;
      }
      if (query === q.matrix) {
        if (values[0] === RUNTIME) return state.runtimeMatrix;
        if (values[0] === OWNER) return state.ownerMatrix;
        throw new Error("unexpected matrix role");
      }
      if (query === q.attributes) {
        assert.deepEqual(values, [RUNTIME]);
        return [state.runtimeAttributes];
      }
      for (const table of ACL_RECOVERY_DATA_TABLES) {
        if (query === aclRecoveryDataQuery(table)) return [state.data[table]];
      }
      throw new Error(`unexpected query: ${query.slice(0, 60)}`);
    };
    const write = (apply: (state: AclRecoveryState) => void) => {
      const transaction = session.transaction;
      if (!transaction) {
        // Autocommit: the write is committed immediately.
        apply(server.state);
        server.events.push("autocommit");
        return;
      }
      if (transaction.readOnly) throw Object.assign(new Error("read only"), { code: "25006" });
      transaction.transactionIdAssigned = true;
      session.wroteInTransaction = true;
      apply(transaction.view);
    };
    return {
      $queryRawUnsafe: async <T,>(query: string, ...values: unknown[]) =>
        structuredClone(answer(query, values)) as T,
      $executeRawUnsafe: async (statement: string) => {
        server.statements.push(statement);
        if (!session.alive) throw connectionLost();
        if (statement === "SET TRANSACTION READ ONLY") {
          if (!session.transaction) throw new Error("not in transaction");
          session.transaction.readOnly = true;
          return 0;
        }
        if (statement.startsWith("SET LOCAL ")) return 0;
        if (statement === ACL_RECOVERY_REHEARSAL_ROLLBACK) {
          if (server.options.failExplicitRollback) {
            server.events.push("explicit-rollback-failed");
            throw prismaRawQueryError(postgresCause("XX000"));
          }
          if (server.options.loseConnectionOnExplicitRollback) {
            // The server aborts the transaction when the connection drops;
            // the client never sees an acknowledgement.
            session.alive = false;
            if (session.transaction) server.events.push("aborted-on-connection-loss");
            session.transaction = null;
            throw connectionLost();
          }
          server.events.push(session.transaction ? "rollback" : "rollback-no-transaction");
          session.transaction = null;
          return 0;
        }
        if (statement === OWNER_ACL_REPAIR_STATEMENT) {
          write((state) => {
            correctOwnerGrant(state);
            server.options.onOwnerGrant?.(state);
          });
          return 0;
        }
        if (statement === ACL_RECOVERY_STATEMENTS.grant) {
          write((state) => {
            correctGrant(state);
            server.options.onGrant?.(state);
          });
          return 0;
        }
        if (statement === ACL_RECOVERY_STATEMENTS.revoke) {
          write((state) => {
            correctRevoke(state);
            server.options.onRevoke?.(state);
          });
          return 0;
        }
        throw new Error("unexpected statement");
      },
    };
  }

  async $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T> {
    const session = this.checkout();
    try {
      return await this.query(session).$queryRawUnsafe<T>(query, ...values);
    } finally {
      this.release(session);
    }
  }

  async $executeRawUnsafe(query: string, ...values: unknown[]) {
    const session = this.checkout();
    try {
      return await this.query(session).$executeRawUnsafe(query, ...values);
    } finally {
      this.release(session);
    }
  }

  // Prisma's ROLLBACK: failures are swallowed (rollback attempt failed).
  private prismaRollback(session: FakeSession) {
    const server = this.server;
    const transaction = session.transaction;
    if (!session.alive) {
      server.events.push("rollback-failed-connection-lost");
      return;
    }
    if (!transaction) {
      server.events.push("rollback-no-transaction");
      return;
    }
    if (server.options.failPrismaRollback?.(transaction)) {
      server.events.push("rollback-failed");
      return;
    }
    server.events.push(transaction.transactionIdAssigned ? "rollback" : "rollback-read-only");
    session.transaction = null;
  }

  private prismaCommit(session: FakeSession) {
    const server = this.server;
    const transaction = session.transaction;
    if (!session.alive) throw connectionLost();
    if (!transaction) {
      server.events.push("commit-no-transaction");
      return;
    }
    session.transaction = null;
    if (server.options.failCommit && transaction.transactionIdAssigned) {
      server.state = transaction.view; // committed, but the acknowledgement is lost
      server.events.push("commit-ack-lost");
      session.alive = false;
      throw Object.assign(new Error("socket closed"), { code: "ECONNRESET" });
    }
    server.state = transaction.view;
    server.events.push(transaction.transactionIdAssigned ? "commit" : "commit-read-only");
  }

  async $transaction<T>(operation: (transaction: AclRecoveryQueryClient) => Promise<T>): Promise<T> {
    const server = this.server;
    const session = this.checkout();
    session.wroteInTransaction = false;
    if (session.transaction) {
      server.events.push("begin-inside-open-transaction"); // WARNING only
    } else {
      session.transaction = { view: structuredClone(server.state), readOnly: false, transactionIdAssigned: false };
      server.events.push("begin");
    }
    let result: T;
    try {
      result = await operation(this.query(session));
    } catch (error) {
      const wrote = wroteDuringTransaction(session);
      this.prismaRollback(session);
      this.release(session);
      throw (wrote ? server.options.replaceCallbackError : undefined) ?? error;
    }
    try {
      this.prismaCommit(session);
    } finally {
      this.release(session);
    }
    return result;
  }

  async $disconnect() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.server.disconnected += 1;
    this.server.lifecycle.push(`disconnect:${this.id}`);
    for (const session of this.idle) {
      if (session.transaction) {
        this.server.events.push(
          session.transaction.transactionIdAssigned ? "aborted-on-disconnect" : "closed-on-disconnect"
        );
      }
      session.transaction = null;
      session.alive = false;
    }
    this.idle = [];
  }
}

// One server shared by every connection; each connect() is a new client.
function cluster(state: AclRecoveryState, options: FakeOptions = {}) {
  const shared = new FakeDatabase(state, options);
  const connections: string[] = [];
  return {
    shared,
    connections,
    connect: async (connectionString: string) => {
      connections.push(connectionString);
      const injected = options.failConnect?.(connections.length);
      if (injected) throw injected;
      return shared.connect();
    },
  };
}

function neonFetch(overrides: { branch?: Record<string, unknown>; endpoints?: unknown[]; status?: number } = {}) {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    if (overrides.status) return new Response("{}", { status: overrides.status });
    if (url.endsWith("/endpoints")) {
      return Response.json({
        endpoints: overrides.endpoints ?? [
          {
            id: ENDPOINT_ID,
            host: HOST,
            project_id: ACL_RECOVERY_TARGET.projectId,
            branch_id: ACL_RECOVERY_TARGET.branchId,
            type: "read_write",
          },
        ],
      });
    }
    return Response.json({
      branch: {
        id: ACL_RECOVERY_TARGET.branchId,
        project_id: ACL_RECOVERY_TARGET.projectId,
        parent_id: ACL_RECOVERY_TARGET.parentBranchId,
        ...overrides.branch,
      },
    });
  }) as typeof fetch;
  return { impl, calls };
}

function baselineFor(
  state: AclRecoveryState,
  profile: AclRepairProfile = RUNTIME_ACL_REPAIR
): AclRecoveryBaseline {
  const config = resolveAclRecoveryConfig("preflight", environment());
  return createAclRecoveryBaseline(config, state, new Date("2026-11-05T00:00:00.000Z"), profile);
}

type RunOptions = {
  mode: string;
  env?: Record<string, string>;
  database: ReturnType<typeof cluster>;
  baseline?: unknown;
  typed?: string;
  fetch?: ReturnType<typeof neonFetch>;
  checksums?: readonly string[];
  loadBaseline?: () => Promise<unknown>;
  profile?: AclRepairProfile;
};

async function run(options: RunOptions) {
  const lines: string[] = [];
  let saved: AclRecoveryBaseline | null = null;
  let confirmations = 0;
  const neon = options.fetch ?? neonFetch();
  const profile = options.profile ?? RUNTIME_ACL_REPAIR;
  const promise = runAclRecovery({
    ...(options.profile ? { profile: options.profile } : {}),
    mode: options.mode,
    environment:
      options.env ??
      (options.mode === "apply" || options.mode === "rehearse"
        ? writeEnvironment({ TRIALTAB_ACL_RECOVERY_CONFIRM: profile.confirmation })
        : environment()),
    readSecrets: async () => ({ ownerPassword: PASSWORD, neonApiKey: API_KEY }),
    confirm: async () => {
      confirmations += 1;
      return options.typed ?? aclRecoveryTypedPhrase(options.mode as "apply" | "rehearse", profile);
    },
    connect: options.database.connect,
    fetchImpl: neon.impl,
    localMigrationChecksums: async () =>
      options.checksums ?? ACL_RECOVERY_MIGRATIONS.map(({ checksum }) => checksum),
    loadBaseline:
      options.mode === "preflight"
        ? undefined
        : options.loadBaseline ?? (async () => structuredClone(options.baseline)),
    saveBaseline:
      options.mode === "preflight"
        ? async (baseline) => {
            saved = baseline;
          }
        : undefined,
    log: (line) => lines.push(line),
  });
  return {
    result: await promise.then(
      (outcome) => ({ outcome, error: null as AclRecoveryError | null }),
      (error: unknown) => ({ outcome: null, error: error as AclRecoveryError })
    ),
    lines,
    saved: saved as AclRecoveryBaseline | null,
    confirmations,
    neon,
  };
}

function assertFailure(
  error: AclRecoveryError | null,
  stage: string,
  writes: string,
  reason?: string | RegExp
) {
  assert.ok(error instanceof AclRecoveryError, "expected AclRecoveryError");
  assert.equal(error.stage, stage);
  assert.equal(error.writes, writes);
  if (typeof reason === "string") assert.equal(error.reason, reason);
  else if (reason) assert.match(error.reason, reason);
}

function writeStatements(database: FakeDatabase) {
  return database.statements.filter(
    (statement) =>
      statement === ACL_RECOVERY_STATEMENTS.grant ||
      statement === ACL_RECOVERY_STATEMENTS.revoke ||
      statement === OWNER_ACL_REPAIR_STATEMENT
  );
}

// ---------------------------------------------------------------------------
// Pins and statements
// ---------------------------------------------------------------------------

test("pinned target matches the B.6.9 child branch and never the Persistent Beta branch", () => {
  assert.deepEqual(
    { ...ACL_RECOVERY_TARGET },
    {
      projectId: "broad-water-07781056",
      branchId: "br-small-butterfly-b8p5kh9q",
      parentBranchId: "br-sweet-bonus-b8zw7grz",
      databaseName: "neondb",
      ownerRole: "neondb_owner",
      runtimeRole: "trialtab_beta_runtime_01",
      dataPartition: "beta",
      table: "TournamentRoleGrant",
    }
  );
  assert.notEqual(ACL_RECOVERY_TARGET.branchId, ACL_RECOVERY_TARGET.parentBranchId);
  assert.equal(ACL_RECOVERY_APPLICATION_TABLES.length, 24);
  assert.equal(ACL_RECOVERY_DATA_TABLES.length, 25);
});

test("pinned migration checksums match the repository migration files byte-for-byte", async () => {
  for (const { name, checksum } of ACL_RECOVERY_MIGRATIONS) {
    const contents = await readFile(new URL(`../prisma/postgresql/migrations/${name}/migration.sql`, import.meta.url));
    assert.equal(createHash("sha256").update(contents).digest("hex"), checksum, name);
  }
});

test("only two constant write statements exist and they target only the runtime role", () => {
  assert.equal(
    ACL_RECOVERY_STATEMENTS.grant,
    'GRANT SELECT, INSERT, DELETE ON TABLE "public"."TournamentRoleGrant" TO "trialtab_beta_runtime_01"'
  );
  assert.equal(
    ACL_RECOVERY_STATEMENTS.revoke,
    'REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLE "public"."TournamentRoleGrant" FROM "trialtab_beta_runtime_01"'
  );
  assert.deepEqual(Object.keys(ACL_RECOVERY_STATEMENTS), ["grant", "revoke"]);
  for (const statement of Object.values(ACL_RECOVERY_STATEMENTS)) {
    assert.doesNotMatch(statement, /neondb_owner|WITH GRANT OPTION|ALL PRIVILEGES|PUBLIC|COMMENT|_prisma_migrations/u);
  }
  assert.deepEqual([...ACL_RECOVERY_EXPECTED_RUNTIME_ENTRIES], [
    "trialtab_beta_runtime_01|neondb_owner|DELETE|plain",
    "trialtab_beta_runtime_01|neondb_owner|INSERT|plain",
    "trialtab_beta_runtime_01|neondb_owner|SELECT|plain",
  ]);
});

test("the privilege matrix covers all eight table privileges including MAINTAIN, parameterized by role", () => {
  for (const privilege of ACL_RECOVERY_TABLE_PRIVILEGES) {
    assert.match(ACL_RECOVERY_QUERIES.matrix, new RegExp(`has_table_privilege\\(\\$1::name, "class"."oid", '${privilege}'\\)`, "u"));
  }
  assert.ok(ACL_RECOVERY_TABLE_PRIVILEGES.includes("MAINTAIN"));
  assert.match(ACL_RECOVERY_QUERIES.matrix, /has_any_column_privilege\(\$1::name, "class"."oid", 'UPDATE'\)/u);
  for (const query of Object.values(ACL_RECOVERY_QUERIES)) {
    assert.doesNotMatch(query, /trialtab_beta_runtime_01/u);
    assert.match(query, /^(SELECT|SHOW)\b/u);
    assert.doesNotMatch(query, /;/u);
    assert.doesNotMatch(query, /\b(GRANT|REVOKE|INSERT INTO|UPDATE "|DELETE FROM|COMMENT ON|ALTER TABLE|CREATE TABLE|DROP|TRUNCATE ")/u);
  }
  assert.match(ACL_RECOVERY_QUERIES.relationAcls, /acldefault/u);
  assert.match(ACL_RECOVERY_QUERIES.otherAcls, /pg_default_acl/u);
  assert.match(ACL_RECOVERY_QUERIES.otherAcls, /attacl/u);
  assert.match(ACL_RECOVERY_QUERIES.otherAcls, /pg_auth_members/u);
});

test("data fingerprints are restricted to allowlisted tables", () => {
  assert.match(aclRecoveryDataQuery("TournamentRoleGrant"), /FROM "public"."TournamentRoleGrant"/u);
  assert.throws(() => aclRecoveryDataQuery('Team"; DROP TABLE "Team'));
  assert.throws(() => aclRecoveryDataQuery("pg_authid"));
});

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

test("configuration accepts the exact pinned target", () => {
  const config = resolveAclRecoveryConfig("preflight", environment());
  assert.deepEqual({ ...config }, { mode: "preflight", endpointId: ENDPOINT_ID, directHost: HOST });
  assert.doesNotThrow(() => resolveAclRecoveryConfig("apply", writeEnvironment()));
  assert.doesNotThrow(() => resolveAclRecoveryConfig("rehearse", writeEnvironment()));
});

test("configuration rejects every non-pinned identity, including Persistent Beta", () => {
  const cases: Record<string, string>[] = [
    { TRIALTAB_ACL_RECOVERY_BRANCH_ID: "br-sweet-bonus-b8zw7grz" },
    { TRIALTAB_ACL_RECOVERY_BRANCH_ID: "br-cold-brook-b8fp04vp" },
    { TRIALTAB_ACL_RECOVERY_BRANCH_ID: "br-other-branch-12345678" },
    { TRIALTAB_ACL_RECOVERY_PROJECT_ID: "other-project-123" },
    { TRIALTAB_ACL_RECOVERY_PARENT_BRANCH_ID: "br-other-parent-1234" },
    { TRIALTAB_ACL_RECOVERY_DATABASE: "trialtab_official" },
    { TRIALTAB_ACL_RECOVERY_OWNER_ROLE: "postgres" },
    { TRIALTAB_ACL_RECOVERY_RUNTIME_ROLE: "trialtab_official_runtime" },
    { TRIALTAB_ACL_RECOVERY_HOST: `${ENDPOINT_ID}-pooler.c-2.us-east-1.aws.neon.tech` },
    { TRIALTAB_ACL_RECOVERY_HOST: "ep-different-endpoint.c-2.us-east-1.aws.neon.tech" },
    { TRIALTAB_ACL_RECOVERY_HOST: "db.example.com" },
    { TRIALTAB_ACL_RECOVERY_ENDPOINT_ID: `${ENDPOINT_ID}-pooler` },
    { TRIALTAB_ACL_RECOVERY_DATABASE: " neondb" },
  ];
  for (const overrides of cases) {
    assert.throws(
      () => resolveAclRecoveryConfig("preflight", environment(overrides)),
      (error: unknown) => error instanceof AclRecoveryError && error.stage === "CONFIG_INVALID",
      JSON.stringify(overrides)
    );
  }
  for (const name of ACL_RECOVERY_ENVIRONMENT_VARIABLES.filter((variable) => variable !== "TRIALTAB_ACL_RECOVERY_CONFIRM")) {
    assert.throws(() => resolveAclRecoveryConfig("preflight", environment({ [name]: undefined })), AclRecoveryError, name);
  }
  assert.throws(() => resolveAclRecoveryConfig("migrate", environment()), AclRecoveryError);
});

test("write modes require the separate ACL-only confirmation; read-only modes refuse it", () => {
  assert.equal(
    ACL_RECOVERY_CONFIRMATION,
    "ACL-ONLY-REPAIR:trialtab_beta_runtime_01:TournamentRoleGrant@neondb@br-small-butterfly-b8p5kh9q"
  );
  for (const mode of ["apply", "rehearse"]) {
    assert.throws(() => resolveAclRecoveryConfig(mode, environment()), AclRecoveryError);
    for (const wrong of [
      "ACCEPTANCE:neondb@br-small-butterfly-b8p5kh9q",
      `${ACL_RECOVERY_CONFIRMATION} `,
      ACL_RECOVERY_CONFIRMATION.toLowerCase(),
    ]) {
      assert.throws(
        () => resolveAclRecoveryConfig(mode, environment({ TRIALTAB_ACL_RECOVERY_CONFIRM: wrong })),
        AclRecoveryError
      );
    }
  }
  for (const mode of ["preflight", "postflight"]) {
    assert.throws(() => resolveAclRecoveryConfig(mode, writeEnvironment()), AclRecoveryError);
  }
});

test("secrets can never arrive through recovery environment variables", () => {
  for (const name of [
    "TRIALTAB_ACL_RECOVERY_PASSWORD",
    "TRIALTAB_ACL_RECOVERY_DIRECT_URL",
    "TRIALTAB_ACL_RECOVERY_NEON_API_KEY",
  ]) {
    assert.throws(
      () => resolveAclRecoveryConfig("preflight", environment({ [name]: "secret" })),
      (error: unknown) => error instanceof AclRecoveryError && error.reason === "env.unexpected-variable"
    );
  }
});

test("owner connection string encodes the password and pins host, database, and role", () => {
  const config = resolveAclRecoveryConfig("preflight", environment());
  const url = new URL(ownerConnectionString(config, "p@ss/w:rd?#"));
  assert.equal(url.hostname, HOST);
  assert.equal(decodeURIComponent(url.username), OWNER);
  assert.equal(decodeURIComponent(url.password), "p@ss/w:rd?#");
  assert.equal(url.pathname, "/neondb");
  assert.equal(url.searchParams.get("sslmode"), "require");
});

test("arguments require an absolute baseline path outside the repository", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acl-recovery-args-"));
  const fresh = join(directory, "acl-baseline.json");
  try {
    assert.deepEqual(parseAclRecoveryArguments(["preflight", "--baseline-out", fresh]), {
      mode: "preflight",
      baselineOut: fresh,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  assert.deepEqual(parseAclRecoveryArguments(["apply", "--baseline", "/tmp/acl-baseline.json"]), {
    mode: "apply",
    baselineIn: "/tmp/acl-baseline.json",
  });
  for (const argv of [
    ["preflight"],
    ["preflight", "--baseline", "/tmp/a.json"],
    ["apply", "--baseline-out", "/tmp/a.json"],
    ["apply"],
    ["apply", "--baseline", "relative.json"],
    ["apply", "--baseline", "/tmp/a.json", "--force"],
  ]) {
    assert.throws(() => parseAclRecoveryArguments(argv), AclRecoveryError, argv.join(" "));
  }
  const inside = fileURLToPath(new URL("../acl-baseline.json", import.meta.url));
  assert.throws(() => assertBaselinePath(inside), /./u);
});

// ---------------------------------------------------------------------------
// Neon verification
// ---------------------------------------------------------------------------

test("Neon branch and endpoint verification fails closed", async () => {
  const database = cluster(healthyState());
  const cases: Array<[Parameters<typeof neonFetch>[0], string, string]> = [
    [{ branch: { parent_id: "br-other-parent-1234" } }, "NEON_BRANCH_VERIFICATION_FAILED", "parent-id"],
    [{ branch: { project_id: "other" } }, "NEON_BRANCH_VERIFICATION_FAILED", "project-id"],
    [{ branch: { id: "br-sweet-bonus-b8zw7grz" } }, "NEON_BRANCH_VERIFICATION_FAILED", "branch-id"],
    [{ status: 401 }, "NEON_BRANCH_VERIFICATION_FAILED", "authentication"],
    [{ status: 500 }, "NEON_BRANCH_VERIFICATION_FAILED", "http-500"],
    [{ endpoints: [] }, "NEON_ENDPOINT_VERIFICATION_FAILED", "endpoint-not-found"],
    [
      { endpoints: [{ id: ENDPOINT_ID, host: "ep-other.c-2.us-east-1.aws.neon.tech", project_id: ACL_RECOVERY_TARGET.projectId, branch_id: ACL_RECOVERY_TARGET.branchId, type: "read_write" }] },
      "NEON_ENDPOINT_VERIFICATION_FAILED",
      "endpoint-host",
    ],
    [
      { endpoints: [{ id: ENDPOINT_ID, host: HOST, project_id: ACL_RECOVERY_TARGET.projectId, branch_id: ACL_RECOVERY_TARGET.branchId, type: "read_only" }] },
      "NEON_ENDPOINT_VERIFICATION_FAILED",
      "endpoint-type",
    ],
    [
      { endpoints: [{ id: ENDPOINT_ID, host: HOST, project_id: ACL_RECOVERY_TARGET.projectId, branch_id: "br-sweet-bonus-b8zw7grz", type: "read_write" }] },
      "NEON_ENDPOINT_VERIFICATION_FAILED",
      "foreign-endpoint",
    ],
  ];
  for (const [overrides, stage, reason] of cases) {
    const { result } = await run({ mode: "preflight", database, fetch: neonFetch(overrides) });
    assertFailure(result.error, stage, "none", reason);
  }
  assert.equal(database.connections.length, 0, "no database connection before Neon verification passes");
});

test("Neon requests go only to the pinned project and branch with bearer authentication", async () => {
  const database = cluster(healthyState());
  const { neon, result } = await run({ mode: "preflight", database });
  assert.equal(result.outcome, "PREFLIGHT_PASS");
  assert.deepEqual(
    neon.calls.map(({ url }) => url),
    [
      "https://console.neon.tech/api/v2/projects/broad-water-07781056/branches/br-small-butterfly-b8p5kh9q",
      "https://console.neon.tech/api/v2/projects/broad-water-07781056/branches/br-small-butterfly-b8p5kh9q/endpoints",
    ]
  );
  assert.ok(neon.calls.every(({ authorization }) => authorization === `Bearer ${API_KEY}`));
});

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

test("preflight is read-only, writes a baseline, and sends no write statement", async () => {
  const database = cluster(healthyState());
  const { result, saved, lines, confirmations } = await run({ mode: "preflight", database });
  assert.equal(result.outcome, "PREFLIGHT_PASS");
  assert.equal(confirmations, 0);
  assert.deepEqual(writeStatements(database.shared), []);
  assert.deepEqual(database.shared.events, ["begin", "rollback-read-only"]);
  assert.equal(database.shared.statements[0], "SET TRANSACTION READ ONLY");
  assert.ok(saved);
  assert.deepEqual(saved.state, healthyState());
  assert.ok(lines.includes("acl-recovery: runtime_TournamentRoleGrant=(none)"));
  assert.ok(lines.includes("acl-recovery: role_grants=4"));
  assert.equal(database.shared.disconnected, 1);
});

test("preflight rejects every unexpected pre-repair state", async () => {
  const mutations: Array<[string, (state: AclRecoveryState) => void]> = [
    ["identity.marker", (s) => {
      (s.identity as { identity_marker: string | null }).identity_marker = createPostgresqlDatabaseIdentityComment({ databaseName: "neondb", branchId: "br-sweet-bonus-b8zw7grz", dataPartition: "beta" });
    }],
    ["server.version", (s) => { s.server.server_version_num = 160004; }],
    ["catalog.application_index_count", (s) => { s.catalog.application_index_count = 53; }],
    ["catalog.foreign_key_count", (s) => { s.catalog.foreign_key_count = 30; }],
    ["catalog.tables", (s) => { s.catalog.tables = s.catalog.tables.replace("TournamentRoleGrant,", ""); }],
    ["migrations.1.checksum", (s) => { s.migrations[1]!.checksum = "0".repeat(64); }],
    ["migrations.count", (s) => { s.migrations.pop(); }],
    ["migrations.1.status", (s) => { s.migrations[1]!.not_rolled_back = false; }],
    ["data.TournamentRoleGrant.count", (s) => { s.data[TABLE]!.row_count = "3"; }],
    ["runtime.TournamentRoleGrant.pre-not-empty", (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.update = true; }],
    ["runtime.TournamentRoleGrant.pre-not-empty", (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.maintain = true; }],
    ["runtime.TournamentRoleGrant.pre-not-empty", (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.any_column_update = true; }],
    ["runtime.matrix.Team", (s) => { s.runtimeMatrix.find((r) => r.table_name === "Team")!.maintain = true; }],
    ["runtime.matrix.Ballot", (s) => { s.runtimeMatrix.find((r) => r.table_name === "Ballot")!.delete = false; }],
    ["runtime.matrix._prisma_migrations", (s) => { s.runtimeMatrix.find((r) => r.table_name === "_prisma_migrations")!.select = true; }],
    ["runtime.contract", (s) => { s.runtimeAttributes.neon_superuser_member = true; }],
    ["runtime.contract", (s) => { s.runtimeAttributes.database_temporary = true; }],
    ["acl.TournamentRoleGrant.owner", (s) => { s.relationAcls.find((r) => r.relation === TABLE)!.owner = "postgres"; }],
    ["acl.TournamentRoleGrant.pre-runtime-entry", (s) => {
      const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
      acl.acl = aclString([...acl.acl.split(","), `${RUNTIME}|${OWNER}|SELECT|plain`]);
    }],
    ["session", (s) => { s.server.role_name = "postgres"; }],
  ];
  for (const [reason, mutate] of mutations) {
    const state = healthyState();
    mutate(state);
    const database = cluster(state);
    const { result, saved } = await run({ mode: "preflight", database });
    assert.ok(result.error, reason);
    assert.ok(
      ["PREFLIGHT_STATE_MISMATCH", "IDENTITY_MISMATCH"].includes(result.error.stage),
      `${reason}: ${result.error.stage}`
    );
    assert.equal(result.error.writes, "none");
    assert.ok(result.error.reason.includes(reason) || reason === "session", `${reason} != ${result.error.reason}`);
    assert.equal(saved, null);
    assert.deepEqual(writeStatements(database.shared), []);
  }
});

test("preflight distinguishes an already-repaired state and still writes nothing", async () => {
  const database = cluster(repairedState());
  const { result } = await run({ mode: "preflight", database });
  assertFailure(result.error, "PREFLIGHT_STATE_MISMATCH", "none", "already-repaired");
});

test("a degraded owner ACL on TournamentRoleGrant is reported, never repaired", async () => {
  const degraded = ["SELECT", "INSERT", "DELETE", "MAINTAIN"];
  const database = cluster(healthyState({ ownerTargetPrivileges: degraded }));
  const preflight = await run({ mode: "preflight", database });
  assert.equal(preflight.result.outcome, "PREFLIGHT_PASS");
  assert.ok(
    preflight.lines.some((line) =>
      line.startsWith("acl-recovery: WARNING owner_TournamentRoleGrant_acl=degraded missing=UPDATE,TRUNCATE,REFERENCES,TRIGGER")
    )
  );
  const apply = await run({ mode: "apply", database, baseline: preflight.saved });
  assert.equal(apply.result.outcome, "APPLY_PASS");
  const owner = database.shared.state.ownerMatrix.find((row) => row.table_name === TABLE)!;
  assert.equal(owner.update, false, "owner ACL is left exactly as found");
});

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

test("apply runs GRANT then REVOKE in one transaction and commits the exact ACL", async () => {
  const database = cluster(healthyState());
  const { result, lines, confirmations } = await run({
    mode: "apply",
    database,
    baseline: baselineFor(healthyState()),
  });
  assert.equal(result.error, null);
  assert.equal(result.outcome, "APPLY_PASS");
  assert.equal(confirmations, 1);
  assert.deepEqual(writeStatements(database.shared), [ACL_RECOVERY_STATEMENTS.grant, ACL_RECOVERY_STATEMENTS.revoke]);
  // read-only preflight, write transaction, read-only post-commit verification
  assert.deepEqual(database.shared.events, ["begin", "rollback-read-only", "begin", "commit", "begin", "rollback-read-only"]);
  assert.deepEqual(database.shared.state, repairedState());
  assert.equal(database.connections.length, 2, "post-commit verification uses a new connection");
  assert.ok(lines.includes("acl-recovery: in_transaction_checks=PASS transaction=COMMITTED"));
  const setIndex = database.shared.statements.indexOf("SET LOCAL lock_timeout = '5s'");
  const grantIndex = database.shared.statements.indexOf(ACL_RECOVERY_STATEMENTS.grant);
  assert.ok(setIndex >= 0 && setIndex < grantIndex, "lock_timeout is set before GRANT");
});

test("apply requires the exact typed phrase before opening the write transaction", async () => {
  for (const typed of ["", "yes", "APPLY ACL-ONLY br-sweet-bonus-b8zw7grz", aclRecoveryTypedPhrase("rehearse")]) {
    const database = cluster(healthyState());
    const { result } = await run({ mode: "apply", database, baseline: baselineFor(healthyState()), typed });
    assertFailure(result.error, "CONFIRMATION_REJECTED", "none", "typed-phrase");
    assert.deepEqual(writeStatements(database.shared), []);
    assert.deepEqual(database.shared.events, ["begin", "rollback-read-only"]);
  }
});

test("apply refuses to run without the env confirmation and before any network call", async () => {
  const database = cluster(healthyState());
  const neon = neonFetch();
  const { result } = await run({ mode: "apply", env: environment(), database, baseline: baselineFor(healthyState()), fetch: neon });
  assertFailure(result.error, "CONFIG_INVALID", "none");
  assert.equal(neon.calls.length, 0);
  assert.equal(database.connections.length, 0);
});

test("apply refuses a baseline that differs from the live state", async () => {
  const live = healthyState();
  live.data.Ballot!.fingerprint = "changed";
  const database = cluster(live);
  const { result, confirmations } = await run({ mode: "apply", database, baseline: baselineFor(healthyState()) });
  assertFailure(result.error, "BASELINE_MISMATCH", "none", "unchanged.data.Ballot.fingerprint");
  assert.equal(confirmations, 0);
  assert.deepEqual(writeStatements(database.shared), []);
});

test("apply refuses a malformed, foreign, or already-repaired baseline before connecting", async () => {
  const foreign = baselineFor(healthyState()) as unknown as { target: Record<string, string> };
  foreign.target.branchId = "br-sweet-bonus-b8zw7grz";
  const repaired = baselineFor(repairedState());
  for (const baseline of [null, {}, { format: "x" }, foreign, repaired]) {
    const database = cluster(healthyState());
    const { result } = await run({ mode: "apply", database, baseline });
    assertFailure(result.error, "BASELINE_INVALID", "none");
    assert.equal(database.connections.length, 0);
  }
});

test("apply rolls back when any unexpected privilege appears before commit", async () => {
  const cases: Array<[string, FakeOptions]> = [
    // e.g. MAINTAIN inherited through PUBLIC or a membership survives REVOKE
    ["runtime.TournamentRoleGrant.post-privileges", { onRevoke: (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.maintain = true; } }],
    ["runtime.TournamentRoleGrant.post-privileges", { onRevoke: (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.update = true; } }],
    ["runtime.TournamentRoleGrant.post-privileges", { onRevoke: (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.delete = false; } }],
    ["runtime.TournamentRoleGrant.post-column-privileges", { onRevoke: (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.any_column_update = true; } }],
    ["acl.TournamentRoleGrant.post-runtime-entry", {
      onGrant: (s) => {
        const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
        acl.acl = acl.acl.replace(`${RUNTIME}|${OWNER}|SELECT|plain`, `${RUNTIME}|${OWNER}|SELECT|grantable`);
      },
    }],
  ];
  for (const [reason, options] of cases) {
    const database = cluster(healthyState(), options);
    const { result } = await run({ mode: "apply", database, baseline: baselineFor(healthyState()) });
    assertFailure(result.error, "ACL_VERIFICATION_FAILED", "not-committed", reason);
    assert.deepEqual(database.shared.events.slice(-2), ["begin", "rollback"]);
    assert.deepEqual(database.shared.state, healthyState(), "nothing committed");
  }
});

test("apply rolls back when any other ACL, privilege, marker, migration, or data value changes", async () => {
  const cases: Array<[RegExp, (s: AclRecoveryState) => void]> = [
    [/^runtime\.matrix\.Team$/u, (s) => { s.runtimeMatrix.find((r) => r.table_name === "Team")!.delete = true; }],
    [/^unchanged\.relationAcls\.Team\.acl$/u, (s) => {
      const acl = s.relationAcls.find((r) => r.relation === "Team")!;
      acl.acl = aclString([...acl.acl.split(","), `PUBLIC|${OWNER}|SELECT|plain`]);
    }],
    [/^unchanged\.relationAcls\.TournamentRoleGrant\.acl$/u, (s) => {
      const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
      acl.acl = aclString([...acl.acl.split(","), `PUBLIC|${OWNER}|SELECT|plain`]);
    }],
    [/^unchanged\.ownerMatrix\.TournamentRoleGrant\.update$/u, (s) => { s.ownerMatrix.find((r) => r.table_name === TABLE)!.update = false; }],
    [/^unchanged\.otherAcls/u, (s) => { s.otherAcls.push({ scope: "column", object: "TournamentRoleGrant.role", acl: "{x=w/y}" }); }],
    [/^unchanged\.data\.TournamentMembership\.fingerprint$/u, (s) => { s.data.TournamentMembership!.fingerprint = "changed"; }],
    [/^unchanged\.data\.TournamentRoleGrant\.fingerprint$/u, (s) => { s.data[TABLE]!.fingerprint = "changed"; }],
    [/^identity\.marker$/u, (s) => {
      (s.identity as { identity_marker: string | null }).identity_marker = createPostgresqlDatabaseIdentityComment({ databaseName: "neondb", branchId: "br-sweet-bonus-b8zw7grz", dataPartition: "beta" });
    }],
    [/^migrations\.count$/u, (s) => { s.migrations.push({ name: "0003_x", checksum: "a", finished: true, not_rolled_back: true, applied_steps: 1 }); }],
    [/^runtime\.contract$/u, (s) => { s.runtimeAttributes.schema_create = true; }],
  ];
  for (const [reason, onGrant] of cases) {
    const database = cluster(healthyState(), { onGrant });
    const { result } = await run({ mode: "apply", database, baseline: baselineFor(healthyState()) });
    assertFailure(result.error, "ACL_VERIFICATION_FAILED", "not-committed", reason);
    assert.equal(database.shared.events.at(-1), "rollback");
    assert.deepEqual(database.shared.state, healthyState());
  }
});

test("a lost commit acknowledgement is reported as unknown, never as success or rollback", async () => {
  const database = cluster(healthyState(), { failCommit: true });
  const { result } = await run({ mode: "apply", database, baseline: baselineFor(healthyState()) });
  assertFailure(result.error, "COMMIT_OUTCOME_UNKNOWN", "unknown", "connectivity");
  assert.match(formatAclRecoveryFailure(result.error), /action=read-only-investigation-required/u);
});

test("a realistic P2010 permission failure inside the transaction rolls back and is sanitized", async () => {
  const database = cluster(healthyState(), {
    onGrant: () => {
      throw prismaRawQueryError(postgresCause("42501"));
    },
  });
  const { result } = await run({ mode: "apply", database, baseline: baselineFor(healthyState()) });
  assertFailure(result.error, "ACL_TRANSACTION_FAILED", "not-committed", "permission-denied:sqlstate-42501");
  assertRedacted(formatAclRecoveryFailure(result.error));
  assert.equal(database.shared.events.at(-1), "rollback");
  assert.deepEqual(database.shared.state, healthyState());
});

// ---------------------------------------------------------------------------
// Rehearse
// ---------------------------------------------------------------------------

test("rehearse runs every in-transaction check and then always rolls back", async () => {
  const database = cluster(healthyState());
  const { result, lines } = await run({ mode: "rehearse", database, baseline: baselineFor(healthyState()) });
  assert.equal(result.error, null);
  assert.equal(result.outcome, "REHEARSAL_PASS");
  assert.deepEqual(writeStatements(database.shared), [ACL_RECOVERY_STATEMENTS.grant, ACL_RECOVERY_STATEMENTS.revoke]);
  assert.deepEqual(database.shared.events, ["begin", "rollback-read-only", "begin", "rollback", "rollback-no-transaction", "begin", "rollback-read-only"]);
  assert.deepEqual(database.shared.state, healthyState());
  assert.ok(lines.includes("acl-recovery: plan outcome=ALWAYS ROLL BACK"));
});

test("rehearse reports in-transaction failures exactly like apply, without committing", async () => {
  const database = cluster(healthyState(), {
    onRevoke: (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.trigger = true; },
  });
  const { result } = await run({ mode: "rehearse", database, baseline: baselineFor(healthyState()) });
  assertFailure(result.error, "ACL_VERIFICATION_FAILED", "not-committed", "runtime.TournamentRoleGrant.post-privileges");
  assert.deepEqual(database.shared.state, healthyState());
});

test("rehearse typed phrase differs from apply", () => {
  assert.equal(aclRecoveryTypedPhrase("rehearse"), "REHEARSE ACL-ONLY br-small-butterfly-b8p5kh9q");
  assert.equal(aclRecoveryTypedPhrase("apply"), "APPLY ACL-ONLY br-small-butterfly-b8p5kh9q");
});

// ---------------------------------------------------------------------------
// Postflight
// ---------------------------------------------------------------------------

test("postflight passes only for the exact repaired state relative to the baseline", async () => {
  const baseline = baselineFor(healthyState());
  const pass = await run({ mode: "postflight", database: cluster(repairedState()), baseline });
  assert.equal(pass.result.outcome, "POSTFLIGHT_PASS");
  assert.equal(pass.confirmations, 0);

  const notRepaired = await run({ mode: "postflight", database: cluster(healthyState()), baseline });
  assertFailure(notRepaired.result.error, "POSTFLIGHT_FAILED", "none", "runtime.TournamentRoleGrant.post-privileges");

  const otherChanged = repairedState();
  otherChanged.relationAcls.find((r) => r.relation === "Score")!.acl += `,PUBLIC|${OWNER}|SELECT|plain`;
  const drift = await run({ mode: "postflight", database: cluster(otherChanged), baseline });
  assertFailure(drift.result.error, "POSTFLIGHT_FAILED", "none", "unchanged.relationAcls.Score.acl");

  const dataChanged = repairedState();
  dataChanged.data.Score!.row_count = "2";
  const data = await run({ mode: "postflight", database: cluster(dataChanged), baseline });
  assertFailure(data.result.error, "POSTFLIGHT_FAILED", "none", "unchanged.data.Score.row_count");
});

test("postflight is read-only and sends no write statement", async () => {
  const database = cluster(repairedState());
  await run({ mode: "postflight", database, baseline: baselineFor(healthyState()) });
  assert.deepEqual(writeStatements(database.shared), []);
  assert.deepEqual(database.shared.events, ["begin", "rollback-read-only"]);
});

test("end to end: preflight, rehearse, apply, postflight", async () => {
  const database = cluster(healthyState());
  const preflight = await run({ mode: "preflight", database });
  assert.equal(preflight.result.outcome, "PREFLIGHT_PASS");
  const rehearse = await run({ mode: "rehearse", database, baseline: preflight.saved });
  assert.equal(rehearse.result.outcome, "REHEARSAL_PASS");
  const apply = await run({ mode: "apply", database, baseline: preflight.saved });
  assert.equal(apply.result.outcome, "APPLY_PASS");
  const postflight = await run({ mode: "postflight", database, baseline: preflight.saved });
  assert.equal(postflight.result.outcome, "POSTFLIGHT_PASS");
  const second = await run({ mode: "apply", database, baseline: preflight.saved });
  assertFailure(second.result.error, "PREFLIGHT_STATE_MISMATCH", "none", "already-repaired");
  assert.deepEqual(database.shared.state, repairedState());
});

// ---------------------------------------------------------------------------
// Secrets and diagnostics
// ---------------------------------------------------------------------------

test("output never contains the password, API key, or connection string", async () => {
  const outputs: string[] = [];
  for (const options of [
    { mode: "preflight", database: cluster(healthyState()) },
    { mode: "apply", database: cluster(healthyState()), baseline: baselineFor(healthyState()) },
    { mode: "apply", database: cluster(healthyState(), { failCommit: true }), baseline: baselineFor(healthyState()) },
    { mode: "preflight", database: cluster(healthyState()), fetch: neonFetch({ status: 401 }) },
  ] satisfies RunOptions[]) {
    const { lines, result } = await run(options);
    outputs.push(...lines, formatAclRecoveryFailure(result.error));
  }
  const text = outputs.join("\n");
  for (const secret of [PASSWORD, API_KEY, "postgresql://", encodeURIComponent(PASSWORD)]) {
    assert.ok(!text.includes(secret), secret);
  }
});

test("failure diagnostics contain only allowlisted fields", () => {
  assert.equal(
    formatAclRecoveryFailure(new AclRecoveryError("ACL_VERIFICATION_FAILED", "runtime.TournamentRoleGrant.post-privileges", "not-committed")),
    "acl-recovery: FAIL stage=ACL_VERIFICATION_FAILED reason=runtime.TournamentRoleGrant.post-privileges writes=not-committed\n"
  );
  assert.equal(
    new AclRecoveryError("CONFIG_INVALID", `postgresql://u:${PASSWORD}@h/db`, "none").reason,
    "unspecified"
  );
  assert.equal(
    formatAclRecoveryFailure(new Error(PASSWORD)),
    "acl-recovery: FAIL stage=CONFIG_INVALID reason=unexpected-error writes=unknown action=read-only-investigation-required\n"
  );
});

test("local migration file drift stops the run before any network call", async () => {
  const database = cluster(healthyState());
  const neon = neonFetch();
  const { result } = await run({ mode: "preflight", database, fetch: neon, checksums: ["0".repeat(64), "1".repeat(64)] });
  assertFailure(result.error, "LOCAL_CHECKSUM_MISMATCH", "none", "local-migration-files");
  assert.equal(neon.calls.length, 0);
});

// ---------------------------------------------------------------------------
// Hidden input
// ---------------------------------------------------------------------------

class FakeTty extends EventEmitter {
  isTTY = true;
  raw: boolean[] = [];
  setRawMode(mode: boolean) {
    this.raw.push(mode);
    return this;
  }
  setEncoding() {
    return this;
  }
  resume() {
    return this;
  }
  pause() {
    return this;
  }
}

test("hidden input never echoes the secret and restores the terminal", async () => {
  const input = new FakeTty();
  const written: string[] = [];
  const output = { write: (chunk: string) => (written.push(chunk), true) };
  const pending = readHiddenLine("password: ", input as never, output as never);
  input.emit("data", "secrX");
  input.emit("data", "\u007fet\r");
  assert.equal(await pending, "secret");
  assert.deepEqual(input.raw, [true, false]);
  assert.ok(!written.join("").includes("secret"));
  assert.equal(input.listenerCount("data"), 0);
});

test("hidden input fails closed on Ctrl-C and on a non-TTY stdin", async () => {
  const input = new FakeTty();
  const output = { write: () => true };
  const pending = readHiddenLine("password: ", input as never, output as never);
  input.emit("data", "abc\u0003");
  await assert.rejects(pending, (error: unknown) => error instanceof AclRecoveryError && error.reason === "secret-input-cancelled");
  assert.deepEqual(input.raw, [true, false]);

  const pipe = new FakeTty();
  pipe.isTTY = false;
  await assert.rejects(
    readHiddenLine("password: ", pipe as never, output as never),
    (error: unknown) => error instanceof AclRecoveryError && error.reason === "secret-input-requires-tty"
  );
});

test("secrets containing whitespace or control characters are rejected", async () => {
  for (const ownerPassword of ["", "has space", "line\nbreak", "\u001b[200~paste"]) {
    const database = cluster(healthyState());
    const lines: string[] = [];
    const error = await runAclRecovery({
      mode: "preflight",
      environment: environment(),
      readSecrets: async () => ({ ownerPassword, neonApiKey: API_KEY }),
      confirm: async () => "",
      connect: database.connect,
      fetchImpl: neonFetch().impl,
      localMigrationChecksums: async () => ACL_RECOVERY_MIGRATIONS.map(({ checksum }) => checksum),
      saveBaseline: async () => undefined,
      log: (line) => lines.push(line),
    }).catch((caught: unknown) => caught);
    assert.ok(error instanceof AclRecoveryError);
    assert.equal(error.reason, "secret.owner-password");
    assert.equal(database.connections.length, 0);
  }
});

// ---------------------------------------------------------------------------
// Realistic Prisma 7.8.0 / adapter-neon 7.8.0 error shapes (M1, M2)
// ---------------------------------------------------------------------------

const RAW_SECRET_TEXT = `password ${PASSWORD} postgresql://${OWNER}:${PASSWORD}@${HOST}/neondb SELECT secret_column`;

// DriverAdapterError { name: "DriverAdapterError", cause: <payload> }
function driverAdapterError(cause: unknown) {
  const error = new Error(RAW_SECRET_TEXT) as Error & { cause?: unknown };
  error.name = "DriverAdapterError";
  error.cause = cause;
  return error;
}

// PrismaClientKnownRequestError { code: "P2010", meta: { driverAdapterError } }
function prismaRawQueryError(cause: unknown, code = "P2010") {
  return Object.assign(new Error(`Raw query failed. Code: \`x\`. Message: \`${RAW_SECRET_TEXT}\``), {
    name: "PrismaClientKnownRequestError",
    code,
    clientVersion: "7.8.0",
    meta: { driverAdapterError: driverAdapterError(cause) },
  });
}

// The adapter's convertDriverError payload for an unmapped PostgreSQL error.
function postgresCause(sqlstate: string) {
  return {
    originalCode: sqlstate,
    originalMessage: RAW_SECRET_TEXT,
    kind: "postgres",
    code: sqlstate,
    severity: "ERROR",
    message: RAW_SECRET_TEXT,
  };
}

function assertRedacted(text: string) {
  for (const forbidden of [PASSWORD, API_KEY, encodeURIComponent(PASSWORD), "postgresql://", "Raw query failed", "secret_column", "SELECT", HOST]) {
    assert.ok(!text.includes(forbidden), `output leaked ${forbidden}`);
  }
}

test("SQLSTATE is read from meta.driverAdapterError.cause.originalCode of a P2010 error", () => {
  for (const [sqlstate, category] of [
    ["42501", "permission-denied"],
    ["55P03", "lock-unavailable"],
    ["40P01", "lock-unavailable"],
    ["57014", "timeout"],
    ["25P03", "timeout"],
    ["28P01", "authentication"],
    ["08006", "connectivity"],
    ["42883", "database-error"],
  ] as const) {
    const error = prismaRawQueryError(postgresCause(sqlstate));
    assert.equal(extractPostgresqlSqlstate(error), sqlstate);
    assert.deepEqual({ ...classifyAclRecoveryError(error) }, { category, sqlstate });
    assert.equal(aclRecoveryErrorReason(error), `${category}:sqlstate-${sqlstate}`);
  }
  // Mapped kinds carry only originalCode (no code/severity) in the payload.
  const authentication = prismaRawQueryError({ originalCode: "28P01", originalMessage: RAW_SECRET_TEXT, kind: "AuthenticationFailed", user: OWNER });
  assert.equal(aclRecoveryErrorReason(authentication), "authentication:sqlstate-28P01");
  // A bare DriverAdapterError (as thrown from startTransaction) is also read.
  assert.equal(extractPostgresqlSqlstate(driverAdapterError(postgresCause("55P03"))), "55P03");
});

test("a missing originalCode never produces an invented SQLSTATE", () => {
  const missing = prismaRawQueryError({ kind: "TooManyConnections", cause: RAW_SECRET_TEXT });
  assert.equal(extractPostgresqlSqlstate(missing), null);
  assert.equal(aclRecoveryErrorReason(missing), "unexpected-error");
  // Prisma's own codes look like SQLSTATEs but must never be treated as one.
  for (const code of ["P2010", "P1000", "P1001", "P2028"]) {
    assert.equal(extractPostgresqlSqlstate({ name: "PrismaClientKnownRequestError", code, meta: {} }), null, code);
  }
  assert.equal(aclRecoveryErrorReason({ code: "P1000", meta: {} }), "authentication");
  assert.equal(aclRecoveryErrorReason({ code: "P1001", meta: {} }), "connectivity");
  assert.equal(aclRecoveryErrorReason(prismaRawQueryError({ kind: "SocketTimeout" }, "P1008")), "timeout");
  // A bare `code` without a PostgreSQL `severity` is not trusted as SQLSTATE.
  assert.equal(extractPostgresqlSqlstate({ code: "42501" }), null);
});

test("malformed nested error structures are classified safely without throwing", () => {
  const circular: Record<string, unknown> = { name: "DriverAdapterError" };
  circular.cause = circular;
  const throwing = new Error(RAW_SECRET_TEXT);
  Object.defineProperty(throwing, "meta", {
    get() {
      throw new Error(PASSWORD);
    },
  });
  let deep: Record<string, unknown> = { name: "DriverAdapterError", cause: { originalCode: "42501" } };
  for (let index = 0; index < 10; index += 1) deep = { cause: deep };
  const cases: unknown[] = [
    null,
    undefined,
    "42501",
    42501,
    { code: "P2010", meta: null },
    { code: "P2010", meta: { driverAdapterError: "42501" } },
    { code: "P2010", meta: { driverAdapterError: { name: "DriverAdapterError", cause: null } } },
    prismaRawQueryError({ originalCode: 42501 }),
    prismaRawQueryError({ originalCode: "42p01" }),
    prismaRawQueryError({ originalCode: "4250" }),
    prismaRawQueryError({ originalCode: "42501; DROP TABLE x" }),
    { code: "P2010", meta: { driverAdapterError: { name: "Error", cause: { originalCode: "42501" } } } },
    circular,
    throwing,
    deep,
  ];
  for (const error of cases) {
    assert.doesNotThrow(() => classifyAclRecoveryError(error));
    assert.equal(extractPostgresqlSqlstate(error), null, String(error));
    assert.doesNotMatch(aclRecoveryErrorReason(error), /sqlstate/u);
  }
});

test("in-transaction lock and timeout failures roll back with their SQLSTATE", async () => {
  for (const [sqlstate, reason] of [
    ["55P03", "lock-unavailable:sqlstate-55P03"],
    ["57014", "timeout:sqlstate-57014"],
  ] as const) {
    const database = cluster(healthyState(), {
      onRevoke: () => {
        throw prismaRawQueryError(postgresCause(sqlstate));
      },
    });
    const { result } = await run({ mode: "apply", database, baseline: baselineFor(healthyState()) });
    assertFailure(result.error, "ACL_TRANSACTION_FAILED", "not-committed", reason);
    assert.equal(database.shared.events.at(-1), "rollback");
    assert.deepEqual(database.shared.state, healthyState());
    assertRedacted(formatAclRecoveryFailure(result.error));
  }
});

test("read failures are query or connection failures, never identity or state mismatches", async () => {
  const q = ACL_RECOVERY_QUERIES;
  const cases: Array<[string, string, unknown, string, string]> = [
    ["first query authentication", q.server, prismaRawQueryError({ originalCode: "28P01", kind: "AuthenticationFailed" }), "DATABASE_CONNECT_FAILED", "authentication:sqlstate-28P01"],
    ["first query network", q.server, Object.assign(new Error(RAW_SECRET_TEXT), { code: "ECONNREFUSED" }), "DATABASE_CONNECT_FAILED", "connectivity"],
    ["identity query", q.identity, prismaRawQueryError(postgresCause("42883")), "DATABASE_QUERY_FAILED", "database-error:sqlstate-42883"],
    ["state read permission", q.relationAcls, prismaRawQueryError(postgresCause("42501")), "DATABASE_QUERY_FAILED", "permission-denied:sqlstate-42501"],
    ["state read timeout", q.matrix, prismaRawQueryError(postgresCause("57014")), "DATABASE_QUERY_FAILED", "timeout:sqlstate-57014"],
    ["state read missing originalCode", q.otherAcls, prismaRawQueryError({ kind: "postgres" }), "DATABASE_QUERY_FAILED", "unexpected-error"],
    ["state read socket timeout", q.catalog, prismaRawQueryError({ kind: "SocketTimeout" }, "P1008"), "DATABASE_CONNECT_FAILED", "timeout"],
  ];
  for (const [label, failingQuery, error, stage, reason] of cases) {
    for (const mode of ["preflight", "postflight"] as const) {
      const database = cluster(mode === "preflight" ? healthyState() : repairedState(), {
        failQuery: (query) => (query === failingQuery ? error : undefined),
      });
      const { result } = await run({ mode, database, baseline: baselineFor(healthyState()) });
      assertFailure(result.error, stage, "none", reason);
      assert.notEqual(result.error!.stage, "IDENTITY_MISMATCH", label);
      assert.notEqual(result.error!.stage, "PREFLIGHT_STATE_MISMATCH", label);
      assertRedacted(formatAclRecoveryFailure(result.error));
      assert.deepEqual(writeStatements(database.shared), []);
    }
  }
});

test("genuine identity and state mismatches keep their mismatch stages", async () => {
  const wrongMarker = healthyState();
  (wrongMarker.identity as { identity_marker: string | null }).identity_marker = createPostgresqlDatabaseIdentityComment({ databaseName: "neondb", branchId: "br-sweet-bonus-b8zw7grz", dataPartition: "beta" });
  const identity = await run({ mode: "preflight", database: cluster(wrongMarker) });
  assertFailure(identity.result.error, "IDENTITY_MISMATCH", "none", "identity.marker");
  const drift = healthyState();
  drift.catalog.foreign_key_count = 30;
  const state = await run({ mode: "preflight", database: cluster(drift) });
  assertFailure(state.result.error, "PREFLIGHT_STATE_MISMATCH", "none", "catalog.foreign_key_count");
});

// ---------------------------------------------------------------------------
// NULL relacl on TournamentRoleGrant (M3)
// ---------------------------------------------------------------------------

// Never granted on: relacl is NULL; the query expands it via acldefault, so
// the normalized entries are the owner's eight default privileges.
function nullAclState() {
  const state = healthyState();
  const target = state.relationAcls.find(({ relation }) => relation === TABLE)!;
  target.explicit_acl = false;
  target.acl = aclString(aclEntries(OWNER, PRIVILEGE_LETTERS));
  return state;
}

function differenceLabel(item: unknown, index: number) {
  const record = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
  for (const key of ["relation", "table_name", "name", "object"]) {
    if (record && typeof record[key] === "string") return String(record[key]);
  }
  return String(index);
}

function allDifferences(a: unknown, b: unknown, path = ""): string[] {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return [`${path}.length`];
    return a.flatMap((item, index) => allDifferences(item, b[index], `${path}.${differenceLabel(item, index)}`));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    return [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .sort()
      .flatMap((key) => allDifferences(left[key], right[key], `${path}.${key}`));
  }
  return Object.is(a, b) ? [] : [path];
}

test("NULL relacl: the query normalizes it through acldefault and preflight passes", async () => {
  assert.match(
    ACL_RECOVERY_QUERIES.relationAcls,
    /COALESCE\("class"\."relacl", pg_catalog\.acldefault\(CASE WHEN "class"\."relkind" = 'S' THEN 's'::"char" ELSE 'r'::"char" END, "class"\."relowner"\)\)/u
  );
  assert.match(ACL_RECOVERY_QUERIES.relationAcls, /\("class"\."relacl" IS NOT NULL\) AS "explicit_acl"/u);
  const database = cluster(nullAclState());
  const { result, saved, lines } = await run({ mode: "preflight", database });
  assert.equal(result.outcome, "PREFLIGHT_PASS");
  const target = saved!.state.relationAcls.find(({ relation }) => relation === TABLE)!;
  assert.equal(target.explicit_acl, false);
  assert.equal(target.acl, aclString(aclEntries(OWNER, PRIVILEGE_LETTERS)));
  assert.ok(lines.includes(`acl-recovery: owner_TournamentRoleGrant=${PRIVILEGE_LETTERS.join(",")}`));
  assert.ok(!lines.some((line) => line.includes("WARNING")), "owner defaults are not reported as degraded");
});

test("NULL relacl: apply creates the explicit ACL, keeps owner defaults, and changes nothing else", async () => {
  const baseline = baselineFor(nullAclState());
  const database = cluster(nullAclState());
  const { result } = await run({ mode: "apply", database, baseline });
  assert.equal(result.error, null);
  assert.equal(result.outcome, "APPLY_PASS");
  const after = database.shared.state;
  const target = after.relationAcls.find(({ relation }) => relation === TABLE)!;
  assert.equal(target.explicit_acl, true);
  assert.equal(
    target.acl,
    aclString([...aclEntries(OWNER, PRIVILEGE_LETTERS), ...ACL_RECOVERY_EXPECTED_RUNTIME_ENTRIES])
  );
  assert.deepEqual(after.ownerMatrix, baseline.state.ownerMatrix, "owner default privileges preserved");
  assert.doesNotThrow(() => assertOnlyTargetAclChanged(baseline.state, after));
  assert.deepEqual(allDifferences(baseline.state, after), [
    ".relationAcls.TournamentRoleGrant.acl",
    ".relationAcls.TournamentRoleGrant.explicit_acl",
    ".runtimeMatrix.TournamentRoleGrant.any_column_insert",
    ".runtimeMatrix.TournamentRoleGrant.any_column_select",
    ".runtimeMatrix.TournamentRoleGrant.delete",
    ".runtimeMatrix.TournamentRoleGrant.insert",
    ".runtimeMatrix.TournamentRoleGrant.select",
  ]);
  const postflight = await run({ mode: "postflight", database, baseline });
  assert.equal(postflight.result.outcome, "POSTFLIGHT_PASS");
});

test("NULL relacl: rehearse always rolls back and leaves relacl NULL", async () => {
  const database = cluster(nullAclState());
  const { result } = await run({ mode: "rehearse", database, baseline: baselineFor(nullAclState()) });
  assert.equal(result.outcome, "REHEARSAL_PASS");
  assert.deepEqual(writeStatements(database.shared), [ACL_RECOVERY_STATEMENTS.grant, ACL_RECOVERY_STATEMENTS.revoke]);
  assert.ok(database.shared.events.includes("rollback"));
  assert.ok(!database.shared.events.includes("commit"));
  assert.deepEqual(database.shared.state, nullAclState());
});

test("NULL relacl: apply still rolls back when any state check fails", async () => {
  const cases: Array<[string, FakeOptions]> = [
    ["unchanged.relationAcls.TournamentRoleGrant.acl", {
      // materialization that silently drops an owner default privilege
      onGrant: (s) => {
        const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
        acl.acl = aclString(acl.acl.split(",").filter((entry) => entry !== `${OWNER}|${OWNER}|MAINTAIN|plain`));
      },
    }],
    ["unchanged.ownerMatrix.TournamentRoleGrant.truncate", {
      onGrant: (s) => { s.ownerMatrix.find((r) => r.table_name === TABLE)!.truncate = false; },
    }],
    ["unchanged.relationAcls.TournamentRoleGrant.acl", {
      onGrant: (s) => {
        const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
        acl.acl = aclString([...acl.acl.split(","), `PUBLIC|${OWNER}|SELECT|plain`]);
      },
    }],
    ["runtime.TournamentRoleGrant.post-privileges", {
      onRevoke: (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.maintain = true; },
    }],
  ];
  for (const [reason, options] of cases) {
    const database = cluster(nullAclState(), options);
    const { result } = await run({ mode: "apply", database, baseline: baselineFor(nullAclState()) });
    assertFailure(result.error, "ACL_VERIFICATION_FAILED", "not-committed", reason);
    assert.equal(database.shared.events.at(-1), "rollback");
    assert.deepEqual(database.shared.state, nullAclState(), "relacl still NULL; nothing committed");
  }
});

// ---------------------------------------------------------------------------
// Baseline files (L1, L2)
// ---------------------------------------------------------------------------

test("an existing --baseline-out entry is rejected and never overwritten", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acl-recovery-out-"));
  try {
    const existing = join(directory, "existing.json");
    await writeFile(existing, "evidence\n");
    const asDirectory = join(directory, "as-directory");
    await mkdir(asDirectory);
    const dangling = join(directory, "dangling.json");
    await symlink(join(directory, "missing-target.json"), dangling);
    for (const path of [existing, asDirectory, dangling]) {
      assert.throws(
        () => parseAclRecoveryArguments(["preflight", "--baseline-out", path]),
        (error: unknown) => error instanceof AclRecoveryError && error.reason === "baseline-output-exists",
        path
      );
    }
    assert.equal(await readFile(existing, "utf8"), "evidence\n");
    assert.throws(
      () => assertBaselineOutputAvailable(join(directory, "no-such-dir", "b.json")),
      (error: unknown) => error instanceof AclRecoveryError && error.reason === "baseline-output-directory-missing"
    );
    assert.equal(assertBaselineOutputAvailable(join(directory, "fresh.json")), join(directory, "fresh.json"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an unreadable baseline reports a stable sanitized reason before any network call", async () => {
  const failures: unknown[] = [
    Object.assign(new Error(`ENOENT: no such file, open '/Users/someone/secret-path/b.json' ${PASSWORD}`), { code: "ENOENT", path: "/Users/someone/secret-path/b.json" }),
    Object.assign(new Error("EISDIR: illegal operation on a directory"), { code: "EISDIR" }),
    new SyntaxError(`Unexpected token in JSON: ${RAW_SECRET_TEXT}`),
  ];
  for (const failure of failures) {
    const database = cluster(healthyState());
    const neon = neonFetch();
    const { result } = await run({
      mode: "apply",
      database,
      fetch: neon,
      loadBaseline: async () => {
        throw failure;
      },
    });
    assertFailure(result.error, "BASELINE_INVALID", "none", "baseline.unreadable");
    const line = formatAclRecoveryFailure(result.error);
    assertRedacted(line);
    assert.doesNotMatch(line, /secret-path|ENOENT|EISDIR|Unexpected token/u);
    assert.equal(neon.calls.length, 0);
    assert.equal(database.connections.length, 0);
  }
});

// The real CLI entry point, with stdin not a TTY and no network: every case
// below must fail before the hidden-secret prompt, so before any Neon or
// PostgreSQL contact.
function runCli(
  args: string[],
  extraEnvironment: Record<string, string> = {},
  script = "scripts/postgresql/runtime-acl-recovery.ts"
) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", script, ...args],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      // Deliberately minimal: no inherited credentials or recovery variables.
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        ...environment(),
        ...extraEnvironment,
      } as unknown as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 60_000,
    }
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("CLI rejects an existing baseline output before prompting for secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acl-recovery-cli-"));
  try {
    const existing = join(directory, "existing.json");
    await writeFile(existing, "evidence\n");
    const { status, output } = runCli(["preflight", "--baseline-out", existing]);
    assert.equal(status, 1);
    assert.equal(output, "acl-recovery: FAIL stage=CONFIG_INVALID reason=baseline-output-exists writes=none\n");
    assert.equal(await readFile(existing, "utf8"), "evidence\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CLI reports missing, malformed, and directory baselines as baseline.unreadable without the path", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acl-recovery-cli-"));
  try {
    const malformed = join(directory, "malformed.json");
    await writeFile(malformed, `{ "not json ${PASSWORD}`);
    for (const path of [join(directory, "missing.json"), malformed, directory]) {
      const { status, output } = runCli(["rehearse", "--baseline", path], {
        TRIALTAB_ACL_RECOVERY_CONFIRM: ACL_RECOVERY_CONFIRMATION,
      });
      assert.equal(status, 1);
      assert.equal(output, "acl-recovery: FAIL stage=BASELINE_INVALID reason=baseline.unreadable writes=none\n");
      assert.ok(!output.includes(directory));
      assert.ok(!output.includes(PASSWORD));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Owner ACL repair profile (B.6.9 follow-up)
// ---------------------------------------------------------------------------

const OWNER_PRE_ACL_ENTRY = ["SELECT", "INSERT", "DELETE", "MAINTAIN"] as const;
const OWNER_PRE_EFFECTIVE = ["SELECT", "INSERT", "UPDATE", "DELETE", "MAINTAIN"] as const;

// Correct PostgreSQL semantics of the owner GRANT: the owner's own entry gains
// UPDATE, TRUNCATE, REFERENCES, TRIGGER (grantor = owner, no grant option).
function correctOwnerGrant(state: AclRecoveryState) {
  const acl = state.relationAcls.find(({ relation }) => relation === TABLE)!;
  acl.explicit_acl = true;
  acl.acl = aclString([
    ...new Set([
      ...acl.acl.split(",").filter(Boolean),
      ...aclEntries(OWNER, ["UPDATE", "TRUNCATE", "REFERENCES", "TRIGGER"]),
    ]),
  ]);
  Object.assign(state.ownerMatrix.find(({ table_name }) => table_name === TABLE)!, {
    update: true,
    truncate: true,
    references: true,
    trigger: true,
    any_column_update: true,
    any_column_references: true,
  });
}

// The observed state after the runtime repair: the owner ACL entry lacks
// UPDATE/TRUNCATE/REFERENCES/TRIGGER, while UPDATE remains effective through
// role membership.
function ownerDegradedState() {
  const state = repairedState();
  state.relationAcls.find(({ relation }) => relation === TABLE)!.acl = aclString([
    ...aclEntries(OWNER, OWNER_PRE_ACL_ENTRY),
    ...aclEntries(RUNTIME, ["SELECT", "INSERT", "DELETE"]),
  ]);
  state.ownerMatrix = state.ownerMatrix.map((row) =>
    row.table_name === TABLE ? matrixRow(TABLE, OWNER_PRE_EFFECTIVE) : row
  );
  return state;
}

function ownerBaseline(state = ownerDegradedState()) {
  return baselineFor(state, OWNER_ACL_REPAIR);
}

test("owner repair issues exactly one constant GRANT to the owner and never touches the runtime role", () => {
  assert.equal(
    OWNER_ACL_REPAIR_STATEMENT,
    'GRANT UPDATE, TRUNCATE, REFERENCES, TRIGGER ON TABLE "public"."TournamentRoleGrant" TO "neondb_owner"'
  );
  assert.deepEqual([...OWNER_ACL_REPAIR.statements], [OWNER_ACL_REPAIR_STATEMENT]);
  assert.doesNotMatch(OWNER_ACL_REPAIR_STATEMENT, /trialtab_beta_runtime_01|REVOKE|WITH GRANT OPTION|ALL|PUBLIC|SELECT|INSERT|DELETE|MAINTAIN/u);
  assert.equal(
    OWNER_ACL_REPAIR_CONFIRMATION,
    "OWNER-ACL-REPAIR:neondb_owner:TournamentRoleGrant@neondb@br-small-butterfly-b8p5kh9q"
  );
  assert.equal(aclRecoveryTypedPhrase("apply", OWNER_ACL_REPAIR), "APPLY OWNER-ACL br-small-butterfly-b8p5kh9q");
  assert.equal(aclRecoveryTypedPhrase("rehearse", OWNER_ACL_REPAIR), "REHEARSE OWNER-ACL br-small-butterfly-b8p5kh9q");
  // The runtime profile is unchanged.
  assert.equal(aclRecoveryTypedPhrase("apply"), "APPLY ACL-ONLY br-small-butterfly-b8p5kh9q");
  assert.notEqual(OWNER_ACL_REPAIR.baselineFormat, RUNTIME_ACL_REPAIR.baselineFormat);
});

test("owner and runtime confirmations are not interchangeable", () => {
  assert.doesNotThrow(() =>
    resolveAclRecoveryConfig("apply", writeEnvironment({ TRIALTAB_ACL_RECOVERY_CONFIRM: OWNER_ACL_REPAIR_CONFIRMATION }), OWNER_ACL_REPAIR)
  );
  assert.throws(() => resolveAclRecoveryConfig("apply", writeEnvironment(), OWNER_ACL_REPAIR), AclRecoveryError);
  assert.throws(
    () => resolveAclRecoveryConfig("apply", writeEnvironment({ TRIALTAB_ACL_RECOVERY_CONFIRM: OWNER_ACL_REPAIR_CONFIRMATION })),
    AclRecoveryError
  );
  assert.throws(
    () => resolveAclRecoveryConfig("preflight", writeEnvironment({ TRIALTAB_ACL_RECOVERY_CONFIRM: OWNER_ACL_REPAIR_CONFIRMATION }), OWNER_ACL_REPAIR),
    AclRecoveryError
  );
});

test("owner preflight accepts only the exact observed degraded state and writes nothing", async () => {
  const database = cluster(ownerDegradedState());
  const { result, saved, lines } = await run({ mode: "preflight", database, profile: OWNER_ACL_REPAIR });
  assert.equal(result.error, null);
  assert.equal(result.outcome, "PREFLIGHT_PASS");
  assert.equal(saved!.format, "trialtab.owner-acl-recovery.baseline");
  assert.deepEqual(writeStatements(database.shared), []);
  assert.deepEqual(database.shared.events, ["begin", "rollback-read-only"]);
  assert.ok(lines.includes("acl-recovery: runtime_TournamentRoleGrant=SELECT,INSERT,DELETE"));
  assert.ok(lines.includes("acl-recovery: owner_TournamentRoleGrant=SELECT,INSERT,UPDATE,DELETE,MAINTAIN"));
  assert.ok(lines.includes("acl-recovery: owner_TournamentRoleGrant_acl_entry=SELECT,INSERT,DELETE,MAINTAIN"));
  assert.ok(
    lines.includes(
      "acl-recovery: WARNING owner_TournamentRoleGrant_acl=degraded missing=TRUNCATE,REFERENCES,TRIGGER (expected before the owner repair; this procedure restores it)"
    )
  );
});

test("owner preflight rejects every other pre-repair state", async () => {
  const cases: Array<[string, () => AclRecoveryState]> = [
    // runtime repair not done yet
    ["runtime.TournamentRoleGrant.post-privileges", () => {
      const s = healthyState({ ownerTargetPrivileges: OWNER_PRE_ACL_ENTRY });
      return s;
    }],
    ["already-repaired", () => repairedState()],
    // the "three privileges" premise: UPDATE already in the ACL entry
    ["owner.TournamentRoleGrant.pre-acl-entry", () => {
      const s = ownerDegradedState();
      s.relationAcls.find((r) => r.relation === TABLE)!.acl = aclString([
        ...aclEntries(OWNER, OWNER_PRE_EFFECTIVE),
        ...aclEntries(RUNTIME, ["SELECT", "INSERT", "DELETE"]),
      ]);
      return s;
    }],
    ["owner.TournamentRoleGrant.pre-acl-entry", () => {
      const s = ownerDegradedState();
      const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
      acl.acl = acl.acl.replace(`${OWNER}|${OWNER}|SELECT|plain`, `${OWNER}|${OWNER}|SELECT|grantable`);
      return s;
    }],
    ["owner.TournamentRoleGrant.pre-acl-entry", () => {
      const s = ownerDegradedState();
      const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
      acl.acl = aclString([...acl.acl.split(","), `PUBLIC|${OWNER}|SELECT|plain`]);
      return s;
    }],
    ["owner.TournamentRoleGrant.pre-acl-not-explicit", () => {
      const s = ownerDegradedState();
      s.relationAcls.find((r) => r.relation === TABLE)!.explicit_acl = false;
      return s;
    }],
    ["owner.TournamentRoleGrant.pre-effective", () => {
      const s = ownerDegradedState();
      s.ownerMatrix = s.ownerMatrix.map((row) => (row.table_name === TABLE ? matrixRow(TABLE, OWNER_PRE_ACL_ENTRY) : row));
      return s;
    }],
    ["owner.matrix.Team", () => {
      const s = ownerDegradedState();
      s.ownerMatrix.find((r) => r.table_name === "Team")!.trigger = false;
      return s;
    }],
    ["owner.acl.Score", () => {
      const s = ownerDegradedState();
      const acl = s.relationAcls.find((r) => r.relation === "Score")!;
      acl.acl = aclString(acl.acl.split(",").filter((entry) => entry !== `${OWNER}|${OWNER}|TRUNCATE|plain`));
      return s;
    }],
    ["runtime.contract", () => {
      const s = ownerDegradedState();
      s.runtimeAttributes.create_role = true;
      return s;
    }],
  ];
  for (const [reason, build] of cases) {
    const database = cluster(build());
    const { result, saved } = await run({ mode: "preflight", database, profile: OWNER_ACL_REPAIR });
    assertFailure(result.error, "PREFLIGHT_STATE_MISMATCH", "none", reason);
    assert.equal(saved, null);
    assert.deepEqual(writeStatements(database.shared), []);
  }
});

test("owner apply runs one GRANT atomically and changes only the owner entries on TournamentRoleGrant", async () => {
  const baseline = ownerBaseline();
  const database = cluster(ownerDegradedState());
  const { result, lines } = await run({ mode: "apply", database, baseline, profile: OWNER_ACL_REPAIR });
  assert.equal(result.error, null);
  assert.equal(result.outcome, "APPLY_PASS");
  assert.deepEqual(writeStatements(database.shared), [OWNER_ACL_REPAIR_STATEMENT]);
  assert.deepEqual(database.shared.events, ["begin", "rollback-read-only", "begin", "commit", "begin", "rollback-read-only"]);
  assert.ok(lines.includes(`acl-recovery: plan statement_1=${OWNER_ACL_REPAIR_STATEMENT}`));
  assert.ok(!lines.some((line) => line.startsWith("acl-recovery: plan statement_2=")));
  const after = database.shared.state;
  assert.deepEqual(after, repairedState(), "owner default restored, runtime exactly repaired");
  assert.deepEqual(after.runtimeMatrix, baseline.state.runtimeMatrix, "runtime privileges unchanged");
  assert.deepEqual(allDifferences(baseline.state, after), [
    ".ownerMatrix.TournamentRoleGrant.any_column_references",
    ".ownerMatrix.TournamentRoleGrant.references",
    ".ownerMatrix.TournamentRoleGrant.trigger",
    ".ownerMatrix.TournamentRoleGrant.truncate",
    ".relationAcls.TournamentRoleGrant.acl",
  ]);
  const target = after.relationAcls.find(({ relation }) => relation === TABLE)!;
  assert.equal(
    target.acl,
    aclString([...aclEntries(OWNER, PRIVILEGE_LETTERS), ...aclEntries(RUNTIME, ["SELECT", "INSERT", "DELETE"])])
  );
  const postflight = await run({ mode: "postflight", database, baseline, profile: OWNER_ACL_REPAIR });
  assert.equal(postflight.result.outcome, "POSTFLIGHT_PASS");
  assert.ok(postflight.lines.includes("acl-recovery: POSTFLIGHT PASS (owner ACL exact; all other state identical to baseline)"));
  assert.ok(!postflight.lines.some((line) => line.includes("WARNING")));
});

test("owner rehearse always rolls back, even when every check passes", async () => {
  const database = cluster(ownerDegradedState());
  const { result, lines } = await run({ mode: "rehearse", database, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assert.equal(result.outcome, "REHEARSAL_PASS");
  assert.deepEqual(writeStatements(database.shared), [OWNER_ACL_REPAIR_STATEMENT]);
  assert.deepEqual(database.shared.events, ["begin", "rollback-read-only", "begin", "rollback", "rollback-no-transaction", "begin", "rollback-read-only"]);
  assert.deepEqual(database.shared.state, ownerDegradedState());
  assert.ok(lines.includes("acl-recovery: in_transaction_checks=PASS transaction=ROLLED BACK"));
});

test("owner apply rolls back before COMMIT on any unexpected effect", async () => {
  const cases: Array<[string, (s: AclRecoveryState) => void]> = [
    ["runtime.TournamentRoleGrant.post-privileges", (s) => { s.runtimeMatrix.find((r) => r.table_name === TABLE)!.update = true; }],
    ["acl.TournamentRoleGrant.post-runtime-entry", (s) => {
      const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
      acl.acl = aclString(acl.acl.split(",").filter((entry) => entry !== `${RUNTIME}|${OWNER}|DELETE|plain`));
      s.runtimeMatrix.find((r) => r.table_name === TABLE)!.delete = true;
    }],
    ["owner.TournamentRoleGrant.post-acl-entry", (s) => {
      const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
      acl.acl = acl.acl.replace(`${OWNER}|${OWNER}|TRIGGER|plain`, `${OWNER}|${OWNER}|TRIGGER|grantable`);
    }],
    ["owner.TournamentRoleGrant.post-effective", (s) => { s.ownerMatrix.find((r) => r.table_name === TABLE)!.trigger = false; }],
    ["owner.TournamentRoleGrant.post-column-privileges", (s) => { s.ownerMatrix.find((r) => r.table_name === TABLE)!.any_column_references = false; }],
    ["owner.matrix.Ballot", (s) => { s.ownerMatrix.find((r) => r.table_name === "Ballot")!.maintain = false; }],
    ["unchanged.relationAcls.Team.acl", (s) => {
      const acl = s.relationAcls.find((r) => r.relation === "Team")!;
      acl.acl = aclString([...acl.acl.split(","), `PUBLIC|${OWNER}|SELECT|plain`]);
    }],
    ["unchanged.data.BallotRevision.fingerprint", (s) => { s.data.BallotRevision!.fingerprint = "changed"; }],
    ["unchanged.otherAcls.length", (s) => { s.otherAcls.push({ scope: "column", object: "TournamentRoleGrant.role", acl: "{x=w/y}" }); }],
    ["identity.marker", (s) => {
      (s.identity as { identity_marker: string | null }).identity_marker = createPostgresqlDatabaseIdentityComment({ databaseName: "neondb", branchId: "br-sweet-bonus-b8zw7grz", dataPartition: "beta" });
    }],
    ["migrations.count", (s) => { s.migrations.push({ name: "0003_x", checksum: "a", finished: true, not_rolled_back: true, applied_steps: 1 }); }],
  ];
  for (const [reason, onOwnerGrant] of cases) {
    const database = cluster(ownerDegradedState(), { onOwnerGrant });
    const { result } = await run({ mode: "apply", database, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
    assertFailure(result.error, "ACL_VERIFICATION_FAILED", "not-committed", reason);
    assert.equal(database.shared.events.at(-1), "rollback");
    assert.ok(!database.shared.events.includes("commit"));
    assert.deepEqual(database.shared.state, ownerDegradedState(), `${reason}: nothing committed`);
  }
});

test("owner apply: a lost COMMIT acknowledgement is unknown, and a second apply is refused", async () => {
  const lost = cluster(ownerDegradedState(), { failCommit: true });
  const first = await run({ mode: "apply", database: lost, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assertFailure(first.result.error, "COMMIT_OUTCOME_UNKNOWN", "unknown", "connectivity");
  const database = cluster(ownerDegradedState());
  const baseline = ownerBaseline();
  assert.equal((await run({ mode: "apply", database, baseline, profile: OWNER_ACL_REPAIR })).result.outcome, "APPLY_PASS");
  const second = await run({ mode: "apply", database, baseline, profile: OWNER_ACL_REPAIR });
  assertFailure(second.result.error, "PREFLIGHT_STATE_MISMATCH", "none", "already-repaired");
  assert.equal(writeStatements(database.shared).length, 1, "the GRANT ran exactly once");
});

test("baselines are bound to one repair profile", async () => {
  const runtimeBaseline = baselineFor(healthyState());
  const owner = await run({ mode: "apply", database: cluster(ownerDegradedState()), baseline: runtimeBaseline, profile: OWNER_ACL_REPAIR });
  assertFailure(owner.result.error, "BASELINE_INVALID", "none", "baseline.format");
  const runtime = await run({ mode: "postflight", database: cluster(ownerDegradedState()), baseline: ownerBaseline() });
  assertFailure(runtime.result.error, "BASELINE_INVALID", "none", "baseline.format");
  // An owner-format baseline whose state is not the owner pre-repair state.
  const wrongState = await run({ mode: "apply", database: cluster(ownerDegradedState()), baseline: baselineFor(repairedState(), OWNER_ACL_REPAIR), profile: OWNER_ACL_REPAIR });
  assertFailure(wrongState.result.error, "BASELINE_INVALID", "none", "baseline.already-repaired");
});

test("owner postflight fails unless the owner default is exactly restored", async () => {
  const baseline = ownerBaseline();
  const notRepaired = await run({ mode: "postflight", database: cluster(ownerDegradedState()), baseline, profile: OWNER_ACL_REPAIR });
  assertFailure(notRepaired.result.error, "POSTFLIGHT_FAILED", "none", "owner.TournamentRoleGrant.post-acl-entry");
  const runtimeDrift = repairedState();
  runtimeDrift.runtimeMatrix.find((r) => r.table_name === TABLE)!.delete = false;
  const drift = await run({ mode: "postflight", database: cluster(runtimeDrift), baseline, profile: OWNER_ACL_REPAIR });
  assertFailure(drift.result.error, "POSTFLIGHT_FAILED", "none", "runtime.TournamentRoleGrant.post-privileges");
});

test("owner CLI entry point uses the owner profile and fails closed before any network call", async () => {
  const script = "scripts/postgresql/owner-acl-recovery.ts";
  const directory = await mkdtemp(join(tmpdir(), "owner-acl-cli-"));
  try {
    const fresh = join(directory, "owner-baseline.json");
    const noTty = runCli(["preflight", "--baseline-out", fresh], {}, script);
    assert.equal(noTty.output, "acl-recovery: FAIL stage=CONFIG_INVALID reason=secret-input-requires-tty writes=none\n");
    const runtimeToken = runCli(["apply", "--baseline", fresh], { TRIALTAB_ACL_RECOVERY_CONFIRM: ACL_RECOVERY_CONFIRMATION }, script);
    assert.equal(runtimeToken.output, "acl-recovery: FAIL stage=CONFIG_INVALID reason=env.TRIALTAB_ACL_RECOVERY_CONFIRM writes=none\n");
    const missing = runCli(["rehearse", "--baseline", fresh], { TRIALTAB_ACL_RECOVERY_CONFIRM: OWNER_ACL_REPAIR_CONFIRMATION }, script);
    assert.equal(missing.output, "acl-recovery: FAIL stage=BASELINE_INVALID reason=baseline.unreadable writes=none\n");
    await writeFile(fresh, "evidence\n");
    const existing = runCli(["preflight", "--baseline-out", fresh], {}, script);
    assert.equal(existing.output, "acl-recovery: FAIL stage=CONFIG_INVALID reason=baseline-output-exists writes=none\n");
    assert.equal(await readFile(fresh, "utf8"), "evidence\n");
    // The runtime CLI rejects the owner confirmation.
    const crossed = runCli(["apply", "--baseline", fresh], { TRIALTAB_ACL_RECOVERY_CONFIRM: OWNER_ACL_REPAIR_CONFIRMATION });
    assert.equal(crossed.output, "acl-recovery: FAIL stage=CONFIG_INVALID reason=env.TRIALTAB_ACL_RECOVERY_CONFIRM writes=none\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("owner change mask allows only the owner's TournamentRoleGrant entries and row to differ", () => {
  const baseline = ownerDegradedState();
  assert.doesNotThrow(() => assertOnlyOwnerTargetAclChanged(baseline, repairedState()));
  const cases: Array<[string, (s: AclRecoveryState) => void]> = [
    ["unchanged.relationAcls.TournamentRoleGrant.acl", (s) => {
      const acl = s.relationAcls.find((r) => r.relation === TABLE)!;
      acl.acl = acl.acl.replace(`${RUNTIME}|${OWNER}|SELECT|plain`, `${RUNTIME}|${OWNER}|SELECT|grantable`);
    }],
    ["unchanged.relationAcls.TournamentRoleGrant.explicit_acl", (s) => {
      s.relationAcls.find((r) => r.relation === TABLE)!.explicit_acl = false;
    }],
    ["unchanged.ownerMatrix.Team.any_column_update", (s) => {
      s.ownerMatrix.find((r) => r.table_name === "Team")!.any_column_update = false;
    }],
    ["unchanged.runtimeMatrix.TournamentRoleGrant.any_column_select", (s) => {
      s.runtimeMatrix.find((r) => r.table_name === TABLE)!.any_column_select = false;
    }],
    ["unchanged.relationAcls.Score.acl", (s) => {
      s.relationAcls.find((r) => r.relation === "Score")!.acl += `,${OWNER}|${OWNER}|SELECT|grantable`;
    }],
  ];
  for (const [reason, mutate] of cases) {
    const current = repairedState();
    mutate(current);
    assert.throws(
      () => assertOnlyOwnerTargetAclChanged(baseline, current),
      (error: unknown) => (error as { reason?: string }).reason === reason,
      reason
    );
  }
});

// ---------------------------------------------------------------------------
// Rehearsal rollback safety (independent review M1 and L1)
// ---------------------------------------------------------------------------

function explicitRollbacks(database: FakeDatabase) {
  return database.statements.filter((statement) => statement === ACL_RECOVERY_REHEARSAL_ROLLBACK).length;
}

// Nothing was committed and nothing was retried.
function assertNothingCommitted(database: ReturnType<typeof cluster>, expected: AclRecoveryState) {
  assert.equal(database.shared.commits, 0, "no write transaction reached COMMIT");
  assert.ok(!database.shared.events.includes("autocommit"), "no write ran outside a transaction");
  assert.deepEqual(database.shared.state, expected);
  assert.deepEqual(writeStatements(database.shared), [OWNER_ACL_REPAIR_STATEMENT], "the GRANT is never retried");
  assert.ok(explicitRollbacks(database.shared) <= 1, "the rollback is never retried");
  assert.ok(database.shared.clients.every((client) => client.destroyed), "every client is destroyed");
}

function failOnce(): (transaction: { transactionIdAssigned: boolean }) => boolean {
  let failed = false;
  return (transaction) => {
    if (failed || !transaction.transactionIdAssigned) return false;
    failed = true;
    return true;
  };
}

test("owner rehearse: acknowledged ROLLBACK, write client destroyed, then verified on a new connection", async () => {
  const database = cluster(ownerDegradedState());
  const { result, lines } = await run({ mode: "rehearse", database, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assert.equal(result.error, null);
  assert.equal(result.outcome, "REHEARSAL_PASS");

  // The explicit ROLLBACK follows the single GRANT on the write transaction.
  const grantIndex = database.shared.statements.indexOf(OWNER_ACL_REPAIR_STATEMENT);
  assert.ok(grantIndex >= 0 && database.shared.statements.indexOf(ACL_RECOVERY_REHEARSAL_ROLLBACK) > grantIndex);
  assert.equal(explicitRollbacks(database.shared), 1);

  // Old client, adapter, and pool are destroyed before the verification
  // connection is opened; the verification uses a different client.
  assert.deepEqual(database.shared.lifecycle, ["connect:1", "disconnect:1", "connect:2", "disconnect:2"]);
  assert.equal(database.connections.length, 2);
  assert.notEqual(database.shared.clients[0], database.shared.clients[1]);

  // The verification transaction is read-only, checks for an assigned
  // transaction ID before reading, and ends with ROLLBACK.
  assert.deepEqual(database.shared.events.slice(-2), ["begin", "rollback-read-only"]);
  assertNothingCommitted(database, ownerDegradedState());

  // Owner and runtime ACLs on TournamentRoleGrant are exactly as before.
  const before = ownerDegradedState();
  const acl = (s: AclRecoveryState) => s.relationAcls.find((r) => r.relation === TABLE);
  assert.deepEqual(acl(database.shared.state), acl(before));
  assert.deepEqual(
    database.shared.state.runtimeMatrix.find((r) => r.table_name === TABLE),
    before.runtimeMatrix.find((r) => r.table_name === TABLE)
  );
  assert.deepEqual(
    database.shared.state.ownerMatrix.find((r) => r.table_name === TABLE),
    before.ownerMatrix.find((r) => r.table_name === TABLE)
  );
  assert.ok(lines.includes("acl-recovery: write_connection=CLOSED verification_connection=NEW"));
  assert.ok(lines.includes("acl-recovery: REHEARSAL PASS (state identical to baseline after rollback)"));
});

test("runtime rehearse uses the same independent verification", async () => {
  const database = cluster(healthyState());
  const { result } = await run({ mode: "rehearse", database, baseline: baselineFor(healthyState()) });
  assert.equal(result.outcome, "REHEARSAL_PASS");
  assert.deepEqual(database.shared.lifecycle, ["connect:1", "disconnect:1", "connect:2", "disconnect:2"]);
  assert.equal(database.shared.commits, 0);
  assert.deepEqual(database.shared.state, healthyState());
});

test("rehearse: a failed ROLLBACK leaves the transaction open; it is reported unknown and discarded, never committed", async () => {
  const database = cluster(ownerDegradedState(), { failExplicitRollback: true, failPrismaRollback: failOnce() });
  const { result } = await run({ mode: "rehearse", database, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assertFailure(result.error, "ROLLBACK_VERIFICATION_FAILED", "unknown", "rollback-unacknowledged");
  assert.match(formatAclRecoveryFailure(result.error), /action=read-only-investigation-required/u);
  assertRedacted(formatAclRecoveryFailure(result.error));
  // Prisma's own ROLLBACK also failed and the session went back to the pool
  // inside the transaction. The pool is destroyed, so the server aborts it.
  assert.ok(database.shared.events.includes("rollback-failed"));
  assert.equal(database.shared.events.at(-1), "aborted-on-disconnect");
  assert.equal(database.connections.length, 1, "no verification is attempted on an unknown outcome");
  assertNothingCommitted(database, ownerDegradedState());
});

test("rehearse: a connection lost before the ROLLBACK acknowledgement is unknown, never PASS", async () => {
  const database = cluster(ownerDegradedState(), { loseConnectionOnExplicitRollback: true });
  const { result, lines } = await run({ mode: "rehearse", database, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assertFailure(result.error, "ROLLBACK_VERIFICATION_FAILED", "unknown", "rollback-unacknowledged");
  assert.ok(database.shared.events.includes("aborted-on-connection-loss"));
  assert.ok(database.shared.events.includes("rollback-failed-connection-lost"));
  assert.ok(!lines.some((line) => line.includes("REHEARSAL PASS")));
  assert.ok(!lines.some((line) => line.includes("transaction=ROLLED BACK")));
  assert.equal(database.connections.length, 1);
  assertNothingCommitted(database, ownerDegradedState());
});

test("rehearse: failure of the fresh verification connection is unknown and is not retried", async () => {
  const connectFailure = cluster(ownerDegradedState(), {
    failConnect: (attempt) =>
      attempt === 2 ? Object.assign(new Error(RAW_SECRET_TEXT), { code: "ECONNREFUSED" }) : undefined,
  });
  const first = await run({ mode: "rehearse", database: connectFailure, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assertFailure(first.result.error, "DATABASE_CONNECT_FAILED", "unknown", "connectivity");
  assertRedacted(formatAclRecoveryFailure(first.result.error));
  assert.deepEqual(connectFailure.shared.lifecycle, ["connect:1", "disconnect:1"], "old client destroyed first");
  assert.equal(connectFailure.connections.length, 2);
  assertNothingCommitted(connectFailure, ownerDegradedState());

  // The new connection opens but its first query fails.
  let serverQueries = 0;
  const queryFailure = cluster(ownerDegradedState(), {
    // connectVerified's probe runs outside a transaction; the 2nd is the new connection.
    failQuery: (query, view) =>
      query === ACL_RECOVERY_QUERIES.server && !view.inTransaction && ++serverQueries === 2
        ? prismaRawQueryError({ kind: "SocketTimeout" }, "P1008")
        : undefined,
  });
  const second = await run({ mode: "rehearse", database: queryFailure, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assertFailure(second.result.error, "DATABASE_CONNECT_FAILED", "unknown", "timeout");
  assert.equal(queryFailure.connections.length, 2);
  assertNothingCommitted(queryFailure, ownerDegradedState());

  // The verification read itself fails.
  let readOnlyChecks = 0;
  const readFailure = cluster(ownerDegradedState(), {
    failQuery: (query) =>
      query === ACL_RECOVERY_QUERIES.readOnlyCheck && ++readOnlyChecks === 2
        ? prismaRawQueryError(postgresCause("57014"))
        : undefined,
  });
  const third = await run({ mode: "rehearse", database: readFailure, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assertFailure(third.result.error, "ROLLBACK_VERIFICATION_FAILED", "unknown", "timeout:sqlstate-57014");
  assertNothingCommitted(readFailure, ownerDegradedState());
});

test("rehearse: an unexpected transaction error is a failure, never the rehearsal sentinel", async () => {
  // A foreign error in place of the sentinel after every check passed.
  const foreign = cluster(ownerDegradedState(), {
    replaceCallbackError: prismaRawQueryError({ kind: "TransactionAlreadyClosed" }, "P2028"),
  });
  const replaced = await run({ mode: "rehearse", database: foreign, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assert.equal(replaced.result.outcome, null);
  assertFailure(replaced.result.error, "ACL_TRANSACTION_FAILED", "not-committed");
  assert.ok(!replaced.lines.some((line) => line.includes("REHEARSAL PASS")));
  assert.equal(foreign.connections.length, 1, "no PASS verification after an unexpected error");
  assertNothingCommitted(foreign, ownerDegradedState());

  // A connection lost right after the GRANT, before any check.
  const lost = cluster(ownerDegradedState(), {
    onOwnerGrant: () => {
      throw Object.assign(new Error(RAW_SECRET_TEXT), { code: "ECONNRESET" });
    },
  });
  const dropped = await run({ mode: "rehearse", database: lost, baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assertFailure(dropped.result.error, "ACL_TRANSACTION_FAILED", "not-committed", "connectivity");
  assert.equal(explicitRollbacks(lost.shared), 0);
  assertNothingCommitted(lost, ownerDegradedState());
});

test("a pooled connection still inside an open write transaction is detected and rolled back, never committed", async () => {
  // Reproduce the review scenario: Prisma's ROLLBACK fails, and the adapter
  // returns the session to the pool with the GRANT still uncommitted.
  const server = new FakeDatabase(ownerDegradedState(), { failPrismaRollback: failOnce() });
  const client = server.connect();
  const leaked = new Error("leave the transaction open");
  await assert.rejects(
    client.$transaction(async (transaction) => {
      await transaction.$executeRawUnsafe(OWNER_ACL_REPAIR_STATEMENT);
      throw leaked;
    }),
    (error: unknown) => error === leaked
  );
  assert.ok(server.events.includes("rollback-failed"));

  // A read-only verification on that same pool sees the open transaction,
  // refuses it before reading any state, and ends with ROLLBACK.
  await assert.rejects(
    readAclRecoveryStateReadOnly(client),
    (error: unknown) => (error as { reason?: string }).reason === "read-only.transaction-id-assigned-before"
  );
  assert.deepEqual(server.events.slice(-2), ["begin-inside-open-transaction", "rollback"]);
  assert.equal(server.commits, 0);
  assert.deepEqual(server.state, ownerDegradedState(), "the leaked GRANT was discarded, not committed");
  await client.$disconnect();
});

test("read-only verification always ends with ROLLBACK and checks the transaction ID before and after", async () => {
  const server = new FakeDatabase(ownerDegradedState());
  const client = server.connect();
  const state = await readAclRecoveryStateReadOnly(client);
  assert.deepEqual(state, ownerDegradedState());
  assert.deepEqual(server.events, ["begin", "rollback-read-only"]);
  assert.match(ACL_RECOVERY_QUERIES.transactionId, /pg_current_xact_id_if_assigned\(\) IS NULL/u);
  assert.deepEqual(server.statements.slice(0, 1), ["SET TRANSACTION READ ONLY"]);
  await client.$disconnect();
});

test("owner preflight and postflight print exactly the lines quoted in the runbook", async () => {
  const preflight = await run({ mode: "preflight", database: cluster(ownerDegradedState()), profile: OWNER_ACL_REPAIR });
  assert.equal(preflight.result.outcome, "PREFLIGHT_PASS");
  for (const line of [
    "acl-recovery: runtime_TournamentRoleGrant=SELECT,INSERT,DELETE",
    "acl-recovery: owner_TournamentRoleGrant=SELECT,INSERT,UPDATE,DELETE,MAINTAIN",
    "acl-recovery: owner_TournamentRoleGrant_acl_entry=SELECT,INSERT,DELETE,MAINTAIN",
    "acl-recovery: WARNING owner_TournamentRoleGrant_acl=degraded missing=TRUNCATE,REFERENCES,TRIGGER (expected before the owner repair; this procedure restores it)",
  ]) {
    assert.ok(preflight.lines.includes(line), line);
  }
  const all = "SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN";
  const postflight = await run({ mode: "postflight", database: cluster(repairedState()), baseline: ownerBaseline(), profile: OWNER_ACL_REPAIR });
  assert.equal(postflight.result.outcome, "POSTFLIGHT_PASS");
  assert.ok(postflight.lines.includes(`acl-recovery: owner_TournamentRoleGrant=${all}`));
  assert.ok(postflight.lines.includes(`acl-recovery: owner_TournamentRoleGrant_acl_entry=${all}`));
  assert.ok(!postflight.lines.some((line) => line.includes("WARNING")));
});
