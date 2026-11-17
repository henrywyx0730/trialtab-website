// Courtroom names for preliminary Pairings (stored in the existing Pairing.room column).
// Shared by the server rule and the Pairings page so both agree on what counts as the same
// courtroom: surrounding and repeated whitespace and letter case are ignored, so "Room 101",
// "room 101" and " Room  101 " are one courtroom. Empty means unassigned and is shown as TBD.

export const COURTROOM_UNASSIGNED_LABEL = "TBD";
export const COURTROOM_MAX_LENGTH = 80;

export function normalizeCourtroom(room: string | null | undefined) {
  const value = (room ?? "").trim().replace(/\s+/gu, " ");
  return value || null;
}

export function courtroomKey(room: string | null | undefined) {
  return (normalizeCourtroom(room) ?? "").toLocaleLowerCase("en-US");
}

export function courtroomLabel(room: string | null | undefined) {
  return normalizeCourtroom(room) ?? COURTROOM_UNASSIGNED_LABEL;
}

// The other preliminary Pairing in the same round that already uses this courtroom, if any.
export function courtroomConflict<
  T extends Readonly<{ id: string; roundNumber: number; room: string | null; isChampionship?: boolean }>,
>(pairings: readonly T[], input: Readonly<{ roundNumber: number; room: string | null; excludePairingId?: string }>) {
  const key = courtroomKey(input.room);
  if (!key) return null;
  return (
    pairings.find(
      (pairing) =>
        pairing.id !== input.excludePairingId &&
        pairing.roundNumber === input.roundNumber &&
        !pairing.isChampionship &&
        courtroomKey(pairing.room) === key
    ) ?? null
  );
}
