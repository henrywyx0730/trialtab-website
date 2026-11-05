// Pure, read-only comparison of two reconciliation datasets.
//
// Official Scoring, the live system, is the authoritative record. The
// "Official" dataset here is an uploaded file: it is unsigned and its labels
// are self-reported. This module only describes the two datasets. It never
// decides which side is correct and never changes either input.
//
// Two questions are kept separate:
//   1. Calculation integrity: within each dataset on its own, do stored
//      totals, results, and standings follow deterministically from the
//      inputs, using the shared Ballot result and opponent_adjusted_v2 code?
//   2. Scoring agreement: across datasets, do corresponding Ballots carry the
//      same scores? Different Judges may legitimately disagree, so such
//      differences are reported as independent scoring differences.
//
// Browser-safe: every lookup keyed by file content uses Map, never an object.

import { calculateBallotResult } from "../ballots/ballot-result";
import { calculateStandings, rankStandings } from "../standings";

import {
  describeScoreKey,
  normalizeJudgeName,
  reconciliationScoreKeys,
  type ReconciliationFormat,
  type ReconciliationSnapshot,
  type SnapshotBallot,
  type SnapshotPairing,
  type SnapshotStandingRow,
} from "./snapshot-format";

export type Category =
  | "MATCH"
  | "SCORING_DIFFERENCE"
  | "CALCULATION_MISMATCH"
  | "INCOMPLETE"
  | "AMBIGUOUS";

export type FieldStatus =
  | "MATCH"
  | "SCORING_DIFFERENCE"
  | "INCOMPLETE"
  | "NOT_COMPARABLE"
  | "INFORMATIONAL";

export type FieldGroup = "identity" | "status" | "score" | "comment" | "result" | "pairing" | "standing";

export type FieldComparison = Readonly<{
  group: FieldGroup;
  label: string;
  official: string | null;
  beta: string | null;
  status: FieldStatus;
  note?: string;
}>;

export type CorrespondenceBasis = "JUDGE_NAME" | "ASSIGNMENT_POSITION" | "ONLY_REMAINING" | "EXPLICIT";

export type IntegrityCode =
  | "INCOMPLETE_SCORES"
  | "TOTAL_MISMATCH"
  | "WINNER_MISMATCH"
  | "MARGIN_MISMATCH"
  | "STANDINGS_MISMATCH";

export type IntegrityIssue = Readonly<{ code: IntegrityCode; location: string; message: string }>;

export type CalculationCheck = Readonly<{
  status: "VERIFIED" | "MISMATCH" | "NOT_VERIFIED";
  issues: readonly IntegrityIssue[];
}>;

export type BallotReference = Readonly<{
  index: number;
  judgeName: string;
  position: SnapshotBallot["position"];
  provenance: SnapshotBallot["provenance"];
  lifecycleStatus: SnapshotBallot["lifecycleStatus"];
  counted: boolean;
}>;

export type BallotPairComparison = Readonly<{
  key: string;
  official: BallotReference | null;
  beta: BallotReference | null;
  basis: CorrespondenceBasis | null;
  category: Category;
  reasons: readonly string[];
  fields: readonly FieldComparison[];
  calculation: Readonly<{ official: CalculationCheck | null; beta: CalculationCheck | null }>;
}>;

export type PairingComparison = Readonly<{
  key: string;
  roundNumber: number;
  championship: boolean;
  prosecutionTeamNumber: string;
  defenseTeamNumber: string;
  category: Category;
  reasons: readonly string[];
  fields: readonly FieldComparison[];
  ballots: readonly BallotPairComparison[];
  officialBallots: readonly BallotReference[];
  betaBallots: readonly BallotReference[];
  needsSelection: boolean;
}>;

export type TournamentSummary = Readonly<{
  name: string;
  format: ReconciliationFormat;
  rounds: number;
  teams: number;
  preliminaryPairings: number;
  ballots: number;
  generatedAt: string;
  origin: string | null;
  claimedMode: ReconciliationSnapshot["source"]["mode"];
}>;

export type CorrespondenceCheck = Readonly<{
  label: string;
  official: string;
  beta: string;
  passed: boolean;
  blocking: boolean;
  note?: string;
}>;

export type CorrespondenceReport = Readonly<{
  status: "CONSISTENT" | "REJECTED";
  checks: readonly CorrespondenceCheck[];
  tournaments: Readonly<{ official: TournamentSummary; beta: TournamentSummary }>;
  namesDiffer: boolean;
}>;

export type IntegrityReport = Readonly<{
  status: "VERIFIED" | "MISMATCH" | "NOT_VERIFIED";
  reasons: readonly string[];
  issues: readonly IntegrityIssue[];
  countedBallots: number;
  standings: "VERIFIED" | "MISMATCH" | "NOT_VERIFIED";
}>;

export type StandingComparison = Readonly<{
  teamNumber: string;
  status: "MATCH" | "DIFFERENT" | "MISSING";
  fields: readonly FieldComparison[];
}>;

export type ReconciliationReport = Readonly<{
  correspondence: CorrespondenceReport;
  confirmed: boolean;
  sources: Readonly<{
    official: ReconciliationSnapshot["source"] & Readonly<{ trust: "UPLOADED_UNSIGNED" }>;
    beta: ReconciliationSnapshot["source"] & Readonly<{ trust: "LIVE_THIS_DEPLOYMENT" }>;
  }>;
  integrity: Readonly<{ official: IntegrityReport; beta: IntegrityReport }>;
  agreement: Readonly<{
    status: "IDENTICAL" | "SCORING_DIFFERENCES" | "INCOMPLETE" | "NOT_COMPARED";
    reasons: readonly string[];
  }>;
  commentsComparable: boolean;
  pairings: readonly PairingComparison[];
  counts: Readonly<Record<Category, number>>;
  standings: Readonly<{
    status: "IDENTICAL" | "SCORING_DIFFERENCES" | "CALCULATION_MISMATCH" | "NOT_COMPARED";
    reasons: readonly string[];
    rows: readonly StandingComparison[];
  }>;
}>;

// pairing key -> (Official Ballot index -> Beta Ballot index, or null for none)
export type BallotSelections = ReadonlyMap<string, ReadonlyMap<number, number | null>>;

const NOT_RECORDED = "Not recorded";
const CATEGORY_ORDER: readonly Category[] = [
  "AMBIGUOUS",
  "CALCULATION_MISMATCH",
  "INCOMPLETE",
  "SCORING_DIFFERENCE",
  "MATCH",
];

function worst(categories: readonly Category[], fallback: Category = "MATCH"): Category {
  for (const category of CATEGORY_ORDER) {
    if (categories.includes(category)) return category;
  }
  return fallback;
}

function display(value: string | number | boolean | null | undefined) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function valueField(
  group: FieldGroup,
  label: string,
  official: string | number | boolean | null | undefined,
  beta: string | number | boolean | null | undefined
): FieldComparison {
  const left = display(official);
  const right = display(beta);
  const status: FieldStatus =
    left === null || right === null ? "INCOMPLETE" : left === right ? "MATCH" : "SCORING_DIFFERENCE";
  return { group, label, official: left, beta: right, status };
}

function metadataField(label: string, official: string, beta: string, differenceNote: string): FieldComparison {
  return official === beta
    ? { group: "identity", label, official, beta, status: "MATCH" }
    : { group: "identity", label, official, beta, status: "INFORMATIONAL", note: differenceNote };
}

function commentDisplay(fingerprint: string | null) {
  return fingerprint === null ? "No comment" : `Comment ${fingerprint.slice(0, 8)}`;
}

function commentField(label: string, official: string | null, beta: string | null, comparable: boolean): FieldComparison {
  const base = { group: "comment" as const, label, official: commentDisplay(official), beta: commentDisplay(beta) };
  if (official === null && beta === null) return { ...base, status: "MATCH" };
  if (!comparable) {
    return {
      ...base,
      status: "NOT_COMPARABLE",
      note: "The two datasets were created with different comparison passphrases.",
    };
  }
  return { ...base, status: official === beta ? "MATCH" : "SCORING_DIFFERENCE" };
}

// ---------------------------------------------------------------------------
// Calculation integrity (within one dataset)

function pairingLabel(pairing: SnapshotPairing) {
  return `${pairing.championship ? "Championship" : `Round ${pairing.roundNumber}`} · ${pairing.prosecutionTeamNumber} v ${pairing.defenseTeamNumber}`;
}

export function checkBallotCalculation(
  ballot: SnapshotBallot,
  format: ReconciliationFormat,
  location = ballot.judgeName
): CalculationCheck {
  if (!ballot.counted) return { status: "NOT_VERIFIED", issues: [] };
  const issues: IntegrityIssue[] = [];
  const expected = reconciliationScoreKeys(format);
  if (ballot.scores.length !== expected.length) {
    issues.push({
      code: "INCOMPLETE_SCORES",
      location,
      message: `A counted Ballot has ${ballot.scores.length} of ${expected.length} score fields.`,
    });
  }
  const result = calculateBallotResult(ballot.scores.map(({ key, value }) => ({ side: key.slice(0, 1), value })));
  if (ballot.prosecutionTotal !== result.prosecutionTotal || ballot.defenseTotal !== result.defenseTotal) {
    issues.push({
      code: "TOTAL_MISMATCH",
      location,
      message: `Stored totals ${ballot.prosecutionTotal ?? "—"}–${ballot.defenseTotal ?? "—"} do not equal the score sums ${result.prosecutionTotal}–${result.defenseTotal}.`,
    });
  }
  const expectedWinner = result.winnerSide ?? "TIE";
  if (ballot.winner !== expectedWinner) {
    issues.push({
      code: "WINNER_MISMATCH",
      location,
      message: `Stored winner ${ballot.winner ?? "—"} does not follow from the scores (${expectedWinner}).`,
    });
  }
  if (ballot.margin !== result.margin) {
    issues.push({
      code: "MARGIN_MISMATCH",
      location,
      message: `Stored margin ${ballot.margin ?? "—"} does not follow from the scores (${result.margin}).`,
    });
  }
  return { status: issues.length ? "MISMATCH" : "VERIFIED", issues };
}

const STANDING_FIELDS: ReadonlyArray<readonly [keyof SnapshotStandingRow, string]> = [
  ["rank", "Rank"],
  ["rankingWins", "Official W"],
  ["rawWins", "Raw W"],
  ["rawLosses", "L"],
  ["allLossPenaltyCount", "All Loss penalties"],
  ["PD", "PD"],
  ["OAP", "OAP"],
  ["S", "S"],
  ["opponents", "Opponents"],
];

function standingValue(row: SnapshotStandingRow, key: keyof SnapshotStandingRow) {
  const value = row[key];
  return Array.isArray(value) ? value.join(", ") : String(value);
}

// Recomputes standings from the dataset's own counted Ballots with the
// current opponent_adjusted_v2 implementation.
function recomputeStandings(snapshot: ReconciliationSnapshot) {
  const calculation = calculateStandings(
    "opponent_adjusted_v2",
    snapshot.teams.map((team) => ({ id: team.teamNumber, teamNumber: team.teamNumber, name: team.name })),
    snapshot.pairings
      .filter((pairing) => !pairing.championship)
      .map((pairing) => ({
        prosecutionId: pairing.prosecutionTeamNumber,
        defenseId: pairing.defenseTeamNumber,
        prosecutionAllLossPenalty: pairing.prosecutionAllLossPenalty,
        defenseAllLossPenalty: pairing.defenseAllLossPenalty,
        ballots: pairing.ballots
          .filter((ballot) => ballot.counted)
          .map((ballot) => ({
            submitted: true,
            prosecutionTotal: ballot.prosecutionTotal,
            defenseTotal: ballot.defenseTotal,
          })),
      }))
  );
  return rankStandings(calculation).map(({ rank, standing }) => ({
    rank,
    teamNumber: standing.teamNumber,
    rankingWins: standing.rankingWins,
    rawWins: standing.rawWins,
    rawLosses: standing.rawLosses,
    allLossPenaltyCount: standing.allLossPenaltyCount,
    PD: standing.PD,
    OAP: standing.OAP,
    S: standing.S,
    opponents: standing.opponents,
  }));
}

export function checkSnapshotIntegrity(snapshot: ReconciliationSnapshot): IntegrityReport {
  const issues: IntegrityIssue[] = [];
  const reasons: string[] = [];
  let countedBallots = 0;
  for (const pairing of snapshot.pairings) {
    for (const ballot of pairing.ballots) {
      if (!ballot.counted) continue;
      countedBallots += 1;
      const check = checkBallotCalculation(
        ballot,
        snapshot.tournament.format,
        `${pairingLabel(pairing)} · ${ballot.judgeName}`
      );
      issues.push(...check.issues);
    }
  }

  let standings: IntegrityReport["standings"] = "NOT_VERIFIED";
  if (snapshot.standings.status !== "AVAILABLE") {
    reasons.push("Standings are unavailable in this dataset, so they could not be recomputed.");
  } else {
    let recomputed: ReturnType<typeof recomputeStandings> | null = null;
    try {
      recomputed = recomputeStandings(snapshot);
    } catch {
      reasons.push("Standings could not be recomputed from this dataset's Ballots.");
    }
    if (recomputed) {
      const exported = snapshot.standings.rows;
      const differences: string[] = [];
      if (recomputed.length !== exported.length) differences.push("team count");
      recomputed.forEach((row, index) => {
        const stored = exported[index];
        if (!stored) return;
        for (const [key, label] of STANDING_FIELDS) {
          if (key === "rank") continue;
          if (standingValue(row, key) !== standingValue(stored, key) || row.teamNumber !== stored.teamNumber) {
            differences.push(`rank ${index + 1} ${label}`);
            break;
          }
        }
      });
      if (differences.length) {
        standings = "MISMATCH";
        issues.push({
          code: "STANDINGS_MISMATCH",
          location: "Standings",
          message: `Exported standings differ from standings recomputed from the dataset's own Ballots (${differences.slice(0, 4).join("; ")}).`,
        });
      } else {
        standings = "VERIFIED";
      }
    }
  }
  if (countedBallots === 0) reasons.push("No submitted Ballots are counted, so no calculation was verified.");

  return {
    status: issues.length ? "MISMATCH" : countedBallots === 0 || standings !== "VERIFIED" ? "NOT_VERIFIED" : "VERIFIED",
    reasons,
    issues,
    countedBallots,
    standings,
  };
}

// ---------------------------------------------------------------------------
// Tournament correspondence

function normalizeName(value: string | null) {
  return value === null ? null : value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

function summarize(snapshot: ReconciliationSnapshot): TournamentSummary {
  return {
    name: snapshot.tournament.name,
    format: snapshot.tournament.format,
    rounds: snapshot.tournament.rounds,
    teams: snapshot.teams.length,
    preliminaryPairings: snapshot.pairings.filter((pairing) => !pairing.championship).length,
    ballots: snapshot.pairings.reduce((sum, pairing) => sum + pairing.ballots.length, 0),
    generatedAt: snapshot.source.generatedAt,
    origin: snapshot.source.origin,
    claimedMode: snapshot.source.mode,
  };
}

function pairingKey(pairing: SnapshotPairing) {
  return `${pairing.championship ? "C" : "R"}${pairing.roundNumber} · ${pairing.prosecutionTeamNumber} v ${pairing.defenseTeamNumber}`;
}

export function assessTournamentCorrespondence(
  official: ReconciliationSnapshot,
  beta: ReconciliationSnapshot
): CorrespondenceReport {
  const checks: CorrespondenceCheck[] = [];
  const check = (label: string, left: string, right: string, passed: boolean, blocking: boolean, note?: string) =>
    checks.push({ label, official: left, beta: right, passed, blocking, ...(note ? { note } : {}) });

  check(
    "Uploaded file claims to be from Official Scoring",
    official.source.mode === "official" ? "Claims Official" : `Claims ${official.source.mode}`,
    beta.source.mode === "beta" ? "Read live from Beta" : `Claims ${beta.source.mode}`,
    official.source.mode === "official" && beta.source.mode === "beta",
    true,
    "This label is self-reported by the file and is not proof of origin."
  );
  check("Format", official.tournament.format, beta.tournament.format, official.tournament.format === beta.tournament.format, true);
  check(
    "Preliminary rounds",
    String(official.tournament.rounds),
    String(beta.tournament.rounds),
    official.tournament.rounds === beta.tournament.rounds,
    true
  );

  const officialTeams = new Map(official.teams.map((team) => [team.teamNumber, team.name]));
  const betaTeams = new Map(beta.teams.map((team) => [team.teamNumber, team.name]));
  const onlyOfficial = [...officialTeams.keys()].filter((number) => !betaTeams.has(number));
  const onlyBeta = [...betaTeams.keys()].filter((number) => !officialTeams.has(number));
  check(
    "Team numbers",
    `${officialTeams.size} teams`,
    `${betaTeams.size} teams`,
    onlyOfficial.length === 0 && onlyBeta.length === 0,
    true,
    onlyOfficial.length || onlyBeta.length
      ? [
          onlyOfficial.length ? `Only in the uploaded file: ${onlyOfficial.slice(0, 8).join(", ")}.` : "",
          onlyBeta.length ? `Only in Beta: ${onlyBeta.slice(0, 8).join(", ")}.` : "",
        ]
          .filter(Boolean)
          .join(" ")
      : undefined
  );
  const renamed = [...officialTeams].filter(
    ([number, name]) => betaTeams.has(number) && normalizeName(name) !== normalizeName(betaTeams.get(number) ?? null)
  );
  check(
    "Team names for each team number",
    renamed.length ? `${renamed.length} differ` : "All agree",
    renamed.length ? `${renamed.length} differ` : "All agree",
    renamed.length === 0,
    true,
    renamed.length
      ? renamed
          .slice(0, 4)
          .map(([number, name]) => `Team ${number}: “${name ?? NOT_RECORDED}” vs “${betaTeams.get(number) ?? NOT_RECORDED}”.`)
          .join(" ")
      : undefined
  );

  const officialPairings = new Set(official.pairings.filter((entry) => !entry.championship).map(pairingKey));
  const betaPairings = new Set(beta.pairings.filter((entry) => !entry.championship).map(pairingKey));
  const shared = [...officialPairings].filter((key) => betaPairings.has(key)).length;
  check(
    "Preliminary pairings with the same round and sides",
    `${shared} of ${officialPairings.size}`,
    `${shared} of ${betaPairings.size}`,
    shared === officialPairings.size && shared === betaPairings.size,
    false,
    "Differences are listed per pairing below."
  );

  const namesDiffer = normalizeName(official.tournament.name) !== normalizeName(beta.tournament.name);
  check(
    "Tournament name",
    official.tournament.name,
    beta.tournament.name,
    !namesDiffer,
    false,
    namesDiffer ? "The names differ. Confirm only if these are the same event." : undefined
  );

  return {
    status: checks.some((entry) => entry.blocking && !entry.passed) ? "REJECTED" : "CONSISTENT",
    checks,
    tournaments: { official: summarize(official), beta: summarize(beta) },
    namesDiffer,
  };
}

// ---------------------------------------------------------------------------
// Ballot correspondence and comparison

function reference(ballot: SnapshotBallot, index: number): BallotReference {
  return {
    index,
    judgeName: ballot.judgeName,
    position: ballot.position,
    provenance: ballot.provenance,
    lifecycleStatus: ballot.lifecycleStatus,
    counted: ballot.counted,
  };
}

const PROVENANCE_LABELS = new Map([
  ["JUDGE_ONLINE", "Online Judge Ballot"],
  ["ADMIN_PAPER", "Paper Ballot"],
  ["HISTORICAL_UNATTRIBUTED", "Historical record"],
]);

function identityFields(official: SnapshotBallot, beta: SnapshotBallot): FieldComparison[] {
  const sameJudge = normalizeJudgeName(official.judgeName) === normalizeJudgeName(beta.judgeName);
  return [
    sameJudge
      ? { group: "identity", label: "Judge", official: official.judgeName, beta: beta.judgeName, status: "MATCH" }
      : {
          group: "identity",
          label: "Judge",
          official: official.judgeName,
          beta: beta.judgeName,
          status: "INFORMATIONAL",
          note: "Different Judges. Their scores may legitimately differ.",
        },
    metadataField(
      "Assignment position",
      official.position ?? NOT_RECORDED,
      beta.position ?? NOT_RECORDED,
      "Paper Ballots do not record an assignment position."
    ),
    metadataField(
      "Entry method",
      PROVENANCE_LABELS.get(official.provenance) ?? official.provenance,
      PROVENANCE_LABELS.get(beta.provenance) ?? beta.provenance,
      "Recorded differently in each environment."
    ),
  ];
}

function differential(ballot: SnapshotBallot) {
  return ballot.prosecutionTotal === null || ballot.defenseTotal === null
    ? null
    : ballot.prosecutionTotal - ballot.defenseTotal;
}

function compareBallotPair(
  official: SnapshotBallot,
  officialIndex: number,
  beta: SnapshotBallot,
  betaIndex: number,
  basis: CorrespondenceBasis,
  format: ReconciliationFormat,
  commentsComparable: boolean,
  location: string
): BallotPairComparison {
  const keys = reconciliationScoreKeys(format);
  const officialScores = new Map(official.scores.map((score) => [score.key, score]));
  const betaScores = new Map(beta.scores.map((score) => [score.key, score]));
  const bothCounted = official.counted && beta.counted;
  const fields: FieldComparison[] = [
    ...identityFields(official, beta),
    {
      group: "status",
      label: "Status",
      official: official.lifecycleStatus,
      beta: beta.lifecycleStatus,
      status: bothCounted ? "MATCH" : "INCOMPLETE",
    },
    ...keys.map((key) =>
      valueField("score", describeScoreKey(key), officialScores.get(key)?.value, betaScores.get(key)?.value)
    ),
    ...keys.map((key) =>
      commentField(
        `${describeScoreKey(key)} · comment`,
        officialScores.get(key)?.commentFingerprint ?? null,
        betaScores.get(key)?.commentFingerprint ?? null,
        commentsComparable
      )
    ),
    commentField("General comments", official.generalCommentFingerprint, beta.generalCommentFingerprint, commentsComparable),
    valueField("result", "Prosecution total", official.prosecutionTotal, beta.prosecutionTotal),
    valueField("result", "Defense total", official.defenseTotal, beta.defenseTotal),
    valueField("result", "Winner", official.winner, beta.winner),
    valueField("result", "Margin", official.margin, beta.margin),
    valueField("result", "Point differential (P − D)", differential(official), differential(beta)),
  ];

  const calculation = {
    official: checkBallotCalculation(official, format, `${location} · ${official.judgeName}`),
    beta: checkBallotCalculation(beta, format, `${location} · ${beta.judgeName}`),
  };
  const reasons: string[] = [];
  for (const [label, entry] of [
    ["Uploaded Official", official],
    ["Beta", beta],
  ] as const) {
    if (!entry.counted) reasons.push(`${label} Ballot is ${entry.lifecycleStatus.toLowerCase()} and not counted yet.`);
  }
  for (const issue of [...calculation.official.issues, ...calculation.beta.issues]) reasons.push(issue.message);

  let category: Category;
  if (calculation.official.status === "MISMATCH" || calculation.beta.status === "MISMATCH") {
    category = "CALCULATION_MISMATCH";
  } else if (!bothCounted) {
    category = "INCOMPLETE";
  } else if (fields.some((entry) => entry.status === "SCORING_DIFFERENCE")) {
    category = "SCORING_DIFFERENCE";
  } else if (fields.some((entry) => entry.status === "INCOMPLETE" || entry.status === "NOT_COMPARABLE")) {
    category = "INCOMPLETE";
  } else {
    category = "MATCH";
  }
  return {
    key: `O${officialIndex}|B${betaIndex}`,
    official: reference(official, officialIndex),
    beta: reference(beta, betaIndex),
    basis,
    category,
    reasons,
    fields,
    calculation,
  };
}

function unpaired(
  side: "official" | "beta",
  ballot: SnapshotBallot,
  index: number,
  category: Category,
  reason: string,
  format: ReconciliationFormat,
  location: string
): BallotPairComparison {
  const ref = reference(ballot, index);
  const check = checkBallotCalculation(ballot, format, `${location} · ${ballot.judgeName}`);
  return {
    key: side === "official" ? `O${index}|-` : `-|B${index}`,
    official: side === "official" ? ref : null,
    beta: side === "beta" ? ref : null,
    basis: null,
    category: check.status === "MISMATCH" && category !== "AMBIGUOUS" ? "CALCULATION_MISMATCH" : category,
    reasons: [reason, ...check.issues.map((issue) => issue.message)],
    fields: [
      {
        group: "identity",
        label: "Judge",
        official: side === "official" ? ballot.judgeName : null,
        beta: side === "beta" ? ballot.judgeName : null,
        status: "INFORMATIONAL",
      },
      {
        group: "identity",
        label: "Status",
        official: side === "official" ? ballot.lifecycleStatus : null,
        beta: side === "beta" ? ballot.lifecycleStatus : null,
        status: "INFORMATIONAL",
      },
    ],
    calculation: { official: side === "official" ? check : null, beta: side === "beta" ? check : null },
  };
}

type Correspondence = Array<{ official: number; beta: number; basis: CorrespondenceBasis }>;

function uniqueBy<T>(indices: readonly number[], items: readonly T[], keyOf: (item: T) => string | null) {
  const groups = new Map<string, number[]>();
  for (const index of indices) {
    const key = keyOf(items[index]);
    if (key === null) continue;
    groups.set(key, [...(groups.get(key) ?? []), index]);
  }
  return groups;
}

function proposeCorrespondence(
  official: readonly SnapshotBallot[],
  beta: readonly SnapshotBallot[],
  officialRemaining: number[],
  betaRemaining: number[]
): Correspondence {
  const pairs: Correspondence = [];
  const take = (officialIndex: number, betaIndex: number, basis: CorrespondenceBasis) => {
    pairs.push({ official: officialIndex, beta: betaIndex, basis });
    officialRemaining.splice(officialRemaining.indexOf(officialIndex), 1);
    betaRemaining.splice(betaRemaining.indexOf(betaIndex), 1);
  };
  for (const [basis, keyOf] of [
    ["JUDGE_NAME", (ballot: SnapshotBallot) => normalizeJudgeName(ballot.judgeName)],
    ["ASSIGNMENT_POSITION", (ballot: SnapshotBallot) => ballot.position],
  ] as const) {
    const left = uniqueBy(officialRemaining, official, keyOf);
    const right = uniqueBy(betaRemaining, beta, keyOf);
    for (const [key, officialIndices] of left) {
      const betaIndices = right.get(key);
      if (officialIndices.length === 1 && betaIndices?.length === 1) {
        take(officialIndices[0], betaIndices[0], basis);
      }
    }
  }
  if (officialRemaining.length === 1 && betaRemaining.length === 1) {
    take(officialRemaining[0], betaRemaining[0], "ONLY_REMAINING");
  }
  return pairs;
}

function compareMatchedPairing(
  officialPairing: SnapshotPairing,
  betaPairing: SnapshotPairing,
  key: string,
  format: ReconciliationFormat,
  commentsComparable: boolean,
  selection: ReadonlyMap<number, number | null> | undefined
): PairingComparison {
  const reasons: string[] = [];
  const fields = [
    valueField("pairing", "Prosecution All Loss", officialPairing.prosecutionAllLossPenalty, betaPairing.prosecutionAllLossPenalty),
    valueField("pairing", "Defense All Loss", officialPairing.defenseAllLossPenalty, betaPairing.defenseAllLossPenalty),
  ].map((entry) =>
    entry.status === "SCORING_DIFFERENCE"
      ? { ...entry, note: "Courtroom All Loss is recorded separately in each environment." }
      : entry
  );
  const officialRemaining = officialPairing.ballots.map((_, index) => index);
  const betaRemaining = betaPairing.ballots.map((_, index) => index);
  const correspondence: Correspondence = [];
  const declined: number[] = [];
  let invalidSelection = false;

  if (selection && selection.size > 0) {
    const usedBeta = new Set<number>();
    for (const [officialIndex, betaIndex] of selection) {
      if (
        !Number.isInteger(officialIndex) ||
        officialIndex < 0 ||
        officialIndex >= officialPairing.ballots.length ||
        (betaIndex !== null &&
          (!Number.isInteger(betaIndex) || betaIndex < 0 || betaIndex >= betaPairing.ballots.length || usedBeta.has(betaIndex)))
      ) {
        invalidSelection = true;
        break;
      }
      if (betaIndex !== null) usedBeta.add(betaIndex);
    }
    if (!invalidSelection) {
      for (const [officialIndex, betaIndex] of selection) {
        officialRemaining.splice(officialRemaining.indexOf(officialIndex), 1);
        if (betaIndex === null) {
          declined.push(officialIndex);
        } else {
          betaRemaining.splice(betaRemaining.indexOf(betaIndex), 1);
          correspondence.push({ official: officialIndex, beta: betaIndex, basis: "EXPLICIT" });
        }
      }
    } else {
      reasons.push("The Ballot selection is invalid: each Beta Ballot can correspond to at most one Official Ballot.");
    }
  }
  if (!invalidSelection) {
    correspondence.push(
      ...proposeCorrespondence(officialPairing.ballots, betaPairing.ballots, officialRemaining, betaRemaining)
    );
  }

  const location = pairingLabel(officialPairing);
  const ballots: BallotPairComparison[] = correspondence.map((pair) =>
    compareBallotPair(
      officialPairing.ballots[pair.official],
      pair.official,
      betaPairing.ballots[pair.beta],
      pair.beta,
      pair.basis,
      format,
      commentsComparable,
      location
    )
  );
  const ambiguous = invalidSelection || (officialRemaining.length > 0 && betaRemaining.length > 0);
  for (const index of declined) {
    ballots.push(
      unpaired("official", officialPairing.ballots[index], index, "INCOMPLETE", "No corresponding Beta Ballot was selected.", format, location)
    );
  }
  for (const index of officialRemaining) {
    ballots.push(
      ambiguous
        ? unpaired("official", officialPairing.ballots[index], index, "AMBIGUOUS", "Select the corresponding Beta Ballot.", format, location)
        : unpaired("official", officialPairing.ballots[index], index, "INCOMPLETE", "No corresponding Beta Ballot exists in this pairing.", format, location)
    );
  }
  for (const index of betaRemaining) {
    ballots.push(
      ambiguous
        ? unpaired("beta", betaPairing.ballots[index], index, "AMBIGUOUS", "Select the corresponding uploaded Official Ballot.", format, location)
        : unpaired("beta", betaPairing.ballots[index], index, "INCOMPLETE", "No corresponding uploaded Official Ballot exists in this pairing.", format, location)
    );
  }
  if (ambiguous && !invalidSelection) {
    reasons.push("More than one Ballot could correspond. Select each pair explicitly; nothing is matched by guesswork.");
  }

  let category = worst([
    ...ballots.map((pair) => pair.category),
    ...(fields.some((entry) => entry.status === "SCORING_DIFFERENCE") ? (["SCORING_DIFFERENCE"] as const) : []),
    ...(invalidSelection ? (["AMBIGUOUS"] as const) : []),
  ]);
  if (ballots.length === 0 && !invalidSelection) {
    category = "INCOMPLETE";
    reasons.push("No Ballots recorded yet in either environment.");
  }
  return {
    key,
    roundNumber: officialPairing.roundNumber,
    championship: officialPairing.championship,
    prosecutionTeamNumber: officialPairing.prosecutionTeamNumber,
    defenseTeamNumber: officialPairing.defenseTeamNumber,
    category,
    reasons,
    fields,
    ballots,
    officialBallots: officialPairing.ballots.map(reference),
    betaBallots: betaPairing.ballots.map(reference),
    needsSelection: ambiguous || invalidSelection,
  };
}

function unmatchedPairing(
  pairing: SnapshotPairing,
  side: "official" | "beta",
  category: Category,
  reasons: string[],
  fields: FieldComparison[] = []
): PairingComparison {
  return {
    key: pairingKey(pairing),
    roundNumber: pairing.roundNumber,
    championship: pairing.championship,
    prosecutionTeamNumber: pairing.prosecutionTeamNumber,
    defenseTeamNumber: pairing.defenseTeamNumber,
    category,
    reasons,
    fields,
    ballots: [],
    officialBallots: side === "official" ? pairing.ballots.map(reference) : [],
    betaBallots: side === "beta" ? pairing.ballots.map(reference) : [],
    needsSelection: false,
  };
}

function sides(pairing: SnapshotPairing) {
  return `${pairing.prosecutionTeamNumber} v ${pairing.defenseTeamNumber}`;
}

function unorderedKey(pairing: SnapshotPairing) {
  const teams = [pairing.prosecutionTeamNumber, pairing.defenseTeamNumber].sort();
  return `${pairing.championship ? "C" : "R"}${pairing.roundNumber}|${teams.join("|")}`;
}

function comparePairings(
  official: ReconciliationSnapshot,
  beta: ReconciliationSnapshot,
  commentsComparable: boolean,
  selections: BallotSelections | undefined
) {
  const betaByKey = new Map(beta.pairings.map((pairing) => [pairingKey(pairing), pairing]));
  const matchedBeta = new Set<string>();
  const results: PairingComparison[] = [];
  const officialLeftovers: SnapshotPairing[] = [];
  for (const pairing of official.pairings) {
    const key = pairingKey(pairing);
    const counterpart = betaByKey.get(key);
    if (!counterpart) {
      officialLeftovers.push(pairing);
      continue;
    }
    matchedBeta.add(key);
    results.push(
      compareMatchedPairing(pairing, counterpart, key, official.tournament.format, commentsComparable, selections?.get(key))
    );
  }
  const betaLeftovers = beta.pairings.filter((pairing) => !matchedBeta.has(pairingKey(pairing)));
  const betaByTeams = new Map<string, SnapshotPairing[]>();
  for (const pairing of betaLeftovers) {
    const key = unorderedKey(pairing);
    betaByTeams.set(key, [...(betaByTeams.get(key) ?? []), pairing]);
  }
  for (const pairing of officialLeftovers) {
    const candidates = betaByTeams.get(unorderedKey(pairing)) ?? [];
    if (candidates.length === 1) {
      betaByTeams.delete(unorderedKey(pairing));
      results.push(
        unmatchedPairing(
          pairing,
          "official",
          "AMBIGUOUS",
          ["Prosecution and Defense are reversed between the datasets, so Ballots were not compared."],
          [{ group: "pairing", label: "Sides", official: sides(pairing), beta: sides(candidates[0]), status: "INFORMATIONAL" }]
        )
      );
    } else {
      results.push(unmatchedPairing(pairing, "official", "INCOMPLETE", ["This pairing is not in the Beta tournament."]));
    }
  }
  for (const pairing of [...betaByTeams.values()].flat()) {
    results.push(unmatchedPairing(pairing, "beta", "INCOMPLETE", ["This pairing is not in the uploaded Official file."]));
  }
  return results.sort(
    (a, b) =>
      Number(a.championship) - Number(b.championship) ||
      a.roundNumber - b.roundNumber ||
      a.key.localeCompare(b.key)
  );
}

// ---------------------------------------------------------------------------
// Cross-dataset standings

function compareStandingsAcross(
  official: ReconciliationSnapshot,
  beta: ReconciliationSnapshot,
  pairings: readonly PairingComparison[]
): ReconciliationReport["standings"] {
  if (official.standings.status !== "AVAILABLE" || beta.standings.status !== "AVAILABLE") {
    return { status: "NOT_COMPARED", reasons: ["Standings are unavailable in at least one dataset."], rows: [] };
  }
  const officialRows = new Map(official.standings.rows.map((row) => [row.teamNumber, row]));
  const betaRows = new Map(beta.standings.rows.map((row) => [row.teamNumber, row]));
  const rows: StandingComparison[] = [...new Set([...officialRows.keys(), ...betaRows.keys()])].map((teamNumber) => {
    const left = officialRows.get(teamNumber);
    const right = betaRows.get(teamNumber);
    if (!left || !right) return { teamNumber, status: "MISSING", fields: [] };
    const fields = STANDING_FIELDS.map(([key, label]) =>
      valueField("standing", label, standingValue(left, key), standingValue(right, key))
    );
    return {
      teamNumber,
      status: fields.every((entry) => entry.status === "MATCH") ? "MATCH" : "DIFFERENT",
      fields,
    };
  });

  // Standings depend only on each counted Ballot's totals and the All Loss
  // flags. If those inputs are identical, the deterministic engine must
  // produce identical standings.
  const preliminary = pairings.filter((entry) => !entry.championship);
  const inputsIdentical =
    preliminary.length > 0 &&
    preliminary.every(
      (entry) =>
        entry.ballots.length > 0 &&
        !entry.needsSelection &&
        entry.fields.every((field) => field.status === "MATCH") &&
        entry.ballots.every((pair) => {
          if (!pair.official || !pair.beta || pair.official.counted !== pair.beta.counted) return false;
          if (!pair.official.counted) return true;
          const totals = pair.fields.filter(
            (field) => field.label === "Prosecution total" || field.label === "Defense total"
          );
          return totals.every((field) => field.status === "MATCH");
        })
    );
  const identical = rows.every((row) => row.status === "MATCH");
  if (identical) return { status: "IDENTICAL", reasons: [], rows };
  if (inputsIdentical) {
    return {
      status: "CALCULATION_MISMATCH",
      reasons: ["Identical scoring inputs produced different standings. This is a deterministic calculation mismatch."],
      rows,
    };
  }
  return {
    status: "SCORING_DIFFERENCES",
    reasons: ["Standings differ because the scoring inputs differ between the datasets."],
    rows,
  };
}

// ---------------------------------------------------------------------------

export function compareReconciliationSnapshots(
  official: ReconciliationSnapshot,
  beta: ReconciliationSnapshot,
  options: Readonly<{ confirmed: boolean; selections?: BallotSelections }>
): ReconciliationReport {
  const correspondence = assessTournamentCorrespondence(official, beta);
  const integrity = { official: checkSnapshotIntegrity(official), beta: checkSnapshotIntegrity(beta) };
  const commentsComparable = official.commentFingerprints.keyCheck === beta.commentFingerprints.keyCheck;
  const counts: Record<Category, number> = {
    MATCH: 0,
    SCORING_DIFFERENCE: 0,
    CALCULATION_MISMATCH: 0,
    INCOMPLETE: 0,
    AMBIGUOUS: 0,
  };
  const sources = {
    official: { ...official.source, trust: "UPLOADED_UNSIGNED" as const },
    beta: { ...beta.source, trust: "LIVE_THIS_DEPLOYMENT" as const },
  };

  if (correspondence.status !== "CONSISTENT" || !options.confirmed) {
    return {
      correspondence,
      confirmed: options.confirmed,
      sources,
      integrity,
      agreement: {
        status: "NOT_COMPARED",
        reasons: [
          correspondence.status !== "CONSISTENT"
            ? "The datasets do not describe the same tournament setup, so they were not compared."
            : "Confirm that both datasets describe the same event to compare them.",
        ],
      },
      commentsComparable,
      pairings: [],
      counts,
      standings: { status: "NOT_COMPARED", reasons: [], rows: [] },
    };
  }

  const pairings = comparePairings(official, beta, commentsComparable, options.selections);
  for (const entry of pairings) counts[entry.category] += 1;
  const reasons: string[] = [];
  if (!commentsComparable) reasons.push("Comments cannot be compared because different passphrases were used.");
  let status: ReconciliationReport["agreement"]["status"];
  if (pairings.length === 0 || counts.AMBIGUOUS + counts.INCOMPLETE + counts.CALCULATION_MISMATCH > 0 || !commentsComparable) {
    status = "INCOMPLETE";
    if (counts.AMBIGUOUS) reasons.push(`${counts.AMBIGUOUS} pairing(s) need an explicit Ballot selection or have reversed sides.`);
    if (counts.INCOMPLETE) reasons.push(`${counts.INCOMPLETE} pairing(s) have missing or uncounted records.`);
    if (counts.CALCULATION_MISMATCH) {
      reasons.push(`${counts.CALCULATION_MISMATCH} pairing(s) contain a Ballot whose stored result does not follow from its scores.`);
    }
  } else if (counts.SCORING_DIFFERENCE > 0) {
    status = "SCORING_DIFFERENCES";
  } else {
    status = "IDENTICAL";
  }

  return {
    correspondence,
    confirmed: true,
    sources,
    integrity,
    agreement: { status, reasons },
    commentsComparable,
    pairings,
    counts,
    standings: compareStandingsAcross(official, beta, pairings),
  };
}
