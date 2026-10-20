import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { resolveBackupConfiguration } from "../../lib/deployment/backup-config.mjs";
import {
  validateRestoreTarget,
  verifyRestoredDatabase,
} from "./backup-recovery.mjs";
import { verifyMigrationCompatibility } from "./database-startup.mjs";

function parseArguments(arguments_) {
  const values = new Map();
  for (let index = 0; index < arguments_.length; index += 2) {
    const name = arguments_[index];
    const value = arguments_[index + 1];
    if (!name?.startsWith("--") || value === undefined) {
      throw new Error("Restore arguments are incomplete.");
    }
    values.set(name, value);
  }
  return {
    environmentName: values.get("--environment"),
    confirmation: values.get("--confirm"),
    targetPath: values.get("--target"),
    minimumBallots: Number(values.get("--minimum-ballots")),
    minimumBallotRevisions: Number(values.get("--minimum-ballot-revisions")),
  };
}

function requireNonnegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a nonnegative integer.`);
  }
}

/**
 * @param {{
 *   environment?: Record<string, string | undefined>,
 *   arguments_?: string[],
 *   runRestore?: (input: {
 *     configuration: ReturnType<typeof resolveBackupConfiguration>,
 *     targetPath: string,
 *   }) => void | Promise<void>,
 *   verifyCompatibility?: (input: {
 *     databasePath: string,
 *     environment: Record<string, string | undefined>,
 *   }) => void | Promise<void>,
 * }} [options]
 */
export async function restoreDeploymentDatabase({
  environment = process.env,
  arguments_ = process.argv.slice(2),
  runRestore,
  verifyCompatibility = verifyMigrationCompatibility,
} = {}) {
  const configuration = resolveBackupConfiguration(environment);
  const parsed = parseArguments(arguments_);
  if (
    parsed.environmentName !== configuration.environmentName ||
    parsed.confirmation !== `RESTORE-${configuration.environmentName}`
  ) {
    throw new Error("Restore environment confirmation failed.");
  }
  requireNonnegativeInteger(parsed.minimumBallots, "Minimum Ballot count");
  requireNonnegativeInteger(
    parsed.minimumBallotRevisions,
    "Minimum BallotRevision count"
  );

  mkdirSync(join(configuration.volumeRoot, "recovery"), {
    recursive: true,
    mode: 0o700,
  });
  const targetPath = validateRestoreTarget({
    activeDatabasePath: configuration.databasePath,
    targetPath: parsed.targetPath,
    volumeRoot: configuration.volumeRoot,
  });
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });

  const restore =
    runRestore ??
    (() => {
      const result = spawnSync(
        configuration.binaryPath,
        [
          "restore",
          "-config",
          configuration.configPath,
          "-integrity-check",
          "full",
          "-o",
          targetPath,
          configuration.databasePath,
        ],
        {
          env: environment,
          encoding: "utf8",
          maxBuffer: 2 * 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 300_000,
        }
      );
      if (result.error || result.status !== 0) {
        throw new Error("Litestream restoration failed.");
      }
    });

  await restore({ configuration, targetPath });
  chmodSync(targetPath, 0o600);
  const verification = verifyRestoredDatabase({
    databasePath: targetPath,
    minimumBallots: parsed.minimumBallots,
    minimumBallotRevisions: parsed.minimumBallotRevisions,
  });
  await verifyCompatibility({
    databasePath: targetPath,
    environment: { ...environment, DATABASE_URL: `file:${targetPath}` },
  });
  return { targetPath, verification };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  restoreDeploymentDatabase()
    .then((result) => {
      console.log(
        JSON.stringify({
          ok: true,
          ballots: result.verification.ballots,
          ballotRevisions: result.verification.ballotRevisions,
        })
      );
    })
    .catch(() => {
      console.error("TrialTab restore verification failed.");
      process.exit(1);
    });
}
