// Team roster rules shared by the ADMIN Teams page and the server. Pure functions: no database,
// no network, no browser APIs. Team members are participants (students), never Judges.
//
// Fields come from the existing TeamMember model only: name, preferredRole, sidePreference,
// characterName and notes. A role or side is never inferred: an unspecified value stays null.

export const TEAM_MEMBER_LIMITS = Object.freeze({
  nameLength: 120,
  characterNameLength: 120,
  notesLength: 500,
  importRows: 500,
});

export const TEAM_MEMBER_ROLES = ["Attorney", "Witness", "Both"] as const;
export type TeamMemberRole = (typeof TEAM_MEMBER_ROLES)[number];
export const TEAM_MEMBER_SIDES = ["P", "D", "Either"] as const;
export type TeamMemberSide = (typeof TEAM_MEMBER_SIDES)[number];

export type TeamMemberFields = Readonly<{
  name: string;
  preferredRole: TeamMemberRole | null;
  sidePreference: TeamMemberSide | null;
  characterName: string | null;
  notes: string | null;
}>;

export type TeamMemberFieldProblem =
  | "NAME_REQUIRED"
  | "NAME_TOO_LONG"
  | "INVALID_ROLE"
  | "INVALID_SIDE"
  | "CHARACTER_NAME_TOO_LONG"
  | "NOTES_TOO_LONG"
  | "INVALID_VALUE";

// Collapses whitespace and trims; keeps every other character (including Chinese) as typed.
export function cleanText(value: string) {
  return value.replace(/\s+/gu, " ").trim();
}

function optionalText(value: unknown, limit: number, problem: TeamMemberFieldProblem) {
  if (value === undefined || value === null) return { value: null } as const;
  if (typeof value !== "string") return { problem: "INVALID_VALUE" as const };
  const cleaned = cleanText(value);
  if (cleaned.length > limit) return { problem };
  return { value: cleaned || null } as const;
}

function optionalChoice<T extends string>(value: unknown, choices: readonly T[], problem: TeamMemberFieldProblem) {
  if (value === undefined || value === null || value === "") return { value: null } as const;
  if (typeof value !== "string") return { problem: "INVALID_VALUE" as const };
  const match = choices.find((choice) => choice === value);
  return match ? ({ value: match } as const) : { problem };
}

// Validates member fields from an untrusted body. Notes keep their line breaks.
export function readTeamMemberFields(input: Record<string, unknown>):
  | Readonly<{ ok: true; fields: TeamMemberFields }>
  | Readonly<{ ok: false; problem: TeamMemberFieldProblem }> {
  if (typeof input.name !== "string") return { ok: false, problem: "NAME_REQUIRED" };
  const name = cleanText(input.name);
  if (!name) return { ok: false, problem: "NAME_REQUIRED" };
  if (name.length > TEAM_MEMBER_LIMITS.nameLength) return { ok: false, problem: "NAME_TOO_LONG" };
  const role = optionalChoice(input.preferredRole, TEAM_MEMBER_ROLES, "INVALID_ROLE");
  if ("problem" in role) return { ok: false, problem: role.problem! };
  const side = optionalChoice(input.sidePreference, TEAM_MEMBER_SIDES, "INVALID_SIDE");
  if ("problem" in side) return { ok: false, problem: side.problem! };
  const character = optionalText(input.characterName, TEAM_MEMBER_LIMITS.characterNameLength, "CHARACTER_NAME_TOO_LONG");
  if ("problem" in character) return { ok: false, problem: character.problem! };
  let notes: string | null = null;
  if (input.notes !== undefined && input.notes !== null) {
    if (typeof input.notes !== "string") return { ok: false, problem: "INVALID_VALUE" };
    const trimmed = input.notes.trim();
    if (trimmed.length > TEAM_MEMBER_LIMITS.notesLength) return { ok: false, problem: "NOTES_TOO_LONG" };
    notes = trimmed || null;
  }
  return {
    ok: true,
    fields: {
      name,
      preferredRole: role.value,
      sidePreference: side.value,
      characterName: character.value,
      notes,
    },
  };
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

export function nameKey(name: string | null | undefined) {
  return cleanText(name ?? "").normalize("NFKC").toLocaleLowerCase("en-US");
}

// "Alex Chen (陈同学)" -> keys for the whole name and for each part, so an existing member
// stored as either part (or as the combined form) is recognized as the same person.
export function memberNameKeys(name: string) {
  const keys = new Set<string>();
  const whole = nameKey(name);
  if (whole) keys.add(whole);
  const combined = /^(.+?)\s*[(（]\s*([^()（）]+?)\s*[)）]$/u.exec(cleanText(name));
  if (combined) {
    for (const part of [combined[1], combined[2]]) {
      const key = nameKey(part);
      if (key) keys.add(key);
    }
  }
  return keys;
}

// How an imported participant's stored name is built from the workbook's two name columns.
export const IMPORT_NAME_FORMATS = ["ENGLISH_WITH_CHINESE", "ENGLISH", "CHINESE"] as const;
export type ImportNameFormat = (typeof IMPORT_NAME_FORMATS)[number];

export function importDisplayName(
  format: ImportNameFormat,
  englishName: string | null,
  chineseName: string | null
) {
  const english = englishName ? cleanText(englishName) : "";
  const chinese = chineseName ? cleanText(chineseName) : "";
  if (format === "ENGLISH") return english || chinese;
  if (format === "CHINESE") return chinese || english;
  if (english && chinese) return `${english} (${chinese})`;
  return english || chinese;
}

// ---------------------------------------------------------------------------
// Team labels: 一队 / 第一队 / 1队 / Team 1 / T1 / 1  ->  "1"
// ---------------------------------------------------------------------------

const CHINESE_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

function chineseNumber(text: string): number | null {
  if (!/^[零〇一二两三四五六七八九十]+$/u.test(text)) return null;
  if (text === "十") return 10;
  const tenIndex = text.indexOf("十");
  if (tenIndex === -1) {
    return text.length === 1 ? (CHINESE_DIGITS[text] ?? null) : null;
  }
  if (text.indexOf("十", tenIndex + 1) !== -1) return null;
  const tensPart = text.slice(0, tenIndex);
  const onesPart = text.slice(tenIndex + 1);
  if (tensPart.length > 1 || onesPart.length > 1) return null;
  const tens = tensPart ? CHINESE_DIGITS[tensPart] : 1;
  const ones = onesPart ? CHINESE_DIGITS[onesPart] : 0;
  if (tens === undefined || ones === undefined || tens === 0) return null;
  return tens * 10 + ones;
}

// Returns the team number a label refers to, or null when the label is not a recognizable
// team reference. Never guesses: "Team A", "一二队" or "1/2" are rejected.
export function parseTeamLabel(label: string | number | null | undefined): string | null {
  if (label === null || label === undefined) return null;
  const text = cleanText(String(label)).normalize("NFKC");
  if (!text) return null;
  const chinese = /^第?([零〇一二两三四五六七八九十]+)(?:队|組|组)$/u.exec(text);
  if (chinese) {
    const value = chineseNumber(chinese[1]);
    return value && value > 0 ? String(value) : null;
  }
  const arabic =
    /^(?:第\s*)?(\d{1,3})\s*(?:队|組|组)$/u.exec(text) ??
    /^(?:team|t)\s*#?\s*(\d{1,3})$/iu.exec(text) ??
    /^#?(\d{1,3})$/u.exec(text);
  if (arabic) {
    const value = Number(arabic[1]);
    return value > 0 ? String(value) : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Import plan
// ---------------------------------------------------------------------------

export type ImportSourceRow = Readonly<{
  rowNumber: number; // spreadsheet row (1-based) for the organizer to find it
  teamLabel: string | null;
  chineseName: string | null;
  englishName: string | null;
  preferredRole: string | null;
  sidePreference: string | null;
}>;

export type RosterSnapshotTeam = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
  members: ReadonlyArray<Readonly<{ id: string; name: string }>>;
}>;

export type ImportRowStatus =
  | "NEW" // will be created
  | "UNCHANGED" // already on this team with the same name: skipped
  | "UPDATE_AVAILABLE" // same person on this team under a different name: changed only if confirmed
  | "DUPLICATE_IN_FILE" // repeats an earlier row for the same person: skipped
  | "CONFLICT" // ambiguous: matches several members, or the same person on another team
  | "UNKNOWN_TEAM" // team label missing, unrecognized, or not a team in this tournament
  | "INVALID"; // missing names, too long, or an unrecognized role/side value

export type ImportPlanRow = Readonly<{
  rowNumber: number;
  teamLabel: string | null;
  teamNumber: string | null;
  teamId: string | null;
  chineseName: string | null;
  englishName: string | null;
  name: string | null;
  preferredRole: TeamMemberRole | null;
  sidePreference: TeamMemberSide | null;
  status: ImportRowStatus;
  existingMemberId: string | null;
  existingName: string | null;
  missing: readonly ("CHINESE_NAME" | "ENGLISH_NAME")[];
  reason: string | null;
}>;

export type ImportPlan = Readonly<{
  rows: readonly ImportPlanRow[];
  counts: Readonly<Record<ImportRowStatus, number>>;
  // Canonical text of every decision in the plan. The server hashes it so a confirmation is
  // bound to exactly what was previewed (a changed file or roster changes it).
  fingerprint: string;
}>;

function roleValue(value: string | null): TeamMemberRole | null | undefined {
  if (value === null || cleanText(value) === "") return null;
  const text = cleanText(value).toLocaleLowerCase("en-US");
  const match = TEAM_MEMBER_ROLES.find((role) => role.toLocaleLowerCase("en-US") === text);
  return match ?? undefined;
}

function sideValue(value: string | null): TeamMemberSide | null | undefined {
  if (value === null || cleanText(value) === "") return null;
  const text = cleanText(value).toLocaleLowerCase("en-US");
  const match = TEAM_MEMBER_SIDES.find((side) => side.toLocaleLowerCase("en-US") === text);
  return match ?? undefined;
}

function overlaps(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  for (const key of a) if (b.has(key)) return true;
  return false;
}

export function planRosterImport(
  rows: readonly ImportSourceRow[],
  teams: readonly RosterSnapshotTeam[],
  format: ImportNameFormat
): ImportPlan {
  const teamsByNumber = new Map(teams.map((team) => [cleanText(team.teamNumber), team]));
  const existing = teams.flatMap((team) =>
    team.members.map((member) => ({ teamId: team.id, teamNumber: team.teamNumber, member, keys: memberNameKeys(member.name) }))
  );

  type Draft = { -readonly [K in keyof ImportPlanRow]: ImportPlanRow[K] } & { keys: Set<string> };
  const drafts: Draft[] = rows.map((row) => {
    const chineseName = row.chineseName ? cleanText(row.chineseName) || null : null;
    const englishName = row.englishName ? cleanText(row.englishName) || null : null;
    const teamNumber = parseTeamLabel(row.teamLabel);
    const team = teamNumber ? teamsByNumber.get(teamNumber) : undefined;
    const name = importDisplayName(format, englishName, chineseName) || null;
    const missing: ("CHINESE_NAME" | "ENGLISH_NAME")[] = [];
    if (!chineseName) missing.push("CHINESE_NAME");
    if (!englishName) missing.push("ENGLISH_NAME");
    const keys = new Set<string>();
    for (const part of [chineseName, englishName, name]) {
      const key = nameKey(part);
      if (key) keys.add(key);
    }
    const role = roleValue(row.preferredRole);
    const side = sideValue(row.sidePreference);
    const base: Draft = {
      rowNumber: row.rowNumber,
      teamLabel: row.teamLabel ? cleanText(row.teamLabel) || null : null,
      teamNumber: team ? team.teamNumber : teamNumber,
      teamId: team?.id ?? null,
      chineseName,
      englishName,
      name,
      preferredRole: role ?? null,
      sidePreference: side ?? null,
      status: "NEW",
      existingMemberId: null,
      existingName: null,
      missing,
      reason: null,
      keys,
    };
    if (!name) return { ...base, status: "INVALID", reason: "No participant name." };
    if (name.length > TEAM_MEMBER_LIMITS.nameLength) {
      return { ...base, status: "INVALID", reason: `Name is longer than ${TEAM_MEMBER_LIMITS.nameLength} characters.` };
    }
    if (role === undefined) return { ...base, status: "INVALID", reason: "Unrecognized role; use Attorney, Witness, Both or leave it blank." };
    if (side === undefined) return { ...base, status: "INVALID", reason: "Unrecognized side; use P, D, Either or leave it blank." };
    if (!base.teamLabel) return { ...base, status: "UNKNOWN_TEAM", reason: "No team label for this row." };
    if (!teamNumber) return { ...base, status: "UNKNOWN_TEAM", reason: `"${base.teamLabel}" is not a recognizable team.` };
    if (!team) return { ...base, status: "UNKNOWN_TEAM", reason: `Team ${teamNumber} does not exist in this tournament.` };
    return base;
  });

  // Repeats inside the file: the same person twice on one team, or on two different teams.
  for (let index = 0; index < drafts.length; index += 1) {
    const row = drafts[index];
    if (row.status !== "NEW") continue;
    for (let earlier = 0; earlier < index; earlier += 1) {
      const other = drafts[earlier];
      if (!["NEW", "DUPLICATE_IN_FILE", "CONFLICT"].includes(other.status) || !overlaps(row.keys, other.keys)) continue;
      if (other.teamId === row.teamId) {
        drafts[index] = { ...row, status: "DUPLICATE_IN_FILE", reason: `Repeats row ${other.rowNumber}.` };
      } else {
        drafts[index] = { ...row, status: "CONFLICT", reason: `Also listed on Team ${other.teamNumber} (row ${other.rowNumber}).` };
        if (other.status === "NEW") {
          drafts[earlier] = { ...other, status: "CONFLICT", reason: `Also listed on Team ${row.teamNumber} (row ${row.rowNumber}).` };
        }
      }
      break;
    }
  }

  // Existing members.
  for (let index = 0; index < drafts.length; index += 1) {
    const row = drafts[index];
    if (row.status !== "NEW") continue;
    const matches = existing.filter((item) => overlaps(row.keys, item.keys));
    const elsewhere = matches.filter((item) => item.teamId !== row.teamId);
    const here = matches.filter((item) => item.teamId === row.teamId);
    if (elsewhere.length > 0) {
      drafts[index] = {
        ...row,
        status: "CONFLICT",
        reason: `Already registered on Team ${elsewhere[0].teamNumber} as ${elsewhere[0].member.name}.`,
      };
    } else if (here.length > 1) {
      drafts[index] = { ...row, status: "CONFLICT", reason: "Matches more than one member of this team." };
    } else if (here.length === 1) {
      const [match] = here;
      drafts[index] =
        match.member.name === row.name
          ? { ...row, status: "UNCHANGED", existingMemberId: match.member.id, existingName: match.member.name }
          : {
              ...row,
              status: "UPDATE_AVAILABLE",
              existingMemberId: match.member.id,
              existingName: match.member.name,
              reason: `Already on this team as ${match.member.name}.`,
            };
    }
  }

  const planRows: ImportPlanRow[] = drafts.map((draft) => {
    const { keys: _keys, ...row } = draft;
    void _keys;
    return row;
  });
  const counts = Object.fromEntries(
    (["NEW", "UNCHANGED", "UPDATE_AVAILABLE", "DUPLICATE_IN_FILE", "CONFLICT", "UNKNOWN_TEAM", "INVALID"] as const).map(
      (status) => [status, planRows.filter((row) => row.status === status).length]
    )
  ) as Record<ImportRowStatus, number>;
  const fingerprint = JSON.stringify(
    planRows.map((row) => [row.rowNumber, row.status, row.teamId, row.name, row.preferredRole, row.sidePreference, row.existingMemberId, row.existingName])
  );
  return { rows: planRows, counts, fingerprint };
}
