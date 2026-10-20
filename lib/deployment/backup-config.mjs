import { isAbsolute, relative, resolve } from "node:path";

import { resolveDatabaseConfiguration } from "./database-config.mjs";

export class DeploymentBackupConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "DeploymentBackupConfigurationError";
  }
}

function configurationError(message) {
  return new DeploymentBackupConfigurationError(message);
}

function requireValue(environment, name) {
  const value = environment[name]?.trim();
  if (!value) throw configurationError(`Deployment backup configuration is missing ${name}.`);
  return value;
}

function requireAbsolutePath(environment, name) {
  const value = requireValue(environment, name);
  if (!isAbsolute(value)) {
    throw configurationError(`${name} must be an absolute path.`);
  }
  return resolve(value);
}

function assertInsideVolume(path, volumeRoot, label) {
  const pathFromVolume = relative(volumeRoot, path);
  if (
    pathFromVolume === "" ||
    pathFromVolume === ".." ||
    pathFromVolume.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(pathFromVolume)
  ) {
    throw configurationError(`${label} must be inside the persistent volume.`);
  }
}

/** @param {Record<string, string | undefined>} [environment] */
export function resolveBackupConfiguration(environment = process.env) {
  const database = resolveDatabaseConfiguration(environment);
  if (!database.deploymentRuntime) {
    throw configurationError("Backup configuration requires deployment runtime mode.");
  }

  const environmentName = requireValue(environment, "TRIALTAB_BACKUP_ENVIRONMENT");
  if (!/^(staging|production)$/.test(environmentName)) {
    throw configurationError("Backup environment must be staging or production.");
  }

  const configuredDatabasePath = requireAbsolutePath(
    environment,
    "TRIALTAB_LITESTREAM_DATABASE_PATH"
  );
  if (configuredDatabasePath !== database.databasePath) {
    throw configurationError("Litestream database path must match DATABASE_URL.");
  }

  const socketPath = requireAbsolutePath(
    environment,
    "TRIALTAB_LITESTREAM_SOCKET_PATH"
  );
  const healthPath = requireAbsolutePath(
    environment,
    "TRIALTAB_LITESTREAM_HEALTH_PATH"
  );
  assertInsideVolume(socketPath, database.volumeRoot, "Litestream socket path");
  assertInsideVolume(healthPath, database.volumeRoot, "Litestream health path");

  const replicaBucket = requireValue(
    environment,
    "TRIALTAB_LITESTREAM_R2_BUCKET"
  );
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(replicaBucket)) {
    throw configurationError("Litestream R2 bucket name is malformed.");
  }

  const replicaPrefix = requireValue(
    environment,
    "TRIALTAB_LITESTREAM_R2_PREFIX"
  );
  if (
    !replicaPrefix.startsWith(`${environmentName}/`) ||
    replicaPrefix.includes("..") ||
    replicaPrefix.endsWith("/")
  ) {
    throw configurationError(
      "Litestream R2 path must use an environment-specific prefix."
    );
  }

  let replicaEndpoint;
  try {
    replicaEndpoint = new URL(
      requireValue(environment, "TRIALTAB_LITESTREAM_R2_ENDPOINT")
    );
  } catch {
    throw configurationError("Litestream Cloudflare R2 endpoint is malformed.");
  }
  if (
    replicaEndpoint.protocol !== "https:" ||
    !replicaEndpoint.hostname.endsWith(".r2.cloudflarestorage.com") ||
    replicaEndpoint.pathname !== "/" ||
    replicaEndpoint.search ||
    replicaEndpoint.hash
  ) {
    throw configurationError("Litestream Cloudflare R2 endpoint is not trusted.");
  }

  requireValue(environment, "TRIALTAB_LITESTREAM_R2_ACCESS_KEY_ID");
  requireValue(environment, "TRIALTAB_LITESTREAM_R2_SECRET_ACCESS_KEY");

  return {
    binaryPath: requireAbsolutePath(environment, "TRIALTAB_LITESTREAM_BINARY"),
    configPath: requireAbsolutePath(environment, "TRIALTAB_LITESTREAM_CONFIG"),
    databasePath: database.databasePath,
    environmentName,
    healthPath,
    replicaBucket,
    replicaEndpoint: replicaEndpoint.toString(),
    replicaPrefix,
    socketPath,
    volumeRoot: database.volumeRoot,
  };
}
