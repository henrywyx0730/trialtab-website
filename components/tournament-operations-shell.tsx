"use client";

import Link from "next/link";
import { useState, type ComponentProps, type ReactNode } from "react";

import TrialTabBrand from "@/components/trialtab-brand";
import OfficialHeaderBar, {
  ClassicTabulatorBrand,
  OFFICIAL_HEADER_ACTION_CLASS,
  OFFICIAL_HEADER_LINKS_CLASS,
} from "@/components/official-header-bar";
import { useTrialTabInterface } from "@/components/trialtab-interface-context";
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
  presentation,
}: Readonly<{
  children: ReactNode;
  navigation: readonly OperationsNavigationItem[];
  onNavigate?: ComponentProps<typeof Link>["onNavigate"];
  onBeforeSignOut?: () => boolean;
  onSignOutSuccess?: () => void;
  // Official pages follow the selected interface unless a page fixes one (the "/admin" home is
  // always Modern). Presentation only: mode, partition and authorization are unaffected.
  presentation?: "classic" | "modern";
}>) {
  const [signOutState, setSignOutState] = useState<
    "IDLE" | "WORKING" | "FAILED"
  >("IDLE");
  const official = PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official";
  const selectedInterface = useTrialTabInterface();
  const classic =
    official && (presentation ? presentation === "classic" : selectedInterface.classic);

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

  const signOutButton = (label: string) => (
    <button
      key="SIGN_OUT"
      type="button"
      onClick={() => void signOut()}
      disabled={signOutState === "WORKING"}
      className={OFFICIAL_HEADER_ACTION_CLASS}
    >
      {signOutState === "WORKING"
        ? "Signing out..."
        : signOutState === "FAILED"
          ? "Retry sign out"
          : label}
    </button>
  );
  const navigationLink = (item: Extract<OperationsNavigationItem, { href: string }>) => (
    <Link
      key={item.href}
      href={item.href}
      onNavigate={onNavigate}
      className="hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
    >
      {item.label}
    </Link>
  );
  const items = navigation.map((item) =>
    item.action === "SIGN_OUT" ? signOutButton(item.label) : navigationLink(item)
  );
  const signOutItem = navigation.find((item) => item.action === "SIGN_OUT");
  const footer = (
    <footer className="border-t border-neutral-300 py-5 text-xs text-neutral-600">
      {classic
        ? "Official Scoring · Current opponent-adjusted scoring engine"
        : "TrialTab · Secure tournament operations"}
    </footer>
  );

  // Official: the shared header sits outside the content container, so Classic and Modern keep
  // their own content width and padding while the header (and its switch) never moves.
  if (official) {
    return (
      <div className="min-h-screen bg-white text-black">
        <OfficialHeaderBar
          brand={
            classic ? (
              <ClassicTabulatorBrand onNavigate={onNavigate} />
            ) : (
              // The dashboard is home only for a confirmed ADMIN; everyone else (Judges) uses "/".
              <TrialTabBrand
                href={selectedInterface.hasAdminAccess ? "/admin" : "/"}
                onNavigate={onNavigate}
              />
            )
          }
          links={
            <nav aria-label="Tournament operations" className={OFFICIAL_HEADER_LINKS_CLASS}>
              {navigation.flatMap((item) => (item.action === "SIGN_OUT" ? [] : [navigationLink(item)]))}
            </nav>
          }
          signOut={signOutItem ? signOutButton(signOutItem.label) : null}
        />
        <main className={classic ? "px-6 pb-6 sm:px-10 sm:pb-10" : "px-5 pb-5 sm:px-8 lg:px-12"}>
          <div className="mx-auto max-w-6xl">
            {children}
            {footer}
          </div>
        </main>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-white px-5 py-5 text-black sm:px-8 lg:px-12">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-300 py-3">
          <TrialTabBrand onNavigate={onNavigate} />
          <nav
            aria-label="Tournament operations"
            className="flex flex-wrap items-center gap-4 text-sm font-semibold"
          >
            {items}
          </nav>
        </header>

        {children}

        {footer}
      </div>
    </main>
  );
}
