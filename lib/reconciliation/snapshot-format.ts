// Portable, ID-free description of one tournament's scoring records.
//
// A snapshot is produced by an authorized ADMIN in one deployment and compared
// against a snapshot from the other deployment. It deliberately contains no
// database identifiers: records are matched by team numbers, round, sides,
// and Judge name. Comment text never leaves the server; only keyed
// fingerprints are exported.
//
// This module is browser-safe. It must not import Prisma or Node built-ins.

import { parseStrictJson } from "./strict-json";

export const RECONCILIATION_SNAPSHOT_SCHEMA = "trialtab.reconciliation-snapshot";
export const RECONCILIATION_SNAPSHOT_VERSION = 2;
export const RECONCILIATION_FINGERPRINT_ALGORITHM =
  "PBKDF2-SHA256-310000/HMAC-SHA256";
export const MAXIMUM_SNAPSHOT_BYTES = 5 * 1024 * 1024;

export type ReconciliationMode = "official" | "beta";
export type ReconciliationFormat = "4v4" | "6v6";
export type JudgePosition = "PRESIDING" | "SCORING";
export type BallotProvenanceValue =
  | "HISTORICAL_UNATTRIBUTED"
  | "ADMIN_PAPER"
  | "JUDGE_ONLINE";
export type BallotLifecycleValue = "DRAFT" | "SUBMITTED" | "REOPENED";
export type BallotWinner = "P" | "D" | "TIE";

export type SnapshotScore = Readonly<{
  key: string;
  value: number;
  commentFingerprint: string | null;
}>;

export type SnapshotBallot = Readonly<{
  judgeName: string;
  // True exactly when the authoritative standings count this Ballot.
  counted: boolean;
  position: JudgePosition | null;
  provenance: BallotProvenanceValue;
  lifecycleStatus: BallotLifecycleValue;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
  winner: BallotWinner | null;
  margin: number | null;
  generalCommentFingerprint: string | null;
  scores: readonly SnapshotScore[];
}>;

export type SnapshotPairing = Readonly<{
  roundNumber: number;
  championship: boolean;
  prosecutionTeamNumber: string;
  defenseTeamNumber: string;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  ballots: readonly SnapshotBallot[];
}>;

export type SnapshotStandingRow = Readonly<{
  rank: number;
  teamNumber: string;
  rankingWins: number;
  rawWins: number;
  rawLosses: number;
  allLossPenaltyCount: number;
  PD: number;
  OAP: number;
  S: number;
  opponents: readonly string[];
}>;

export type SnapshotStandings =
  | Readonly<{ status: "AVAILABLE"; rows: readonly SnapshotStandingRow[] }>
  | Readonly<{ status: "UNAVAILABLE"; reason: "MALFORMED_SUBMITTED_BALLOT" }>;

export type ReconciliationSnapshot = Readonly<{
  schema: typeof RECONCILIATION_SNAPSHOT_SCHEMA;
  version: typeof RECONCILIATION_SNAPSHOT_VERSION;
  source: Readonly<{
    mode: ReconciliationMode;
    dataPartition: ReconciliationMode;
    origin: string | null;
    generatedAt: string;
  }>;
  tournament: Readonly<{
    name: string;
    format: ReconciliationFormat;
    rounds: number;
    rankingFormulaVersion: "opponent_adjusted_v2";
  }>;
  commentFingerprints: Readonly<{
    algorithm: typeof RECONCILIATION_FINGERPRINT_ALGORITHM;
    keyCheck: string;
  }>;
  teams: readonly Readonly<{ teamNumber: string; name: string | null }>[];
  pairings: readonly SnapshotPairing[];
  standings: SnapshotStandings;
}>;

const SIDES = ["P", "D"] as const;
const WITNESS_CATEGORIES = [
  "direct_exam",
  "witness_direct",
  "witness_cross",
  "cross_exam",
] as const;

function witnessCount(format: ReconciliationFormat) {
  return format === "4v4" ? 2 : 3;
}

// Matches the expected score structure enforced by the Ballot lifecycle.
export function reconciliationScoreKeys(format: ReconciliationFormat) {
  const keys: string[] = [];
  for (const side of SIDES) keys.push(`${side}:opening:none`);
  for (let slot = 1; slot <= witnessCount(format); slot += 1) {
    for (const side of SIDES) {
      for (const category of WITNESS_CATEGORIES) {
        keys.push(`${side}:${category}:${slot}`);
      }
    }
  }
  for (const side of SIDES) keys.push(`${side}:closing:none`);
  return keys;
}

const CATEGORY_LABELS = new Map([
  ["opening", "Opening Statement"],
  ["closing", "Closing Argument"],
  ["direct_exam", "Directing Attorney"],
  ["witness_direct", "Witness on Direct"],
  ["witness_cross", "Witness on Cross"],
  ["cross_exam", "Crossing Attorney"],
]);

export function describeScoreKey(key: string) {
  const [side, category, slot] = key.split(":");
  const sideLabel = side === "P" ? "Prosecution" : side === "D" ? "Defense" : side;
  const categoryLabel = CATEGORY_LABELS.get(category ?? "") ?? category;
  return slot && slot !== "none"
    ? `${sideLabel} · Witness ${slot} · ${categoryLabel}`
    : `${sideLabel} · ${categoryLabel}`;
}

export function normalizeJudgeName(name: string) {
  return name.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}


// ---------------------------------------------------------------------------
// Strict parsing. Uploaded files are untrusted, operator-supplied input: they
// are unsigned, and any "official" label inside them is self-reported.

const MAXIMUM_TOTAL_BALLOTS = 10_000;

class SnapshotParseError extends Error {}

function fail(path: string, expectation: string): never {
  throw new SnapshotParseError(`${path} ${expectation}`);
}

// Every object must contain exactly the expected keys, so unexpected or
// nested extra data is rejected rather than ignored.
function record(value: unknown, path: string, keys: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(path, "must be an object.");
  }
  const entry = value as Record<string, unknown>;
  const present = Object.keys(entry);
  const unexpected = present.filter((key) => !keys.includes(key));
  if (unexpected.length) fail(path, `contains unexpected fields: ${unexpected.slice(0, 3).join(", ")}.`);
  const missing = keys.filter((key) => !Object.hasOwn(entry, key));
  if (missing.length) fail(path, `is missing fields: ${missing.slice(0, 3).join(", ")}.`);
  return entry;
}

function list(value: unknown, path: string, maximum: number) {
  if (!Array.isArray(value)) fail(path, "must be a list.");
  if (value.length > maximum) fail(path, `must contain at most ${maximum} entries.`);
  return value as unknown[];
}

function text(value: unknown, path: string, maximum: number) {
  if (typeof value !== "string" || value.length > maximum) {
    fail(path, `must be text of at most ${maximum} characters.`);
  }
  return value;
}

function nonEmptyText(value: unknown, path: string, maximum: number) {
  const result = text(value, path, maximum);
  if (!result.trim()) fail(path, "must not be empty.");
  return result;
}

function optionalText(value: unknown, path: string, maximum: number) {
  return value === null ? null : text(value, path, maximum);
}

function integer(value: unknown, path: string, minimum: number, maximum: number) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    fail(path, `must be a whole number from ${minimum} to ${maximum}.`);
  }
  return value;
}

function optionalInteger(value: unknown, path: string, minimum: number, maximum: number) {
  return value === null ? null : integer(value, path, minimum, maximum);
}

function finite(value: unknown, path: string) {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e9) {
    fail(path, "must be a finite number.");
  }
  return value;
}

function bool(value: unknown, path: string) {
  if (typeof value !== "boolean") fail(path, "must be true or false.");
  return value;
}

function oneOf<T extends string>(value: unknown, path: string, allowed: readonly T[]) {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    fail(path, `must be one of ${allowed.join(", ")}.`);
  }
  return value as T;
}

const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/u;

function fingerprint(value: unknown, path: string) {
  if (typeof value !== "string" || !FINGERPRINT_PATTERN.test(value)) {
    fail(path, "must be a 64-character fingerprint.");
  }
  return value;
}

function optionalFingerprint(value: unknown, path: string) {
  return value === null ? null : fingerprint(value, path);
}

const SCORE_KEYS = ["key", "value", "commentFingerprint"] as const;
const BALLOT_KEYS = [
  "judgeName",
  "counted",
  "position",
  "provenance",
  "lifecycleStatus",
  "prosecutionTotal",
  "defenseTotal",
  "winner",
  "margin",
  "generalCommentFingerprint",
  "scores",
] as const;
const PAIRING_KEYS = [
  "roundNumber",
  "championship",
  "prosecutionTeamNumber",
  "defenseTeamNumber",
  "prosecutionAllLossPenalty",
  "defenseAllLossPenalty",
  "ballots",
] as const;
const STANDING_KEYS = [
  "rank",
  "teamNumber",
  "rankingWins",
  "rawWins",
  "rawLosses",
  "allLossPenaltyCount",
  "PD",
  "OAP",
  "S",
  "opponents",
] as const;

function parseScore(value: unknown, path: string, allowedKeys: ReadonlySet<string>): SnapshotScore {
  const entry = record(value, path, SCORE_KEYS);
  const key = text(entry.key, `${path}.key`, 64);
  if (!allowedKeys.has(key)) fail(`${path}.key`, "is not a score field for this format.");
  return {
    key,
    value: integer(entry.value, `${path}.value`, 0, 10),
    commentFingerprint: optionalFingerprint(entry.commentFingerprint, `${path}.commentFingerprint`),
  };
}

function parseBallot(value: unknown, path: string, allowedKeys: ReadonlySet<string>): SnapshotBallot {
  const entry = record(value, path, BALLOT_KEYS);
  const scores = list(entry.scores, `${path}.scores`, allowedKeys.size).map((score, index) =>
    parseScore(score, `${path}.scores[${index}]`, allowedKeys)
  );
  if (new Set(scores.map(({ key }) => key)).size !== scores.length) {
    fail(`${path}.scores`, "must not repeat a score field.");
  }
  const lifecycleStatus = oneOf(entry.lifecycleStatus, `${path}.lifecycleStatus`, [
    "DRAFT",
    "SUBMITTED",
    "REOPENED",
  ] as const);
  const counted = bool(entry.counted, `${path}.counted`);
  if (counted && lifecycleStatus !== "SUBMITTED") {
    fail(`${path}.counted`, "conflicts with a Ballot that is not submitted.");
  }
  return {
    judgeName: nonEmptyText(entry.judgeName, `${path}.judgeName`, 200),
    counted,
    position:
      entry.position === null
        ? null
        : oneOf(entry.position, `${path}.position`, ["PRESIDING", "SCORING"] as const),
    provenance: oneOf(entry.provenance, `${path}.provenance`, [
      "HISTORICAL_UNATTRIBUTED",
      "ADMIN_PAPER",
      "JUDGE_ONLINE",
    ] as const),
    lifecycleStatus,
    prosecutionTotal: optionalInteger(entry.prosecutionTotal, `${path}.prosecutionTotal`, 0, 10_000),
    defenseTotal: optionalInteger(entry.defenseTotal, `${path}.defenseTotal`, 0, 10_000),
    winner:
      entry.winner === null
        ? null
        : oneOf(entry.winner, `${path}.winner`, ["P", "D", "TIE"] as const),
    margin: optionalInteger(entry.margin, `${path}.margin`, 0, 10_000),
    generalCommentFingerprint: optionalFingerprint(
      entry.generalCommentFingerprint,
      `${path}.generalCommentFingerprint`
    ),
    scores,
  };
}

function parsePairing(
  value: unknown,
  path: string,
  allowedKeys: ReadonlySet<string>,
  teamNumbers: ReadonlySet<string>,
  rounds: number
): SnapshotPairing {
  const entry = record(value, path, PAIRING_KEYS);
  const championship = bool(entry.championship, `${path}.championship`);
  const roundNumber = integer(entry.roundNumber, `${path}.roundNumber`, 0, 100);
  if (!championship && (roundNumber < 1 || roundNumber > rounds)) {
    fail(`${path}.roundNumber`, `must be a preliminary round from 1 to ${rounds}.`);
  }
  const prosecutionTeamNumber = nonEmptyText(entry.prosecutionTeamNumber, `${path}.prosecutionTeamNumber`, 64);
  const defenseTeamNumber = nonEmptyText(entry.defenseTeamNumber, `${path}.defenseTeamNumber`, 64);
  for (const [field, number] of [
    ["prosecutionTeamNumber", prosecutionTeamNumber],
    ["defenseTeamNumber", defenseTeamNumber],
  ] as const) {
    if (!teamNumbers.has(number)) fail(`${path}.${field}`, "refers to a team that is not in this snapshot.");
  }
  if (prosecutionTeamNumber === defenseTeamNumber) {
    fail(path, "must have different Prosecution and Defense teams.");
  }
  return {
    roundNumber,
    championship,
    prosecutionTeamNumber,
    defenseTeamNumber,
    prosecutionAllLossPenalty: bool(entry.prosecutionAllLossPenalty, `${path}.prosecutionAllLossPenalty`),
    defenseAllLossPenalty: bool(entry.defenseAllLossPenalty, `${path}.defenseAllLossPenalty`),
    ballots: list(entry.ballots, `${path}.ballots`, 50).map((ballot, index) =>
      parseBallot(ballot, `${path}.ballots[${index}]`, allowedKeys)
    ),
  };
}

function parseStandings(value: unknown, teamNumbers: ReadonlySet<string>): SnapshotStandings {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("standings", "must be an object.");
  const status = oneOf((value as Record<string, unknown>).status, "standings.status", [
    "AVAILABLE",
    "UNAVAILABLE",
  ] as const);
  if (status === "UNAVAILABLE") {
    const entry = record(value, "standings", ["status", "reason"]);
    return {
      status,
      reason: oneOf(entry.reason, "standings.reason", ["MALFORMED_SUBMITTED_BALLOT"] as const),
    };
  }
  const entry = record(value, "standings", ["status", "rows"]);
  const rows = list(entry.rows, "standings.rows", 1000).map((row, index) => {
    const path = `standings.rows[${index}]`;
    const standing = record(row, path, STANDING_KEYS);
    const teamNumber = nonEmptyText(standing.teamNumber, `${path}.teamNumber`, 64);
    if (!teamNumbers.has(teamNumber)) fail(`${path}.teamNumber`, "refers to a team that is not in this snapshot.");
    return {
      rank: integer(standing.rank, `${path}.rank`, 1, 1000),
      teamNumber,
      rankingWins: finite(standing.rankingWins, `${path}.rankingWins`),
      rawWins: finite(standing.rawWins, `${path}.rawWins`),
      rawLosses: finite(standing.rawLosses, `${path}.rawLosses`),
      allLossPenaltyCount: integer(standing.allLossPenaltyCount, `${path}.allLossPenaltyCount`, 0, 1000),
      PD: finite(standing.PD, `${path}.PD`),
      OAP: finite(standing.OAP, `${path}.OAP`),
      S: finite(standing.S, `${path}.S`),
      opponents: list(standing.opponents, `${path}.opponents`, 100).map((opponent, opponentIndex) => {
        const number = nonEmptyText(opponent, `${path}.opponents[${opponentIndex}]`, 64);
        if (!teamNumbers.has(number)) {
          fail(`${path}.opponents[${opponentIndex}]`, "refers to a team that is not in this snapshot.");
        }
        return number;
      }),
    };
  });
  if (new Set(rows.map(({ teamNumber }) => teamNumber)).size !== rows.length) {
    fail("standings.rows", "must not repeat a team.");
  }
  if (
    rows.some((row, index) => {
      if (index === 0) return row.rank !== 1;
      const previous = rows[index - 1].rank;
      return row.rank !== previous && row.rank !== index + 1;
    })
  ) {
    fail("standings.rows", "must use ordered competition ranks such as 1, 1, 3.");
  }
  return { status, rows };
}

export type SnapshotParseResult =
  | Readonly<{ ok: true; snapshot: ReconciliationSnapshot }>
  | Readonly<{ ok: false; error: string }>;

const ROOT_KEYS = [
  "schema",
  "version",
  "source",
  "tournament",
  "commentFingerprints",
  "teams",
  "pairings",
  "standings",
] as const;

export function parseReconciliationSnapshot(value: unknown): SnapshotParseResult {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("Snapshot", "must be an object.");
    const draft = value as Record<string, unknown>;
    if (draft.schema !== RECONCILIATION_SNAPSHOT_SCHEMA) {
      fail("Snapshot", "is not a TrialTab reconciliation snapshot.");
    }
    if (draft.version !== RECONCILIATION_SNAPSHOT_VERSION) {
      fail("Snapshot version", `must be ${RECONCILIATION_SNAPSHOT_VERSION}.`);
    }
    const root = record(value, "Snapshot", ROOT_KEYS);
    const source = record(root.source, "source", ["mode", "dataPartition", "origin", "generatedAt"]);
    const generatedAt = text(source.generatedAt, "source.generatedAt", 40);
    if (Number.isNaN(Date.parse(generatedAt))) fail("source.generatedAt", "must be a timestamp.");
    const tournament = record(root.tournament, "tournament", ["name", "format", "rounds", "rankingFormulaVersion"]);
    const format = oneOf(tournament.format, "tournament.format", ["4v4", "6v6"] as const);
    const rounds = integer(tournament.rounds, "tournament.rounds", 1, 100);
    const allowedKeys = new Set(reconciliationScoreKeys(format));
    const fingerprints = record(root.commentFingerprints, "commentFingerprints", ["algorithm", "keyCheck"]);
    if (fingerprints.algorithm !== RECONCILIATION_FINGERPRINT_ALGORITHM) {
      fail("commentFingerprints.algorithm", "is not supported.");
    }

    const teams = list(root.teams, "teams", 1000).map((team, index) => {
      const entry = record(team, `teams[${index}]`, ["teamNumber", "name"]);
      return {
        teamNumber: nonEmptyText(entry.teamNumber, `teams[${index}].teamNumber`, 64),
        name: optionalText(entry.name, `teams[${index}].name`, 200),
      };
    });
    const teamNumbers = new Set(teams.map(({ teamNumber }) => teamNumber));
    if (teamNumbers.size !== teams.length) fail("teams", "must not repeat a team number.");

    const pairings = list(root.pairings, "pairings", 2000).map((pairing, index) =>
      parsePairing(pairing, `pairings[${index}]`, allowedKeys, teamNumbers, rounds)
    );
    const pairingKeys = new Set(
      pairings.map(
        (pairing) =>
          `${pairing.championship ? "C" : "R"}${pairing.roundNumber}|${pairing.prosecutionTeamNumber}|${pairing.defenseTeamNumber}`
      )
    );
    if (pairingKeys.size !== pairings.length) fail("pairings", "must not repeat a pairing.");
    const totalBallots = pairings.reduce((sum, pairing) => sum + pairing.ballots.length, 0);
    if (totalBallots > MAXIMUM_TOTAL_BALLOTS) {
      fail("pairings", `must contain at most ${MAXIMUM_TOTAL_BALLOTS} Ballots in total.`);
    }

    const mode = oneOf(source.mode, "source.mode", ["official", "beta"] as const);
    const dataPartition = oneOf(source.dataPartition, "source.dataPartition", ["official", "beta"] as const);
    if (mode !== dataPartition) fail("source.dataPartition", "must match source.mode.");

    return {
      ok: true,
      snapshot: {
        schema: RECONCILIATION_SNAPSHOT_SCHEMA,
        version: RECONCILIATION_SNAPSHOT_VERSION,
        source: {
          mode,
          dataPartition,
          origin: optionalText(source.origin, "source.origin", 200),
          generatedAt,
        },
        tournament: {
          name: nonEmptyText(tournament.name, "tournament.name", 200),
          format,
          rounds,
          rankingFormulaVersion: oneOf(
            tournament.rankingFormulaVersion,
            "tournament.rankingFormulaVersion",
            ["opponent_adjusted_v2"] as const
          ),
        },
        commentFingerprints: {
          algorithm: RECONCILIATION_FINGERPRINT_ALGORITHM,
          keyCheck: fingerprint(fingerprints.keyCheck, "commentFingerprints.keyCheck"),
        },
        teams,
        pairings,
        standings: parseStandings(root.standings, teamNumbers),
      },
    };
  } catch (error) {
    if (error instanceof SnapshotParseError) return { ok: false, error: error.message };
    return { ok: false, error: "Snapshot could not be read." };
  }
}

export function parseReconciliationSnapshotText(
  value: string,
  maximumLength = MAXIMUM_SNAPSHOT_BYTES
): SnapshotParseResult {
  const json = parseStrictJson(value, { maximumDepth: 8, maximumLength });
  return json.ok ? parseReconciliationSnapshot(json.value) : { ok: false, error: json.error };
}
