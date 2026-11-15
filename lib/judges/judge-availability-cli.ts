// Judge availability operator command line. Parsing and bounded output; the
// database wiring and target guard live in scripts/judge-availability.ts.
//
//   judge-availability [plan|apply]
//     --environment <beta|official>   --tournament-id <exact id>
//     --source <availability.json>
//     [--confirm-plan <sha256 from the plan run>]          (apply only)
//     [--allow-existing-assignments-outside-availability]  (apply only)
//
// The mode defaults to plan (dry run). Output never includes Judge names or
// email addresses: entries are identified by their 1-based source position.

import {
  JudgeAvailabilityApplyError,
  parseJudgeAvailabilitySource,
  type createJudgeAvailabilityApplyService,
  type JudgeAvailabilityPlan,
} from "./judge-availability-apply";
import { describeJudgeAvailability } from "./judge-availability";

export const JUDGE_AVAILABILITY_USAGE =
  "Usage: judge-availability [plan|apply] --environment <beta|official> --tournament-id <id> --source <availability.json> [--confirm-plan <sha256>] [--allow-existing-assignments-outside-availability]";

export class JudgeAvailabilityCliError extends Error {
  constructor() {
    super(JUDGE_AVAILABILITY_USAGE);
    this.name = "JudgeAvailabilityCliError";
  }
}

function usage(): never {
  throw new JudgeAvailabilityCliError();
}

export type JudgeAvailabilityCliArguments = Readonly<{
  mode: "plan" | "apply";
  environment: "beta" | "official";
  tournamentId: string;
  source: string;
  confirmPlan: string | null;
  allowAssignmentsOutsideAvailability: boolean;
}>;

const VALUE_FLAGS = new Set(["--environment", "--tournament-id", "--source", "--confirm-plan"]);
const ALLOW_FLAG = "--allow-existing-assignments-outside-availability";

export function parseJudgeAvailabilityCliArguments(
  argv: readonly string[]
): JudgeAvailabilityCliArguments {
  const args = [...argv];
  let mode: JudgeAvailabilityCliArguments["mode"] = "plan";
  if (args[0] && !args[0].startsWith("--")) {
    const first = args.shift()!;
    if (first !== "plan" && first !== "apply") usage();
    mode = first;
  }
  const values = new Map<string, string>();
  let allow = false;
  while (args.length > 0) {
    const flag = args.shift()!;
    if (flag === ALLOW_FLAG) {
      if (allow) usage();
      allow = true;
      continue;
    }
    const value = args.shift();
    if (!VALUE_FLAGS.has(flag) || values.has(flag) || !value || value.startsWith("--")) usage();
    values.set(flag, value);
  }
  const environment = values.get("--environment");
  const tournamentId = values.get("--tournament-id");
  const source = values.get("--source");
  const confirmPlan = values.get("--confirm-plan") ?? null;
  if (environment !== "beta" && environment !== "official") usage();
  if (
    !tournamentId ||
    tournamentId !== tournamentId.trim() ||
    tournamentId.length > 128 ||
    /[\s\u0000-\u001f]/u.test(tournamentId)
  ) {
    usage();
  }
  if (!source) usage();
  if (mode === "apply" ? !confirmPlan || !/^[0-9a-f]{64}$/u.test(confirmPlan) : confirmPlan !== null) {
    usage();
  }
  if (allow && mode !== "apply") usage();
  return Object.freeze({
    mode,
    environment,
    tournamentId,
    source,
    confirmPlan,
    allowAssignmentsOutsideAvailability: allow,
  });
}

function writePlan(write: (line: string) => void, plan: JudgeAvailabilityPlan) {
  write(`Tournament rounds: ${plan.tournamentRounds}`);
  for (const entry of plan.entries) {
    write(
      `  entry ${entry.index}: ${entry.status} -> ${describeJudgeAvailability(entry.availability)}`
    );
    for (const assignment of entry.assignmentsOutsideAvailability) {
      write(
        `    existing assignment outside availability: ${
          assignment.isChampionship ? "championship" : `round ${assignment.roundNumber}`
        } ${assignment.position ?? "NO_POSITION"} (${assignment.status})`
      );
    }
  }
  write(`Writes: ${plan.writes}`);
  write(`Conflicts: ${plan.conflicts}`);
  write(`Existing assignments outside availability: ${plan.assignmentsOutsideAvailability}`);
}

type Service = ReturnType<typeof createJudgeAvailabilityApplyService>;

// Returns true when the requested mode completed as intended.
export async function runJudgeAvailabilityCli(input: Readonly<{
  args: JudgeAvailabilityCliArguments;
  service: Service;
  sourceText: string;
  writeOutput: (line: string) => void;
}>): Promise<boolean> {
  const { args, service, writeOutput: write } = input;
  write(`Mode: ${args.mode}${args.mode === "plan" ? " (dry run, no writes)" : ""}`);
  write(`Target tournament: ${args.tournamentId}`);
  try {
    const entries = parseJudgeAvailabilitySource(input.sourceText);
    if (args.mode === "plan") {
      const plan = await service.plan(args.tournamentId, entries);
      writePlan(write, plan);
      write(`Plan digest: ${plan.digest}`);
      if (plan.conflicts > 0) {
        write("Result: PLAN_BLOCKED_BY_CONFLICTS (no data was written)");
        return false;
      }
      write(
        plan.writes === 0
          ? "Result: ALREADY_APPLIED (no data was written; nothing to change)"
          : "Result: PLAN_READY (no data was written; apply with --confirm-plan <digest>)"
      );
      return true;
    }
    const applied = await service.apply(args.tournamentId, entries, args.confirmPlan!, {
      allowAssignmentsOutsideAvailability: args.allowAssignmentsOutsideAvailability,
    });
    writePlan(write, applied);
    write(
      applied.writes === 0
        ? "Result: ALREADY_APPLIED (no data was written)"
        : `Result: APPLIED (${applied.writes} Judge record${applied.writes === 1 ? "" : "s"} updated)`
    );
    return true;
  } catch (error) {
    if (error instanceof JudgeAvailabilityApplyError) {
      write(`Result: STOPPED ${error.code}${error.detail ? ` ${error.detail}` : ""} (no data was written)`);
      return false;
    }
    throw error;
  }
}
