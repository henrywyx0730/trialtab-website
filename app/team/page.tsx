"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";

type Account = {
  role: string;
  name: string;
  teamId: string | null;
  tournamentId: string;
};

export default function TeamPage() {
  const rawAccount = useSyncExternalStore(
    () => () => undefined,
    () => localStorage.getItem("numtAccount"),
    () => null
  );
  const account: Account | null = rawAccount ? JSON.parse(rawAccount) : null;

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-4xl space-y-8">
        <div>
          <Link href="/" className="text-sm text-black hover:underline">← Home</Link>
          <h1 className="mt-6 text-4xl font-semibold">Team Portal</h1>
          <p className="mt-2 text-black">
            {account?.name ? `Logged in as ${account.name}.` : "Team roster dashboard."}
          </p>
        </div>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <h2 className="text-xl font-semibold">Official Roster</h2>
          <p className="mt-3 text-sm leading-6">
            Submit or update your round roster: witness selections, witness performers, directing attorneys, opening, and closing.
          </p>

          <Link
            href="/rosters"
            className="mt-5 inline-block rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
          >
            Open Rosters →
          </Link>
        </section>
      </div>
    </main>
  );
}
