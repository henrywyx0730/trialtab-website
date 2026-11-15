"use client";

import OfficialHeaderBar, { ClassicTabulatorBrand } from "@/components/official-header-bar";
import TrialTabBrand from "@/components/trialtab-brand";
import { useTrialTabInterface } from "@/components/trialtab-interface-context";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";

// Shared Official header for pages that own their <main> container. Render it before that
// container so its position never depends on the page's own padding or width. Beta: nothing.
export default function OfficialOperationsHeader() {
  const { classic, hasAdminAccess } = useTrialTabInterface();
  if (PUBLIC_TRIALTAB_APPLICATION_MODE.mode !== "official") return null;
  return (
    <OfficialHeaderBar
      // The dashboard is home only for a confirmed ADMIN; everyone else uses "/".
      brand={
        classic ? <ClassicTabulatorBrand /> : <TrialTabBrand href={hasAdminAccess ? "/admin" : "/"} />
      }
    />
  );
}
