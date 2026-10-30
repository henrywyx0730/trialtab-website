const DEFAULT_MAX_ATTEMPTS = 3;

type SerializableTransactionDatabase<TTransaction> = Readonly<{
  $transaction<TResult>(
    operation: (transaction: TTransaction) => Promise<TResult>,
    options: Readonly<{ isolationLevel: "Serializable" }>
  ): Promise<TResult>;
}>;

function errorCode(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  if ("code" in error && typeof error.code === "string") return error.code;
  if ("sqlState" in error && typeof error.sqlState === "string") {
    return error.sqlState;
  }
  if ("cause" in error) return errorCode(error.cause);
  return "";
}

export function isRetryableSerializableTransactionError(error: unknown) {
  const code = errorCode(error);
  return code === "P2034" || code === "40001";
}

export async function runSerializableTransactionWithRetry<
  TTransaction,
  TResult,
>(
  database: SerializableTransactionDatabase<TTransaction>,
  operation: (transaction: TTransaction) => Promise<TResult>,
  options: Readonly<{ maxAttempts?: number }> = {}
) {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new TypeError("Serializable transaction retry count is invalid.");
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await database.$transaction(operation, {
        isolationLevel: "Serializable",
      });
    } catch (error) {
      if (
        attempt === maxAttempts ||
        !isRetryableSerializableTransactionError(error)
      ) {
        throw error;
      }
    }
  }

  throw new Error("Serializable transaction retry limit was not enforced.");
}
