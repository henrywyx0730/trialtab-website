import assert from "node:assert/strict";
import test from "node:test";

import {
  applyRecoveryContent,
  classifyRecovery,
  clearRecoveryDraft,
  purgeRecoveryDrafts,
  readRecoveryDraft,
  recoveryContent,
  recoveryKey,
  RECOVERY_TTL_MS,
  writeRecoveryDraft,
  type RecoveryDraft,
  type RecoveryStorage,
} from "../lib/ballots/judge-ballot-draft-recovery";
import { buildAwardFields, buildScoreFields } from "../lib/ballots/judge-ballot-portal";

function memoryStorage(): RecoveryStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

const identity = { userId: "user-a", tournamentId: "t-1", pairingId: "pairing-1" };
const now = 1_800_000_000_000;

function draft(overrides: Partial<RecoveryDraft> = {}): RecoveryDraft {
  const scores = buildScoreFields("4v4", [], []).map((field) =>
    field.key === "P:opening:none" ? { ...field, value: "8", comment: "Unsaved opening comment" } : field
  );
  const awards = buildAwardFields([]).map((award, index) =>
    index === 0 ? { ...award, side: "D" as const, studentName: "Dana" } : award
  );
  return {
    ...identity,
    version: 1,
    ballotId: "ballot-1",
    baseRevision: 3,
    savedAt: now,
    content: recoveryContent(scores, awards, "Unsaved general comment"),
    ...overrides,
  };
}

test("drafts round-trip per user, tournament, and pairing and never cross identities", () => {
  const storage = memoryStorage();
  assert.equal(writeRecoveryDraft(storage, draft()), true);
  assert.deepEqual(readRecoveryDraft(storage, identity, now), draft());
  assert.equal(readRecoveryDraft(storage, { ...identity, userId: "user-b" }, now), null);
  assert.equal(readRecoveryDraft(storage, { ...identity, tournamentId: "t-2" }, now), null);
  assert.equal(readRecoveryDraft(storage, { ...identity, pairingId: "pairing-2" }, now), null);
  // A record whose content names another identity is rejected and removed.
  storage.setItem(recoveryKey(identity), JSON.stringify({ ...draft(), userId: "user-b" }));
  assert.equal(readRecoveryDraft(storage, identity, now), null);
  assert.equal(storage.map.size, 0);
});

test("expired, corrupt, or cleared drafts are not restored", () => {
  const storage = memoryStorage();
  writeRecoveryDraft(storage, draft({ savedAt: now - RECOVERY_TTL_MS - 1 }));
  assert.equal(readRecoveryDraft(storage, identity, now), null);
  storage.setItem(recoveryKey(identity), "{not json");
  assert.equal(readRecoveryDraft(storage, identity, now), null);
  writeRecoveryDraft(storage, draft());
  clearRecoveryDraft(storage, identity);
  assert.equal(readRecoveryDraft(storage, identity, now), null);
});

test("signing in removes other accounts' drafts; signing out removes all", () => {
  const storage = memoryStorage();
  writeRecoveryDraft(storage, draft());
  writeRecoveryDraft(storage, draft({ userId: "user-b" }));
  storage.setItem("unrelated", "kept");
  purgeRecoveryDrafts(storage, "user-a", now);
  assert.ok(readRecoveryDraft(storage, identity, now));
  assert.equal(readRecoveryDraft(storage, { ...identity, userId: "user-b" }, now), null);
  purgeRecoveryDrafts(storage, null, now);
  assert.deepEqual([...storage.map.keys()], ["unrelated"]);
});

test("drafts apply only over the exact server revision they were edited from", () => {
  const base = { ballotId: "ballot-1", revisionNumber: 3, submitted: false };
  assert.equal(classifyRecovery(draft(), base), "APPLY");
  assert.equal(classifyRecovery(draft(), { ...base, revisionNumber: 4 }), "OFFER");
  assert.equal(classifyRecovery(draft(), { ...base, ballotId: "ballot-2" }), "OFFER");
  assert.equal(classifyRecovery(draft({ ballotId: null, baseRevision: null }), { ballotId: null, revisionNumber: null, submitted: false }), "APPLY");
  assert.equal(classifyRecovery(draft(), { ...base, submitted: true }), "DISCARD");
});

test("after a manual reload, a device copy is only offered, never re-applied or deleted", () => {
  const base = { ballotId: "ballot-1", revisionNumber: 3, submitted: false };
  const offerOnly = { applyAutomatically: false } as const;
  assert.equal(classifyRecovery(draft(), base, offerOnly), "OFFER");
  assert.equal(classifyRecovery(draft(), { ...base, revisionNumber: 4 }, offerOnly), "OFFER");
  // A submitted Ballot is locked, so its stale device copy is still discarded.
  assert.equal(classifyRecovery(draft(), { ...base, submitted: true }, offerOnly), "DISCARD");
});

test("recovered values overlay fresh fields by key; names come from the server", () => {
  const fresh = buildScoreFields("4v4", [], [
    { side: "P", role: "opening", witnessSlot: null, participantName: "Server Name" },
  ]);
  const restored = applyRecoveryContent(fresh, buildAwardFields([]), draft().content);
  const opening = restored.scoreFields.find((field) => field.key === "P:opening:none")!;
  assert.equal(opening.value, "8");
  assert.equal(opening.comment, "Unsaved opening comment");
  assert.equal(opening.participantName, "Server Name");
  assert.equal(restored.awardFields[0].studentName, "Dana");
  assert.equal(restored.awardFields[0].side, "D");
  assert.equal(restored.generalComments, "Unsaved general comment");
});

test("unavailable storage never throws", () => {
  const broken: RecoveryStorage = {
    length: 0,
    key: () => null,
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(writeRecoveryDraft(broken, draft()), false);
  assert.equal(readRecoveryDraft(broken, identity, now), null);
  clearRecoveryDraft(broken, identity);
  purgeRecoveryDrafts(broken, "user-a", now);
});
