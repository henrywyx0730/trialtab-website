// Same-origin navigation helpers for Modern TrialTab. Carrying a tournament preference never
// changes the host, Session, application mode or data partition, and every destination
// re-authorizes the tournament on the server.

import { operationsHomeLink } from "@/lib/application-mode";

// Name of the retired presentation preference cookie. Kept so existing cookies are expired on
// the next Official page load.
export const INTERFACE_COOKIE_NAME = "trialtab_interface";

// The retired interface switch stored its choice here. It is ignored and removed (expired)
// whenever an Official page loads; this builds the matching expiry.
export function expiredInterfacePreferenceCookie(secure: boolean) {
  return `${INTERFACE_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function interfaceHomeLink(_interface: "modern" = "modern") {
  void _interface;
  return operationsHomeLink();
}

const MAX_TOURNAMENT_ID_LENGTH = 128;

function usableTournamentId(value: string | null | undefined) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TOURNAMENT_ID_LENGTH &&
    value.trim() === value
    ? value
    : null;
}

export function interfaceHref(path: string, tournamentId: string | null) {
  const id = usableTournamentId(tournamentId);
  return id ? `${path}?tournamentId=${encodeURIComponent(id)}` : path;
}

// The tournament in the current URL wins, then the remembered active tournament. This is only a
// preference carried to the destination, which authorizes it again before showing any data.
export function readActiveTournamentId(
  search: string,
  storage: Pick<Storage, "getItem"> | null
) {
  const requested = usableTournamentId(
    new URLSearchParams(search).get("tournamentId")
  );
  if (requested) return requested;
  try {
    return usableTournamentId(storage?.getItem("activeTournamentId"));
  } catch {
    return null;
  }
}
