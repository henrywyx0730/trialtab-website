"use client";

import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import { loadAdminDashboard } from "@/lib/authorization/admin-dashboard-client";
import { subscribeToAdminAccess } from "@/lib/identity/recent-access-results";
import {
  impliedInterfaceForPath,
  interfaceHomeLink,
  interfacePreferenceCookie,
  type TrialTabInterface,
} from "@/lib/interface-navigation";

const ADMIN_ACCESS_RECHECK_MS = 60_000;

type InterfaceContextValue = Readonly<{
  selected: TrialTabInterface;
  canSwitch: boolean;
  selectInterface: (value: TrialTabInterface) => void;
  forgetAdminAccess: () => void;
}>;

const InterfaceContext = createContext<InterfaceContextValue>({
  selected: "classic",
  canSwitch: false,
  selectInterface: () => undefined,
  forgetAdminAccess: () => undefined,
});

const official = PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official";

// Official only: remembers the chosen presentation and whether the current Session may see the
// Classic/Modern ADMIN switch. Neither value grants anything; every page and API still
// authorizes the Session and tournament on the server.
export function TrialTabInterfaceProvider({
  initial,
  children,
}: Readonly<{ initial: TrialTabInterface; children: ReactNode }>) {
  const pathname = usePathname();
  const [preference, setPreference] = useState<TrialTabInterface>(initial);
  const [canSwitch, setCanSwitch] = useState(false);
  const authorizedAt = useRef(0);
  const writtenPreference = useRef(initial);

  // Opening a home ("/" Classic, "/admin" Modern) selects its interface, so shared workflow pages
  // reached from it keep that presentation across client-side navigation and reloads.
  const implied = official ? impliedInterfaceForPath(pathname) : null;
  if (implied && implied !== preference) setPreference(implied);

  useEffect(() => {
    if (!official || writtenPreference.current === preference) return;
    writtenPreference.current = preference;
    document.cookie = interfacePreferenceCookie(
      preference,
      window.location.protocol === "https:"
    );
  }, [preference]);

  // Every live access check in this tab (the pages' own and the one below) updates visibility.
  useEffect(() => {
    if (!official) return;
    return subscribeToAdminAccess((hasAdminAccess) => {
      authorizedAt.current = hasAdminAccess ? Date.now() : 0;
      setCanSwitch(hasAdminAccess);
    });
  }, []);

  useEffect(() => {
    if (!official) return;
    if (Date.now() - authorizedAt.current < ADMIN_ACCESS_RECHECK_MS) return;
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      const authorized = result.kind === "AUTHORIZED";
      authorizedAt.current = authorized ? Date.now() : 0;
      setCanSwitch(authorized);
    });
    return () => {
      active = false;
    };
  }, [pathname]);

  // Written synchronously so a reload or new tab opened right after switching keeps the choice.
  const selectInterface = useCallback((value: TrialTabInterface) => {
    if (!official) return;
    writtenPreference.current = value;
    document.cookie = interfacePreferenceCookie(
      value,
      window.location.protocol === "https:"
    );
    setPreference(value);
  }, []);

  const forgetAdminAccess = useCallback(() => {
    authorizedAt.current = 0;
    setCanSwitch(false);
  }, []);

  const value = useMemo<InterfaceContextValue>(
    () => ({
      selected: official ? (implied ?? preference) : "modern",
      canSwitch: official && canSwitch,
      selectInterface,
      forgetAdminAccess,
    }),
    [implied, preference, canSwitch, selectInterface, forgetAdminAccess]
  );

  return <InterfaceContext.Provider value={value}>{children}</InterfaceContext.Provider>;
}

export function useTrialTabInterface() {
  const value = useContext(InterfaceContext);
  return { ...value, classic: official && value.selected === "classic" };
}

// Beta keeps its established links: "/admin" home and "← Back" to "/". In Official, both follow
// the selected interface so a Modern workflow never drops back into Classic.
export function useOperationsNavigation() {
  const { selected } = useTrialTabInterface();
  const homeLink = interfaceHomeLink(official ? selected : "modern");
  return {
    homeLink,
    backHref: official ? homeLink.href : "/",
    navigation: [
      { href: homeLink.href, label: homeLink.navigationLabel },
      { action: "SIGN_OUT", label: "Sign out" },
    ] as const,
  };
}
