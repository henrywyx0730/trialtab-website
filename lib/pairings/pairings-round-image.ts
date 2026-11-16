// One-round Pairings PNG export for the Modern Pairings page. It uses the same
// canvas design as the Standings and Courtroom Schedule image exports (white
// background, black Arial text, ruled table, 2x scale). The judge columns come
// from the account-based Presiding/Scoring JudgeAssignments shown on Pairings,
// never from the legacy Courtroom Schedule display names. Only names are drawn:
// no contact details or access codes.
import { pairingJudgeAssignments } from "@/lib/authorization/admin-judge-assignment-presentation";
import type { AdminJudge } from "@/lib/authorization/admin-judges-client";
import type { AdminPairing } from "@/lib/authorization/admin-pairings-client";

export const PAIRINGS_IMAGE_COLUMNS = [
  { label: "Courtroom", width: 220 },
  { label: "P", width: 330 },
  { label: "D", width: 330 },
  { label: "Presiding", width: 280 },
  { label: "Scoring", width: 312 },
] as const;

const MISSING = "TBD";

// Each cell is a list of logical lines; every Scoring Judge gets its own line.
export type PairingsImageRow = readonly [
  courtroom: readonly string[],
  prosecution: readonly string[],
  defense: readonly string[],
  presiding: readonly string[],
  scoring: readonly string[],
];

function teamDisplay(team: AdminPairing["prosecutionTeam"]) {
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

function judgeNames(
  judges: readonly AdminJudge[],
  pairingId: string,
  position: "PRESIDING" | "SCORING"
) {
  const names = pairingJudgeAssignments(judges, pairingId)
    .filter(({ assignment }) => assignment.position === position)
    .map(({ judge }) => judge.name.trim())
    .filter(Boolean);
  return names.length > 0 ? names : [MISSING];
}

export function pairingsRoundImageRows(
  pairings: readonly AdminPairing[],
  judges: readonly AdminJudge[],
  roundNumber: number
): PairingsImageRow[] {
  return pairings
    .filter((pairing) => pairing.roundNumber === roundNumber)
    .map((pairing) => [
      [pairing.room?.trim() || MISSING],
      [teamDisplay(pairing.prosecutionTeam)],
      [teamDisplay(pairing.defenseTeam)],
      judgeNames(judges, pairing.id, "PRESIDING"),
      judgeNames(judges, pairing.id, "SCORING"),
    ]);
}

export function pairingsRoundImageFilename(tournamentName: string, roundNumber: number) {
  const name =
    tournamentName
      .trim()
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "tournament";
  return `${name}-round-${roundNumber}-pairings.png`;
}

// The subset of CanvasRenderingContext2D the drawing uses (testable without a DOM).
export type PairingsImageContext = Pick<
  CanvasRenderingContext2D,
  "fillRect" | "fillText" | "measureText" | "scale" | "strokeRect"
> & {
  fillStyle: CanvasRenderingContext2D["fillStyle"];
  font: string;
  lineWidth: number;
  strokeStyle: CanvasRenderingContext2D["strokeStyle"];
};

function wrapCanvasText(context: PairingsImageContext, text: string, maxWidth: number) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  words.forEach((word) => {
    const nextLine = line ? `${line} ${word}` : word;
    if (context.measureText(nextLine).width <= maxWidth || !line) {
      line = nextLine;
      return;
    }
    lines.push(line);
    line = word;
  });
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [""];
}

const SCALE = 2;
const WIDTH = 1600;
const MARGIN = 64;
const TITLE_HEIGHT = 118;
const HEADER_HEIGHT = 56;
const ROW_MIN_HEIGHT = 68;
const LINE_HEIGHT = 30;

export function layoutPairingsRoundImage(
  measure: PairingsImageContext,
  rows: readonly PairingsImageRow[]
) {
  measure.font = "26px Arial";
  const laidOut = rows.map((row) => {
    const lines = row.map((cell, index) =>
      cell.flatMap((text) =>
        wrapCanvasText(measure, text, PAIRINGS_IMAGE_COLUMNS[index].width - 28)
      )
    );
    const rowHeight = Math.max(
      ROW_MIN_HEIGHT,
      ...lines.map((cellLines) => cellLines.length * LINE_HEIGHT + 28)
    );
    return { lines, rowHeight };
  });
  const height =
    MARGIN * 2 +
    TITLE_HEIGHT +
    HEADER_HEIGHT +
    laidOut.reduce((total, row) => total + row.rowHeight, 0);
  return { width: WIDTH, height, scale: SCALE, rows: laidOut };
}

export function drawPairingsRoundImage(
  context: PairingsImageContext,
  layout: ReturnType<typeof layoutPairingsRoundImage>,
  title: Readonly<{ tournamentName: string; roundNumber: number }>
) {
  context.scale(layout.scale, layout.scale);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, layout.width, layout.height);
  context.fillStyle = "#000000";
  context.strokeStyle = "#000000";
  context.lineWidth = 2;

  context.font = "700 40px Arial";
  context.fillText(title.tournamentName, MARGIN, MARGIN + 40);
  context.font = "700 30px Arial";
  context.fillText(`Round ${title.roundNumber} Pairings`, MARGIN, MARGIN + 82);

  let y = MARGIN + TITLE_HEIGHT;
  let x = MARGIN;
  context.font = "700 22px Arial";
  PAIRINGS_IMAGE_COLUMNS.forEach((column) => {
    context.strokeRect(x, y, column.width, HEADER_HEIGHT);
    context.fillText(column.label, x + 14, y + 36);
    x += column.width;
  });

  y += HEADER_HEIGHT;
  context.font = "26px Arial";
  layout.rows.forEach((row) => {
    x = MARGIN;
    row.lines.forEach((cellLines, index) => {
      const column = PAIRINGS_IMAGE_COLUMNS[index];
      context.strokeRect(x, y, column.width, row.rowHeight);
      cellLines.forEach((line, lineIndex) => {
        context.fillText(line, x + 14, y + 34 + lineIndex * LINE_HEIGHT);
      });
      x += column.width;
    });
    y += row.rowHeight;
  });
}

// Browser-only: draws the round and starts the PNG download. Returns false when
// a canvas context is unavailable.
export function downloadPairingsRoundImage(
  input: Readonly<{
    tournamentName: string;
    roundNumber: number;
    rows: readonly PairingsImageRow[];
  }>
) {
  const canvas = document.createElement("canvas");
  const measure = canvas.getContext("2d");
  if (!measure) return false;
  const layout = layoutPairingsRoundImage(measure, input.rows);
  canvas.width = layout.width * layout.scale;
  canvas.height = layout.height * layout.scale;
  canvas.style.width = `${layout.width}px`;
  canvas.style.height = `${layout.height}px`;
  const context = canvas.getContext("2d");
  if (!context) return false;
  drawPairingsRoundImage(context, layout, input);
  const link = document.createElement("a");
  link.download = pairingsRoundImageFilename(input.tournamentName, input.roundNumber);
  link.href = canvas.toDataURL("image/png");
  link.click();
  return true;
}
