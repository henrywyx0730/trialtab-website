"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import TrialTabBrand from "@/components/trialtab-brand";

type Account = {
  role: string;
  name: string;
  tournamentId: string;
};

const adminLinks = [
  { href: "/setup", title: "Setup Tournament", description: "Create tournament and format." },
  { href: "/teams", title: "Teams", description: "Manage team numbers and schools." },
  { href: "/pairings", title: "Pairings", description: "Create round matchups." },
  { href: "/rosters", title: "Roster Review", description: "Review or fill official rosters." },
  { href: "/ballots", title: "Ballot Entry", description: "Enter or check judge ballots." },
  { href: "/standings", title: "Standings", description: "View rankings and tab results." },
];

export default function AdminPage() {
  const [account, setAccount] = useState<Account | null>(null);

  useEffect(() => {
    const raw = localStorage.getItem("numtAccount");
    if (raw) setAccount(JSON.parse(raw));
  }, []);

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8 lg:px-10">
      <div className="mx-auto max-w-6xl space-y-8">
        <header className="border-b-2 border-black pb-6">
          <TrialTabBrand context="Admin Portal" />
          <h1 className="mt-6 text-4xl font-semibold">Admin Portal</h1>
          <p className="mt-2 text-black">
            {account?.name ? `Logged in as ${account.name}.` : "Tournament management dashboard."}
          </p>
        </header>

        <section className="grid gap-4 md:grid-cols-3">
          {adminLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-2xl border border-neutral-300 bg-white p-6 text-black transition hover:border-black hover:bg-neutral-50"
            >
              <h2 className="text-xl font-semibold">{link.title}</h2>
              <p className="mt-3 text-sm leading-6">{link.description}</p>
              <p className="mt-5 text-sm font-medium">Open →</p>
            </Link>
          ))}
        </section>
      </div>
    </main>
  );
}
