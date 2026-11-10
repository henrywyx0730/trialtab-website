import type { AdminDashboardResult } from "@/lib/authorization/admin-dashboard-client";
import type { HomepageLoadResult } from "./homepage-client";

// The last server-verified access results of this browser tab, kept in memory for a few seconds
// so a page opened by client-side navigation can render its first frame without a blank loading
// screen. They are never trusted on their own: every page still requests a fresh result on mount
// and replaces this one, and every API re-authorizes on the server. Nothing is persisted, the
// values never exist on the server, and any non-authorized result or sign-out clears them.

export const RECENT_ACCESS_RESULT_MS = 15_000;

type Authorized = Extract<AdminDashboardResult, { kind: "AUTHORIZED" }>;
type Authenticated = Extract<HomepageLoadResult, { kind: "AUTHENTICATED" }>;
type Entry<T> = Readonly<{ at: number; value: T }> | null;

let adminDashboard: Entry<Authorized> = null;
let homepage: Entry<Authenticated> = null;

// Lets the Official interface switch follow every live check in this tab, so an expired or
// revoked Session hides it as soon as any page learns of it.
type AdminAccessListener = (hasAdminAccess: boolean) => void;
const adminAccessListeners = new Set<AdminAccessListener>();

export function subscribeToAdminAccess(listener: AdminAccessListener) {
  adminAccessListeners.add(listener);
  return () => {
    adminAccessListeners.delete(listener);
  };
}

function notifyAdminAccess(hasAdminAccess: boolean) {
  for (const listener of adminAccessListeners) listener(hasAdminAccess);
}

const inBrowser = () => typeof window !== "undefined";

function fresh<T>(entry: Entry<T>, now: number) {
  return entry && now - entry.at >= 0 && now - entry.at <= RECENT_ACCESS_RESULT_MS
    ? entry.value
    : null;
}

export function rememberAdminDashboardResult(result: AdminDashboardResult, now = Date.now()) {
  if (!inBrowser()) return;
  adminDashboard = result.kind === "AUTHORIZED" ? { at: now, value: result } : null;
  notifyAdminAccess(result.kind === "AUTHORIZED");
}

export function rememberHomepageResult(result: HomepageLoadResult, now = Date.now()) {
  if (!inBrowser()) return;
  homepage = result.kind === "AUTHENTICATED" ? { at: now, value: result } : null;
  if (result.kind !== "UNAVAILABLE") {
    notifyAdminAccess(
      result.kind === "AUTHENTICATED" &&
        result.tournaments.some(({ roles }) => roles.includes("ADMIN"))
    );
  }
}

export function recentAdminDashboardResult(now = Date.now()) {
  return inBrowser() ? fresh(adminDashboard, now) : null;
}

export function recentHomepageResult(now = Date.now()) {
  return inBrowser() ? fresh(homepage, now) : null;
}

export function forgetRecentAccessResults() {
  adminDashboard = null;
  homepage = null;
  notifyAdminAccess(false);
}
