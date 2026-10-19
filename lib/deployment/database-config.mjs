import { fileURLToPath } from "node:url";
import { isAbsolute, relative, resolve } from "node:path";

export class DeploymentDatabaseConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "DeploymentDatabaseConfigurationError";
  }
}

function deploymentError(message) {
  return new DeploymentDatabaseConfigurationError(message);
}

/** @param {Record<string, string | undefined>} [environment] */
export function resolveDatabaseConfiguration(environment = process.env) {
  const deploymentRuntime = environment.TRIALTAB_DEPLOYMENT_RUNTIME === "1";
  const configuredUrl = environment.DATABASE_URL?.trim();

  if (!deploymentRuntime) {
    return {
      databasePath: null,
      databaseUrl: configuredUrl || "file:./dev.db",
      deploymentRuntime: false,
      volumeRoot: null,
    };
  }

  const configuredRoot = environment.TRIALTAB_SQLITE_VOLUME_ROOT?.trim();
  if (!configuredRoot || !isAbsolute(configuredRoot)) {
    throw deploymentError(
      "Deployment SQLite volume root must be an absolute path."
    );
  }
  if (!configuredUrl?.startsWith("file:")) {
    throw deploymentError(
      "Deployment DATABASE_URL must be an absolute SQLite file URL."
    );
  }

  let parsedUrl;
  let databasePath;
  try {
    parsedUrl = new URL(configuredUrl);
    if (parsedUrl.protocol !== "file:" || parsedUrl.hostname) {
      throw new Error("unsupported file URL");
    }
    if (parsedUrl.search || parsedUrl.hash) {
      throw new Error("SQLite file URL cannot contain query or fragment data");
    }
    databasePath = fileURLToPath(parsedUrl);
  } catch {
    throw deploymentError(
      "Deployment DATABASE_URL must be a valid absolute SQLite file URL."
    );
  }

  const volumeRoot = resolve(configuredRoot);
  const resolvedDatabasePath = resolve(databasePath);
  const pathFromVolume = relative(volumeRoot, resolvedDatabasePath);
  if (
    !isAbsolute(resolvedDatabasePath) ||
    pathFromVolume === "" ||
    pathFromVolume === ".." ||
    pathFromVolume.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(pathFromVolume)
  ) {
    throw deploymentError(
      "Deployment database must be a file inside the persistent volume root."
    );
  }

  return {
    databasePath: resolvedDatabasePath,
    databaseUrl: `file:${resolvedDatabasePath}`,
    deploymentRuntime: true,
    volumeRoot,
  };
}
