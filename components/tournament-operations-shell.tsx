"use client";

import Link from "next/link";
import { useState, type ComponentProps, type ReactNode } from "react";

import TrialTabBrand from "@/components/trialtab-brand";
import ApplicationModeSwitcher from "@/components/application-mode-switcher";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import { logoutAuthenticatedUser } from "@/lib/identity/authentication-entry-client";

export type OperationsNavigationItem =
  | Readonly<{ href: string; label: string; action?: never }>
  | Readonly<{ action: "SIGN_OUT"; label: string; href?: never }>;

export default function TournamentOperationsShell({
  children,
  navigation,
  onNavigate,
  onBeforeSignOut,
  onSignOutSuccess,
}: Readonly<{
  children: ReactNode;
  navigation: readonly OperationsNavigationItem[];
  onNavigate?: ComponentProps<typeof Link>["onNavigate"];
  onBeforeSignOut?: () => boolean;
  onSignOutSuccess?: () => void;
}>) {
  const [signOutState, setSignOutState] = useState<
    "IDLE" | "WORKING" | "FAILED"
  >("IDLE");
  const official = PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official";

  async function signOut() {
    if (signOutState === "WORKING" || onBeforeSignOut?.() === false) return;
    setSignOutState("WORKING");
    const result = await logoutAuthenticatedUser();
    if (result.kind === "SIGNED_OUT") {
      onSignOutSuccess?.();
      window.localStorage.removeItem("activeTournamentId");
      window.localStorage.removeItem("activeTournamentName");
      window.location.replace("/");
      return;
    }
    setSignOutState("FAILED");
  }

  return (
    <main className={official ? "min-h-screen bg-white p-6 text-black sm:p-10" : "min-h-screen bg-white px-5 py-5 text-black sm:px-8 lg:px-12"}>
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-300 py-3">
          {official ? (
            <Link
              href="/"
              onNavigate={onNavigate}
              className="focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
            >
              <span className="block text-sm font-semibold">NUMT Tabulator v0.1</span>
              <span className="mt-1 block text-xs text-neutral-600">Official Scoring · July operations interface</span>
            </Link>
          ) : (
            <TrialTabBrand onNavigate={onNavigate} />
          )}
          <nav
            aria-label="Tournament operations"
            className="flex flex-wrap items-center gap-4 text-sm font-semibold"
          >
            {official ? <ApplicationModeSwitcher /> : null}
            {navigation.map((item) => (
              item.action === "SIGN_OUT" ? (
                <button
                  key={item.action}
                  type="button"
                  onClick={() => void signOut()}
                  disabled={signOutState === "WORKING"}
                  className="hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd] disabled:text-neutral-400"
                >
                  {signOutState === "WORKING"
                    ? "Signing out..."
                    : signOutState === "FAILED"
                      ? "Retry sign out"
                      : item.label}
                </button>
              ) : (
                <Link
                  key={item.href}
                  href={item.href}
                  onNavigate={onNavigate}
                  className="hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
                >
                  {item.label}
                </Link>
              )
            ))}
          </nav>
        </header>

        {children}

        <footer className="border-t border-neutral-300 py-5 text-xs text-neutral-600">
          {official
            ? "Official Scoring · Current opponent-adjusted scoring engine"
            : "TrialTab · Secure tournament operations"}
        </footer>
      </div>
    </main>
  );
}
