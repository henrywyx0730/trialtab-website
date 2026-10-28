"use client";

import Link from "next/link";
import { useState, type ComponentProps, type ReactNode } from "react";

import TrialTabBrand from "@/components/trialtab-brand";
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
    <main className="min-h-screen bg-white px-5 py-5 text-black sm:px-8 lg:px-12">
      <div className="mx-auto max-w-6xl">
        <header className="flex items-center justify-between border-b border-neutral-300 py-3">
          <TrialTabBrand onNavigate={onNavigate} />
          <nav
            aria-label="Tournament operations"
            className="flex items-center gap-5 text-sm font-semibold"
          >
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
          TrialTab · Secure tournament operations
        </footer>
      </div>
    </main>
  );
}
