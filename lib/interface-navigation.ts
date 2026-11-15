// Classic Tabulator and Modern TrialTab are two presentations of the same deployment. Switching
// between them is same-origin navigation only: it never changes the host, the Session, the
// application mode or the data partition, and every destination re-authorizes the tournament.

import { operationsHomeLink } from "@/lib/application-mode";

export type TrialTabInterface = "classic" | "modern";

// Presentation preference only. It is host-only (no Domain), carries no identity or authority,
// and is read solely to choose page chrome in the Official deployment.
export const INTERFACE_COOKIE_NAME = "trialtab_interface";
const INTERFACE_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

// Modern is the default for every visitor who has not chosen an interface.
export const DEFAULT_INTERFACE: TrialTabInterface = "modern";

// The interface this browser has recorded, or null when it has never recorded one.
export function readInterfacePreference(value: string | undefined): TrialTabInterface | null {
  return value === "modern" || value === "classic" ? value : null;
}

export function parseInterfacePreference(value: string | undefined): TrialTabInterface {
  return readInterfacePreference(value) ?? DEFAULT_INTERFACE;
}

export function interfacePreferenceCookie(value: TrialTabInterface, secure: boolean) {
  return `${INTERFACE_COOKIE_NAME}=${value}; Path=/; Max-Age=${INTERFACE_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${
    secure ? "; Secure" : ""
  }`;
}

// The retired interface switch stored its choice here. It is now ignored and removed (expired)
// whenever an Official page loads; this builds the matching expiry.
export function expiredInterfacePreferenceCookie(secure: boolean) {
  return `${INTERFACE_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax${secure ? "; Secure" : ""}`;
}

// Classic returns to the July nine-step home; Modern returns to the ADMIN dashboard.
export function interfaceHomeLink(value: TrialTabInterface) {
  return operationsHomeLink(value === "classic" ? "official" : "beta");
}

export const TRIALTAB_INTERFACES = [
  { id: "classic", path: "/", label: "Classic Tabulator" },
  { id: "modern", path: "/admin", label: "Modern TrialTab" },
] as const satisfies readonly Readonly<{
  id: TrialTabInterface;
  path: string;
  label: string;
}>[];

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

// "/" and "/setup" exist only in Classic and "/admin" only in Modern; every other operations page
// is shared and keeps the interface that is currently selected.
export function impliedInterfaceForPath(pathname: string | null): TrialTabInterface | null {
  if (pathname === "/" || pathname === "/setup") return "classic";
  if (pathname === "/admin") return "modern";
  return null;
}

// "/" is the Classic home but also every visitor's entry route (sign-in, sign-out, invitations and
// Judge links all return there), so opening it never records a preference. "/admin" and "/setup"
// are reached only from their own interface, so opening them keeps that interface on reload.
export function recordsImpliedInterface(pathname: string | null) {
  return pathname === "/admin" || pathname === "/setup";
}

// An ADMIN opening "/" sees the Classic home only when Classic is the recorded interface;
// otherwise "/" opens the Modern dashboard.
export function adminHomeOpensModern(recorded: TrialTabInterface) {
  return recorded === "modern";
}

export function interfaceForPath(
  pathname: string | null,
  selected: TrialTabInterface
): TrialTabInterface {
  return impliedInterfaceForPath(pathname) ?? selected;
}

// Switching from an interface home opens the other home; switching on a shared page reopens the
// same page in the other interface.
export function switchDestinationPath(pathname: string | null, target: TrialTabInterface) {
  if (!pathname || pathname === "/" || pathname === "/setup" || pathname === "/admin") {
    return TRIALTAB_INTERFACES.find(({ id }) => id === target)!.path;
  }
  return pathname;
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
