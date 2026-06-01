"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Account = {
  role: string;
  name: string;
  judgeId: string | null;
  tournamentId: string;
};

export default function JudgePage() {
  const [account, setAccount] = useState<Account | null>(null);

  useEffect(() => {
    const raw = localStorage.getItem("numtAccount");
    if (raw) setAccount(JSON.parse(raw));
  }, []);

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-4xl space-y-8">
        <div>
          <a href="/" className="text-sm text-black hover:underline">← Home</a>
          <h1 className="mt-6 text-4xl font-semibold">Judge Portal</h1>
          <p className="mt-2 text-black">
            {account?.name ? `Logged in as ${account.name}.` : "Judge ballot dashboard."}
          </p>
        </div>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <h2 className="text-xl font-semibold">Assigned Ballots</h2>
          <p className="mt-3 text-sm leading-6">
            Judge assignment is the next module. For now, use Ballot Entry to test scoring.
          </p>

          <Link
            href="/ballots"
            className="mt-5 inline-block rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
          >
            Open Ballot Entry →
          </Link>
        </section>
      </div>
    </main>
  );
}
