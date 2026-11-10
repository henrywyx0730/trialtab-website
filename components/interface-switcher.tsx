"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, type MouseEvent } from "react";

import { useTrialTabInterface } from "@/components/trialtab-interface-context";
import { loadAdminDashboard } from "@/lib/authorization/admin-dashboard-client";
import { loadHomepage } from "@/lib/identity/homepage-client";
import {
  interfaceHref,
  readActiveTournamentId,
  switchDestinationPath,
  TRIALTAB_INTERFACES,
  type TrialTabInterface,
} from "@/lib/interface-navigation";

const itemClass =
  "inline-flex min-h-11 items-center rounded-md border px-3 py-2 text-xs font-semibold";

function opensElsewhere(event: MouseEvent<HTMLAnchorElement>) {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

// Shown only after the current Session is confirmed to hold an Official ADMIN membership, so
// Judge-only and signed-out visitors are never offered an interface they cannot open.
export default function InterfaceSwitcher() {
  const pathname = usePathname();
  const router = useRouter();
  const { selected, canSwitch, selectInterface } = useTrialTabInterface();
  const [pending, setPending] = useState<TrialTabInterface | null>(null);
  if (!canSwitch) return null;

  async function open(event: MouseEvent<HTMLAnchorElement>, target: TrialTabInterface) {
    const path = switchDestinationPath(pathname, target);
    // The active tournament can change on the page after render, so it is read when the link is
    // used. The destination is always a relative path on the current origin.
    const destination = interfaceHref(
      path,
      readActiveTournamentId(window.location.search, window.localStorage)
    );
    event.currentTarget.href = destination;
    if (opensElsewhere(event)) {
      selectInterface(target);
      return; // New tab or window: the browser opens the href normally.
    }
    event.preventDefault();
    if (pending) return;

    // A shared workflow page exists in both interfaces: change the presentation in place, keeping
    // the page, its tournament and its loaded data. No navigation, no reload, no new request.
    if (path === pathname) {
      selectInterface(target);
      return;
    }

    // Between the two homes, keep this page on screen while the destination's access is verified
    // with the server, then navigate client-side; the destination opens with that fresh result and
    // still revalidates on mount. An expired or revoked Session simply opens the destination's own
    // sign-in or access-required state.
    setPending(target);
    try {
      await (target === "modern" ? loadAdminDashboard() : loadHomepage());
    } catch {
      // The destination performs and reports its own check.
    }
    selectInterface(target);
    router.push(destination);
  }

  return (
    <nav aria-label="TrialTab interface" className="flex flex-wrap items-center gap-2">
      {TRIALTAB_INTERFACES.map(({ id, label }) =>
        selected === id ? (
          <span
            key={id}
            aria-current="page"
            className={`${itemClass} border-black bg-black text-white`}
          >
            {label}
          </span>
        ) : (
          <a
            key={id}
            href={switchDestinationPath(pathname, id)}
            aria-busy={pending === id ? "true" : undefined}
            onClick={(event) => void open(event, id)}
            onAuxClick={(event) => {
              if (event.button === 1) void open(event, id);
            }}
            className={`${itemClass} border-neutral-300 bg-white text-black hover:border-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
              pending === id ? "cursor-wait border-black" : ""
            }`}
          >
            {label}
          </a>
        )
      )}
    </nav>
  );
}
