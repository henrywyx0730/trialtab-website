import assert from "node:assert/strict";
import test from "node:test";

import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "../lib/database/serializable-transaction";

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
