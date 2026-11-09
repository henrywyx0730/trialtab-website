// NUMT Fall importer command line (B.9.3). Parsing, bounded output and the
// operator flow; database wiring lives in scripts/numt-import.ts.
//
//   numt-import [plan|apply|verify]
//     --environment <beta|official>   --tournament-id <exact id>
//     --expect-format <4v4|6v6>       --expect-rounds <n>
//     [--teams <csv>] [--participants <csv>] [--judges <csv>] [--pairings <csv>]
//     [--confirm-plan <sha256 from the plan run>]        (apply only)
//     [--expect-structure <sha256 from the other environment>] (verify only)
//
// The mode defaults to plan (dry run). Output never includes names, email
// addresses or raw rows.

import { NUMT_IMPORT_FILE_KINDS, type NumtImportFileKind, type NumtImportSourceFiles } from "./numt-import-source";
import {
  NumtImportError,
  type NumtImportExpectation,
  type NumtImportPlan,
  type createNumtImportService,
} from "./numt-import";

export const NUMT_IMPORT_USAGE =
  "Usage: numt-import [plan|apply|verify] --environment <beta|official> --tournament-id <id> --expect-format <4v4|6v6> --expect-rounds <n> [--teams <csv>] [--participants <csv>] [--judges <csv>] [--pairings <csv>] [--confirm-plan <sha256>] [--expect-structure <sha256>]";

export class NumtImportCliError extends Error {
  constructor(readonly code: "USAGE") {
    super(NUMT_IMPORT_USAGE);
    this.name = "NumtImportCliError";
  }
}

export type NumtImportCliArguments = Readonly<{
  mode: "plan" | "apply" | "verify";
  environment: "beta" | "official";
  expectation: NumtImportExpectation;
  files: Readonly<Partial<Record<NumtImportFileKind, string>>>;
  confirmPlan: string | null;
  expectStructure: string | null;
}>;

const FILE_FLAGS = new Map<string, NumtImportFileKind>(NUMT_IMPORT_FILE_KINDS.map((kind) => [`--${kind}`, kind]));
const VALUE_FLAGS = new Set([
  "--environment", "--tournament-id", "--expect-format", "--expect-rounds",
  "--confirm-plan", "--expect-structure", ...FILE_FLAGS.keys(),
]);

function usage(): never {
  throw new NumtImportCliError("USAGE");
}

export function parseNumtImportCliArguments(argv: readonly string[]): NumtImportCliArguments {
  const args = [...argv];
  let mode: NumtImportCliArguments["mode"] = "plan";
  if (args[0] && !args[0].startsWith("--")) {
    const first = args.shift()!;
    if (first !== "plan" && first !== "apply" && first !== "verify") usage();
    mode = first;
  }
  const values = new Map<string, string>();
  while (args.length > 0) {
    const flag = args.shift()!;
    const value = args.shift();
    if (!VALUE_FLAGS.has(flag) || values.has(flag) || value === undefined || value.startsWith("--") || !value) usage();
    values.set(flag, value);
  }
  const environment = values.get("--environment");
  const tournamentId = values.get("--tournament-id");
  const format = values.get("--expect-format");
  const roundsText = values.get("--expect-rounds");
  if (environment !== "beta" && environment !== "official") usage();
  if (!tournamentId || tournamentId !== tournamentId.trim() || tournamentId.length > 128 || /[\s\u0000-\u001f]/u.test(tournamentId)) usage();
  if (format !== "4v4" && format !== "6v6") usage();
  if (!roundsText || !/^[1-9][0-9]{0,2}$/u.test(roundsText)) usage();

  const files: Partial<Record<NumtImportFileKind, string>> = {};
  for (const [flag, kind] of FILE_FLAGS) {
    const path = values.get(flag);
    if (path) files[kind] = path;
  }
  if (Object.keys(files).length === 0) usage();

  const confirmPlan = values.get("--confirm-plan") ?? null;
  const expectStructure = values.get("--expect-structure") ?? null;
  const digest = /^[0-9a-f]{64}$/u;
  if (mode === "apply" ? !confirmPlan || !digest.test(confirmPlan) : confirmPlan !== null) usage();
  if (expectStructure !== null && (mode !== "verify" || !digest.test(expectStructure))) usage();

  return Object.freeze({
    mode,
    environment,
    expectation: Object.freeze({ tournamentId, format, rounds: Number(roundsText) }),
    files: Object.freeze(files),
    confirmPlan,
    expectStructure,
  });
}

type Service = ReturnType<typeof createNumtImportService>;

function writeCounts(write: (line: string) => void, label: string, counts: Readonly<Record<string, number>>) {
  write(`${label}: ${NUMT_IMPORT_FILE_KINDS.map((kind) => `${kind}=${counts[kind] ?? 0}`).join(" ")}`);
}

function writePlan(write: (line: string) => void, plan: NumtImportPlan) {
  writeCounts(write, "Will create", Object.fromEntries(Object.entries(plan.create).map(([kind, list]) => [kind, list.length])));
  writeCounts(write, "Already present", plan.unchanged);
  for (const team of plan.create.teams) write(`  create team ${team.teamNumber} (teams line ${team.line})`);
  for (const pairing of plan.create.pairings) {
    write(`  create round ${pairing.roundNumber} pairing ${pairing.prosecutionTeamNumber} v ${pairing.defenseTeamNumber} (pairings line ${pairing.line})`);
  }
  write(`Conflicts: ${plan.conflicts.length}`);
  for (const conflict of plan.conflicts) {
    write(`  conflict ${conflict.file}${conflict.line ? ` line ${conflict.line}` : ""} ${conflict.code}`);
  }
}

// Returns true when the requested mode completed as intended.
export async function runNumtImportCli(input: Readonly<{
  args: NumtImportCliArguments;
  service: Service;
  readFile: (path: string) => Promise<Uint8Array>;
  writeOutput: (line: string) => void;
}>): Promise<boolean> {
  const { args, service, writeOutput: write } = input;
  const files: NumtImportSourceFiles = {};
  for (const kind of NUMT_IMPORT_FILE_KINDS) {
    const path = args.files[kind];
    if (path) files[kind] = await input.readFile(path);
  }
  write(`Mode: ${args.mode}${args.mode === "plan" ? " (dry run, no writes)" : ""}`);
  write(`Target tournament: ${args.expectation.tournamentId} (${args.expectation.format}, ${args.expectation.rounds} rounds)`);
  try {
    if (args.mode === "plan") {
      const plan = await service.plan(args.expectation, files);
      write(`Tournament name: ${plan.tournament.name}`);
      writePlan(write, plan);
      write(`Plan digest: ${plan.digest}`);
      write(plan.conflicts.length === 0
        ? "Result: PLAN_READY (no data was written; apply with --confirm-plan <digest>)"
        : "Result: PLAN_BLOCKED_BY_CONFLICTS (no data was written)");
      write("Judge invitations: none sent (staged Judges are invited later from the Judges page)");
      return plan.conflicts.length === 0;
    }
    if (args.mode === "apply") {
      const applied = await service.apply(args.expectation, files, args.confirmPlan!);
      writeCounts(write, "Created", applied.created);
      writeCounts(write, "Already present", applied.unchanged);
      write(`Structure digest: ${applied.fingerprint.structureDigest}`);
      write("Judge invitations: none sent (staged Judges are invited later from the Judges page)");
      write("Result: APPLIED (one transaction committed)");
      return true;
    }
    const verified = await service.verify(args.expectation, files);
    writeCounts(write, "Present and identical", verified.present);
    writeCounts(write, "Missing", verified.missing);
    write(`Conflicts: ${verified.conflicts.length}`);
    for (const conflict of verified.conflicts) {
      write(`  conflict ${conflict.file}${conflict.line ? ` line ${conflict.line}` : ""} ${conflict.code}`);
    }
    const fingerprint = verified.fingerprint;
    write(`Tournament totals: teams=${fingerprint.teamCount} participants=${fingerprint.participantCount} judges=${fingerprint.judgeCount} preliminaryPairings=${fingerprint.preliminaryPairingCount}`);
    write(`Structure digest: ${fingerprint.structureDigest}`);
    const mirrored = args.expectStructure === null || args.expectStructure === fingerprint.structureDigest;
    if (args.expectStructure !== null) write(`Mirror structure: ${mirrored ? "MATCHES" : "DIFFERS"}`);
    write(`Result: ${verified.reconciled && mirrored ? "RECONCILED" : "NOT_RECONCILED"} (read-only)`);
    return verified.reconciled && mirrored;
  } catch (error) {
    if (!(error instanceof NumtImportError)) throw error;
    write(`Result: ${error.code} (no data was written)`);
    for (const found of error.issues) {
      write(`  issue ${found.file}${found.line ? ` line ${found.line}` : ""}${found.column ? ` column ${found.column}` : ""} ${found.code}`);
    }
    for (const conflict of error.conflicts) {
      write(`  conflict ${conflict.file}${conflict.line ? ` line ${conflict.line}` : ""} ${conflict.code}`);
    }
    return false;
  }
}
