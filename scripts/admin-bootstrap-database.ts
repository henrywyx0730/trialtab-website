import { basename, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveApplicationDatabaseBackend } from "../lib/database/application-prisma";
import { resolvePostgresqlRuntimeConfiguration } from "../lib/database/postgresql-runtime";
import { resolvePostgresqlMigrationTarget } from "./postgresql/migration-target";

const CONFIGURATION_ERROR = "Administrator bootstrap database configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export type AdminBootstrapDatabaseConfiguration =
  | Readonly<{ backend: "sqlite" }>
  | Readonly<{
      backend: "postgresql";
      databaseName: string;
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
      databaseName: target.databaseName,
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
    const rows = await database.$queryRawUnsafe<
      Array<{ database_name: string; role_name: string }>
    >(
      "SELECT current_database()::text AS database_name, current_user::text AS role_name"
    );
    if (
      rows.length !== 1 ||
      rows[0]?.database_name !== configuration.databaseName ||
      rows[0]?.role_name !== configuration.role
    ) {
      configurationError();
    }
  } catch (error) {
    if (error instanceof AdminBootstrapDatabaseConfigurationError) throw error;
    configurationError();
  }
}
