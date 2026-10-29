import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";

function ModeItem({
  active,
  href,
  children,
}: Readonly<{
  active: boolean;
  href: string | null;
  children: string;
}>) {
  const className = active
    ? "border-black bg-black text-white"
    : "border-neutral-300 bg-white text-black hover:border-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]";
  if (active || !href) {
    return (
      <span
        aria-current={active ? "page" : undefined}
        aria-disabled={!active && !href ? "true" : undefined}
        className={`inline-flex min-h-11 items-center rounded-md border px-3 py-2 text-xs font-semibold ${className} ${
          !active && !href ? "text-neutral-400" : ""
        }`}
      >
        {children}
      </span>
    );
  }
  return (
    <a href={href} className={`inline-flex min-h-11 items-center rounded-md border px-3 py-2 text-xs font-semibold ${className}`}>
      {children}
    </a>
  );
}

export default function ApplicationModeSwitcher() {
  const configuration = PUBLIC_TRIALTAB_APPLICATION_MODE;
  return (
    <nav aria-label="TrialTab mode" className="flex flex-wrap items-center gap-2">
      <ModeItem
        active={configuration.mode === "official"}
        href={configuration.officialOrigin}
      >
        Official Scoring
      </ModeItem>
      <ModeItem active={configuration.mode === "beta"} href={configuration.betaOrigin}>
        Beta Testing
      </ModeItem>
    </nav>
  );
}
