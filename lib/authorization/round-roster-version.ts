import { createHash } from "node:crypto";

export type VersionedRoundRosterAssignment = Readonly<{
  memberId: string;
  role: string;
  witnessSlot: number | null;
}>;

function canonicalAssignment(assignment: VersionedRoundRosterAssignment) {
  return `${assignment.role}\0${assignment.witnessSlot ?? "none"}\0${assignment.memberId}`;
}

export function roundRosterVersion(
  assignments: readonly VersionedRoundRosterAssignment[]
) {
  const canonical = assignments.map(canonicalAssignment).sort().join("\n");
  const digest = createHash("sha256").update(canonical).digest("hex");
  return `"sha256-${digest}"`;
}

export function readExpectedRoundRosterVersion(request: Request) {
  const value = request.headers.get("if-match");
  if (!value || !/^"sha256-[a-f0-9]{64}"$/u.test(value)) return null;
  return value;
}
