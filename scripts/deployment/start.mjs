import { spawn } from "node:child_process";
import { chownSync, existsSync } from "node:fs";
import { resolve } from "node:path";

import { resolveDatabaseConfiguration } from "../../lib/deployment/database-config.mjs";
import { prepareDeploymentDatabase } from "./database-startup.mjs";

const APPLICATION_UID = 1000;
const APPLICATION_GID = 1000;

function transferSqliteOwnership(configuration) {
  const ownedPaths = [
    configuration.volumeRoot,
    configuration.databasePath,
    `${configuration.databasePath}-wal`,
    `${configuration.databasePath}-shm`,
  ];
  for (const path of ownedPaths) {
    if (existsSync(path)) chownSync(path, APPLICATION_UID, APPLICATION_GID);
  }
}

async function startServer() {
  await prepareDeploymentDatabase();

  const configuration = resolveDatabaseConfiguration(process.env);
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    transferSqliteOwnership(configuration);
  }

  return spawn(process.execPath, [resolve("server.js")], {
    env: process.env,
    stdio: "inherit",
    ...(typeof process.getuid === "function" && process.getuid() === 0
      ? { uid: APPLICATION_UID, gid: APPLICATION_GID }
      : {}),
  });
}

let server;
try {
  server = await startServer();
} catch {
  console.error("TrialTab startup failed.");
  process.exit(1);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.kill(signal));
}

server.on("error", () => {
  console.error("TrialTab server failed to start.");
  process.exitCode = 1;
});
server.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
