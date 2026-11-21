import fontkit from "@pdf-lib/fontkit";
import {
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setLineWidth,
  setStrokingColor,
  setTextRenderingMode,
  TextRenderingMode,
  type PDFFont,
  type PDFPage,
  type RGB,
} from "pdf-lib";

import {
  feedbackHeaderLines,
  NO_WRITTEN_COMMENTS,
  PARTICIPANT_NOT_RECORDED,
  type JudgeFeedbackDocument,
} from "@/lib/ballots/judge-ballot-feedback";

import { reduceTrueTypeFont, type GlyphLookup } from "./font-subset";

// Generates the participant-facing Judge feedback PDF for ONE recipient team.
// Input is a JudgeFeedbackDocument, which carries no score, total, result, or
// award field; this renderer therefore cannot print any of them. Layout
// mirrors the browser-printed feedback: header, categories with a subtle grey
// divider after each, and General Comments only when approved.

export type FeedbackFont = Readonly<{ bytes: Buffer; glyphFor: GlyphLookup }>;

const PAGE = { width: 612, height: 792 }; // US Letter
const MARGIN = { top: 54, bottom: 54, left: 54, right: 54 };
const CONTENT_WIDTH = PAGE.width - MARGIN.left - MARGIN.right;
const BLACK = rgb(0, 0, 0);
const MUTED = rgb(0.33, 0.33, 0.33);
const DIVIDER = rgb(0.78, 0.78, 0.78);

const STYLE = {
  label: { size: 8.5, leading: 12 },
  title: { size: 18, leading: 23 },
  subtitle: { size: 13, leading: 18 },
  judge: { size: 11, leading: 15 },
  detail: { size: 10, leading: 14 },
  group: { size: 9.5, leading: 13 },
  heading: { size: 10.5, leading: 15 },
  participant: { size: 9.5, leading: 13 },
  body: { size: 10, leading: 14.5 },
  running: { size: 8, leading: 11 },
} as const;

const CONTINUED = "(continued)";
const DRAFT_NOTICE = "This Ballot has not been submitted. Its feedback is not final.";

// Break opportunities: spaces, and between CJK characters.
const TOKEN = /[⺀-鿿가-힯豈-﫿︰-﹏＀-￯　-〿]|[^\s⺀-鿿가-힯豈-﫿︰-﹏＀-￯　-〿]+|[^\S\n]+/gu;

function normalize(text: string) {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ");
}

// Wraps text to the width, preserving explicit line breaks and blank lines.
export function wrapText(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  for (const paragraph of normalize(text).split("\n")) {
    let line = "";
    const tokens = paragraph.match(TOKEN) ?? [];
    for (const token of tokens) {
      const candidate = line + token;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = /^\s+$/.test(token) ? "" : token;
      // A single token wider than the line (a long URL) breaks by character.
      while (font.widthOfTextAtSize(line, size) > width) {
        let cut = line.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut -= 1;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

type Layout = {
  doc: PDFDocument;
  font: PDFFont;
  page: PDFPage;
  y: number;
  running: string;
};

function drawLine(layout: Layout, text: string, x: number, size: number, color: RGB, bold = false) {
  if (!text) return;
  if (bold) {
    // Synthetic bold (fill + thin outline): one embedded weight covers Latin,
    // Greek, and Chinese headings.
    layout.page.pushOperators(
      pushGraphicsState(),
      setTextRenderingMode(TextRenderingMode.FillAndOutline),
      setLineWidth(size * 0.035),
      setStrokingColor(color)
    );
  }
  layout.page.drawText(text, { x, y: layout.y, size, font: layout.font, color });
  if (bold) layout.page.pushOperators(popGraphicsState());
}

// " · " separators in header lines are drawn as small vector dots: this font's
// middle dot is a full-width CJK glyph that would space the line out.
const SEPARATOR = " · ";

function drawSeparated(layout: Layout, text: string, x: number, size: number, color: RGB, bold = false) {
  const parts = text.split(SEPARATOR);
  const gap = size * 0.55;
  let cursor = x;
  parts.forEach((part, index) => {
    if (index > 0) {
      layout.page.drawCircle({
        x: cursor + gap,
        y: layout.y + size * 0.3,
        size: Math.max(0.8, size * 0.085),
        color,
      });
      cursor += gap * 2;
      // Keeps the text layer readable ("Round 1 π Team 9").
      part = ` ${part}`;
      cursor -= layout.font.widthOfTextAtSize(" ", size);
    }
    drawLine(layout, part, cursor, size, color, bold);
    cursor += layout.font.widthOfTextAtSize(part, size);
  });
}

function newPage(layout: Layout) {
  layout.page = layout.doc.addPage([PAGE.width, PAGE.height]);
  layout.y = PAGE.height - MARGIN.top - STYLE.running.size;
  drawSeparated(layout, layout.running, MARGIN.left, STYLE.running.size, MUTED);
  layout.y -= STYLE.running.leading + 6;
}

function remaining(layout: Layout) {
  return layout.y - MARGIN.bottom;
}

function ensure(layout: Layout, height: number) {
  if (remaining(layout) < height) newPage(layout);
}

function divider(layout: Layout, color: RGB, thickness: number) {
  layout.page.drawLine({
    start: { x: MARGIN.left, y: layout.y },
    end: { x: PAGE.width - MARGIN.right, y: layout.y },
    thickness,
    color,
  });
}

function collectCodePoints(strings: readonly string[]) {
  const points = new Set<number>();
  for (const text of strings) {
    for (const char of normalize(text)) {
      const codePoint = char.codePointAt(0)!;
      if (codePoint >= 0x20) points.add(codePoint);
    }
  }
  return points;
}

export async function renderFeedbackPdf(
  document: JudgeFeedbackDocument,
  font: FeedbackFont,
  options: Readonly<{ now?: Date }> = {}
): Promise<Uint8Array> {
  const header = feedbackHeaderLines(document);
  const running = `${header.title} · ${header.subtitle} · Judge Feedback`;
  const strings = [
    "Judge Feedback",
    header.title,
    header.subtitle,
    header.judge,
    header.detail,
    running,
    CONTINUED,
    DRAFT_NOTICE,
    NO_WRITTEN_COMMENTS,
    PARTICIPANT_NOT_RECORDED,
    "General Comments",
    document.generalComments ?? "",
    ...document.entries.flatMap((entry) => [
      entry.group ?? "",
      entry.label,
      entry.participantName ?? "",
      entry.comment,
    ]),
  ];
  const reduced = reduceTrueTypeFont(font.bytes, collectCodePoints(strings), font.glyphFor);

  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const embedded = await pdf.embedFont(reduced, { subset: false });
  const now = options.now ?? new Date();
  // Neutral metadata only: no scores, results, or internal identifiers.
  pdf.setTitle(document.title);
  pdf.setCreator("TrialTab");
  pdf.setProducer("TrialTab");
  pdf.setCreationDate(now);
  pdf.setModificationDate(now);

  const layout: Layout = {
    doc: pdf,
    font: embedded,
    page: pdf.addPage([PAGE.width, PAGE.height]),
    y: PAGE.height - MARGIN.top,
    running,
  };

  // Header.
  layout.y -= STYLE.label.size;
  drawLine(layout, "Judge Feedback", MARGIN.left, STYLE.label.size, MUTED, true);
  layout.y -= STYLE.title.leading;
  drawLine(layout, header.title, MARGIN.left, STYLE.title.size, BLACK, true);
  layout.y -= STYLE.subtitle.leading;
  drawSeparated(layout, header.subtitle, MARGIN.left, STYLE.subtitle.size, BLACK, true);
  layout.y -= STYLE.judge.leading;
  drawLine(layout, header.judge, MARGIN.left, STYLE.judge.size, BLACK, true);
  layout.y -= STYLE.detail.leading;
  drawSeparated(layout, header.detail, MARGIN.left, STYLE.detail.size, MUTED);
  if (!document.final) {
    layout.y -= STYLE.body.leading + 2;
    drawLine(layout, DRAFT_NOTICE, MARGIN.left, STYLE.body.size, BLACK, true);
  }
  layout.y -= 9;
  divider(layout, BLACK, 1.25);
  layout.y -= 4;

  let currentGroup: string | null = null;
  for (const entry of document.entries) {
    const hasComment = entry.comment.trim() !== "";
    const lines = hasComment
      ? wrapText(entry.comment, embedded, STYLE.body.size, CONTENT_WIDTH)
      : [NO_WRITTEN_COMMENTS];
    const participant = entry.participantName ?? PARTICIPANT_NOT_RECORDED;
    const headingWidth = embedded.widthOfTextAtSize(entry.label, STYLE.heading.size);
    const participantInline =
      headingWidth + 10 + embedded.widthOfTextAtSize(participant, STYLE.participant.size) <= CONTENT_WIDTH;
    const headingHeight = STYLE.heading.leading + (participantInline ? 0 : STYLE.participant.leading);
    const groupHeight = entry.group && entry.group !== currentGroup ? STYLE.group.leading + 10 : 0;
    // Keep a heading with at least two lines of its comment (no orphans).
    const firstBlock = groupHeight + 8 + headingHeight + Math.min(lines.length, 2) * STYLE.body.leading + 8;
    ensure(layout, firstBlock);

    if (entry.group && entry.group !== currentGroup) {
      layout.y -= 10 + STYLE.group.size;
      drawLine(layout, entry.group, MARGIN.left, STYLE.group.size, MUTED, true);
      layout.y -= STYLE.group.leading - STYLE.group.size;
    }
    currentGroup = entry.group;

    layout.y -= 8 + STYLE.heading.size;
    drawLine(layout, entry.label, MARGIN.left, STYLE.heading.size, BLACK, true);
    if (participantInline) {
      drawLine(layout, participant, MARGIN.left + headingWidth + 10, STYLE.participant.size, entry.participantName ? BLACK : MUTED);
    } else {
      layout.y -= STYLE.participant.leading;
      drawLine(layout, participant, MARGIN.left, STYLE.participant.size, entry.participantName ? BLACK : MUTED);
    }
    layout.y -= STYLE.heading.leading - STYLE.heading.size;

    for (const line of lines) {
      if (remaining(layout) < STYLE.body.leading) {
        newPage(layout);
        layout.y -= STYLE.participant.size;
        drawLine(layout, `${entry.label} ${CONTINUED}`, MARGIN.left, STYLE.participant.size, MUTED);
        layout.y -= STYLE.participant.leading - STYLE.participant.size;
      }
      layout.y -= STYLE.body.leading;
      drawLine(layout, line, MARGIN.left, STYLE.body.size, hasComment ? BLACK : MUTED);
    }
    layout.y -= 8;
    divider(layout, DIVIDER, 0.75);
  }

  if (document.generalComments !== null) {
    const lines = wrapText(document.generalComments, embedded, STYLE.body.size, CONTENT_WIDTH);
    ensure(layout, 14 + STYLE.heading.leading + Math.min(lines.length, 2) * STYLE.body.leading);
    layout.y -= 14 + STYLE.heading.size;
    drawLine(layout, "General Comments", MARGIN.left, STYLE.heading.size, BLACK, true);
    layout.y -= STYLE.heading.leading - STYLE.heading.size;
    for (const line of lines) {
      if (remaining(layout) < STYLE.body.leading) {
        newPage(layout);
        layout.y -= STYLE.participant.size;
        drawLine(layout, `General Comments ${CONTINUED}`, MARGIN.left, STYLE.participant.size, MUTED);
        layout.y -= STYLE.participant.leading - STYLE.participant.size;
      }
      layout.y -= STYLE.body.leading;
      drawLine(layout, line, MARGIN.left, STYLE.body.size, BLACK);
    }
  }

  // Classic cross-reference table (no object streams) for broad viewer support.
  return pdf.save({ useObjectStreams: false });
}
