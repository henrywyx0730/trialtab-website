import Link from "next/link";

const workflow = [
  {
    href: "/setup",
    label: "01",
    title: "Setup Tournament",
    description: "Create a tournament and choose 6v6 or 4v4.",
  },
  {
    href: "/teams",
    label: "02",
    title: "Teams",
    description: "Register team numbers and school names.",
  },
  {
    href: "/pairings",
    label: "03",
    title: "Pairings",
    description: "Create round pairings, courtrooms, and sides.",
  },
  {
    href: "/ballots",
    label: "04",
    title: "Paper Ballot Entry",
    description: "Enter scores from collected paper ballots.",
  },
  {
    href: "/ballot-review",
    label: "05",
    title: "Ballot Review",
    description: "Review submitted ballots and delete mistaken entries.",
  },
  {
    href: "/standings",
    label: "06",
    title: "Standings & Export",
    description: "Calculate rankings and export standings / ballots CSV.",
  },
  {
    href: "/awards",
    label: "07",
    title: "Individual Awards",
    description: "Calculate OA / OW standings from paper ballot award sections.",
  },
];

export default function Home() {
  return (
    <main className="min-h-screen bg-white px-6 py-10 text-black md:px-10">
      <div className="mx-auto max-w-6xl space-y-10">
        <section className="rounded-[2rem] border border-neutral-300 bg-white p-8 md:p-10">
          <p className="text-sm font-medium uppercase tracking-[0.35em] text-black">
            NUMT Tabulator v0.1
          </p>

          <h1 className="mt-4 max-w-4xl text-5xl font-semibold tracking-tight text-black md:text-6xl">
            Paper Ballot Tabulation System
          </h1>

          <p className="mt-5 max-w-3xl text-base leading-7 text-black">
            For the summer tournament, paper ballots remain official. This system
            is used to enter scores, review entries, calculate final standings,
            and export records for tab room documentation.
          </p>

          <div className="mt-8 rounded-2xl border border-neutral-300 bg-neutral-50 p-5 text-sm leading-6 text-black">
            <p className="font-semibold">v0.1 Workflow</p>
            <p className="mt-2">
              Setup → Teams → Pairings → Paper Ballot Entry → Ballot Review → Standings & Export → Individual Awards
            </p>
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {workflow.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-2xl border border-neutral-300 bg-white p-6 text-black transition hover:border-black hover:bg-neutral-50"
            >
              <p className="text-sm font-semibold text-black">{item.label}</p>
              <h2 className="mt-4 text-xl font-semibold text-black">
                {item.title}
              </h2>
              <p className="mt-3 text-sm leading-6 text-black">
                {item.description}
              </p>
              <p className="mt-5 text-sm font-medium text-black">Open →</p>
            </Link>
          ))}
        </section>

        <section className="rounded-2xl border border-neutral-300 bg-neutral-50 p-6 text-sm leading-6 text-black">
          <p className="font-semibold">Deferred to v0.2+</p>
          <p className="mt-2">
            Login, Judge Portal, Team Portal, electronic ballots, official roster
            exchange, and OA / OW nominations are intentionally hidden from v0.1.
          </p>
        </section>
      </div>
    </main>
  );
}
