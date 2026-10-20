import { chownSync, existsSync } from "node:fs";

import { resolveDatabaseConfiguration } from "../../lib/deployment/database-config.mjs";
import { prepareDeploymentDatabase } from "./database-startup.mjs";
import { startLitestreamSupervisor } from "./litestream-supervisor.mjs";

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

  return startLitestreamSupervisor();
}

let supervisor;
let shuttingDown = false;
try {
  supervisor = await startServer();
} catch {
  console.error("TrialTab startup failed.");
  process.exit(1);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    shuttingDown = true;
    supervisor.kill(signal);
  });
}

supervisor.on("error", () => {
  console.error("TrialTab server failed to start.");
  process.exitCode = 1;
});
supervisor.on("exit", (code) => {
  process.exit(shuttingDown ? 0 : code ?? 1);
});
