"use client";

import Link from "next/link";

import ApplicationModeSwitcher from "@/components/application-mode-switcher";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";

export default function OfficialOperationsHeader() {
  if (PUBLIC_TRIALTAB_APPLICATION_MODE.mode !== "official") return null;

  return (
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-300 pb-5">
      <Link
        href="/"
        className="focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
      >
        <span className="block text-sm font-semibold">NUMT Tabulator v0.1</span>
        <span className="mt-1 block text-xs text-neutral-600">
          Official Scoring · July operations interface
        </span>
      </Link>
      <ApplicationModeSwitcher />
    </header>
  );
}
