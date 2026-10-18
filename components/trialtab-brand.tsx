import Image from "next/image";
import Link from "next/link";

export default function TrialTabBrand({
  context,
  className = "",
}: Readonly<{
  context?: string;
  className?: string;
}>) {
  return (
    <Link
      href="/"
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
        <span className="border-l border-neutral-300 pl-3 text-[0.65rem] font-medium uppercase leading-4 tracking-[0.14em] text-neutral-600">
          {context}
        </span>
      ) : null}
    </Link>
  );
}
