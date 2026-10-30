import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { calculateBallotResult } from "../lib/ballots/ballot-result";
import {
  assessTournamentCorrespondence,
  checkSnapshotIntegrity,
  compareReconciliationSnapshots,
  type BallotSelections,
  type ReconciliationReport,
} from "../lib/reconciliation/compare";
import {
  RECONCILIATION_FINGERPRINT_ALGORITHM,
  RECONCILIATION_SNAPSHOT_SCHEMA,
  RECONCILIATION_SNAPSHOT_VERSION,
  parseReconciliationSnapshot,
  parseReconciliationSnapshotText,
  reconciliationScoreKeys,
  type JudgePosition,
  type ReconciliationFormat,
  type ReconciliationMode,
  type ReconciliationSnapshot,
  type SnapshotBallot,
  type SnapshotPairing,
} from "../lib/reconciliation/snapshot-format";
import { calculateStandings } from "../lib/standings";

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends object ? Mutable<T[K]> : T[K] };
type MutableSnapshot = Mutable<ReconciliationSnapshot>;
type MutableBallot = Mutable<SnapshotBallot>;

const fp = (text: string) => createHash("sha256").update(text).digest("hex");
const KEY_CHECK = fp("shared passphrase");

// A consistent Ballot: totals, winner, and margin come from the shared result
// implementation, exactly as the Ballot lifecycle stores them.
function ballot(
  format: ReconciliationFormat,
  judgeName: string,
  values: (key: string) => number = () => 8,
  options: { position?: JudgePosition | null; online?: boolean; comment?: string } = {}
): MutableBallot {
  const scores = reconciliationScoreKeys(format).map((key) => ({
    key,
    value: values(key),
    commentFingerprint: key === "P:opening:none" ? fp(options.comment ?? "Clear theme") : null,
  }));
  const result = calculateBallotResult(scores.map(({ key, value }) => ({ side: key[0], value })));
  return {
    judgeName,
    counted: true,
    position: options.position ?? null,
    provenance: options.online ? "JUDGE_ONLINE" : "ADMIN_PAPER",
    lifecycleStatus: "SUBMITTED",
    prosecutionTotal: result.prosecutionTotal,
    defenseTotal: result.defenseTotal,
    winner: result.winnerSide ?? "TIE",
    margin: result.margin,
    generalCommentFingerprint: null,
    scores,
  };
}

function draft(entry: MutableBallot, status: "DRAFT" | "REOPENED" = "DRAFT") {
  Object.assign(entry, {
    counted: false,
    lifecycleStatus: status,
    prosecutionTotal: null,
    defenseTotal: null,
    winner: null,
    margin: null,
  });
  return entry;
}

function pairing(
  roundNumber: number,
  prosecutionTeamNumber: string,
  defenseTeamNumber: string,
  ballots: MutableBallot[]
): Mutable<SnapshotPairing> {
  return {
    roundNumber,
    championship: false,
    prosecutionTeamNumber,
    defenseTeamNumber,
    prosecutionAllLossPenalty: false,
    defenseAllLossPenalty: false,
    ballots,
  };
}

// Exported standings are produced by the real opponent_adjusted_v2 engine.
function withStandings(snapshot: MutableSnapshot): MutableSnapshot {
  const calculation = calculateStandings(
    "opponent_adjusted_v2",
    snapshot.teams.map((team) => ({ id: team.teamNumber, teamNumber: team.teamNumber, name: team.name })),
    snapshot.pairings
      .filter((entry) => !entry.championship)
      .map((entry) => ({
        prosecutionId: entry.prosecutionTeamNumber,
        defenseId: entry.defenseTeamNumber,
        prosecutionAllLossPenalty: entry.prosecutionAllLossPenalty,
        defenseAllLossPenalty: entry.defenseAllLossPenalty,
        ballots: entry.ballots
          .filter((candidate) => candidate.counted)
          .map((candidate) => ({
            submitted: true,
            prosecutionTotal: candidate.prosecutionTotal,
            defenseTotal: candidate.defenseTotal,
          })),
      }))
  );
  snapshot.standings = {
    status: "AVAILABLE",
    rows: calculation.standings.map((standing, index) => ({
      rank: index + 1,
      teamNumber: standing.teamNumber,
      rankingWins: standing.rankingWins,
      rawWins: standing.rawWins,
      rawLosses: standing.rawLosses,
      allLossPenaltyCount: standing.allLossPenaltyCount,
      PD: standing.PD,
      OAP: standing.OAP,
      S: standing.S,
      opponents: [...standing.opponents],
    })),
  };
  return snapshot;
}

function snapshot(
  mode: ReconciliationMode,
  format: ReconciliationFormat = "4v4",
  pairings?: Mutable<SnapshotPairing>[]
): MutableSnapshot {
  return withStandings({
    schema: RECONCILIATION_SNAPSHOT_SCHEMA,
    version: RECONCILIATION_SNAPSHOT_VERSION,
    source: {
      mode,
      dataPartition: mode,
      origin: mode === "official" ? "https://trialtab.org" : "https://beta.trialtab.org",
      generatedAt: "2026-10-29T18:00:00.000Z",
    },
    tournament: { name: "NUMT 2026", format, rounds: 4, rankingFormulaVersion: "opponent_adjusted_v2" },
    commentFingerprints: { algorithm: RECONCILIATION_FINGERPRINT_ALGORITHM, keyCheck: KEY_CHECK },
    teams: [
      { teamNumber: "101", name: "Academy" },
      { teamNumber: "202", name: "Institute" },
      { teamNumber: "303", name: "School" },
    ],
    pairings: pairings ?? [
      pairing(1, "101", "202", [ballot(format, "Avery Judge", (key) => (key.startsWith("P:") ? 8 : 7))]),
      pairing(2, "303", "101", [ballot(format, "Blake Judge")]),
    ],
    standings: { status: "UNAVAILABLE", reason: "MALFORMED_SUBMITTED_BALLOT" },
  });
}

function compare(
  official: ReconciliationSnapshot,
  beta: ReconciliationSnapshot,
  selections?: BallotSelections
) {
  return compareReconciliationSnapshots(official, beta, { confirmed: true, selections });
}

function onlyPair(report: ReconciliationReport, pairingIndex = 0, pairIndex = 0) {
  const pair = report.pairings[pairingIndex].ballots[pairIndex];
  assert.ok(pair, "missing Ballot pair");
  return pair;
}

function fieldOf(pair: ReturnType<typeof onlyPair>, label: string) {
  const entry = pair.fields.find((candidate) => candidate.label === label);
  assert.ok(entry, `missing field ${label}`);
  return entry;
}

// ---------------------------------------------------------------------------
// Independent Judges

test("Caldecott in Official and the owner in Beta correspond without equal names", () => {
  const official = snapshot("official", "4v4", [
    pairing(1, "101", "202", [ballot("4v4", "Caldecott Yuan", () => 8, { position: "PRESIDING", online: true })]),
  ]);
  const beta = snapshot("beta", "4v4", [pairing(1, "101", "202", [ballot("4v4", "Henry Wu")])]);
  const report = compare(withStandings(official), withStandings(beta));

  const pair = onlyPair(report);
  assert.equal(pair.basis, "ONLY_REMAINING");
  assert.equal(pair.official?.judgeName, "Caldecott Yuan");
  assert.equal(pair.beta?.judgeName, "Henry Wu");
  assert.equal(pair.category, "MATCH");
  const judge = fieldOf(pair, "Judge");
  assert.deepEqual([judge.official, judge.beta, judge.status], ["Caldecott Yuan", "Henry Wu", "INFORMATIONAL"]);
  assert.match(judge.note ?? "", /Different Judges/u);
  assert.equal(fieldOf(pair, "Assignment position").status, "INFORMATIONAL");
  assert.equal(fieldOf(pair, "Entry method").status, "INFORMATIONAL");
  assert.equal(report.agreement.status, "IDENTICAL");
  assert.equal(report.integrity.official.status, "VERIFIED");
  assert.equal(report.integrity.beta.status, "VERIFIED");
  assert.equal(report.standings.status, "IDENTICAL");
});

test("legitimately different scores are independent scoring differences, not calculation errors", () => {
  const official = snapshot("official", "4v4", [
    pairing(1, "101", "202", [ballot("4v4", "Caldecott Yuan", (key) => (key.startsWith("P:") ? 9 : 7), { comment: "Strong" })]),
  ]);
  const beta = snapshot("beta", "4v4", [
    pairing(1, "101", "202", [ballot("4v4", "Henry Wu", (key) => (key.startsWith("P:") ? 7 : 8), { comment: "Solid" })]),
  ]);
  const report = compare(withStandings(official), withStandings(beta));
  const pair = onlyPair(report);
  assert.equal(pair.category, "SCORING_DIFFERENCE");
  assert.equal(report.counts.CALCULATION_MISMATCH, 0);
  assert.equal(pair.calculation.official?.status, "VERIFIED");
  assert.equal(pair.calculation.beta?.status, "VERIFIED");
  const opening = fieldOf(pair, "Prosecution · Opening Statement");
  assert.deepEqual([opening.official, opening.beta, opening.status], ["9", "7", "SCORING_DIFFERENCE"]);
  for (const label of ["Prosecution total", "Defense total", "Winner", "Margin", "Point differential (P − D)"]) {
    assert.equal(fieldOf(pair, label).status, "SCORING_DIFFERENCE", label);
  }
  assert.equal(fieldOf(pair, "Prosecution · Opening Statement · comment").status, "SCORING_DIFFERENCE");
  assert.equal(report.agreement.status, "SCORING_DIFFERENCES");
  assert.equal(report.integrity.official.status, "VERIFIED");
  assert.equal(report.integrity.beta.status, "VERIFIED");
  assert.equal(report.standings.status, "SCORING_DIFFERENCES");
  assert.equal(JSON.stringify(report).includes("Strong"), false);
});

test("multiple Judges correspond by unique name first, then the only remaining Ballot", () => {
  const official = snapshot("official", "4v4", [
    pairing(1, "101", "202", [
      ballot("4v4", "Caldecott Yuan", () => 8, { position: "PRESIDING", online: true }),
      ballot("4v4", "Avery Judge", () => 7, { position: "SCORING", online: true }),
    ]),
  ]);
  const beta = snapshot("beta", "4v4", [
    pairing(1, "101", "202", [ballot("4v4", "  avery   JUDGE "), ballot("4v4", "Henry Wu")]),
  ]);
  const report = compare(withStandings(official), withStandings(beta));
  const pairs = report.pairings[0].ballots;
  const byOfficial = new Map(pairs.map((pair) => [pair.official?.judgeName, pair]));
  assert.equal(byOfficial.get("Avery Judge")?.basis, "JUDGE_NAME");
  assert.equal(byOfficial.get("Caldecott Yuan")?.basis, "ONLY_REMAINING");
  assert.equal(byOfficial.get("Caldecott Yuan")?.beta?.judgeName, "Henry Wu");
  assert.equal(report.pairings[0].needsSelection, false);
});

test("unique assignment positions correspond online Ballots with different Judges", () => {
  const official = snapshot("official", "4v4", [
    pairing(1, "101", "202", [
      ballot("4v4", "Caldecott Yuan", () => 8, { position: "PRESIDING", online: true }),
      ballot("4v4", "Avery Judge", () => 7, { position: "SCORING", online: true }),
    ]),
  ]);
  const beta = snapshot("beta", "4v4", [
    pairing(1, "101", "202", [
      ballot("4v4", "Owner Scoring", () => 7, { position: "SCORING", online: true }),
      ballot("4v4", "Owner Presiding", () => 8, { position: "PRESIDING", online: true }),
    ]),
  ]);
  const report = compare(withStandings(official), withStandings(beta));
  for (const pair of report.pairings[0].ballots) {
    assert.equal(pair.basis, "ASSIGNMENT_POSITION");
    assert.equal(pair.official?.position, pair.beta?.position);
    assert.equal(pair.category, "MATCH");
  }
});

test("ambiguous Ballots are never matched silently and wait for an explicit selection", () => {
  const official = snapshot("official", "4v4", [
    pairing(1, "101", "202", [ballot("4v4", "Judge One", () => 8), ballot("4v4", "Judge Two", () => 7)]),
  ]);
  const beta = snapshot("beta", "4v4", [
    pairing(1, "101", "202", [ballot("4v4", "Re-entry A", () => 7), ballot("4v4", "Re-entry B", () => 8)]),
  ]);
  const ambiguous = compare(withStandings(official), withStandings(beta));
  assert.equal(ambiguous.pairings[0].needsSelection, true);
  assert.equal(ambiguous.pairings[0].category, "AMBIGUOUS");
  assert.ok(ambiguous.pairings[0].ballots.every((pair) => pair.category === "AMBIGUOUS" && pair.basis === null));
  assert.ok(ambiguous.pairings[0].ballots.every((pair) => pair.fields.every((entry) => entry.group === "identity")));
  assert.equal(ambiguous.agreement.status, "INCOMPLETE");

  const key = ambiguous.pairings[0].key;
  const selected = compare(withStandings(official), withStandings(beta), new Map([[key, new Map([[0, 1], [1, 0]])]]));
  assert.equal(selected.pairings[0].needsSelection, false);
  assert.ok(selected.pairings[0].ballots.every((pair) => pair.basis === "EXPLICIT" && pair.category === "MATCH"));
  assert.equal(selected.agreement.status, "IDENTICAL");

  const unmatched = compare(withStandings(official), withStandings(beta), new Map([[key, new Map([[0, 1], [1, null]])]]));
  const declined = unmatched.pairings[0].ballots.find((pair) => pair.official?.judgeName === "Judge Two");
  assert.equal(declined?.category, "INCOMPLETE");
  assert.match(declined?.reasons.join(" ") ?? "", /No corresponding Beta Ballot was selected/u);

  const invalid = compare(withStandings(official), withStandings(beta), new Map([[key, new Map([[0, 1], [1, 1]])]]));
  assert.equal(invalid.pairings[0].category, "AMBIGUOUS");
  assert.match(invalid.pairings[0].reasons.join(" "), /selection is invalid/u);
});

// ---------------------------------------------------------------------------
// Deterministic calculation verification

test("an incorrect stored total is a calculation mismatch even when inputs are otherwise valid", () => {
  const official = withStandings(snapshot("official"));
  official.pairings[0].ballots[0].prosecutionTotal! += 1;
  const report = compare(official, snapshot("beta"));
  const pair = onlyPair(report);
  assert.equal(pair.category, "CALCULATION_MISMATCH");
  assert.equal(pair.calculation.official?.status, "MISMATCH");
  assert.deepEqual(pair.calculation.official?.issues.map((issue) => issue.code), ["TOTAL_MISMATCH"]);
  assert.equal(pair.calculation.beta?.status, "VERIFIED");
  assert.equal(report.integrity.official.status, "MISMATCH");
  assert.equal(report.integrity.beta.status, "VERIFIED");

  for (const [mutate, code] of [
    [(entry: MutableBallot) => (entry.margin = 99), "MARGIN_MISMATCH"],
    [(entry: MutableBallot) => (entry.winner = "D"), "WINNER_MISMATCH"],
    [(entry: MutableBallot) => entry.scores.pop(), "INCOMPLETE_SCORES"],
  ] as const) {
    const corrupted = snapshot("official");
    mutate(corrupted.pairings[1].ballots[0]);
    const integrity = checkSnapshotIntegrity(corrupted);
    assert.equal(integrity.status, "MISMATCH");
    assert.ok(integrity.issues.some((issue) => issue.code === code), code);
  }
});

test("identical inputs produce identical deterministic results in both modes", () => {
  const official = snapshot("official", "6v6");
  const beta = snapshot("beta", "6v6");
  assert.deepEqual(official.standings, beta.standings);
  const report = compare(official, beta);
  assert.equal(report.integrity.official.status, "VERIFIED");
  assert.equal(report.integrity.beta.status, "VERIFIED");
  assert.equal(report.standings.status, "IDENTICAL");
  assert.equal(report.agreement.status, "IDENTICAL");

  if (beta.standings.status === "AVAILABLE") beta.standings.rows[0].OAP += 0.0001;
  const tampered = compare(official, beta);
  assert.equal(tampered.integrity.beta.status, "MISMATCH");
  assert.ok(tampered.integrity.beta.issues.some((issue) => issue.code === "STANDINGS_MISMATCH"));
  assert.equal(tampered.standings.status, "CALCULATION_MISMATCH");
});

test("standings cannot be verified when a snapshot has no usable standings or Ballots", () => {
  const unavailable = snapshot("beta");
  unavailable.standings = { status: "UNAVAILABLE", reason: "MALFORMED_SUBMITTED_BALLOT" };
  assert.equal(checkSnapshotIntegrity(unavailable).status, "NOT_VERIFIED");

  const empty = snapshot("beta", "4v4", [pairing(1, "101", "202", [])]);
  assert.equal(checkSnapshotIntegrity(empty).status, "NOT_VERIFIED");
});

// ---------------------------------------------------------------------------
// Tournament correspondence and trust

test("snapshots from a different tournament with overlapping team numbers are rejected", () => {
  const otherTeams = snapshot("official");
  otherTeams.teams[2] = { teamNumber: "404", name: "School" };
  otherTeams.pairings = otherTeams.pairings.filter((entry) => !entry.prosecutionTeamNumber.startsWith("3"));
  const renamed = snapshot("official");
  renamed.teams[0].name = "A Different Academy";
  const otherFormat = snapshot("official", "6v6");
  const otherRounds = snapshot("official");
  otherRounds.tournament.rounds = 5;

  for (const official of [otherTeams, renamed, otherFormat, otherRounds]) {
    const correspondence = assessTournamentCorrespondence(official, snapshot("beta"));
    assert.equal(correspondence.status, "REJECTED");
    const report = compare(official, snapshot("beta"));
    assert.equal(report.agreement.status, "NOT_COMPARED");
    assert.equal(report.pairings.length, 0);
  }
});

test("a consistent mapping still requires explicit confirmation and shows both tournaments", () => {
  const official = snapshot("official");
  official.tournament.name = "NUMT 2026 Rehearsal";
  const correspondence = assessTournamentCorrespondence(official, snapshot("beta"));
  assert.equal(correspondence.status, "CONSISTENT");
  assert.equal(correspondence.namesDiffer, true);
  assert.equal(correspondence.tournaments.official.name, "NUMT 2026 Rehearsal");
  assert.equal(correspondence.tournaments.beta.name, "NUMT 2026");
  assert.ok(correspondence.checks.filter((check) => check.blocking).every((check) => check.passed));

  const unconfirmed = compareReconciliationSnapshots(official, snapshot("beta"), { confirmed: false });
  assert.equal(unconfirmed.agreement.status, "NOT_COMPARED");
  assert.equal(unconfirmed.pairings.length, 0);
  assert.equal(unconfirmed.integrity.official.status, "VERIFIED", "integrity is checked within each file");
});

test("an uploaded file is self-reported and unsigned regardless of its Official label", () => {
  const forged = snapshot("beta");
  forged.source = { ...forged.source, mode: "official", dataPartition: "official", origin: "https://trialtab.org" };
  const report = compare(forged, snapshot("beta"));
  assert.equal(report.sources.official.trust, "UPLOADED_UNSIGNED");
  assert.equal(report.sources.beta.trust, "LIVE_THIS_DEPLOYMENT");

  assert.equal(assessTournamentCorrespondence(snapshot("beta"), snapshot("beta")).status, "REJECTED");
  assert.equal(assessTournamentCorrespondence(snapshot("official"), snapshot("official")).status, "REJECTED");
});

// ---------------------------------------------------------------------------
// Completeness, formats, comments

test("Draft, Reopened, missing Ballots, and missing pairings are incomplete, not differences", () => {
  for (const status of ["DRAFT", "REOPENED"] as const) {
    const beta = snapshot("beta");
    draft(beta.pairings[1].ballots[0], status);
    const report = compare(snapshot("official"), withStandings(beta));
    const pair = onlyPair(report, 1);
    assert.equal(pair.category, "INCOMPLETE");
    assert.equal(pair.calculation.beta?.status, "NOT_VERIFIED");
    assert.equal(fieldOf(pair, "Status").beta, status);
    assert.equal(report.agreement.status, "INCOMPLETE");
  }

  const missingBallot = snapshot("beta");
  missingBallot.pairings[0].ballots = [];
  const report = compare(snapshot("official"), withStandings(missingBallot));
  assert.equal(onlyPair(report).category, "INCOMPLETE");
  assert.match(onlyPair(report).reasons.join(" "), /No corresponding Beta Ballot/u);

  const missingPairing = snapshot("beta");
  missingPairing.pairings.splice(1, 1);
  const pairingReport = compare(snapshot("official"), withStandings(missingPairing));
  assert.equal(pairingReport.pairings.find((entry) => entry.roundNumber === 2)?.category, "INCOMPLETE");
  assert.equal(pairingReport.agreement.status, "INCOMPLETE");

  const official = snapshot("official");
  const beta = snapshot("beta");
  official.pairings[1].ballots = [];
  beta.pairings[1].ballots = [];
  const empty = compare(withStandings(official), withStandings(beta));
  assert.equal(empty.pairings[1].category, "INCOMPLETE");
  assert.match(empty.pairings[1].reasons.join(" "), /No Ballots/u);
});

test("4v4 and 6v6 Ballots compare every score and comment field", () => {
  for (const [format, scoreCount] of [
    ["4v4", 20],
    ["6v6", 28],
  ] as const) {
    const report = compare(snapshot("official", format), snapshot("beta", format));
    const fields = onlyPair(report).fields;
    assert.equal(fields.filter((entry) => entry.group === "score").length, scoreCount);
    assert.equal(fields.filter((entry) => entry.group === "comment").length, scoreCount + 1);
  }
});

test("comment fingerprints differ visibly and passphrase mismatches stay incomplete", () => {
  const beta = snapshot("beta");
  beta.pairings[0].ballots[0].generalCommentFingerprint = fp("Beta general");
  const report = compare(snapshot("official"), beta);
  const general = fieldOf(onlyPair(report), "General comments");
  assert.deepEqual([general.official, general.status], ["No comment", "SCORING_DIFFERENCE"]);
  assert.match(general.beta ?? "", /^Comment [0-9a-f]{8}$/u);

  const otherKey = snapshot("beta");
  otherKey.commentFingerprints.keyCheck = fp("another passphrase");
  const keyReport = compare(snapshot("official"), otherKey);
  assert.equal(keyReport.commentsComparable, false);
  assert.equal(fieldOf(onlyPair(keyReport), "Prosecution · Opening Statement · comment").status, "NOT_COMPARABLE");
  assert.equal(keyReport.agreement.status, "INCOMPLETE");
});

test("reversed sides are ambiguous and All Loss differences are independent differences", () => {
  const beta = snapshot("beta");
  beta.pairings[1].prosecutionTeamNumber = "101";
  beta.pairings[1].defenseTeamNumber = "303";
  beta.pairings[0].defenseAllLossPenalty = true;
  const report = compare(snapshot("official"), withStandings(beta));
  const reversed = report.pairings.find((entry) => entry.roundNumber === 2)!;
  assert.equal(reversed.category, "AMBIGUOUS");
  assert.deepEqual(
    reversed.fields.filter((entry) => entry.label === "Sides").map((entry) => [entry.official, entry.beta]),
    [["303 v 101", "101 v 303"]]
  );
  const allLoss = report.pairings[0].fields.find((entry) => entry.label === "Defense All Loss")!;
  assert.deepEqual([allLoss.official, allLoss.beta, allLoss.status], ["No", "Yes", "SCORING_DIFFERENCE"]);
});

test("comparison never mutates either snapshot and tolerates hostile text values", () => {
  const deepFreeze = <T>(value: T): T => {
    if (value && typeof value === "object") {
      Object.values(value).forEach(deepFreeze);
      Object.freeze(value);
    }
    return value;
  };
  const official = snapshot("official");
  official.pairings[0].ballots[0].judgeName = "__proto__";
  official.pairings[1].ballots[0].judgeName = "constructor";
  const beta = snapshot("beta");
  beta.pairings[0].ballots[0].judgeName = "prototype";
  deepFreeze(official);
  deepFreeze(beta);
  const before = JSON.stringify([official, beta]);
  const report = compare(official, beta);
  assert.equal(JSON.stringify([official, beta]), before);
  assert.equal(onlyPair(report).official?.judgeName, "__proto__");
  assert.equal(onlyPair(report).beta?.judgeName, "prototype");
});

// ---------------------------------------------------------------------------
// Untrusted snapshot files

test("snapshot files are parsed strictly and hostile structures are rejected", () => {
  const valid = JSON.stringify(snapshot("official"));
  assert.equal(parseReconciliationSnapshotText(valid).ok, true);

  const hostile = [
    valid.replace('"schema":', '"__proto__":{"polluted":true},"schema":'),
    valid.replace('"teamNumber":"101"', '"constructor":"x","teamNumber":"101"'),
    valid.replace('"judgeName":', '"prototype":1,"judgeName":'),
    valid.replace('"version":2', '"version":2,"version":2'),
    valid.replace('"name":"Academy"', '"name":{"nested":"Academy"}'),
    valid.replace('"rounds":4', '"rounds":4,"extra":true'),
    "[".repeat(50) + "]".repeat(50),
    valid.slice(0, -1),
  ];
  for (const text of hostile) {
    assert.equal(parseReconciliationSnapshotText(text).ok, false, text.slice(0, 80));
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(parseReconciliationSnapshotText(valid, 100).ok, false, "size is bounded");

  const conflicting: Array<(value: MutableSnapshot) => unknown> = [
    (value) => ((draft(value.pairings[0].ballots[0]).counted = true), value),
    (value) => ((value.pairings[0].defenseTeamNumber = "999"), value),
    (value) => ((value.pairings[0].defenseTeamNumber = value.pairings[0].prosecutionTeamNumber), value),
    (value) => (value.pairings.push({ ...value.pairings[0] }), value),
    (value) => (value.teams.push({ ...value.teams[0] }), value),
    (value) => ((value.pairings[0].roundNumber = 9), value),
    (value) => {
      if (value.standings.status === "AVAILABLE") value.standings.rows[0].teamNumber = "999";
      return value;
    },
    (value) => {
      if (value.standings.status === "AVAILABLE") value.standings.rows[0].rank = 2;
      return value;
    },
    (value) => ((value.pairings[0].ballots[0].scores[0].key = "P:speech:none"), value),
    (value) => ((value.pairings[0].ballots[0].scores[0].value = 11), value),
    (value) => ((value.pairings[0].ballots[0].scores[0].commentFingerprint = "plain comment text"), value),
    (value) => (value.pairings[0].ballots[0].scores.push({ ...value.pairings[0].ballots[0].scores[0] }), value),
    (value) => ((value.pairings[0].ballots[0].judgeName = "x".repeat(201)), value),
    (value) => ((value.source.dataPartition = value.source.mode === "official" ? "beta" : "official"), value),
    (value) => ({ ...value, version: 1 }),
  ];
  for (const mutate of conflicting) {
    assert.equal(parseReconciliationSnapshot(mutate(snapshot("official"))).ok, false);
  }

  const hostileValues = snapshot("official");
  hostileValues.pairings[0].ballots[0].judgeName = "__proto__";
  hostileValues.teams[0].name = "constructor";
  assert.equal(parseReconciliationSnapshotText(JSON.stringify(hostileValues)).ok, true, "hostile text values are allowed");
});
