// Operator service that applies a reviewed Judge availability source file to
// existing Judge records of ONE Tournament (see docs/operations/judge-availability.md).
//
// - plan: read-only (READ ONLY transaction on PostgreSQL). Resolves each entry
//   to exactly one Judge in the Tournament, compares the stored value, and
//   returns a digest of the exact intended writes.
// - apply: re-plans inside one Serializable transaction and writes only if the
//   plan still matches the reviewed digest and has no conflicts. Each write is
//   a compare-and-set on the Judge's current `preferences` value.
// - Idempotent: once applied, plan reports every entry UNCHANGED and apply
//   writes nothing.
//
// It touches only `Judge.preferences`. It never creates, deletes, or changes
// Judges, identities, roles, invitations, assignments, Ballots, or scores, and
// leaves Judges that the source file does not list untouched.

import { createHash } from "node:crypto";

import type { Prisma } from "@/app/generated/prisma/client";
import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "@/lib/database/serializable-transaction";

import {
  isJudgeAvailabilityDocument,
  judgeAvailableFor,
  JUDGE_AVAILABILITY_POSITIONS,
  normalizeJudgeAvailabilityRestriction,
  parseJudgeAvailability,
  serializeJudgeAvailability,
  type JudgeAvailability,
} from "./judge-availability";

export const JUDGE_AVAILABILITY_SOURCE_MAX_BYTES = 256 * 1024;
const MAX_ENTRIES = 2000;

export type JudgeAvailabilitySourceEntry = Readonly<{
  index: number; // 1-based position in the source file
  nameKey: string;
  emailKey: string | null;
  availability: JudgeAvailability; // RESTRICTED or UNRESTRICTED
}>;

export class JudgeAvailabilityApplyError extends Error {
  constructor(
    readonly code:
      | "SOURCE_INVALID"
      | "TOURNAMENT_NOT_FOUND"
      | "PLAN_CONFLICTS"
      | "PLAN_CHANGED"
      | "UNEXPECTED_WRITE_COUNT"
      | "EXISTING_ASSIGNMENTS_OUTSIDE_AVAILABILITY"
      | "WRITE_CONFLICT"
      | "CONCURRENT_MODIFICATION",
    readonly detail: string | null = null
  ) {
    super(code);
    this.name = "JudgeAvailabilityApplyError";
  }
}

function sourceInvalid(detail: string): never {
  throw new JudgeAvailabilityApplyError("SOURCE_INVALID", detail);
}

export function judgeAvailabilityNameKey(name: string) {
  return name.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
}

function emailKey(email: string) {
  return email.normalize("NFC").trim().toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Source format (JSON, UTF-8):
// {
//   "version": 1,
//   "judges": [
//     { "name": "Judge Name", "rounds": [2, 4], "positions": ["PRESIDING"] },
//     { "name": "Other Judge", "rounds": [1, 3] },            // both positions
//     { "name": "Final Judge", "rounds": [4], "championship": true },
//     { "name": "Freed Judge", "unrestricted": true },        // clear restriction
//     { "name": "Same Name", "email": "x@example.org", ... }  // disambiguation
//   ]
// }
export function parseJudgeAvailabilitySource(text: string): readonly JudgeAvailabilitySourceEntry[] {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    sourceInvalid("NOT_JSON");
  }
  if (
    !isPlainObject(document) ||
    document.version !== 1 ||
    !Array.isArray(document.judges) ||
    Object.keys(document).some((key) => key !== "version" && key !== "judges")
  ) {
    sourceInvalid("DOCUMENT_SHAPE");
  }
  const judges = document.judges as unknown[];
  if (judges.length === 0 || judges.length > MAX_ENTRIES) sourceInvalid("ENTRY_COUNT");
  const seen = new Set<string>();
  return Object.freeze(
    judges.map((raw, position) => {
      const index = position + 1;
      if (!isPlainObject(raw)) sourceInvalid(`ENTRY_${index}_SHAPE`);
      const allowed = ["name", "email", "rounds", "positions", "championship", "unrestricted"];
      if (Object.keys(raw).some((key) => !allowed.includes(key))) {
        sourceInvalid(`ENTRY_${index}_UNKNOWN_FIELD`);
      }
      if (typeof raw.name !== "string" || judgeAvailabilityNameKey(raw.name).length === 0) {
        sourceInvalid(`ENTRY_${index}_NAME`);
      }
      if (raw.email !== undefined && (typeof raw.email !== "string" || !raw.email.includes("@"))) {
        sourceInvalid(`ENTRY_${index}_EMAIL`);
      }
      const nameKey = judgeAvailabilityNameKey(raw.name);
      const entryEmailKey = typeof raw.email === "string" ? emailKey(raw.email) : null;
      const identityKey = `${nameKey}\u0000${entryEmailKey ?? ""}`;
      if (seen.has(identityKey)) sourceInvalid(`ENTRY_${index}_DUPLICATE`);
      seen.add(identityKey);

      let availability: JudgeAvailability;
      if (raw.unrestricted !== undefined) {
        if (
          raw.unrestricted !== true ||
          raw.rounds !== undefined ||
          raw.positions !== undefined ||
          raw.championship !== undefined
        ) {
          sourceInvalid(`ENTRY_${index}_UNRESTRICTED`);
        }
        availability = { kind: "UNRESTRICTED" };
      } else {
        const restriction = normalizeJudgeAvailabilityRestriction({
          rounds: raw.rounds,
          positions: raw.positions ?? [...JUDGE_AVAILABILITY_POSITIONS],
          championship: raw.championship ?? false,
        });
        if (!restriction) sourceInvalid(`ENTRY_${index}_AVAILABILITY`);
        availability = restriction;
      }
      return Object.freeze({ index, nameKey, emailKey: entryEmailKey, availability });
    })
  );
}

export type JudgeAvailabilityPlanEntryStatus =
  | "SET"
  | "CLEAR"
  | "UNCHANGED"
  | "JUDGE_NOT_FOUND"
  | "JUDGE_AMBIGUOUS"
  | "JUDGE_MATCHED_TWICE"
  | "ROUND_OUT_OF_RANGE"
  | "PREFERENCES_OCCUPIED";

export type JudgeAvailabilityPlanEntry = Readonly<{
  index: number;
  status: JudgeAvailabilityPlanEntryStatus;
  judgeId: string | null;
  availability: JudgeAvailability;
  storedValue: string | null; // exact column value, used for compare-and-set
  currentValue: string | null; // blank normalized to null
  nextValue: string | null;
  // Current assignments (assigned/submitted/membership_revoked) that the new
  // availability would not allow. Reported only; never modified.
  assignmentsOutsideAvailability: ReadonlyArray<Readonly<{
    assignmentId: string;
    roundNumber: number;
    isChampionship: boolean;
    position: "PRESIDING" | "SCORING" | null;
    status: string;
  }>>;
}>;

export type JudgeAvailabilityPlan = Readonly<{
  tournamentId: string;
  tournamentRounds: number;
  entries: readonly JudgeAvailabilityPlanEntry[];
  conflicts: number;
  writes: number;
  assignmentsOutsideAvailability: number;
  digest: string;
}>;

const CONFLICT_STATUSES: ReadonlySet<JudgeAvailabilityPlanEntryStatus> = new Set([
  "JUDGE_NOT_FOUND",
  "JUDGE_AMBIGUOUS",
  "JUDGE_MATCHED_TWICE",
  "ROUND_OUT_OF_RANGE",
  "PREFERENCES_OCCUPIED",
]);

type Snapshot = Readonly<{
  tournament: Readonly<{ id: string; rounds: number }>;
  judges: ReadonlyArray<Readonly<{
    id: string;
    name: string;
    email: string | null;
    preferences: string | null;
    contactEmail: string | null;
    assignments: ReadonlyArray<Readonly<{
      id: string;
      position: "PRESIDING" | "SCORING" | null;
      status: string;
      roundNumber: number;
      isChampionship: boolean;
    }>>;
  }>>;
}>;

async function readSnapshot(
  transaction: Prisma.TransactionClient,
  tournamentId: string
): Promise<Snapshot> {
  const tournament = await transaction.tournament.findUnique({
    where: { id: tournamentId },
    select: { id: true, rounds: true },
  });
  if (!tournament) throw new JudgeAvailabilityApplyError("TOURNAMENT_NOT_FOUND");
  const judges = await transaction.judge.findMany({
    where: { tournamentId },
    select: {
      id: true,
      name: true,
      email: true,
      preferences: true,
      tournamentIdentity: { select: { contactEmail: true } },
      assignments: {
        where: { status: { in: ["assigned", "submitted", "membership_revoked"] } },
        select: {
          id: true,
          position: true,
          status: true,
          pairing: { select: { roundNumber: true, isChampionship: true } },
        },
        orderBy: [{ pairing: { roundNumber: "asc" } }, { id: "asc" }],
      },
    },
    orderBy: [{ id: "asc" }],
  });
  return {
    tournament,
    judges: judges.map((judge) => ({
      id: judge.id,
      name: judge.name,
      email: judge.email,
      preferences: judge.preferences,
      contactEmail: judge.tournamentIdentity?.contactEmail ?? null,
      assignments: judge.assignments.map((assignment) => ({
        id: assignment.id,
        position: assignment.position,
        status: assignment.status,
        roundNumber: assignment.pairing.roundNumber,
        isChampionship: assignment.pairing.isChampionship,
      })),
    })),
  };
}

function normalizedStored(value: string | null) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function planJudgeAvailability(
  snapshot: Snapshot,
  entries: readonly JudgeAvailabilitySourceEntry[]
): JudgeAvailabilityPlan {
  const matchedJudgeIds = new Map<string, number>();
  const planned: JudgeAvailabilityPlanEntry[] = entries.map((entry) => {
    const base = {
      index: entry.index,
      availability: entry.availability,
      assignmentsOutsideAvailability: [] as JudgeAvailabilityPlanEntry["assignmentsOutsideAvailability"],
    };
    const matches = snapshot.judges.filter(
      (judge) =>
        judgeAvailabilityNameKey(judge.name) === entry.nameKey &&
        (entry.emailKey === null ||
          [judge.email, judge.contactEmail].some(
            (candidate) => candidate !== null && emailKey(candidate) === entry.emailKey
          ))
    );
    if (matches.length !== 1) {
      return {
        ...base,
        status: matches.length === 0 ? "JUDGE_NOT_FOUND" : "JUDGE_AMBIGUOUS",
        judgeId: null,
        storedValue: null,
        currentValue: null,
        nextValue: null,
      } as const;
    }
    const judge = matches[0];
    const currentValue = normalizedStored(judge.preferences);
    const nextValue =
      entry.availability.kind === "RESTRICTED"
        ? serializeJudgeAvailability(entry.availability)
        : null;
    const common = {
      ...base,
      judgeId: judge.id,
      storedValue: judge.preferences,
      currentValue,
      nextValue,
    };
    if (matchedJudgeIds.has(judge.id)) {
      return { ...common, status: "JUDGE_MATCHED_TWICE" } as const;
    }
    matchedJudgeIds.set(judge.id, entry.index);
    if (
      entry.availability.kind === "RESTRICTED" &&
      entry.availability.rounds.some((round) => round > snapshot.tournament.rounds)
    ) {
      return { ...common, status: "ROUND_OUT_OF_RANGE" } as const;
    }
    // Never overwrite free text that is not an availability document.
    if (currentValue !== null && !isJudgeAvailabilityDocument(currentValue)) {
      return { ...common, status: "PREFERENCES_OCCUPIED" } as const;
    }
    const outside = judge.assignments.filter((assignment) => {
      const pairing = {
        roundNumber: assignment.roundNumber,
        isChampionship: assignment.isChampionship,
      };
      return assignment.position === null
        ? !JUDGE_AVAILABILITY_POSITIONS.some((position) =>
            judgeAvailableFor(entry.availability, pairing, position)
          )
        : !judgeAvailableFor(entry.availability, pairing, assignment.position);
    });
    const assignmentsOutsideAvailability = outside.map((assignment) => ({
      assignmentId: assignment.id,
      roundNumber: assignment.roundNumber,
      isChampionship: assignment.isChampionship,
      position: assignment.position,
      status: assignment.status,
    }));
    const status =
      currentValue === nextValue
        ? ("UNCHANGED" as const)
        : nextValue === null
          ? ("CLEAR" as const)
          : ("SET" as const);
    return { ...common, status, assignmentsOutsideAvailability };
  });

  // Fix the JUDGE_MATCHED_TWICE marking for the first occurrence as well.
  const twice = new Set(
    planned.filter((entry) => entry.status === "JUDGE_MATCHED_TWICE").map((entry) => entry.judgeId)
  );
  const entriesFinal = planned.map((entry) =>
    entry.judgeId !== null && twice.has(entry.judgeId)
      ? { ...entry, status: "JUDGE_MATCHED_TWICE" as const }
      : entry
  );

  const conflicts = entriesFinal.filter((entry) => CONFLICT_STATUSES.has(entry.status)).length;
  const writes = entriesFinal.filter((entry) => entry.status === "SET" || entry.status === "CLEAR").length;
  const assignmentsOutsideAvailability = entriesFinal.reduce(
    (total, entry) => total + entry.assignmentsOutsideAvailability.length,
    0
  );
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        tournamentId: snapshot.tournament.id,
        entries: entriesFinal.map((entry) => [
          entry.index,
          entry.status,
          entry.judgeId,
          entry.storedValue,
          entry.nextValue,
          entry.assignmentsOutsideAvailability.map((assignment) => assignment.assignmentId),
        ]),
      })
    )
    .digest("hex");
  return Object.freeze({
    tournamentId: snapshot.tournament.id,
    tournamentRounds: snapshot.tournament.rounds,
    entries: Object.freeze(entriesFinal),
    conflicts,
    writes,
    assignmentsOutsideAvailability,
    digest,
  });
}

type Database = Readonly<{
  $transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
    options?: { isolationLevel?: Prisma.TransactionIsolationLevel }
  ): Promise<T>;
}>;

export type JudgeAvailabilityBackend = "postgresql" | "sqlite";

export function createJudgeAvailabilityApplyService(options: Readonly<{
  database: Database;
  backend: JudgeAvailabilityBackend;
}>) {
  async function plan(tournamentId: string, entries: readonly JudgeAvailabilitySourceEntry[]) {
    return options.database.$transaction(async (transaction) => {
      if (options.backend === "postgresql") {
        await transaction.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      }
      return planJudgeAvailability(await readSnapshot(transaction, tournamentId), entries);
    });
  }

  async function apply(
    tournamentId: string,
    entries: readonly JudgeAvailabilitySourceEntry[],
    confirmedDigest: string,
    applyOptions: Readonly<{
      allowAssignmentsOutsideAvailability: boolean;
      // When set, the reviewed plan must write exactly this many Judges.
      expectWrites?: number;
    }>
  ) {
    try {
      return await runSerializableTransactionWithRetry(options.database, async (transaction) => {
        const planned = planJudgeAvailability(
          await readSnapshot(transaction, tournamentId),
          entries
        );
        if (planned.conflicts > 0) throw new JudgeAvailabilityApplyError("PLAN_CONFLICTS");
        if (planned.digest !== confirmedDigest) throw new JudgeAvailabilityApplyError("PLAN_CHANGED");
        if (
          applyOptions.expectWrites !== undefined &&
          planned.writes !== applyOptions.expectWrites
        ) {
          throw new JudgeAvailabilityApplyError("UNEXPECTED_WRITE_COUNT");
        }
        if (
          planned.assignmentsOutsideAvailability > 0 &&
          !applyOptions.allowAssignmentsOutsideAvailability
        ) {
          throw new JudgeAvailabilityApplyError("EXISTING_ASSIGNMENTS_OUTSIDE_AVAILABILITY");
        }
        // Full Judge rows of this Tournament, before any write.
        const rowsBefore = await transaction.judge.findMany({
          where: { tournamentId },
          orderBy: { id: "asc" },
        });
        const plannedWrites = new Map(
          planned.entries
            .filter((entry) => (entry.status === "SET" || entry.status === "CLEAR") && entry.judgeId)
            .map((entry) => [entry.judgeId!, entry.nextValue])
        );
        for (const entry of planned.entries) {
          if ((entry.status !== "SET" && entry.status !== "CLEAR") || !entry.judgeId) continue;
          // Compare-and-set: only the exact reviewed current value is replaced.
          const updated = await transaction.judge.updateMany({
            where: {
              id: entry.judgeId,
              tournamentId,
              preferences: entry.storedValue,
            },
            data: { preferences: entry.nextValue },
          });
          if (updated.count !== 1) throw new JudgeAvailabilityApplyError("WRITE_CONFLICT");
        }
        // Column and row restriction: every other column of every Judge, and
        // `preferences` of every unplanned Judge, must be byte-for-byte unchanged.
        const rowsAfter = await transaction.judge.findMany({
          where: { tournamentId },
          orderBy: { id: "asc" },
        });
        if (
          rowsAfter.length !== rowsBefore.length ||
          rowsAfter.some((after, index) => {
            const before = rowsBefore[index];
            if (after.id !== before.id) return true;
            const expectedPreferences = plannedWrites.has(after.id)
              ? plannedWrites.get(after.id)
              : before.preferences;
            return (
              after.preferences !== expectedPreferences ||
              JSON.stringify({ ...after, preferences: null }) !==
                JSON.stringify({ ...before, preferences: null })
            );
          })
        ) {
          throw new JudgeAvailabilityApplyError("WRITE_CONFLICT");
        }
        // Re-read and confirm every entry now matches the source.
        const verified = planJudgeAvailability(
          await readSnapshot(transaction, tournamentId),
          entries
        );
        if (
          verified.conflicts > 0 ||
          verified.entries.some((entry) => entry.status !== "UNCHANGED") ||
          verified.entries.some(
            (entry) => parseJudgeAvailability(entry.nextValue).kind === "INVALID"
          )
        ) {
          throw new JudgeAvailabilityApplyError("WRITE_CONFLICT");
        }
        return planned;
      });
    } catch (error) {
      if (error instanceof JudgeAvailabilityApplyError) throw error;
      if (isRetryableSerializableTransactionError(error)) {
        throw new JudgeAvailabilityApplyError("CONCURRENT_MODIFICATION");
      }
      throw error;
    }
  }

  return { plan, apply };
}
