import { readFileSync } from "node:fs";

import { resolveBackupConfiguration } from "./backup-config.mjs";
import {
  hasVercelDeploymentMarkers,
  isVerifiedVercelDeployment,
} from "./vercel-runtime.mjs";

export const REPLICATION_HEALTH_MAX_AGE_MS = 5 * 60 * 1_000;

export function assertReplicationHealthy({
  environment = process.env,
  now = new Date(),
} = {}) {
  if (hasVercelDeploymentMarkers(environment)) {
    if (isVerifiedVercelDeployment(environment)) return;
    throw new Error("Backup replication health is unavailable.");
  }
  if (environment.TRIALTAB_DEPLOYMENT_RUNTIME !== "1") return;

  const configuration = resolveBackupConfiguration(environment);
  let payload;
  try {
    const raw = readFileSync(configuration.healthPath, "utf8");
    if (raw.length > 1_024) throw new Error("oversized health marker");
    payload = JSON.parse(raw);
  } catch {
    throw new Error("Backup replication health is unavailable.");
  }

  const lastSuccessfulSyncAt = Date.parse(payload?.lastSuccessfulSyncAt);
  if (
    payload?.status !== "healthy" ||
    !Number.isFinite(lastSuccessfulSyncAt) ||
    now.getTime() - lastSuccessfulSyncAt < 0 ||
    now.getTime() - lastSuccessfulSyncAt > REPLICATION_HEALTH_MAX_AGE_MS
  ) {
    throw new Error("Backup replication health is unavailable.");
  }
}
