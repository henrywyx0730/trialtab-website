import InterfaceSwitcher from "@/components/interface-switcher";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";

export default function ApplicationModeSwitcher() {
  const configuration = PUBLIC_TRIALTAB_APPLICATION_MODE;
  // Official offers Classic and Modern interfaces on its own origin and Session. It never links
  // to the separately deployed Beta, which has its own database, Session and sign-in.
  if (configuration.mode === "official") return <InterfaceSwitcher />;

  // Beta is a separate deployment, not an interface version. Say so, and never imply that a
  // Beta Session carries over to the Official site.
  return (
    <aside
      aria-label="TrialTab environment"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-700"
    >
      <span className="rounded-md border border-black px-2 py-1 font-semibold text-black">
        Public Beta
      </span>
      <span>Separate test site with its own accounts, sign-in, and data.</span>
      {configuration.officialOrigin ? (
        <a
          href={configuration.officialOrigin}
          className="font-semibold text-black underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
        >
          Go to the Official site (separate sign-in)
        </a>
      ) : null}
    </aside>
  );
}
