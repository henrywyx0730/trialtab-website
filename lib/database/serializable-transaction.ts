const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_ERROR_CAUSE_DEPTH = 8;

type SerializableTransactionDatabase<TTransaction> = Readonly<{
  $transaction<TResult>(
    operation: (transaction: TTransaction) => Promise<TResult>,
    options: Readonly<{ isolationLevel: "Serializable" }>
  ): Promise<TResult>;
}>;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function isPostgresqlWriteConflictPayload(value: unknown) {
  const payload = record(value);
  return (
    payload?.kind === "TransactionWriteConflict" &&
    payload.originalCode === "40001"
  );
}

function hasPrismaDriverWriteConflict(error: Record<string, unknown>) {
  const metadata = record(error.meta);
  const metadataDriverError = record(metadata?.driverAdapterError);
  if (
    metadataDriverError &&
    isPostgresqlWriteConflictPayload(metadataDriverError.cause)
  ) {
    return true;
  }
  return (
    error.name === "DriverAdapterError" &&
    isPostgresqlWriteConflictPayload(error.cause)
  );
}

function hasRetryableSerializableCause(
  error: unknown,
  depth: number,
  visited: Set<object>
): boolean {
  if (depth > MAX_ERROR_CAUSE_DEPTH) return false;
  const current = record(error);
  if (!current || visited.has(current)) return false;
  visited.add(current);

  const code = typeof current.code === "string" ? current.code : "";
  const sqlState =
    typeof current.sqlState === "string"
      ? current.sqlState
      : typeof current.sqlstate === "string"
        ? current.sqlstate
        : "";
  if (code === "P2034" || code === "40001" || sqlState === "40001") {
    return true;
  }

  // Known non-retryable Prisma failures must not inherit a nested conflict.
  if (code && code !== "P2036") return false;
  if (hasPrismaDriverWriteConflict(current)) return true;
  return hasRetryableSerializableCause(current.cause, depth + 1, visited);
}

export function isRetryableSerializableTransactionError(error: unknown) {
  return hasRetryableSerializableCause(error, 0, new Set());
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
