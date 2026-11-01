import { basename, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveApplicationDatabaseBackend } from "../lib/database/application-prisma";
import {
  assertPostgresqlDatabaseIdentityRow,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  type PostgresqlDatabaseIdentityRow,
} from "../lib/database/postgresql-database-identity";
import { resolvePostgresqlRuntimeConfiguration } from "../lib/database/postgresql-runtime";
import { resolvePostgresqlMigrationTarget } from "./postgresql/migration-target";

const CONFIGURATION_ERROR = "Administrator bootstrap database configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export type AdminBootstrapDatabaseConfiguration =
  | Readonly<{ backend: "sqlite" }>
  | Readonly<{
      backend: "postgresql";
      branchId: string;
      databaseName: string;
      dataPartition: "official" | "beta";
      environment: "staging" | "production";
      host: string;
      role: string;
    }>;

export class AdminBootstrapDatabaseConfigurationError extends Error {
  readonly code = "CONFIGURATION_ERROR" as const;

  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "AdminBootstrapDatabaseConfigurationError";
  }
}

function configurationError(): never {
  throw new AdminBootstrapDatabaseConfigurationError();
}

function resolveSqliteConfiguration(
  environment: Environment
): AdminBootstrapDatabaseConfiguration {
  const databaseUrl = environment.DATABASE_URL;
  if (
    !databaseUrl ||
    databaseUrl !== databaseUrl.trim() ||
    !databaseUrl.startsWith("file:/") ||
    environment.TRIALTAB_POSTGRES_DATABASE_URL?.trim() ||
    environment.TRIALTAB_POSTGRES_DIRECT_URL?.trim()
  ) {
    configurationError();
  }

  try {
    const parsed = new URL(databaseUrl);
    const databasePath = fileURLToPath(parsed);
    if (
      parsed.protocol !== "file:" ||
      parsed.hostname ||
      parsed.search ||
      parsed.hash ||
      !isAbsolute(databasePath) ||
      basename(databasePath).toLowerCase() === "dev.db"
    ) {
      configurationError();
    }
  } catch (error) {
    if (error instanceof AdminBootstrapDatabaseConfigurationError) throw error;
    configurationError();
  }

  return Object.freeze({ backend: "sqlite" as const });
}

function resolvePostgresqlConfiguration(
  environment: Environment
): AdminBootstrapDatabaseConfiguration {
  if (environment.DATABASE_URL?.trim()) configurationError();

  try {
    const runtime = resolvePostgresqlRuntimeConfiguration(environment);
    const target = resolvePostgresqlMigrationTarget(environment);
    const runtimeUrl = new URL(runtime.databaseUrl);
    const directUrl = new URL(target.databaseUrl);
    const directLabels = directUrl.hostname.split(".");
    const directEndpoint = directLabels.shift();
    const expectedPooledHost = directEndpoint
      ? [`${directEndpoint}-pooler`, ...directLabels].join(".")
      : "";

    if (
      runtime.databaseName !== target.databaseName ||
      decodeURIComponent(runtimeUrl.username) !== target.role ||
      runtimeUrl.hostname !== expectedPooledHost
    ) {
      configurationError();
    }

    return Object.freeze({
      backend: "postgresql" as const,
      branchId: target.branchId,
      databaseName: target.databaseName,
      dataPartition: target.dataPartition,
      environment: target.environment,
      host: target.host,
      role: target.role,
    });
  } catch (error) {
    if (error instanceof AdminBootstrapDatabaseConfigurationError) throw error;
    configurationError();
  }
}

export function resolveAdminBootstrapDatabaseConfiguration(
  environment: Environment
): AdminBootstrapDatabaseConfiguration {
  try {
    const backend = resolveApplicationDatabaseBackend(environment);
    if (environment.TRIALTAB_DATABASE_BACKEND !== backend) {
      configurationError();
    }
    return backend === "postgresql"
      ? resolvePostgresqlConfiguration(environment)
      : resolveSqliteConfiguration(environment);
  } catch (error) {
    if (error instanceof AdminBootstrapDatabaseConfigurationError) throw error;
    configurationError();
  }
}

type IdentityDatabase = Readonly<{
  $queryRawUnsafe<T>(query: string): Promise<T>;
}>;

export async function verifyAdminBootstrapDatabaseIdentity(
  database: IdentityDatabase,
  configuration: AdminBootstrapDatabaseConfiguration
): Promise<void> {
  if (configuration.backend === "sqlite") return;

  try {
    const rows = await database.$queryRawUnsafe<PostgresqlDatabaseIdentityRow[]>(
      POSTGRESQL_DATABASE_IDENTITY_QUERY
    );
    if (rows.length !== 1) {
      configurationError();
    }
    assertPostgresqlDatabaseIdentityRow(
      rows[0],
      {
        databaseName: configuration.databaseName,
        branchId: configuration.branchId,
        dataPartition: configuration.dataPartition,
      },
      configuration.role
    );
  } catch (error) {
    if (error instanceof AdminBootstrapDatabaseConfigurationError) throw error;
    configurationError();
  }
}
