import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { AdminJudge, AdminJudgeAssignment } from "../lib/authorization/admin-judges-client";
import type { AdminPairing } from "../lib/authorization/admin-pairings-client";
import {
  drawPairingsRoundImage,
  layoutPairingsRoundImage,
  PAIRINGS_IMAGE_COLUMNS,
  pairingsRoundImageFilename,
  pairingsRoundImageRows,
  type PairingsImageContext,
} from "../lib/pairings/pairings-round-image";

function pairing(
  id: string,
  roundNumber: number,
  room: string | null,
  prosecution: number,
  defense: number
): AdminPairing {
  return {
    id,
    roundNumber,
    prosecutionId: `team-${prosecution}`,
    defenseId: `team-${defense}`,
    room,
    // Legacy Courtroom Schedule display names must never reach the export.
    presidingJudgeName: "Legacy Display Presiding",
    scoringJudgeNames: "Legacy Display Scoring",
    prosecutionTeam: { id: `team-${prosecution}`, teamNumber: String(prosecution), name: `School ${prosecution}` },
    defenseTeam: { id: `team-${defense}`, teamNumber: String(defense), name: null },
  } as AdminPairing;
}

function judge(
  name: string,
  assignments: ReadonlyArray<Pick<AdminJudgeAssignment, "pairingId" | "position"> & Partial<AdminJudgeAssignment>>
): AdminJudge {
  return {
    id: `judge-${name}`,
    name,
    legacyContactEmail: `${name.replace(/\s+/g, ".").toLowerCase()}@legacy.example`,
    identityContactEmail: `${name.replace(/\s+/g, ".").toLowerCase()}@contact.example`,
    verifiedAccountEmail: `${name.replace(/\s+/g, ".").toLowerCase()}@verified.example`,
    identityStatus: "CLAIMED",
    invitationStatus: "CLAIMED",
    accessStatus: "ACTIVE",
    assignments: assignments.map((assignment, index) => ({
      id: `assignment-${name}-${index}`,
      roundNumber: 2,
      room: null,
      status: "assigned",
      ballotStatus: null,
      ballotSubmitted: null,
      ...assignment,
    })),
  } as AdminJudge;
}

const pairings = [
  pairing("p1", 2, "Room 101", 11, 12),
  pairing("p2", 2, null, 13, 14),
  pairing("p3", 3, "Room 300", 15, 16),
];
const judges = [
  judge("Alice Presiding", [{ pairingId: "p1", position: "PRESIDING" }]),
  judge("Bob Scoring", [{ pairingId: "p1", position: "SCORING" }]),
  judge("Carol Second Scoring", [{ pairingId: "p1", position: "SCORING" }]),
  judge("Dana Round Three", [{ pairingId: "p3", position: "PRESIDING", roundNumber: 3 }]),
];

test("the export has exactly five columns: Courtroom | P | D | Presiding | Scoring", () => {
  assert.deepEqual(
    PAIRINGS_IMAGE_COLUMNS.map(({ label }) => label),
    ["Courtroom", "P", "D", "Presiding", "Scoring"]
  );
});

test("rows hold one complete round, separate Presiding and Scoring cells, and TBD gaps", () => {
  const rows = pairingsRoundImageRows(pairings, judges, 2);
  assert.deepEqual(rows, [
    [["Room 101"], ["Team 11 · School 11"], ["Team 12"], ["Alice Presiding"], ["Bob Scoring", "Carol Second Scoring"]],
    [["TBD"], ["Team 13 · School 13"], ["Team 14"], ["TBD"], ["TBD"]],
  ]);
  for (const row of rows) assert.equal(row.length, 5);
  const serialized = JSON.stringify(rows);
  assert.doesNotMatch(serialized, /@|Legacy Display|Dana Round Three/u);
});

function recordingContext() {
  const texts: Array<{ text: string; x: number; y: number; font: string }> = [];
  const context: PairingsImageContext = {
    fillStyle: "",
    font: "",
    lineWidth: 1,
    strokeStyle: "",
    fillRect: () => undefined,
    strokeRect: () => undefined,
    scale: () => undefined,
    measureText: (text: string) => ({ width: text.length * 13 }) as TextMetrics,
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, font: context.font });
    },
  };
  return { context, texts };
}

test("the drawn image titles the round, draws the five headers in order, and breaks Scoring lines", () => {
  const { context, texts } = recordingContext();
  const layout = layoutPairingsRoundImage(context, pairingsRoundImageRows(pairings, judges, 2));
  drawPairingsRoundImage(context, layout, { tournamentName: "NUMT 2026 Fall", roundNumber: 2 });

  assert.equal(texts[0].text, "NUMT 2026 Fall");
  assert.equal(texts[1].text, "Round 2 Pairings");
  const headers = texts.filter(({ font }) => font === "700 22px Arial");
  assert.deepEqual(headers.map(({ text }) => text), ["Courtroom", "P", "D", "Presiding", "Scoring"]);
  assert.ok(headers.every((header, index) => index === 0 || header.x > headers[index - 1].x));

  const bob = texts.find(({ text }) => text === "Bob Scoring");
  const carol = texts.find(({ text }) => text === "Carol Second Scoring");
  assert.ok(bob && carol);
  assert.equal(bob.x, carol.x);
  assert.equal(carol.y - bob.y, 30);
  assert.equal(texts.filter(({ text }) => text === "TBD").length, 3);
  assert.ok(texts.every(({ text }) => !text.includes("@")));
  // One row per Pairing: the multi-Scoring row is taller than the minimum.
  assert.deepEqual(layout.rows.map(({ rowHeight }) => rowHeight), [88, 68]);
});

test("long Scoring names wrap inside the Scoring column", () => {
  const { context } = recordingContext();
  const layout = layoutPairingsRoundImage(context, [
    [["Room"], ["Team 1"], ["Team 2"], ["TBD"], ["A Very Long Scoring Judge Name That Must Wrap"]],
  ]);
  assert.ok(layout.rows[0].lines[4].length > 1);
});

test("the PNG filename names the tournament and round", () => {
  assert.equal(pairingsRoundImageFilename("NUMT 2026 Fall!", 3), "numt-2026-fall-round-3-pairings.png");
  assert.equal(pairingsRoundImageFilename("  ", 1), "tournament-round-1-pairings.png");
});

test("Pairings offers one image export per selected round and no other formats", () => {
  const page = readFileSync("app/pairings/page.tsx", "utf8");
  assert.match(page, /\{exportingImage \? "Exporting\.\.\." : "Export Image"\}/u);
  assert.match(page, /pairingsRoundImageRows\(roundPairings, judgesState\.judges, roundNumber\)/u);
  assert.doesNotMatch(page, /text\/csv|\.csv|\.xlsx|application\/pdf/u);
});

test("Export Image is always rendered and disabled only for empty, loading, or exporting rounds", () => {
  const page = readFileSync("app/pairings/page.tsx", "utf8");
  const enabled = page.match(/const canExportRoundImage =([\s\S]*?);\n/u)?.[1] ?? "";
  assert.deepEqual(
    enabled.split("&&").map((part) => part.trim()),
    [
      "!exportingImage",
      'workspaceState.kind === "READY"',
      'judgesState.kind === "READY"',
      "roundPairings.length > 0",
    ]
  );
  // Assignment completeness never gates the export.
  assert.doesNotMatch(enabled, /assignment|PRESIDING|SCORING/u);
  assert.match(page, /disabled=\{!canExportRoundImage\}/u);
  // The button is not inside the pairing-count conditional.
  const header = page.slice(page.indexOf('id="round-pairings-heading"'), page.indexOf("Loading pairings..."));
  const buttonAt = header.indexOf("onClick={exportRoundImage}");
  const countConditional = header.indexOf("{roundPairings.length > 0 ? (");
  const countEnd = header.indexOf(") : null}", countConditional);
  assert.ok(buttonAt > countEnd && countEnd > countConditional);
});

test("a Pairing with only a Presiding Judge exports TBD for Scoring, and vice versa", () => {
  const partial = [pairing("q1", 1, "Room 1", 21, 22), pairing("q2", 1, "Room 2", 23, 24)];
  const partialJudges = [
    judge("Pat Presiding", [{ pairingId: "q1", position: "PRESIDING", roundNumber: 1 }]),
    judge("Sam Scoring", [{ pairingId: "q2", position: "SCORING", roundNumber: 1 }]),
  ];
  assert.deepEqual(
    pairingsRoundImageRows(partial, partialJudges, 1).map((row) => [row[3], row[4]]),
    [
      [["Pat Presiding"], ["TBD"]],
      [["TBD"], ["Sam Scoring"]],
    ]
  );
  assert.deepEqual(pairingsRoundImageRows(partial, partialJudges, 2), []);
});
