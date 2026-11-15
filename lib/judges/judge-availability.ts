// Tournament-scoped Judge availability (rounds and assignment positions).
//
// Storage: the existing, otherwise unused `Judge.preferences` column holds a
// small versioned JSON document. Judge rows already belong to exactly one
// Tournament, so availability is tournament-scoped without a schema change.
//
//   {"trialtabJudgeAvailability":1,"rounds":[2,4],"positions":["PRESIDING"],"championship":false}
//
// Rules:
//   - NULL, empty, or text that is not an availability document means the
//     Judge is UNRESTRICTED (every round, both positions).
//   - A document carrying the marker key but failing validation is INVALID
//     and fails closed: the Judge is available for nothing until corrected.
//   - A RESTRICTED Judge is available only for preliminary Pairings whose
//     round number is listed, only in the listed positions, and for the
//     championship only when `championship` is true.
//
// This module is pure (no database, no server imports) so the server
// validation, the Pairings selector, and the operator tool share one rule.

export type JudgeAvailabilityPosition = "PRESIDING" | "SCORING";

export const JUDGE_AVAILABILITY_POSITIONS: readonly JudgeAvailabilityPosition[] =
  Object.freeze(["PRESIDING", "SCORING"]);

export const JUDGE_AVAILABILITY_MARKER = "trialtabJudgeAvailability";
export const JUDGE_AVAILABILITY_VERSION = 1;
export const JUDGE_AVAILABILITY_MAX_ROUND = 99;

export type JudgeAvailability =
  | Readonly<{ kind: "UNRESTRICTED" }>
  | Readonly<{
      kind: "RESTRICTED";
      rounds: readonly number[];
      positions: readonly JudgeAvailabilityPosition[];
      championship: boolean;
    }>
  | Readonly<{ kind: "INVALID" }>;

export type JudgeAvailabilityPairing = Readonly<{
  roundNumber: number;
  isChampionship: boolean;
}>;

export const UNRESTRICTED_JUDGE_AVAILABILITY: JudgeAvailability = Object.freeze({
  kind: "UNRESTRICTED",
});
const INVALID_JUDGE_AVAILABILITY: JudgeAvailability = Object.freeze({
  kind: "INVALID",
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRoundNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= JUDGE_AVAILABILITY_MAX_ROUND
  );
}

function isPosition(value: unknown): value is JudgeAvailabilityPosition {
  return value === "PRESIDING" || value === "SCORING";
}

// Validates and canonicalizes restriction fields (sorted unique rounds,
// positions in canonical order). Returns null when anything is malformed,
// empty, or duplicated.
export function normalizeJudgeAvailabilityRestriction(input: Readonly<{
  rounds: unknown;
  positions: unknown;
  championship: unknown;
}>): Extract<JudgeAvailability, { kind: "RESTRICTED" }> | null {
  const { rounds, positions, championship } = input;
  if (
    !Array.isArray(rounds) ||
    rounds.length === 0 ||
    !rounds.every(isRoundNumber) ||
    new Set(rounds).size !== rounds.length ||
    !Array.isArray(positions) ||
    positions.length === 0 ||
    !positions.every(isPosition) ||
    new Set(positions).size !== positions.length ||
    typeof championship !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({
    kind: "RESTRICTED" as const,
    rounds: Object.freeze([...rounds].sort((left, right) => left - right)),
    positions: Object.freeze(
      JUDGE_AVAILABILITY_POSITIONS.filter((position) =>
        (positions as unknown[]).includes(position)
      )
    ),
    championship,
  });
}

export function parseJudgeAvailability(
  preferences: string | null | undefined
): JudgeAvailability {
  if (typeof preferences !== "string" || preferences.trim().length === 0) {
    return UNRESTRICTED_JUDGE_AVAILABILITY;
  }
  let document: unknown;
  try {
    document = JSON.parse(preferences);
  } catch {
    // Free text is not availability data.
    return UNRESTRICTED_JUDGE_AVAILABILITY;
  }
  if (!isPlainObject(document) || !(JUDGE_AVAILABILITY_MARKER in document)) {
    return UNRESTRICTED_JUDGE_AVAILABILITY;
  }
  if (
    document[JUDGE_AVAILABILITY_MARKER] !== JUDGE_AVAILABILITY_VERSION ||
    Object.keys(document).some(
      (key) =>
        ![JUDGE_AVAILABILITY_MARKER, "rounds", "positions", "championship"].includes(key)
    )
  ) {
    return INVALID_JUDGE_AVAILABILITY;
  }
  return (
    normalizeJudgeAvailabilityRestriction({
      rounds: document.rounds,
      positions: document.positions,
      championship: document.championship,
    }) ?? INVALID_JUDGE_AVAILABILITY
  );
}

// True when the stored text is an availability document (valid or not), so
// tooling never overwrites unrelated free text in the column.
export function isJudgeAvailabilityDocument(preferences: string | null | undefined) {
  if (typeof preferences !== "string" || preferences.trim().length === 0) {
    return false;
  }
  try {
    const document: unknown = JSON.parse(preferences);
    return isPlainObject(document) && JUDGE_AVAILABILITY_MARKER in document;
  } catch {
    return false;
  }
}

export function serializeJudgeAvailability(
  availability: Extract<JudgeAvailability, { kind: "RESTRICTED" }>
) {
  return JSON.stringify({
    [JUDGE_AVAILABILITY_MARKER]: JUDGE_AVAILABILITY_VERSION,
    rounds: availability.rounds,
    positions: availability.positions,
    championship: availability.championship,
  });
}

export function judgeAvailableFor(
  availability: JudgeAvailability,
  pairing: JudgeAvailabilityPairing,
  position: JudgeAvailabilityPosition
) {
  if (availability.kind === "UNRESTRICTED") return true;
  if (availability.kind === "INVALID") return false;
  if (!availability.positions.includes(position)) return false;
  if (pairing.isChampionship) return availability.championship;
  return availability.rounds.includes(pairing.roundNumber);
}

export function describeJudgeAvailability(availability: JudgeAvailability) {
  if (availability.kind === "UNRESTRICTED") return "All rounds, any position";
  if (availability.kind === "INVALID") return "Availability data invalid";
  const positions =
    availability.positions.length === JUDGE_AVAILABILITY_POSITIONS.length
      ? "any position"
      : availability.positions
          .map((position) => (position === "PRESIDING" ? "Presiding" : "Scoring"))
          .join(", ") + " only";
  const rounds = `Round${availability.rounds.length === 1 ? "" : "s"} ${availability.rounds.join(", ")}`;
  return `${rounds}${availability.championship ? " and championship" : ""}; ${positions}`;
}

// Wire shape for the ADMIN Judges listing. The raw column is never exposed.
export type JudgeAvailabilityWire =
  | Readonly<{ kind: "UNRESTRICTED" }>
  | Readonly<{ kind: "INVALID" }>
  | Readonly<{
      kind: "RESTRICTED";
      rounds: number[];
      positions: JudgeAvailabilityPosition[];
      championship: boolean;
    }>;

export function judgeAvailabilityToWire(
  availability: JudgeAvailability
): JudgeAvailabilityWire {
  return availability.kind === "RESTRICTED"
    ? {
        kind: "RESTRICTED",
        rounds: [...availability.rounds],
        positions: [...availability.positions],
        championship: availability.championship,
      }
    : { kind: availability.kind };
}

// Client-side parse of the wire shape; anything unrecognized fails closed.
export function judgeAvailabilityFromWire(value: unknown): JudgeAvailability {
  if (!isPlainObject(value)) return INVALID_JUDGE_AVAILABILITY;
  if (value.kind === "UNRESTRICTED") return UNRESTRICTED_JUDGE_AVAILABILITY;
  if (value.kind !== "RESTRICTED") return INVALID_JUDGE_AVAILABILITY;
  return (
    normalizeJudgeAvailabilityRestriction({
      rounds: value.rounds,
      positions: value.positions,
      championship: value.championship,
    }) ?? INVALID_JUDGE_AVAILABILITY
  );
}
