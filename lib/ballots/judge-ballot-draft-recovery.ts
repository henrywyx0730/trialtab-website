import type { AwardField, ScoreField } from "./judge-ballot-portal";

// Device-local recovery of unsaved Judge Ballot edits (scores, category
// comments, award nominations, General Comments).
//
// - One entry per signed-in user × tournament × pairing; the stored record
//   repeats those identifiers and is ignored unless all of them match.
// - The record names the Ballot and the server revision it was edited from.
//   It is applied automatically only when the server still holds exactly that
//   revision; otherwise it is offered, never applied over newer saved data.
// - Entries of any other user are removed when a user signs in on the device,
//   and every entry expires after RECOVERY_TTL_MS.
// - Nothing here talks to the server or changes scoring.

const PREFIX = "trialtab:judge-ballot-draft:v1:";
export const RECOVERY_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

// This device's persistent storage, or null when unavailable (server render,
// disabled storage). Holds Ballot draft text only, never session authority.
export function browserRecoveryStorage(): RecoveryStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export type RecoveryIdentity = Readonly<{
  userId: string;
  tournamentId: string;
  pairingId: string;
}>;

export type RecoveryContent = Readonly<{
  scores: readonly Readonly<{ key: string; value: string; comment: string }>[];
  awards: readonly AwardField[];
  generalComments: string;
}>;

export type RecoveryDraft = RecoveryIdentity &
  Readonly<{
    version: 1;
    ballotId: string | null;
    baseRevision: number | null;
    savedAt: number;
    content: RecoveryContent;
  }>;

export type RecoveryDecision = "APPLY" | "OFFER" | "DISCARD";

export function recoveryKey(identity: RecoveryIdentity) {
  return `${PREFIX}${encodeURIComponent(identity.userId)}:${encodeURIComponent(
    identity.tournamentId
  )}:${encodeURIComponent(identity.pairingId)}`;
}

export function recoveryContent(
  scoreFields: readonly ScoreField[],
  awardFields: readonly AwardField[],
  generalComments: string
): RecoveryContent {
  return {
    scores: scoreFields.map((field) => ({ key: field.key, value: field.value, comment: field.comment })),
    awards: awardFields.map((award) => ({ ...award })),
    generalComments,
  };
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseContent(value: unknown): RecoveryContent | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.scores) || !Array.isArray(record.awards) || !isString(record.generalComments)) {
    return null;
  }
  const scores = [];
  for (const item of record.scores) {
    if (typeof item !== "object" || item === null) return null;
    const score = item as Record<string, unknown>;
    if (!isString(score.key) || !isString(score.value) || !isString(score.comment)) return null;
    scores.push({ key: score.key, value: score.value, comment: score.comment });
  }
  const awards: AwardField[] = [];
  for (const item of record.awards) {
    if (typeof item !== "object" || item === null) return null;
    const award = item as Record<string, unknown>;
    if (
      !isString(award.key) ||
      (award.category !== "attorney" && award.category !== "witness") ||
      typeof award.rank !== "number" ||
      (award.side !== "" && award.side !== "P" && award.side !== "D") ||
      !isString(award.studentName)
    ) {
      return null;
    }
    awards.push({
      key: award.key,
      category: award.category,
      rank: award.rank,
      side: award.side,
      studentName: award.studentName,
    });
  }
  return { scores, awards, generalComments: record.generalComments };
}

function parseDraft(raw: string | null): RecoveryDraft | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const content = parseContent(record.content);
  if (
    record.version !== 1 ||
    !isString(record.userId) ||
    !isString(record.tournamentId) ||
    !isString(record.pairingId) ||
    !(record.ballotId === null || isString(record.ballotId)) ||
    !(record.baseRevision === null || typeof record.baseRevision === "number") ||
    typeof record.savedAt !== "number" ||
    !content
  ) {
    return null;
  }
  return {
    version: 1,
    userId: record.userId,
    tournamentId: record.tournamentId,
    pairingId: record.pairingId,
    ballotId: record.ballotId as string | null,
    baseRevision: record.baseRevision as number | null,
    savedAt: record.savedAt,
    content,
  };
}

export function writeRecoveryDraft(storage: RecoveryStorage, draft: RecoveryDraft) {
  try {
    storage.setItem(recoveryKey(draft), JSON.stringify(draft));
    return true;
  } catch {
    // Storage full or unavailable (private browsing): recovery is best-effort.
    return false;
  }
}

export function readRecoveryDraft(
  storage: RecoveryStorage,
  identity: RecoveryIdentity,
  now: number
): RecoveryDraft | null {
  let raw: string | null;
  try {
    raw = storage.getItem(recoveryKey(identity));
  } catch {
    return null;
  }
  const draft = parseDraft(raw);
  if (
    !draft ||
    draft.userId !== identity.userId ||
    draft.tournamentId !== identity.tournamentId ||
    draft.pairingId !== identity.pairingId ||
    now - draft.savedAt > RECOVERY_TTL_MS
  ) {
    if (raw !== null) clearRecoveryDraft(storage, identity);
    return null;
  }
  return draft;
}

export function clearRecoveryDraft(storage: RecoveryStorage, identity: RecoveryIdentity) {
  try {
    storage.removeItem(recoveryKey(identity));
  } catch {
    // Ignore unavailable storage.
  }
}

// Removes every recovery entry that belongs to another user, is expired, or
// is unreadable. Called when a user signs in on this device.
export function purgeRecoveryDrafts(storage: RecoveryStorage, keepUserId: string | null, now: number) {
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      const draft = parseDraft(storage.getItem(key));
      if (!draft || draft.userId !== keepUserId || now - draft.savedAt > RECOVERY_TTL_MS) {
        storage.removeItem(key);
      }
    }
  } catch {
    // Ignore unavailable storage.
  }
}

export function classifyRecovery(
  draft: RecoveryDraft,
  server: Readonly<{ ballotId: string | null; revisionNumber: number | null; submitted: boolean }>,
  // false after the Judge reloads on purpose: the saved Ballot is shown and the
  // device copy is offered, so a reload never silently re-applies or loses it.
  options: Readonly<{ applyAutomatically?: boolean }> = {}
): RecoveryDecision {
  if (server.submitted) return "DISCARD";
  if (
    options.applyAutomatically !== false &&
    draft.ballotId === server.ballotId &&
    draft.baseRevision === server.revisionNumber
  ) {
    return "APPLY";
  }
  return "OFFER";
}

// Applies recovered values onto freshly built fields. Fields are matched by
// key; participant names and labels always come from the current server data.
export function applyRecoveryContent(
  scoreFields: readonly ScoreField[],
  awardFields: readonly AwardField[],
  content: RecoveryContent
) {
  const scores = new Map(content.scores.map((score) => [score.key, score]));
  const awards = new Map(content.awards.map((award) => [award.key, award]));
  return {
    scoreFields: scoreFields.map((field) => {
      const saved = scores.get(field.key);
      return saved ? { ...field, value: saved.value, comment: saved.comment } : field;
    }),
    awardFields: awardFields.map((award) => {
      const saved = awards.get(award.key);
      return saved ? { ...award, side: saved.side, studentName: saved.studentName } : award;
    }),
    generalComments: content.generalComments,
  };
}
