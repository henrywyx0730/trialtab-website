// Reads an organizer registration workbook (.xlsx) or a CSV into import rows. Runs in the ADMIN's
// browser with a lazily loaded SheetJS module, so the server never parses uploaded spreadsheets;
// the server re-validates every row it receives.
//
// Supported layout (the NUMT 2026 Fall "学员信息表"): one header row with 队伍 (team), 中文名
// (Chinese name) and 证书姓名 (certificate/English name), plus columns that TrialTab does not
// store (gender, school, graduation year, English level, experience), which are ignored. A team
// label may span its members' rows as a merged cell; it is read from the merged range only and
// is never carried forward to rows outside it.

import type * as XLSXModule from "xlsx";

import { cleanText, TEAM_MEMBER_LIMITS, type ImportSourceRow } from "./team-roster";

type Xlsx = Pick<typeof XLSXModule, "read" | "utils">;

export const ROSTER_FILE_MAX_BYTES = 2 * 1024 * 1024;

type ColumnKind = "team" | "chinese" | "english" | "role" | "side";

// Header names are compared without spaces, underscores, punctuation or case.
const HEADER_ALIASES: Readonly<Record<ColumnKind, readonly string[]>> = {
  team: ["队伍", "队名", "队", "队号", "组别", "team", "teamnumber", "teamno"],
  chinese: ["中文名", "中文姓名", "姓名", "chinesename"],
  english: ["证书姓名", "英文名", "英文姓名", "certificatename", "englishname", "participantname", "name"],
  role: ["preferredrole", "role", "角色", "意向角色"],
  side: ["sidepreference", "side", "方向偏好"],
};

function headerKey(value: unknown) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[\s_\-:：()（）]/gu, "");
}

export type RosterFileProblem =
  | "FILE_TOO_LARGE"
  | "UNREADABLE_FILE"
  | "NO_HEADER_ROW"
  | "MISSING_TEAM_COLUMN"
  | "MISSING_NAME_COLUMN"
  | "AMBIGUOUS_COLUMNS"
  | "MULTIPLE_SHEETS"
  | "NO_PARTICIPANTS"
  | "TOO_MANY_ROWS";

export type RosterFileResult =
  | Readonly<{
      ok: true;
      sheetName: string;
      headerRow: number;
      columns: Readonly<Partial<Record<ColumnKind, string>>>;
      ignoredColumns: readonly string[];
      blankRows: number;
      rows: readonly ImportSourceRow[];
    }>
  | Readonly<{ ok: false; problem: RosterFileProblem; detail?: string }>;

type Header = Readonly<{ row: number; columns: Partial<Record<ColumnKind, number>>; ignored: string[]; labels: string[] }>;

function findHeader(grid: readonly (readonly unknown[])[]): Header | "AMBIGUOUS" | null {
  for (let row = 0; row < Math.min(grid.length, 10); row += 1) {
    const cells = grid[row] ?? [];
    const columns: Partial<Record<ColumnKind, number>> = {};
    const ignored: string[] = [];
    let ambiguous = false;
    cells.forEach((cell, column) => {
      const key = headerKey(cell);
      if (!key) return;
      const kind = (Object.keys(HEADER_ALIASES) as ColumnKind[]).find((candidate) =>
        HEADER_ALIASES[candidate].includes(key)
      );
      if (!kind) {
        ignored.push(cleanText(String(cell)));
      } else if (columns[kind] !== undefined) {
        ambiguous = true;
      } else {
        columns[kind] = column;
      }
    });
    if (columns.team !== undefined && (columns.chinese !== undefined || columns.english !== undefined)) {
      return ambiguous ? "AMBIGUOUS" : { row, columns, ignored, labels: cells.map((cell) => cleanText(String(cell ?? ""))) };
    }
  }
  return null;
}

function cellText(value: unknown) {
  if (value === null || value === undefined) return null;
  const text = cleanText(String(value));
  return text || null;
}

export function readRosterFile(xlsx: Xlsx, bytes: ArrayBuffer, fileName: string): RosterFileResult {
  if (bytes.byteLength > ROSTER_FILE_MAX_BYTES) return { ok: false, problem: "FILE_TOO_LARGE" };
  let workbook: XLSXModule.WorkBook;
  try {
    workbook = /\.csv$/iu.test(fileName)
      ? xlsx.read(new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/u, ""), {
          type: "string",
          raw: true,
        })
      : xlsx.read(bytes, { type: "array", cellFormula: false, cellHTML: false });
  } catch {
    return { ok: false, problem: "UNREADABLE_FILE" };
  }

  const candidates: Array<{ sheetName: string; sheet: XLSXModule.WorkSheet; grid: unknown[][]; header: Header }> = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const grid = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: false, blankrows: true });
    const header = findHeader(grid);
    if (header === "AMBIGUOUS") return { ok: false, problem: "AMBIGUOUS_COLUMNS", detail: sheetName };
    if (header) candidates.push({ sheetName, sheet, grid, header });
  }
  if (candidates.length === 0) {
    return { ok: false, problem: "NO_HEADER_ROW" };
  }
  if (candidates.length > 1) {
    return { ok: false, problem: "MULTIPLE_SHEETS", detail: candidates.map(({ sheetName }) => sheetName).join(", ") };
  }
  const [{ sheetName, sheet, grid, header }] = candidates;
  const { columns } = header;
  if (columns.team === undefined) return { ok: false, problem: "MISSING_TEAM_COLUMN" };
  if (columns.chinese === undefined && columns.english === undefined) {
    return { ok: false, problem: "MISSING_NAME_COLUMN" };
  }
  const merges = sheet["!merges"] ?? [];
  const teamColumn = columns.team;

  // A team cell left empty takes its value only from a merged range that covers it.
  function teamLabel(row: number) {
    const own = cellText(grid[row]?.[teamColumn]);
    if (own) return own;
    const merge = merges.find(
      (range) => range.s.c <= teamColumn && range.e.c >= teamColumn && range.s.r <= row && range.e.r >= row
    );
    return merge ? cellText(grid[merge.s.r]?.[merge.s.c]) : null;
  }

  const rows: ImportSourceRow[] = [];
  let blankRows = 0;
  for (let row = header.row + 1; row < grid.length; row += 1) {
    const cells = grid[row] ?? [];
    const read = (kind: ColumnKind) => (columns[kind] === undefined ? null : cellText(cells[columns[kind]!]));
    const chineseName = read("chinese");
    const englishName = read("english");
    const preferredRole = read("role");
    const sidePreference = read("side");
    if (!chineseName && !englishName && !preferredRole && !sidePreference) {
      blankRows += 1;
      continue;
    }
    rows.push({
      rowNumber: row + 1,
      teamLabel: teamLabel(row),
      chineseName,
      englishName,
      preferredRole,
      sidePreference,
    });
    if (rows.length > TEAM_MEMBER_LIMITS.importRows) return { ok: false, problem: "TOO_MANY_ROWS" };
  }
  if (rows.length === 0) return { ok: false, problem: "NO_PARTICIPANTS" };

  const label = (kind: ColumnKind) => (columns[kind] === undefined ? undefined : header.labels[columns[kind]!]);
  return {
    ok: true,
    sheetName,
    headerRow: header.row + 1,
    columns: Object.fromEntries(
      (Object.keys(HEADER_ALIASES) as ColumnKind[]).flatMap((kind) => (label(kind) ? [[kind, label(kind)!]] : []))
    ),
    ignoredColumns: header.ignored,
    blankRows,
    rows,
  };
}

export function rosterFileProblemMessage(problem: RosterFileProblem, detail?: string) {
  switch (problem) {
    case "FILE_TOO_LARGE":
      return "The file is larger than 2 MB.";
    case "UNREADABLE_FILE":
      return "TrialTab could not read this file. Use an .xlsx workbook or a UTF-8 CSV.";
    case "NO_HEADER_ROW":
      return "No header row found. The first rows must name a team column (队伍 / Team) and a name column (中文名, 证书姓名 or Name).";
    case "MISSING_TEAM_COLUMN":
      return "No team column (队伍 / Team) was found.";
    case "MISSING_NAME_COLUMN":
      return "No participant name column (中文名, 证书姓名 or Name) was found.";
    case "AMBIGUOUS_COLUMNS":
      return `Two columns have the same meaning${detail ? ` on sheet "${detail}"` : ""}. Remove the extra column and try again.`;
    case "MULTIPLE_SHEETS":
      return `More than one sheet looks like a roster (${detail}). Keep only the roster sheet and try again.`;
    case "NO_PARTICIPANTS":
      return "The file has no participant rows.";
    case "TOO_MANY_ROWS":
      return `The file has more than ${TEAM_MEMBER_LIMITS.importRows} participant rows.`;
  }
}
