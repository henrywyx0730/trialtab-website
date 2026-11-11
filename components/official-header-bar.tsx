"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import ApplicationModeSwitcher from "@/components/application-mode-switcher";
import TrialTabBrand from "@/components/trialtab-brand";

// One header for every Official page, in both interfaces. It sits outside each page's content
// container, so its geometry never depends on a page's own width or padding:
//   desktop: [brand] [flexible gap] [page links] [interface switch] [Sign out]
//   mobile:  [brand] [page links] [Sign out]
//            [interface switch, right-aligned on its own row]
// The switch is anchored to the right, directly left of a fixed-width Sign out slot, so page links
// and brand differences never move it. Pages without Sign out keep the slot empty.
export const OFFICIAL_HEADER_LINKS_CLASS =
  "flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-sm font-semibold";
export const OFFICIAL_HEADER_ACTION_CLASS =
  "whitespace-nowrap text-sm font-semibold hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd] disabled:text-neutral-400";

// Classic is an interface of TrialTab, not a separate product: same logo, with a secondary label.
export function ClassicTabulatorBrand({
  onNavigate,
}: Readonly<{ onNavigate?: ComponentProps<typeof Link>["onNavigate"] }>) {
  return <TrialTabBrand href="/" context="Classic Tabulator" onNavigate={onNavigate} />;
}

export default function OfficialHeaderBar({
  brand,
  links,
  signOut,
}: Readonly<{ brand: ReactNode; links?: ReactNode; signOut?: ReactNode }>) {
  return (
    <header data-official-header="" className="border-b border-neutral-300 bg-white text-black">
      <div className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-6 gap-y-3 px-5 py-3 sm:px-8 md:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
        {/* On narrow screens the brand's secondary label is hidden (the switch row names the
            interface) and the logo scales down instead of being clipped. */}
        <div className="col-start-1 row-start-1 flex h-11 min-w-0 items-center overflow-hidden [&_a]:min-w-0 [&_a]:max-w-full [&_a>span]:hidden sm:[&_a>span]:block [&_img]:min-w-0 [&_img]:max-w-full [&_img]:object-contain [&_img]:object-left">
          {brand}
        </div>
        <div className="col-start-2 row-start-1 flex min-h-11 items-center justify-end">
          {links}
        </div>
        <div className="col-span-3 row-start-2 flex min-h-11 items-center justify-end empty:hidden md:col-span-1 md:col-start-3 md:row-start-1">
          <ApplicationModeSwitcher />
        </div>
        <div className="col-start-3 row-start-1 flex min-h-11 min-w-16 items-center justify-end md:col-start-4">
          {signOut}
        </div>
      </div>
    </header>
  );
}
