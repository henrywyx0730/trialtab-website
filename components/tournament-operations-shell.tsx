import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import TrialTabBrand from "@/components/trialtab-brand";

export type OperationsNavigationItem = Readonly<{
  href: string;
  label: string;
}>;

export default function TournamentOperationsShell({
  children,
  navigation,
  onNavigate,
}: Readonly<{
  children: ReactNode;
  navigation: readonly OperationsNavigationItem[];
  onNavigate?: ComponentProps<typeof Link>["onNavigate"];
}>) {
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
              <Link
                key={item.href}
                href={item.href}
                onNavigate={onNavigate}
                className="hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
              >
                {item.label}
              </Link>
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
