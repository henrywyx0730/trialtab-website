import { createPostgresqlPrismaClient } from "@/lib/database/postgresql-prisma";
import { createSqlitePrismaClient } from "@/lib/database/sqlite-prisma";
import {
  hasVercelDeploymentMarkers,
  isVerifiedVercelDeployment,
} from "@/lib/deployment/vercel-runtime.mjs";
import {
  assertBuildMatchesRuntimeMode,
  resolveApplicationModeConfiguration,
} from "@/lib/application-mode";

const CONFIGURATION_ERROR = "Application database configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export type ApplicationDatabaseBackend = "sqlite" | "postgresql";

export class ApplicationDatabaseConfigurationError extends Error {
  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "ApplicationDatabaseConfigurationError";
  }
}

export function resolveApplicationDatabaseBackend(
  environment: Environment = process.env
): ApplicationDatabaseBackend {
  const configured = environment.TRIALTAB_DATABASE_BACKEND?.trim();
  if (hasVercelDeploymentMarkers(environment)) {
    try {
      resolveApplicationModeConfiguration(environment);
    } catch {
      throw new ApplicationDatabaseConfigurationError();
    }
    if (!isVerifiedVercelDeployment(environment) || configured !== "postgresql") {
      throw new ApplicationDatabaseConfigurationError();
    }
    return "postgresql";
  }
  if (!configured) {
    if (environment.TRIALTAB_POSTGRES_DATABASE_URL?.trim()) {
      throw new ApplicationDatabaseConfigurationError();
    }
    return "sqlite";
  }
  if (configured === "sqlite" || configured === "postgresql") {
    return configured;
  }
  throw new ApplicationDatabaseConfigurationError();
}

export function createApplicationPrismaClient(
  environment: Environment = process.env
) {
  const backend = resolveApplicationDatabaseBackend(environment);
  if (hasVercelDeploymentMarkers(environment)) {
    try {
      assertBuildMatchesRuntimeMode(resolveApplicationModeConfiguration(environment));
    } catch {
      throw new ApplicationDatabaseConfigurationError();
    }
  }
  return backend === "postgresql"
    ? createPostgresqlPrismaClient(environment)
    : createSqlitePrismaClient(environment);
}

export type ApplicationPrismaClient = ReturnType<
  typeof createApplicationPrismaClient
>;
