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
  expiredInterfacePreferenceCookie,
  interfaceHomeLink,
} from "@/lib/interface-navigation";

const ADMIN_ACCESS_RECHECK_MS = 60_000;

type InterfaceContextValue = Readonly<{
  // True once a live check confirms this Session holds ADMIN in some tournament. It only decides
  // where links point (for example the brand opens the dashboard); it grants nothing.
  hasAdminAccess: boolean;
  forgetAdminAccess: () => void;
}>;

const InterfaceContext = createContext<InterfaceContextValue>({
  hasAdminAccess: false,
  forgetAdminAccess: () => undefined,
});

const official = PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official";

// Official only: tracks whether the current Session has live ADMIN access, so links can
// point ADMINs at the dashboard and everyone else at "/". Every page and API still authorizes
// the Session and tournament on the server.
export function TrialTabInterfaceProvider({ children }: Readonly<{ children: ReactNode }>) {
  const pathname = usePathname();
  const [hasAdminAccess, setHasAdminAccess] = useState(false);
  const authorizedAt = useRef(0);

  // A preference cookie written by the retired interface switch is ignored everywhere; remove it
  // so it can never influence routing again.
  useEffect(() => {
    if (!official || !document.cookie.includes("trialtab_interface=")) return;
    document.cookie = expiredInterfacePreferenceCookie(window.location.protocol === "https:");
  }, []);

  // Every live access check in this tab (the pages' own and the one below) updates visibility.
  useEffect(() => {
    if (!official) return;
    return subscribeToAdminAccess((access) => {
      authorizedAt.current = access ? Date.now() : 0;
      setHasAdminAccess(access);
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
      setHasAdminAccess(authorized);
    });
    return () => {
      active = false;
    };
  }, [pathname]);

  const forgetAdminAccess = useCallback(() => {
    authorizedAt.current = 0;
    setHasAdminAccess(false);
  }, []);

  const value = useMemo<InterfaceContextValue>(
    () => ({
      hasAdminAccess: official && hasAdminAccess,
      forgetAdminAccess,
    }),
    [hasAdminAccess, forgetAdminAccess]
  );

  return <InterfaceContext.Provider value={value}>{children}</InterfaceContext.Provider>;
}

export function useTrialTabInterface() {
  return useContext(InterfaceContext);
}

// Both modes return to the Modern dashboard; Beta keeps its established "← Back" to "/".
export function useOperationsNavigation() {
  const homeLink = interfaceHomeLink("modern");
  return {
    homeLink,
    backHref: official ? homeLink.href : "/",
    navigation: [
      { href: homeLink.href, label: homeLink.navigationLabel },
      { action: "SIGN_OUT", label: "Sign out" },
    ] as const,
  };
}
