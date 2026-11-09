// NUMT Fall import source files (B.9.3): strict UTF-8 CSV parsing and
// validation. Pure functions; no database access.
//
// Issues carry only a file kind, a 1-based CSV line number, a column name and
// an allowlisted code. They never contain names, email addresses or raw rows.

import {
  InvalidAuthenticationEmailError,
  normalizeAuthenticationEmail,
} from "@/lib/identity/user-email";

export const NUMT_IMPORT_FILE_KINDS = ["teams", "participants", "judges", "pairings"] as const;
export type NumtImportFileKind = (typeof NUMT_IMPORT_FILE_KINDS)[number];

// Exact header names. Columns marked optional may be omitted or left blank.
export const NUMT_IMPORT_TEMPLATES: Readonly<
  Record<NumtImportFileKind, Readonly<{ required: readonly string[]; optional: readonly string[] }>>
> = Object.freeze({
  teams: Object.freeze({ required: Object.freeze(["team_number"]), optional: Object.freeze(["team_name"]) }),
  participants: Object.freeze({
    required: Object.freeze(["team_number", "participant_name"]),
    optional: Object.freeze(["preferred_role"]),
  }),
  judges: Object.freeze({
    required: Object.freeze(["judge_name", "invitation_email"]),
    optional: Object.freeze(["can_judge_final"]),
  }),
  pairings: Object.freeze({
    required: Object.freeze(["round", "prosecution_team_number", "defense_team_number"]),
    optional: Object.freeze([]),
  }),
});

export const NUMT_IMPORT_LIMITS = Object.freeze({
  maxFileBytes: 1024 * 1024,
  maxRows: 5000,
  teamNumberLength: 32,
  nameLength: 120,
});

export const NUMT_IMPORT_ISSUE_CODES = [
  "FILE_TOO_LARGE",
  "INVALID_UTF8",
  "INVALID_CSV",
  "EMPTY_FILE",
  "TOO_MANY_ROWS",
  "MISSING_COLUMN",
  "UNKNOWN_COLUMN",
  "DUPLICATE_COLUMN",
  "WRONG_FIELD_COUNT",
  "REQUIRED_VALUE_MISSING",
  "INVALID_VALUE",
  "DUPLICATE_TEAM",
  "DUPLICATE_PARTICIPANT",
  "DUPLICATE_JUDGE_EMAIL",
  "DUPLICATE_PAIRING",
  "UNKNOWN_TEAM",
  "SAME_TEAM_BOTH_SIDES",
  "TEAM_DOUBLE_BOOKED",
  "REMATCH",
  "ROUND_OUT_OF_RANGE",
] as const;
export type NumtImportIssueCode = (typeof NUMT_IMPORT_ISSUE_CODES)[number];

export type NumtImportIssue = Readonly<{
  file: NumtImportFileKind;
  line: number; // 1-based CSV line; 0 for whole-file issues
  column: string | null;
  code: NumtImportIssueCode;
}>;

export type ImportTeam = Readonly<{ line: number; teamNumber: string; teamName: string | null }>;
export type ImportParticipant = Readonly<{
  line: number;
  teamNumber: string;
  name: string;
  nameKey: string;
  preferredRole: "Attorney" | "Witness" | "Both" | null;
}>;
export type ImportJudge = Readonly<{
  line: number;
  name: string;
  displayEmail: string;
  normalizedEmail: string;
  canJudgeFinal: boolean;
}>;
export type ImportPairing = Readonly<{
  line: number;
  roundNumber: number;
  prosecutionTeamNumber: string;
  defenseTeamNumber: string;
}>;

export type NumtImportSource = Readonly<{
  teams: readonly ImportTeam[] | null;
  participants: readonly ImportParticipant[] | null;
  judges: readonly ImportJudge[] | null;
  pairings: readonly ImportPairing[] | null;
}>;

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

type ParsedCsv =
  | Readonly<{ ok: true; header: readonly string[]; rows: ReadonlyArray<Readonly<{ line: number; fields: readonly string[] }>> }>
  | Readonly<{ ok: false; code: NumtImportIssueCode; line: number }>;

// RFC 4180 subset: comma separator, double-quote quoting with "" escapes,
// LF or CRLF line endings, optional UTF-8 BOM. Blank lines are skipped. Any
// other C0 control character, a stray quote, or an unterminated quote fails.
export function parseNumtImportCsv(bytes: Uint8Array): ParsedCsv {
  if (bytes.byteLength > NUMT_IMPORT_LIMITS.maxFileBytes) return { ok: false, code: "FILE_TOO_LARGE", line: 0 };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, code: "INVALID_UTF8", line: 0 };
  }
  if (text.startsWith("﻿")) text = text.slice(1);

  const records: Array<{ line: number; fields: string[] }> = [];
  let field = "";
  let fields: string[] = [];
  let quoted = false;
  let fieldStarted = false;
  let line = 1;
  let recordLine = 1;
  let afterQuote = false;
  const endRecord = () => {
    fields.push(field);
    if (!(fields.length === 1 && fields[0] === "" && !fieldStarted)) {
      records.push({ line: recordLine, fields });
    }
    fields = [];
    field = "";
    fieldStarted = false;
    afterQuote = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    const code = character.charCodeAt(0);
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
        continue;
      }
      if (character === "\r" || character === "\n") {
        return { ok: false, code: "INVALID_CSV", line }; // no multi-line fields
      }
      if (code < 0x20 || code === 0x7f) return { ok: false, code: "INVALID_CSV", line };
      field += character;
      continue;
    }
    if (character === ",") {
      fields.push(field);
      field = "";
      fieldStarted = true;
      afterQuote = false;
      continue;
    }
    if (character === "\r" && text[index + 1] === "\n") continue;
    if (character === "\n") {
      endRecord();
      line += 1;
      recordLine = line;
      continue;
    }
    if (character === '"') {
      if (field.length > 0 || afterQuote) return { ok: false, code: "INVALID_CSV", line };
      quoted = true;
      fieldStarted = true;
      continue;
    }
    if (afterQuote) return { ok: false, code: "INVALID_CSV", line };
    if (code < 0x20 || code === 0x7f) return { ok: false, code: "INVALID_CSV", line };
    field += character;
    fieldStarted = true;
  }
  if (quoted) return { ok: false, code: "INVALID_CSV", line };
  if (field.length > 0 || fields.length > 0 || fieldStarted) endRecord();

  if (records.length === 0) return { ok: false, code: "EMPTY_FILE", line: 0 };
  const [header, ...rows] = records;
  if (rows.length > NUMT_IMPORT_LIMITS.maxRows) return { ok: false, code: "TOO_MANY_ROWS", line: 0 };
  return {
    ok: true,
    header: header!.fields.map((name) => name.trim()),
    rows,
  };
}

// ---------------------------------------------------------------------------
// Value normalization (mirrors the application's write paths)
// ---------------------------------------------------------------------------

const TEAM_NUMBER = /^[A-Za-z0-9](?:[A-Za-z0-9 _.-]*[A-Za-z0-9])?$/u;

// Team numbers are trimmed exactly as POST /api/teams does (requiredTeamNumber)
// and additionally bounded to a conservative character set.
export function normalizeImportTeamNumber(value: string): string | null {
  const text = value.trim();
  if (!text || text.length > NUMT_IMPORT_LIMITS.teamNumberLength || !TEAM_NUMBER.test(text)) return null;
  return text;
}

// Display names: NFC, trimmed, internal whitespace collapsed. The comparison
// key is case-insensitive so "Ada Smith" and "ada  smith" are one person.
export function normalizeImportName(value: string): string | null {
  const text = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (!text || text.length > NUMT_IMPORT_LIMITS.nameLength) return null;
  return text;
}

export function importNameKey(name: string) {
  return name.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
}

const ROLES = new Map([
  ["attorney", "Attorney"],
  ["witness", "Witness"],
  ["both", "Both"],
] as const);

const BOOLEAN_VALUES = new Map([
  ["yes", true], ["y", true], ["true", true], ["1", true],
  ["no", false], ["n", false], ["false", false], ["0", false],
]);

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Collector = { issues: NumtImportIssue[] };

function issue(collector: Collector, file: NumtImportFileKind, line: number, column: string | null, code: NumtImportIssueCode) {
  collector.issues.push(Object.freeze({ file, line, column, code }));
}

function readTable(
  collector: Collector,
  file: NumtImportFileKind,
  bytes: Uint8Array
): Array<{ line: number; values: Record<string, string> }> | null {
  const parsed = parseNumtImportCsv(bytes);
  if (!parsed.ok) {
    issue(collector, file, parsed.line, null, parsed.code);
    return null;
  }
  const template = NUMT_IMPORT_TEMPLATES[file];
  const allowed = new Set([...template.required, ...template.optional]);
  const seen = new Set<string>();
  let headerValid = true;
  for (const name of parsed.header) {
    if (seen.has(name)) { issue(collector, file, 1, name, "DUPLICATE_COLUMN"); headerValid = false; }
    seen.add(name);
    if (!allowed.has(name)) { issue(collector, file, 1, name, "UNKNOWN_COLUMN"); headerValid = false; }
  }
  for (const name of template.required) {
    if (!seen.has(name)) { issue(collector, file, 1, name, "MISSING_COLUMN"); headerValid = false; }
  }
  if (!headerValid) return null;
  const rows: Array<{ line: number; values: Record<string, string> }> = [];
  for (const row of parsed.rows) {
    if (row.fields.length !== parsed.header.length) {
      issue(collector, file, row.line, null, "WRONG_FIELD_COUNT");
      continue;
    }
    const values: Record<string, string> = {};
    parsed.header.forEach((name, index) => { values[name] = row.fields[index]!; });
    rows.push({ line: row.line, values });
  }
  return rows;
}

export type NumtImportSourceFiles = Partial<Record<NumtImportFileKind, Uint8Array>>;

export type NumtImportValidation =
  | Readonly<{ ok: true; source: NumtImportSource }>
  | Readonly<{ ok: false; issues: readonly NumtImportIssue[] }>;

// Validates the files against each other and against `existingTeamNumbers`
// (team numbers already in the target tournament) and `rounds`. Database
// conflicts (existing rows that differ) are decided later by the planner.
export function validateNumtImportSource(
  files: NumtImportSourceFiles,
  context: Readonly<{ rounds: number; existingTeamNumbers: ReadonlySet<string> }>
): NumtImportValidation {
  const collector: Collector = { issues: [] };

  let teams: ImportTeam[] | null = null;
  if (files.teams) {
    const rows = readTable(collector, "teams", files.teams);
    if (rows) {
      teams = [];
      const numbers = new Set<string>();
      for (const { line, values } of rows) {
        const teamNumber = normalizeImportTeamNumber(values.team_number ?? "");
        if (!values.team_number?.trim()) { issue(collector, "teams", line, "team_number", "REQUIRED_VALUE_MISSING"); continue; }
        if (!teamNumber) { issue(collector, "teams", line, "team_number", "INVALID_VALUE"); continue; }
        const rawName = values.team_name ?? "";
        const teamName = rawName.trim() ? normalizeImportName(rawName) : null;
        if (rawName.trim() && !teamName) { issue(collector, "teams", line, "team_name", "INVALID_VALUE"); continue; }
        if (numbers.has(teamNumber)) { issue(collector, "teams", line, "team_number", "DUPLICATE_TEAM"); continue; }
        numbers.add(teamNumber);
        teams.push(Object.freeze({ line, teamNumber, teamName }));
      }
    }
  }

  const knownTeams = new Set<string>([...context.existingTeamNumbers, ...(teams ?? []).map((team) => team.teamNumber)]);

  let participants: ImportParticipant[] | null = null;
  if (files.participants) {
    const rows = readTable(collector, "participants", files.participants);
    if (rows) {
      participants = [];
      const keys = new Set<string>();
      for (const { line, values } of rows) {
        if (!values.team_number?.trim()) { issue(collector, "participants", line, "team_number", "REQUIRED_VALUE_MISSING"); continue; }
        const teamNumber = normalizeImportTeamNumber(values.team_number);
        if (!teamNumber) { issue(collector, "participants", line, "team_number", "INVALID_VALUE"); continue; }
        if (!knownTeams.has(teamNumber)) { issue(collector, "participants", line, "team_number", "UNKNOWN_TEAM"); continue; }
        if (!values.participant_name?.trim()) { issue(collector, "participants", line, "participant_name", "REQUIRED_VALUE_MISSING"); continue; }
        const name = normalizeImportName(values.participant_name);
        if (!name) { issue(collector, "participants", line, "participant_name", "INVALID_VALUE"); continue; }
        const rawRole = (values.preferred_role ?? "").trim().toLowerCase();
        const preferredRole = rawRole ? ROLES.get(rawRole as "attorney") ?? undefined : null;
        if (preferredRole === undefined) { issue(collector, "participants", line, "preferred_role", "INVALID_VALUE"); continue; }
        const nameKey = importNameKey(name);
        const key = `${teamNumber}\u0000${nameKey}`;
        if (keys.has(key)) { issue(collector, "participants", line, "participant_name", "DUPLICATE_PARTICIPANT"); continue; }
        keys.add(key);
        participants.push(Object.freeze({ line, teamNumber, name, nameKey, preferredRole }));
      }
    }
  }

  let judges: ImportJudge[] | null = null;
  if (files.judges) {
    const rows = readTable(collector, "judges", files.judges);
    if (rows) {
      judges = [];
      const emails = new Set<string>();
      for (const { line, values } of rows) {
        if (!values.judge_name?.trim()) { issue(collector, "judges", line, "judge_name", "REQUIRED_VALUE_MISSING"); continue; }
        const name = normalizeImportName(values.judge_name);
        if (!name) { issue(collector, "judges", line, "judge_name", "INVALID_VALUE"); continue; }
        if (!values.invitation_email?.trim()) { issue(collector, "judges", line, "invitation_email", "REQUIRED_VALUE_MISSING"); continue; }
        let email: { displayEmail: string; normalizedEmail: string };
        try {
          email = normalizeAuthenticationEmail(values.invitation_email);
        } catch (error) {
          if (!(error instanceof InvalidAuthenticationEmailError)) throw error;
          issue(collector, "judges", line, "invitation_email", "INVALID_VALUE");
          continue;
        }
        const rawFinal = (values.can_judge_final ?? "").trim().toLowerCase();
        const canJudgeFinal = rawFinal ? BOOLEAN_VALUES.get(rawFinal) : true;
        if (canJudgeFinal === undefined) { issue(collector, "judges", line, "can_judge_final", "INVALID_VALUE"); continue; }
        if (emails.has(email.normalizedEmail)) { issue(collector, "judges", line, "invitation_email", "DUPLICATE_JUDGE_EMAIL"); continue; }
        emails.add(email.normalizedEmail);
        judges.push(Object.freeze({ line, name, displayEmail: email.displayEmail, normalizedEmail: email.normalizedEmail, canJudgeFinal }));
      }
    }
  }

  let pairings: ImportPairing[] | null = null;
  if (files.pairings) {
    const rows = readTable(collector, "pairings", files.pairings);
    if (rows) {
      pairings = [];
      const booked = new Set<string>();
      const matchups = new Set<string>();
      for (const { line, values } of rows) {
        const roundText = (values.round ?? "").trim();
        if (!roundText) { issue(collector, "pairings", line, "round", "REQUIRED_VALUE_MISSING"); continue; }
        if (!/^[1-9][0-9]{0,2}$/u.test(roundText)) { issue(collector, "pairings", line, "round", "INVALID_VALUE"); continue; }
        const roundNumber = Number(roundText);
        if (roundNumber > context.rounds) { issue(collector, "pairings", line, "round", "ROUND_OUT_OF_RANGE"); continue; }
        const sides: Array<[string, string]> = [["prosecution_team_number", values.prosecution_team_number ?? ""], ["defense_team_number", values.defense_team_number ?? ""]];
        const numbers: string[] = [];
        let valid = true;
        for (const [column, raw] of sides) {
          if (!raw.trim()) { issue(collector, "pairings", line, column, "REQUIRED_VALUE_MISSING"); valid = false; break; }
          const teamNumber = normalizeImportTeamNumber(raw);
          if (!teamNumber) { issue(collector, "pairings", line, column, "INVALID_VALUE"); valid = false; break; }
          if (!knownTeams.has(teamNumber)) { issue(collector, "pairings", line, column, "UNKNOWN_TEAM"); valid = false; break; }
          numbers.push(teamNumber);
        }
        if (!valid) continue;
        const [prosecutionTeamNumber, defenseTeamNumber] = numbers as [string, string];
        if (prosecutionTeamNumber === defenseTeamNumber) { issue(collector, "pairings", line, null, "SAME_TEAM_BOTH_SIDES"); continue; }
        const matchup = [prosecutionTeamNumber, defenseTeamNumber].sort().join("\u0000");
        if (matchups.has(matchup)) {
          const sameRound = pairings.some((pairing) => pairing.roundNumber === roundNumber && [pairing.prosecutionTeamNumber, pairing.defenseTeamNumber].sort().join("\u0000") === matchup);
          issue(collector, "pairings", line, null, sameRound ? "DUPLICATE_PAIRING" : "REMATCH");
          continue;
        }
        if (booked.has(`${roundNumber}\u0000${prosecutionTeamNumber}`) || booked.has(`${roundNumber}\u0000${defenseTeamNumber}`)) {
          issue(collector, "pairings", line, null, "TEAM_DOUBLE_BOOKED");
          continue;
        }
        booked.add(`${roundNumber}\u0000${prosecutionTeamNumber}`);
        booked.add(`${roundNumber}\u0000${defenseTeamNumber}`);
        matchups.add(matchup);
        pairings.push(Object.freeze({ line, roundNumber, prosecutionTeamNumber, defenseTeamNumber }));
      }
    }
  }

  if (collector.issues.length > 0) {
    return { ok: false, issues: Object.freeze([...collector.issues].sort((a, b) =>
      NUMT_IMPORT_FILE_KINDS.indexOf(a.file) - NUMT_IMPORT_FILE_KINDS.indexOf(b.file) || a.line - b.line
    )) };
  }
  return {
    ok: true,
    source: Object.freeze({
      teams: teams && Object.freeze(teams),
      participants: participants && Object.freeze(participants),
      judges: judges && Object.freeze(judges),
      pairings: pairings && Object.freeze(pairings),
    }),
  };
}
