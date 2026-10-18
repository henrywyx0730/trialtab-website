"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import {
  loadHomepage,
  type HomepageLoadResult,
} from "@/lib/identity/homepage-client";

type PageState = HomepageLoadResult | Readonly<{ kind: "LOADING" }>;

function formatRankingFormula(value: string) {
  return value === "legacy_v1" ? "Legacy ranking" : "Opponent-adjusted ranking";
}

export default function Home() {
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });

  const refresh = useCallback(async () => {
    setPageState({ kind: "LOADING" });
    setPageState(await loadHomepage());
  }, []);

  useEffect(() => {
    let active = true;
    void loadHomepage().then((result) => {
      if (active) setPageState(result);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8 lg:px-12">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-6xl flex-col">
        <header className="flex items-center justify-between border-b-2 border-black py-4">
          <Link href="/" className="text-sm font-bold uppercase tracking-[0.18em]">
            TrialTab
          </Link>
          <nav aria-label="Account" className="flex items-center gap-5 text-sm font-semibold">
            {pageState.kind === "ANONYMOUS" ? (
              <Link href="/activate" className="hover:underline">
                Use invitation
              </Link>
            ) : null}
            <Link href="/login" className="hover:underline">
              {pageState.kind === "AUTHENTICATED" ? "Account" : "Sign in"}
            </Link>
          </nav>
        </header>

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
              <p className="text-sm font-bold uppercase tracking-[0.16em] text-neutral-600">
                Tournament operations
              </p>
              <h1 className="mt-4 text-5xl font-semibold leading-none tracking-tight sm:text-6xl lg:text-7xl">
                TrialTab
              </h1>
              <p className="mt-6 max-w-2xl text-lg leading-8 text-neutral-700">
                A focused workspace for tournament administration, assigned Judge
                Ballots, and reliable tab-room operations.
              </p>
              <div className="mt-9 flex flex-col gap-3 sm:flex-row">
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
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-neutral-600">
                Built for live rounds
              </p>
              <dl className="mt-5 space-y-5 text-sm">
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
            <div className="flex flex-col gap-6 border-b border-neutral-300 pb-8 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-sm font-bold uppercase tracking-[0.16em] text-neutral-600">
                  Signed-in workspace
                </p>
                <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">
                  Your tournaments
                </h1>
                <p className="mt-4 max-w-2xl text-base leading-7 text-neutral-700">
                  This list reflects your current tournament memberships. Each
                  workflow verifies your role again when opened.
                </p>
              </div>
              <Link
                href="/judge"
                className="rounded-md bg-black px-5 py-3 text-center text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
              >
                Open Judge Portal
              </Link>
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
              <ul className="mt-8 divide-y divide-neutral-300 border-y border-neutral-300">
                {pageState.tournaments.map((tournament) => (
                  <li
                    key={tournament.id}
                    className="grid gap-3 py-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                  >
                    <div>
                      <h2 className="text-lg font-semibold">{tournament.name}</h2>
                      <p className="mt-1 text-sm text-neutral-600">
                        {tournament.format} · {tournament.rounds} rounds
                      </p>
                    </div>
                    <p className="text-sm font-medium text-neutral-700">
                      {formatRankingFormula(tournament.rankingFormulaVersion)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {pageState.kind === "FORBIDDEN" ? (
          <section className="flex flex-1 items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <p className="text-sm font-bold uppercase tracking-[0.16em] text-neutral-600">
                Access unavailable
              </p>
              <h1 className="mt-3 text-3xl font-semibold">Tournament list denied</h1>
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
              <p className="text-sm font-bold uppercase tracking-[0.16em] text-neutral-600">
                Service unavailable
              </p>
              <h1 className="mt-3 text-3xl font-semibold">TrialTab could not load</h1>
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
