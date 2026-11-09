import { randomBytes } from "node:crypto";

import { LATEST_APPROVED_POSTGRESQL_MIGRATION } from "../../scripts/postgresql/migration-registry";

const WRITE_METHODS = new Set([
  "create",
  "createMany",
  "delete",
  "deleteMany",
  "update",
  "updateMany",
  "upsert",
]);

export type TransactionDiagnostic = {
  label: string;
  attempts: number;
  isolationLevels: string[];
  errorCodes: string[];
  errorFamilies: string[];
  events: TransactionDiagnosticEvent[];
  startedAtMs: number;
};

export type TransactionDiagnosticEvent = Readonly<{
  stage:
    | "transaction-acquisition-start"
    | "transaction-callback-entry"
    | "transaction-callback-complete"
    | "authoritative-reads-complete"
    | "barrier-entry"
    | "barrier-release"
    | "first-write-start"
    | "first-write-complete"
    | "retry-attempt-start"
    | "transaction-committed"
    | "transaction-acquisition-failed"
    | "transaction-commit-failed"
    | "transaction-rolled-back"
    | "http-response";
  attempt: number;
  elapsedMs: number;
  acquisitionMs?: number;
  delegate?: string;
  operation?: string;
  errorFamily?: string;
  errorCodes?: string[];
  retryableSerializable?: boolean;
  httpStatus?: number;
  httpError?: string | null;
}>;

export type SanitizedDatabaseError = Readonly<{
  family: string;
  codes: string[];
}>;

export const POSTGRESQL_CONCURRENCY_TIMING = Object.freeze({
  barrierTimeoutMs: 5_000,
  transactionMaxWaitMs: 10_000,
  transactionTimeoutMs: 20_000,
});

export type ScenarioDefinition = Readonly<{
  number: number;
  slug: string;
  name: string;
  initialState: string;
  operations: string;
  synchronizationPoint: string;
  permittedOutcomes: string;
  forbiddenStates: string;
  finalInvariants: string;
  retryExpectation: string;
  cleanupOwnership: string;
}>;

export const POSTGRESQL_CONCURRENCY_SCENARIOS: readonly ScenarioDefinition[] = [
  {
    number: 1,
    slug: "pairing-position",
    name: "two Judges compete for one Pairing position",
    initialState: "One empty Pairing position and two active claimed Judges.",
    operations: "Two ADMIN assignment creations target the same Pairing and position.",
    synchronizationPoint: "Both Serializable transactions finish authoritative reads before their first write.",
    permittedOutcomes: "Exactly one creation commits; the other returns a bounded assignment conflict.",
    forbiddenStates: "Two authoritative assignments occupy the same Pairing position.",
    finalInvariants: "One position owner, valid membership, and no partial assignment row.",
    retryExpectation: "A real 40001/P2034 may be retried up to the production bound; business conflicts are not retried.",
    cleanupOwnership: "Run-scoped tournament, Pairing, Judge, identity, membership, and assignment IDs only.",
  },
  {
    number: 2,
    slug: "same-round-double-booking",
    name: "one Judge competes for two Pairings in the same round",
    initialState: "One active claimed Judge and two Pairings in the same round.",
    operations: "Two ADMIN assignment creations assign that Judge to different Pairings.",
    synchronizationPoint: "Both Serializable transactions finish round-conflict reads before their first write.",
    permittedOutcomes: "Exactly one assignment commits; the other conflicts.",
    forbiddenStates: "The Judge owns two authoritative assignments in one round.",
    finalInvariants: "At most one same-round assignment and intact tournament ownership.",
    retryExpectation: "Serialization retries remain bounded and re-run live conflict checks.",
    cleanupOwnership: "Only exact run-scoped Pairing and assignment IDs are removed.",
  },
  {
    number: 3,
    slug: "remove-versus-first-draft",
    name: "assignment removal competes with first Draft creation",
    initialState: "One active assignment with no Ballot.",
    operations: "ADMIN removes the assignment while its Judge creates the first Draft.",
    synchronizationPoint: "Removal and Draft transactions finish ownership reads before first writes.",
    permittedOutcomes: "Removal commits with no Ballot, or Draft commits and removal is rejected.",
    forbiddenStates: "A Ballot references a deleted assignment or a partial Draft/revision remains.",
    finalInvariants: "Referential ownership and complete first revision are preserved.",
    retryExpectation: "Removal retries Serializable conflicts; Draft follows its configured isolation.",
    cleanupOwnership: "Derived Ballot children are collected through the exact owned Pairing before deletion.",
  },
  {
    number: 4,
    slug: "reactivate-versus-create",
    name: "reactivation competes with creation for the same position",
    initialState: "One membership-revoked assignment and a second eligible Judge.",
    operations: "ADMIN reactivates the historical assignment while creating a competing assignment.",
    synchronizationPoint: "Both Serializable transactions finish supersession checks before first writes.",
    permittedOutcomes: "Exactly one authority path occupies the position.",
    forbiddenStates: "Both historical and new assignments become authoritative.",
    finalInvariants: "One position owner and unchanged historical Ballot ownership.",
    retryExpectation: "Retry attempts repeat eligibility and supersession checks.",
    cleanupOwnership: "Both candidate assignment IDs belong to the run scope.",
  },
  {
    number: 5,
    slug: "reactivate-versus-revoke",
    name: "reactivation competes with access revocation",
    initialState: "Restored JUDGE membership and one membership-revoked assignment.",
    operations: "ADMIN explicitly reactivates the assignment while revoking Judge access.",
    synchronizationPoint: "Both Serializable transactions finish membership reads before first writes.",
    permittedOutcomes: "The final state represents a serial ordering, with revocation authoritative if it commits last.",
    forbiddenStates: "An active assignment remains without live JUDGE membership.",
    finalInvariants: "Membership and assignment status remain mutually consistent.",
    retryExpectation: "Each retry repeats current membership and assignment checks.",
    cleanupOwnership: "Exact membership and assignment IDs are scoped to the fixture.",
  },
  {
    number: 6,
    slug: "revoke-restore",
    name: "concurrent revoke and restore plus competing restores",
    initialState: "An active claimed Judge with one assignment.",
    operations: "Revoke competes with restore, followed by two concurrent restore attempts.",
    synchronizationPoint: "Each pair reaches its first membership write together.",
    permittedOutcomes: "One serial membership state, then exactly one successful restore.",
    forbiddenStates: "Duplicate memberships or active assignment without membership.",
    finalInvariants: "One JUDGE membership and explicit assignment reactivation still required.",
    retryExpectation: "Conflicts remain bounded and do not duplicate authority.",
    cleanupOwnership: "The one run-scoped membership is removed by exact user/tournament identity.",
  },
  {
    number: 7,
    slug: "invitation-races",
    name: "concurrent invitations use the same email and different emails",
    initialState: "An ADMIN tournament with no pending invitation identities.",
    operations: "Two same-email invitations race, followed by two different-email invitations.",
    synchronizationPoint: "Serializable identity scans complete before Judge and identity creation.",
    permittedOutcomes: "One same-email authority; different-email conflicts are accepted only with a recorded real serialization code.",
    forbiddenStates: "Duplicate normalized-email authority or multiple active credentials per identity.",
    finalInvariants: "Each committed invitation has one identity, one active credential, and bounded delivery history.",
    retryExpectation: "The current invitation transaction does not hide serialization conflicts with synthetic retries.",
    cleanupOwnership: "Identity-owned credentials and attempts are enumerated before exact-ID teardown.",
  },
  {
    number: 8,
    slug: "reopen-versus-revoke",
    name: "Ballot reopening competes with access revocation",
    initialState: "One submitted online Ballot with complete revision history.",
    operations: "ADMIN reopens the Ballot while revoking its Judge membership.",
    synchronizationPoint: "Both operations finish authority reads before first writes.",
    permittedOutcomes: "A valid serial ordering: counted submitted history or reopened excluded history with revoked access.",
    forbiddenStates: "Reopening restores membership or produces inconsistent submitted/lifecycle flags.",
    finalInvariants: "Revision sequence, ownership, comments, and counting state remain coherent.",
    retryExpectation: "Reopen retries Serializable conflicts; revocation remains bounded.",
    cleanupOwnership: "Ballot, Scores, awards, and revisions derive from the exact owned Pairing.",
  },
  {
    number: 9,
    slug: "submit-versus-revoke",
    name: "Ballot submission competes with access revocation",
    initialState: "One complete Draft owned by an active assigned Judge.",
    operations: "The Judge submits while ADMIN revokes access.",
    synchronizationPoint: "Submission and revocation finish authority reads before first writes.",
    permittedOutcomes: "Submission either commits atomically with a complete revision or is denied without partial content.",
    forbiddenStates: "Partial Scores/revisions, inconsistent lifecycle flags, or restored authority.",
    finalInvariants: "Committed submission is complete; otherwise the original Draft remains complete.",
    retryExpectation: "Actual configured isolation is recorded; no retry is invented for submission.",
    cleanupOwnership: "The owned Ballot graph is removed only after all assertions pass.",
  },
  {
    number: 10,
    slug: "unrelated-operations",
    name: "unrelated assignment and invitation operations run concurrently",
    initialState: "Independent eligible assignment and invitation resources.",
    operations: "An assignment creation and unrelated invitation run together, followed by real retry and rollback probes.",
    synchronizationPoint: "Independent transactions reach first writes together; retry probes conflict on one owned row.",
    permittedOutcomes: "Both operations commit unless a recorded PostgreSQL serialization conflict rejects one.",
    forbiddenStates: "Cross-operation partial writes, leaked authority, or unbounded retries.",
    finalInvariants: "Independent committed data survives; injected writes roll back completely.",
    retryExpectation: "One real conflict succeeds on retry and three real conflicts exhaust the production bound.",
    cleanupOwnership: "All probe rows use the run scope and exact-ID teardown.",
  },
] as const;

export type PostgresqlConcurrencyCatalogCounts = Readonly<{
  enum_count: bigint;
  application_index_count: bigint;
  migration_index_count: bigint;
  foreign_key_count: bigint;
  check_count: bigint;
}>;

export const POSTGRESQL_CONCURRENCY_CATALOG_QUERY = `
  SELECT
    (SELECT COUNT(*)::bigint
     FROM "pg_catalog"."pg_type" AS "type"
     JOIN "pg_catalog"."pg_namespace" AS "namespace"
       ON "namespace"."oid" = "type"."typnamespace"
     WHERE "namespace"."nspname" = 'public' AND "type"."typtype" = 'e') AS "enum_count",
    (SELECT COUNT(*)::bigint
     FROM "pg_catalog"."pg_indexes"
     WHERE "schemaname" = 'public'
       AND "tablename" <> '_prisma_migrations') AS "application_index_count",
    (SELECT COUNT(*)::bigint
     FROM "pg_catalog"."pg_indexes"
     WHERE "schemaname" = 'public'
       AND "tablename" = '_prisma_migrations') AS "migration_index_count",
    (SELECT COUNT(*)::bigint
     FROM "pg_catalog"."pg_constraint" AS "constraint"
     JOIN "pg_catalog"."pg_namespace" AS "namespace"
       ON "namespace"."oid" = "constraint"."connamespace"
     WHERE "namespace"."nspname" = 'public' AND "constraint"."contype" = 'f') AS "foreign_key_count",
    (SELECT COUNT(*)::bigint
     FROM "pg_catalog"."pg_constraint" AS "constraint"
     JOIN "pg_catalog"."pg_namespace" AS "namespace"
       ON "namespace"."oid" = "constraint"."connamespace"
     WHERE "namespace"."nspname" = 'public' AND "constraint"."contype" = 'c') AS "check_count"
`;

// Disposable databases carry the full reviewed schema: the latest approved
// registry entry's cumulative catalog.
const LATEST_CATALOG = LATEST_APPROVED_POSTGRESQL_MIGRATION.catalogAfter;

export function assertPostgresqlConcurrencyCatalogCounts(
  counts: PostgresqlConcurrencyCatalogCounts | undefined
) {
  if (
    !counts ||
    counts.enum_count !== BigInt(LATEST_CATALOG.enum_count) ||
    counts.application_index_count !== BigInt(LATEST_CATALOG.application_index_count) ||
    counts.migration_index_count !== BigInt(1) ||
    counts.foreign_key_count !== BigInt(LATEST_CATALOG.foreign_key_count) ||
    counts.check_count !== BigInt(LATEST_CATALOG.check_count)
  ) {
    throw new Error("Disposable PostgreSQL concurrency catalog is invalid.");
  }
}

export class DeterministicBarrier {
  readonly participants: number;
  readonly timeoutMs: number;
  #arrivals = new Set<string>();
  #withdrawn = new Set<string>();
  #settled = false;
  #synchronized = false;
  #resolve!: () => void;
  #reject!: (error: Error) => void;
  #promise: Promise<void>;
  #timer: ReturnType<typeof setTimeout>;

  constructor(participants: number, timeoutMs = 10_000) {
    if (!Number.isSafeInteger(participants) || participants < 1) {
      throw new TypeError("Barrier participant count is invalid.");
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new TypeError("Barrier timeout is invalid.");
    }
    this.participants = participants;
    this.timeoutMs = timeoutMs;
    this.#promise = new Promise<void>((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    // Attach an internal rejection observer so an early failure (withdrawal,
    // cancellation, or timeout) that occurs before any participant calls
    // wait() never surfaces as an unhandled Promise rejection. wait() callers
    // still observe the original rejection through their own returned promise.
    this.#promise.catch(() => {});
    this.#timer = setTimeout(() => {
      this.#fail(new Error("PostgreSQL concurrency barrier timed out."));
    }, timeoutMs);
  }

  get settled() {
    return this.#settled;
  }

  get synchronized() {
    return this.#synchronized;
  }

  #fail(error: Error) {
    if (this.#settled) return;
    this.#settled = true;
    clearTimeout(this.#timer);
    this.#reject(error);
  }

  #complete() {
    if (this.#settled) return;
    this.#settled = true;
    this.#synchronized = true;
    clearTimeout(this.#timer);
    this.#resolve();
  }

  async wait(label: string) {
    if (this.#settled) return this.#promise;
    if (!label || this.#arrivals.has(label) || this.#withdrawn.has(label)) {
      this.#fail(
        new Error("PostgreSQL concurrency barrier participant is invalid.")
      );
      return this.#promise;
    }
    this.#arrivals.add(label);
    if (this.#arrivals.size === this.participants) {
      this.#complete();
    }
    return this.#promise;
  }

  withdraw(label: string) {
    // A single-participant barrier is a pass-through latch with no
    // multi-party synchronization for a withdrawal to invalidate.
    if (this.participants === 1) return;
    if (this.#settled) return;
    if (!label || this.#arrivals.has(label) || this.#withdrawn.has(label)) return;
    this.#withdrawn.add(label);
    this.#fail(
      new Error("PostgreSQL concurrency barrier synchronization was incomplete.")
    );
  }

  cancel(error = new Error("PostgreSQL concurrency barrier was cancelled.")) {
    this.#fail(error);
  }
}

export function databaseErrorDetails(error: unknown): SanitizedDatabaseError {
  const codes = new Set<string>();
  const kinds = new Set<string>();
  const visited = new Set<object>();

  function inspect(value: unknown, depth: number) {
    if (depth > 8 || typeof value !== "object" || value === null) return;
    if (visited.has(value)) return;
    visited.add(value);
    const record = value as Record<string, unknown>;
    for (const key of [
      "code",
      "sqlState",
      "sqlstate",
      "originalCode",
      "error_code",
    ]) {
      const candidate = record[key];
      if (
        typeof candidate === "string" &&
        (/^P\d{4}$/u.test(candidate) || /^[0-9A-Z]{5}$/u.test(candidate))
      ) {
        codes.add(candidate);
      }
    }
    if (typeof record.kind === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(record.kind)) {
      kinds.add(record.kind);
    }
    for (const key of [
      "cause",
      "meta",
      "driverAdapterError",
      "user_facing_error",
      "error",
    ]) {
      inspect(record[key], depth + 1);
    }
  }

  inspect(error, 0);
  const orderedCodes = [...codes].sort((left, right) => {
    const priority = (code: string) =>
      code === "P2034" ? 0 : code === "40001" ? 1 : code === "P2028" ? 2 : 3;
    return priority(left) - priority(right) || left.localeCompare(right);
  });
  const family =
    orderedCodes.some((code) => code === "P2034" || code === "40001") ||
    kinds.has("TransactionWriteConflict")
      ? "serialization-conflict"
      : orderedCodes.includes("P2028")
        ? "transaction-timeout"
        : orderedCodes.some((code) => ["P1001", "P1008", "P1017"].includes(code))
          ? "connection"
          : kinds.has("GenericJs") || kinds.has("postgres")
            ? "driver-adapter"
            : "unclassified";
  return { family, codes: orderedCodes };
}

export function databaseErrorCode(error: unknown): string | null {
  return databaseErrorDetails(error).codes[0] ?? null;
}

function recordTransactionEvent(
  diagnostic: TransactionDiagnostic,
  event: Omit<TransactionDiagnosticEvent, "elapsedMs">
) {
  diagnostic.events.push({
    ...event,
    elapsedMs: Math.max(0, Date.now() - diagnostic.startedAtMs),
  });
}

export function recordTransactionHttpOutcome(
  diagnostic: TransactionDiagnostic,
  input: Readonly<{ status: number; error: unknown }>
) {
  recordTransactionEvent(diagnostic, {
    stage: "http-response",
    attempt: diagnostic.attempts,
    httpStatus: input.status,
    httpError: typeof input.error === "string" ? input.error : null,
  });
}

export type TransactionSynchronizationPoint = Readonly<
  | { kind: "before-first-write" }
  | {
      kind: "delegate-operation";
      delegate: string;
      operation: string;
      phase: "before" | "after";
    }
>;

function wrapTransactionClient(
  transaction: object,
  synchronize: (input: {
    delegate: string;
    operation: string;
    phase: "before" | "after";
    isFirstWrite: boolean;
  }) => Promise<void>
) {
  let reachedWrite = false;
  const delegateCache = new Map<object, object>();
  return new Proxy(transaction, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value === "function") return value.bind(target);
      if (!value || typeof value !== "object") return value;
      const cached = delegateCache.get(value);
      if (cached) return cached;
      const delegateName = String(property);
      const wrapped = new Proxy(value, {
        get(delegate, method, delegateReceiver) {
          const operation = Reflect.get(delegate, method, delegateReceiver);
          if (typeof operation !== "function") return operation;
          return async (...args: unknown[]) => {
            const operationName = String(method);
            const isFirstWrite =
              !reachedWrite && WRITE_METHODS.has(operationName);
            if (isFirstWrite) reachedWrite = true;
            await synchronize({
              delegate: delegateName,
              operation: operationName,
              phase: "before",
              isFirstWrite,
            });
            const result = await operation.apply(delegate, args);
            await synchronize({
              delegate: delegateName,
              operation: operationName,
              phase: "after",
              isFirstWrite,
            });
            return result;
          };
        },
      });
      delegateCache.set(value, wrapped);
      return wrapped;
    },
  });
}

export function createTransactionBarrierDatabase<TDatabase extends object>(input: {
  database: TDatabase;
  barrier: DeterministicBarrier;
  label: string;
  diagnostic: TransactionDiagnostic;
  synchronizationPoint?: TransactionSynchronizationPoint;
}) {
  const synchronizationPoint = input.synchronizationPoint ?? {
    kind: "before-first-write" as const,
  };
  return new Proxy(input.database, {
    get(target, property, receiver) {
      if (property !== "$transaction") {
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (
        operation: (transaction: object) => Promise<unknown>,
        options?: { isolationLevel?: string }
      ) => {
        input.diagnostic.attempts += 1;
        const attempt = input.diagnostic.attempts;
        const acquisitionStartedAt = Date.now();
        input.diagnostic.isolationLevels.push(options?.isolationLevel ?? "ReadCommitted");
        if (attempt > 1) {
          recordTransactionEvent(input.diagnostic, {
            stage: "retry-attempt-start",
            attempt,
          });
        }
        recordTransactionEvent(input.diagnostic, {
          stage: "transaction-acquisition-start",
          attempt,
        });
        let callbackEntered = false;
        let callbackCompleted = false;
        let arrivedAtBarrier = false;
        try {
          const result = await (target as {
            $transaction<TResult>(
              callback: (transaction: object) => Promise<TResult>,
              options?: { isolationLevel?: string }
            ): Promise<TResult>;
          }).$transaction(
            async (transaction) => {
              callbackEntered = true;
              recordTransactionEvent(input.diagnostic, {
                stage: "transaction-callback-entry",
                attempt,
                acquisitionMs: Math.max(0, Date.now() - acquisitionStartedAt),
              });
              const operationResult = await operation(
                wrapTransactionClient(transaction, async (event) => {
                  if (event.phase === "before" && event.isFirstWrite) {
                    recordTransactionEvent(input.diagnostic, {
                      stage: "authoritative-reads-complete",
                      attempt,
                      delegate: event.delegate,
                      operation: event.operation,
                    });
                  }
                  const matches =
                    synchronizationPoint.kind === "before-first-write"
                      ? event.phase === "before" && event.isFirstWrite
                      : event.delegate === synchronizationPoint.delegate &&
                        event.operation === synchronizationPoint.operation &&
                        event.phase === synchronizationPoint.phase;
                  if (matches) {
                    arrivedAtBarrier = true;
                    recordTransactionEvent(input.diagnostic, {
                      stage: "barrier-entry",
                      attempt,
                      delegate: event.delegate,
                      operation: event.operation,
                    });
                    await input.barrier.wait(input.label);
                    recordTransactionEvent(input.diagnostic, {
                      stage: "barrier-release",
                      attempt,
                      delegate: event.delegate,
                      operation: event.operation,
                    });
                  }
                  if (event.isFirstWrite) {
                    recordTransactionEvent(input.diagnostic, {
                      stage:
                        event.phase === "before"
                          ? "first-write-start"
                          : "first-write-complete",
                      attempt,
                      delegate: event.delegate,
                      operation: event.operation,
                    });
                  }
                })
              );
              callbackCompleted = true;
              recordTransactionEvent(input.diagnostic, {
                stage: "transaction-callback-complete",
                attempt,
              });
              return operationResult;
            },
            options
          );
          recordTransactionEvent(input.diagnostic, {
            stage: "transaction-committed",
            attempt,
          });
          return result;
        } catch (error) {
          const details = databaseErrorDetails(error);
          for (const code of details.codes) {
            if (!input.diagnostic.errorCodes.includes(code)) {
              input.diagnostic.errorCodes.push(code);
            }
          }
          if (!input.diagnostic.errorFamilies.includes(details.family)) {
            input.diagnostic.errorFamilies.push(details.family);
          }
          const retryableSerializable = details.codes.some(
            (code) => code === "P2034" || code === "40001"
          );
          // A participant that rejects before reaching the synchronization
          // point (for example a business conflict thrown during its
          // authoritative reads) will never arrive. Fail the barrier so the
          // other participants reject with a clear incomplete-synchronization
          // error instead of hanging or falsely reporting a synchronized
          // race. Retryable serialization conflicts are deliberately not
          // withdrawn: the participant may re-run and still reach the point.
          if (!arrivedAtBarrier && !retryableSerializable) {
            input.barrier.withdraw(input.label);
          }
          recordTransactionEvent(input.diagnostic, {
            stage: !callbackEntered
              ? "transaction-acquisition-failed"
              : callbackCompleted
                ? "transaction-commit-failed"
                : "transaction-rolled-back",
            attempt,
            errorFamily: details.family,
            errorCodes: details.codes,
            retryableSerializable,
          });
          throw error;
        }
      };
    },
  }) as TDatabase;
}

export function createTransactionDiagnostic(label: string): TransactionDiagnostic {
  return {
    label,
    attempts: 0,
    isolationLevels: [],
    errorCodes: [],
    errorFamilies: [],
    events: [],
    startedAtMs: Date.now(),
  };
}

type ConnectableDatabase = Readonly<{
  $connect(): Promise<void>;
  $disconnect(): Promise<void>;
}>;

export async function connectPostgresqlConcurrencyParticipants(
  databases: readonly ConnectableDatabase[]
) {
  const results = await Promise.allSettled(
    databases.map((database) => database.$connect())
  );
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected"
  );
  if (rejected) {
    await Promise.allSettled(
      databases.map((database) => database.$disconnect())
    );
    throw rejected.reason;
  }
}

export function createPostgresqlConcurrencyRunScope(slug: string) {
  if (!/^[a-z0-9-]+$/u.test(slug)) {
    throw new TypeError("Concurrency scenario slug is invalid.");
  }
  return `pgc-${slug}-${Date.now().toString(36)}-${randomBytes(5).toString("hex")}`;
}

export function ownedFixtureId(scope: string, suffix: string) {
  if (!/^pgc-[a-z0-9-]+$/u.test(scope) || !/^[a-z0-9-]+$/u.test(suffix)) {
    throw new TypeError("Concurrency fixture ownership is invalid.");
  }
  return `${scope}-${suffix}`;
}

export function assertOwnedFixtureIds(scope: string, values: readonly string[]) {
  const prefix = `${scope}-`;
  if (!values.length || values.some((value) => !value.startsWith(prefix))) {
    throw new Error("Concurrency fixture cleanup rejected an unowned ID.");
  }
}

export async function runEvidencePreservingScenario<T>(input: {
  scope: string;
  execute: () => Promise<T>;
  cleanup: () => Promise<void>;
  onPreserved?: (scope: string) => void;
}) {
  try {
    const result = await input.execute();
    await input.cleanup();
    return result;
  } catch (error) {
    input.onPreserved?.(input.scope);
    throw error;
  }
}
