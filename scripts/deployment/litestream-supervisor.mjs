import { spawn } from "node:child_process";
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { resolveBackupConfiguration } from "../../lib/deployment/backup-config.mjs";

const APPLICATION_UID = 1000;
const APPLICATION_GID = 1000;
const SYNC_INTERVAL_MS = 60_000;

function childIdentity() {
  return typeof process.getuid === "function" && process.getuid() === 0
    ? { uid: APPLICATION_UID, gid: APPLICATION_GID }
    : {};
}

function runCommand(command, arguments_, options = {}) {
  return new Promise((resolveCommand, rejectCommand) => {
    const child = spawn(command, arguments_, {
      env: options.environment,
      stdio: ["ignore", "ignore", "ignore"],
      ...options.identity,
    });
    child.once("error", rejectCommand);
    child.once("exit", (code, signal) => {
      if (code === 0 && !signal) resolveCommand();
      else rejectCommand(new Error("Litestream health sync failed."));
    });
  });
}

function writeHealthMarker(path, now = new Date()) {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(
    temporaryPath,
    `${JSON.stringify({ status: "healthy", lastSuccessfulSyncAt: now.toISOString() })}\n`,
    { encoding: "utf8", mode: 0o644 }
  );
  renameSync(temporaryPath, path);
}

export async function synchronizeReplication({
  configuration,
  environment = process.env,
  run = runCommand,
}) {
  await run(
    configuration.binaryPath,
    [
      "sync",
      "-wait",
      "-timeout",
      "30",
      "-socket",
      configuration.socketPath,
      configuration.databasePath,
    ],
    { environment, identity: childIdentity() }
  );
  writeHealthMarker(configuration.healthPath);
}

export function startLitestreamSupervisor({ environment = process.env } = {}) {
  const configuration = resolveBackupConfiguration(environment);
  try {
    unlinkSync(configuration.healthPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const serverCommand = `${process.execPath} ${resolve("server.js")}`;
  const litestream = spawn(
    configuration.binaryPath,
    ["replicate", "-config", configuration.configPath, "-exec", serverCommand],
    {
      env: environment,
      stdio: "inherit",
      ...childIdentity(),
    }
  );

  let syncing = false;
  const synchronize = async () => {
    if (syncing) return;
    syncing = true;
    try {
      await synchronizeReplication({ configuration, environment });
    } catch {
      // A stale marker makes readiness fail without exposing provider details.
    } finally {
      syncing = false;
    }
  };
  const initialSync = setTimeout(synchronize, 1_000);
  const interval = setInterval(synchronize, SYNC_INTERVAL_MS);

  const stopMonitoring = () => {
    clearTimeout(initialSync);
    clearInterval(interval);
  };
  litestream.once("error", stopMonitoring);
  litestream.once("exit", stopMonitoring);
  return litestream;
}
