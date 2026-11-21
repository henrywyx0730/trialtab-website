// The Pairings page keeps the selected round in the `round` query parameter,
// so a refresh, browser Back/Forward, or a shared link reopens the same round.
// Other query parameters (such as tournamentId) are always preserved.

export const ROUND_QUERY_PARAMETER = "round";

// A valid round is a whole number from 1 to the tournament's round count.
// Anything else (missing, malformed, zero, negative, out of range) is null,
// and the page falls back to its existing Round 1 default.
export function parseRoundParameter(
  value: string | null | undefined,
  rounds: number
): number | null {
  if (!value || !/^[1-9][0-9]*$/u.test(value)) return null;
  const round = Number(value);
  return Number.isSafeInteger(round) && round <= rounds ? round : null;
}

// Returns the same path and query with only `round` changed (or removed).
export function withRoundParameter(
  location: Readonly<{ pathname: string; search: string; hash: string }>,
  round: number | null
) {
  const search = new URLSearchParams(location.search);
  if (round === null) search.delete(ROUND_QUERY_PARAMETER);
  else search.set(ROUND_QUERY_PARAMETER, String(round));
  const query = search.toString();
  return `${location.pathname}${query ? `?${query}` : ""}${location.hash}`;
}
