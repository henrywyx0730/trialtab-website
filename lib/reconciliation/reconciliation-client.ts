import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

import {
  MAXIMUM_SNAPSHOT_BYTES,
  parseReconciliationSnapshotText,
  type ReconciliationSnapshot,
} from "./snapshot-format";

export const MINIMUM_COMPARISON_PASSPHRASE_LENGTH = 12;

export type SnapshotRequestResult =
  | Readonly<{ kind: "SUCCESS"; snapshot: ReconciliationSnapshot }>
  | Readonly<{ kind: "ANONYMOUS" | "FORBIDDEN" | "INVALID" | "BLOCKED" | "UNAVAILABLE" }>;

// Requests this deployment's own snapshot. Only the tournament ID and the
// comparison passphrase are sent; no data from the other deployment is.
export async function requestReconciliationSnapshot(
  input: Readonly<{ tournamentId: string; passphrase: string }>,
  fetchImplementation?: BrowserFetch
): Promise<SnapshotRequestResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/reconciliation/snapshot",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (response.status === 401) return { kind: "ANONYMOUS" };
    if (response.status === 403 || response.status === 404) return { kind: "FORBIDDEN" };
    if (response.status === 400) return { kind: "INVALID" };
    if (response.status === 409) return { kind: "BLOCKED" };
    if (!response.ok) return { kind: "UNAVAILABLE" };
    const parsed = parseReconciliationSnapshotText(await response.text());
    return parsed.ok ? { kind: "SUCCESS", snapshot: parsed.snapshot } : { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export type SnapshotFileResult =
  | Readonly<{ ok: true; snapshot: ReconciliationSnapshot }>
  | Readonly<{ ok: false; error: string }>;

// Reads an uploaded snapshot entirely in the browser; the file is never sent
// to any server. The file is unsigned, operator-supplied data: it is parsed
// strictly and its "official" label is treated as a claim, not a fact.
export async function readSnapshotFile(file: Blob): Promise<SnapshotFileResult> {
  if (file.size === 0) return { ok: false, error: "The selected file is empty." };
  if (file.size > MAXIMUM_SNAPSHOT_BYTES) {
    return { ok: false, error: "The selected file is larger than 5 MB." };
  }
  const parsed = parseReconciliationSnapshotText(await file.text());
  return parsed.ok ? parsed : { ok: false, error: parsed.error };
}

export function snapshotFileName(snapshot: ReconciliationSnapshot) {
  const name = snapshot.tournament.name
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 60) || "tournament";
  const stamp = snapshot.source.generatedAt.replace(/[:.]/gu, "-");
  return `trialtab-${snapshot.source.mode}-reconciliation-${name}-${stamp}.json`;
}

export function downloadSnapshot(snapshot: ReconciliationSnapshot) {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = snapshotFileName(snapshot);
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
