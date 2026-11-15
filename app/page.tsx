"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import TrialTabBrand from "@/components/trialtab-brand";
import ApplicationModeSwitcher from "@/components/application-mode-switcher";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import {
  homepageTournamentDestinations,
  loadHomepage,
  officialHomeDestination,
  type HomepageTournament,
  type HomepageLoadResult,
} from "@/lib/identity/homepage-client";
import { logoutAuthenticatedUser } from "@/lib/identity/authentication-entry-client";

type PageState = HomepageLoadResult | Readonly<{ kind: "LOADING" }>;

const official = PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official";

function formatRankingFormula(value: HomepageTournament["rankingFormulaVersion"]) {
  return value === "legacy_v1" ? "Legacy" : "Opponent-adjusted";
}

function ModernHome() {
  const router = useRouter();
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [signingOut, setSigningOut] = useState(false);
  const [accountMessage, setAccountMessage] = useState("");

  const refresh = useCallback(async () => {
    setPageState({ kind: "LOADING" });
    setPageState(await loadHomepage());
  }, []);

  useEffect(() => {
    let active = true;
    void loadHomepage().then((result) => {
      if (!active) return;
      if (official && result.kind === "AUTHENTICATED") {
        const destination = officialHomeDestination(
          result.tournaments,
          new URLSearchParams(window.location.search).get("tournamentId")
        );
        // Keep the neutral loading state while the destination opens.
        if (destination) {
          router.replace(destination);
          return;
        }
      }
      setPageState(result);
    });
    return () => {
      active = false;
    };
  }, [router]);

  async function signOut() {
    setSigningOut(true);
    setAccountMessage("");
    const result = await logoutAuthenticatedUser();
    setSigningOut(false);
    if (result.kind === "UNAVAILABLE") {
      setAccountMessage(
        "TrialTab could not sign you out. Check your connection and try again."
      );
      return;
    }
    window.localStorage.removeItem("activeTournamentId");
    window.localStorage.removeItem("activeTournamentName");
    setPageState({ kind: "ANONYMOUS" });
  }

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8 lg:px-12">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-6xl flex-col">
        <header className="flex items-center justify-between border-b-2 border-black py-4">
          <TrialTabBrand />
          <nav aria-label="Account" className="flex items-center gap-5 text-sm font-semibold">
            {pageState.kind === "ANONYMOUS" ? (
              <Link href="/activate" className="hover:underline">
                Use invitation
              </Link>
            ) : null}
            {pageState.kind === "AUTHENTICATED" ? (
              <button
                type="button"
                onClick={() => void signOut()}
                disabled={signingOut}
                className="hover:underline disabled:cursor-not-allowed disabled:text-neutral-500"
              >
                {signingOut ? "Signing out..." : "Sign out"}
              </button>
            ) : (
              <Link href="/login" className="hover:underline">
                Sign in
              </Link>
            )}
          </nav>
        </header>
        {/* Beta labels itself as a separate environment; Official has nothing to show here. */}
        {official ? null : (
          <div className="flex justify-end border-b border-neutral-200 py-3">
            <ApplicationModeSwitcher />
          </div>
        )}

        {pageState.kind === "LOADING" ? (
          <section className="flex flex-1 items-center justify-center py-16" role="status">
            <div className="text-center">
              <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
              <p className="mt-4 text-sm font-medium">Checking your session...</p>
            </div>
          </section>
        ) : null}

        {pageState.kind === "ANONYMOUS" ? (
          <section className="grid flex-1 items-center gap-10 py-12 lg:grid-cols-[minmax(0,1fr)_minmax(300px,420px)] lg:gap-16 lg:py-20">
            <div className="max-w-3xl">
              <div className="flex items-center gap-5 sm:gap-7">
                <Image
                  src="/branding/trialtab-icon-dark-512.png"
                  alt=""
                  aria-hidden="true"
                  width={512}
                  height={512}
                  priority
                  draggable={false}
                  onDragStart={(event) => event.preventDefault()}
                  onContextMenu={(event) => event.preventDefault()}
                  className="h-24 w-24 shrink-0 select-none rounded-[1.35rem] sm:h-28 sm:w-28 sm:rounded-[1.6rem] [-webkit-user-drag:none]"
                />
                <div className="min-w-0">
                  <h1 className="text-4xl font-bold leading-none sm:text-5xl lg:text-6xl">
                    <span className="text-black">Trial</span>
                    <span className="text-[#0727bd]">Tab</span>
                  </h1>
                  <p className="mt-3 max-w-md text-sm leading-6 text-neutral-700 sm:text-base">
                    Mock Trial Tournament Management &amp; Tabulation
                  </p>
                </div>
              </div>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link
                  href="/login"
                  className="rounded-md bg-black px-5 py-3 text-center text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  Sign in with email
                </Link>
                <Link
                  href="/activate"
                  className="rounded-md border border-black px-5 py-3 text-center text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  Activate an invitation
                </Link>
              </div>
            </div>

            <div className="border-y border-neutral-300 py-7">
              <dl className="space-y-5 text-sm">
                <div>
                  <dt className="font-semibold">Judges</dt>
                  <dd className="mt-1 leading-6 text-neutral-700">
                    View assigned Pairings and submit audited Ballots.
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">Tournament staff</dt>
                  <dd className="mt-1 leading-6 text-neutral-700">
                    Run tabulation workflows with server-verified access.
                  </dd>
                </div>
              </dl>
            </div>
          </section>
        ) : null}

        {pageState.kind === "AUTHENTICATED" ? (
          <section className="flex-1 py-10 sm:py-14">
            {accountMessage ? (
              <p
                role="status"
                aria-live="polite"
                className="mb-6 border-l-2 border-black bg-neutral-100 px-4 py-3 text-sm leading-6"
              >
                {accountMessage}
              </p>
            ) : null}
            <div className="border-b border-neutral-300 pb-7">
              <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
                Your tournaments
              </h1>
              <p className="mt-3 max-w-2xl text-base leading-7 text-neutral-700">
                Manage the tournaments you&rsquo;re part of.
              </p>
            </div>

            {pageState.tournaments.length === 0 ? (
              <div className="mt-10 max-w-2xl border-l-4 border-black py-2 pl-5">
                <h2 className="text-xl font-semibold">No tournament access yet</h2>
                <p className="mt-2 text-sm leading-6 text-neutral-700">
                  Your account is active, but it has no current tournament
                  memberships. Use an invitation to join a tournament.
                </p>
                <Link href="/activate" className="mt-4 inline-block text-sm font-semibold underline">
                  Activate an invitation
                </Link>
              </div>
            ) : (
              <ul className="mt-6 divide-y divide-neutral-300 border-b border-neutral-300">
                {pageState.tournaments.map((tournament) => {
                  const destinations = homepageTournamentDestinations(tournament);
                  const destination = destinations.length === 1 ? destinations[0] : null;
                  const details = (
                    <>
                      <div className="min-w-0">
                        <h2 className="text-lg font-semibold text-black group-hover:text-[#0727bd]">
                          {tournament.name}
                        </h2>
                        <p className="mt-1 text-sm leading-6 text-neutral-600">
                          {tournament.format} · {tournament.rounds} rounds · Ranking:{" "}
                          {formatRankingFormula(
                            tournament.rankingFormulaVersion
                          )}
                        </p>
                      </div>
                      {destination ? (
                        <span className="flex shrink-0 items-center gap-3 text-sm font-semibold text-[#0727bd]">
                          {destination.label}
                          <span
                            aria-hidden="true"
                            className="text-lg transition-transform group-hover:translate-x-1 motion-reduce:transform-none"
                          >
                            →
                          </span>
                        </span>
                      ) : destinations.length === 0 ? (
                        <span className="shrink-0 text-sm font-medium text-neutral-500">
                          Participant membership
                        </span>
                      ) : (
                        <span className="flex flex-wrap items-center gap-2">
                          {destinations.map((item) => (
                            <Link
                              key={item.href}
                              href={item.href}
                              className="rounded-md border border-[#0727bd] px-3 py-2 text-sm font-semibold text-[#0727bd] hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                            >
                              {item.label}
                            </Link>
                          ))}
                        </span>
                      )}
                    </>
                  );

                  return (
                    <li key={tournament.id}>
                      {destination ? (
                        <Link
                          href={destination.href}
                          className="group grid cursor-pointer gap-4 rounded-sm px-3 py-5 outline-none transition-colors hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-[#0727bd] focus-visible:ring-offset-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                        >
                          {details}
                        </Link>
                      ) : (
                        <div className="grid gap-4 px-3 py-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                          {details}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {pageState.kind === "FORBIDDEN" ? (
          <section className="flex flex-1 items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">Tournament list denied</h1>
              <p className="mt-4 leading-7 text-neutral-700">
                Your session is active, but TrialTab could not authorize this
                tournament request. No tournament information was displayed.
              </p>
              <div className="mt-6 flex gap-4 text-sm font-semibold">
                <Link href="/login" className="underline">Review account</Link>
                <button type="button" onClick={() => void refresh()} className="underline">
                  Try again
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {pageState.kind === "UNAVAILABLE" ? (
          <section className="flex flex-1 items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">TrialTab could not load</h1>
              <p className="mt-4 leading-7 text-neutral-700">
                Your tournament list was not replaced with an empty result. Check
                your connection and try again.
              </p>
              <button
                type="button"
                onClick={() => void refresh()}
                className="mt-6 rounded-md bg-black px-5 py-3 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
              >
                Try again
              </button>
            </div>
          </section>
        ) : null}

        <footer className="border-t border-neutral-300 py-5 text-xs text-neutral-600">
          TrialTab · Secure tournament operations
        </footer>
      </div>
    </main>
  );
}

// Modern TrialTab is the only interface in both modes. The retired Classic home
// (components/official-scoring-home.tsx) is no longer routed.
export default function Home() {
  return <ModernHome />;
}
