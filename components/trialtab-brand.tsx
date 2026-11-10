import Image from "next/image";
import Link from "next/link";
import type { ComponentProps } from "react";

export default function TrialTabBrand({
  href = "/",
  context,
  className = "",
  onNavigate,
}: Readonly<{
  href?: string;
  context?: string;
  className?: string;
  onNavigate?: ComponentProps<typeof Link>["onNavigate"];
}>) {
  return (
    <Link
      href={href}
      onNavigate={onNavigate}
      aria-label={context ? `TrialTab ${context}` : "TrialTab home"}
      className={`inline-flex items-center gap-3 text-black ${className}`}
    >
      <Image
        src="/branding/trialtab-lockup-horizontal-transparent.png"
        alt=""
        width={940}
        height={172}
        priority
        className="h-8 w-auto sm:h-9"
      />
      {context ? (
        <span className="border-l border-neutral-300 pl-3 text-xs font-medium leading-4 text-neutral-600">
          {context}
        </span>
      ) : null}
    </Link>
  );
}
