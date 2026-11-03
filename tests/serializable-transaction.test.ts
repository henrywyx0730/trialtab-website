import assert from "node:assert/strict";
import test from "node:test";

import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "../lib/database/serializable-transaction";

function nestedPostgresqlSerializationError() {
  const driverAdapterError = Object.assign(new Error("private driver failure"), {
    name: "DriverAdapterError",
    cause: {
      kind: "TransactionWriteConflict",
      originalCode: "40001",
      originalMessage: "private PostgreSQL detail",
    },
  });
  return Object.assign(new Error("generic Prisma adapter failure"), {
    code: "P2036",
    meta: { driverAdapterError },
  });
}

test("Serializable transactions retry the complete callback after P2034", async () => {
  const callbacks: number[] = [];
  let attempts = 0;
  const database = {
    async $transaction<T>(operation: (transaction: { attempt: number }) => Promise<T>) {
      attempts += 1;
      if (attempts < 3) {
        throw Object.assign(new Error("serialization conflict"), { code: "P2034" });
      }
      return operation({ attempt: attempts });
    },
  };

  const result = await runSerializableTransactionWithRetry(
    database as never,
    async (transaction: { attempt: number }) => {
      callbacks.push(transaction.attempt);
      return transaction.attempt;
    }
  );

  assert.equal(result, 3);
  assert.equal(attempts, 3);
  assert.deepEqual(callbacks, [3]);
});

test("Serializable retries rerun a callback that observed a transaction conflict", async () => {
  let attempts = 0;
  const callbackAttempts: number[] = [];
  const database = {
    async $transaction<T>(operation: (transaction: { attempt: number }) => Promise<T>) {
      attempts += 1;
      return operation({ attempt: attempts });
    },
  };

  const result = await runSerializableTransactionWithRetry(
    database as never,
    async (transaction: { attempt: number }) => {
      callbackAttempts.push(transaction.attempt);
      if (transaction.attempt < 3) {
        throw Object.assign(new Error("serialization conflict"), { code: "P2034" });
      }
      return "committed";
    }
  );

  assert.equal(result, "committed");
  assert.deepEqual(callbackAttempts, [1, 2, 3]);
});

test("nested PostgreSQL commit conflicts retry with fresh reads and no partial commit", async () => {
  let transactionAttempts = 0;
  let callbackAttempts = 0;
  let occupied = false;
  let attemptedWrites = 0;
  let committedWrites = 0;
  const businessConflict = new Error("assignment position occupied");
  const database = {
    async $transaction<T>(
      operation: (transaction: {
        isOccupied(): boolean;
        createAssignment(): void;
      }) => Promise<T>
    ) {
      transactionAttempts += 1;
      let pendingWrites = 0;
      const result = await operation({
        isOccupied: () => occupied,
        createAssignment() {
          attemptedWrites += 1;
          pendingWrites += 1;
        },
      });
      if (transactionAttempts === 1) {
        occupied = true;
        throw nestedPostgresqlSerializationError();
      }
      committedWrites += pendingWrites;
      return result;
    },
  };

  await assert.rejects(
    runSerializableTransactionWithRetry(
      database as never,
      async (transaction: {
        isOccupied(): boolean;
        createAssignment(): void;
      }) => {
        callbackAttempts += 1;
        if (transaction.isOccupied()) throw businessConflict;
        transaction.createAssignment();
      }
    ),
    businessConflict
  );

  assert.equal(transactionAttempts, 2);
  assert.equal(callbackAttempts, 2);
  assert.equal(attemptedWrites, 1);
  assert.equal(committedWrites, 0);
  assert.equal(occupied, true);
});

test("retry classification is structured, bounded, and cycle-safe", async () => {
  assert.equal(
    isRetryableSerializableTransactionError(nestedPostgresqlSerializationError()),
    true
  );
  assert.equal(
    isRetryableSerializableTransactionError({ cause: { code: "P2034" } }),
    true
  );

  const timeoutWithNestedConflict = Object.assign(
    new Error("transaction expired"),
    {
      code: "P2028",
      meta: nestedPostgresqlSerializationError().meta,
    }
  );
  assert.equal(
    isRetryableSerializableTransactionError(timeoutWithNestedConflict),
    false
  );
  assert.equal(
    isRetryableSerializableTransactionError({
      code: "P2002",
      meta: nestedPostgresqlSerializationError().meta,
    }),
    false
  );
  assert.equal(
    isRetryableSerializableTransactionError({
      meta: {
        driverAdapterError: {
          cause: { kind: "UniqueConstraintViolation", originalCode: "40001" },
        },
      },
    }),
    false
  );
  assert.equal(
    isRetryableSerializableTransactionError({
      meta: {
        driverAdapterError: {
          cause: { kind: "TransactionWriteConflict", originalCode: "23505" },
        },
      },
    }),
    false
  );
  assert.equal(
    isRetryableSerializableTransactionError(new Error("40001")),
    false
  );

  const cyclic: { code: string; cause?: unknown } = { code: "P2036" };
  cyclic.cause = cyclic;
  assert.equal(isRetryableSerializableTransactionError(cyclic), false);

  let attempts = 0;
  const nestedFailure = nestedPostgresqlSerializationError();
  await assert.rejects(
    runSerializableTransactionWithRetry(
      {
        async $transaction() {
          attempts += 1;
          throw nestedFailure;
        },
      } as never,
      async () => undefined
    ),
    nestedFailure
  );
  assert.equal(attempts, 3);
});

test("Serializable retries are bounded and never retry business conflicts", async () => {
  assert.equal(
    isRetryableSerializableTransactionError(
      Object.assign(new Error("serialization conflict"), { code: "40001" })
    ),
    true
  );
  assert.equal(
    isRetryableSerializableTransactionError(
      Object.assign(new Error("unique conflict"), { code: "P2002" })
    ),
    false
  );

  let attempts = 0;
  await assert.rejects(
    runSerializableTransactionWithRetry(
      {
        async $transaction() {
          attempts += 1;
          throw Object.assign(new Error("serialization conflict"), {
            code: "P2034",
          });
        },
      } as never,
      async () => undefined
    ),
    (error: unknown) =>
      typeof error === "object" && error !== null && "code" in error &&
      error.code === "P2034"
  );
  assert.equal(attempts, 3);

  attempts = 0;
  await assert.rejects(
    runSerializableTransactionWithRetry(
      {
        async $transaction() {
          attempts += 1;
          throw Object.assign(new Error("unique conflict"), { code: "P2002" });
        },
      } as never,
      async () => undefined
    )
  );
  assert.equal(attempts, 1);
});
