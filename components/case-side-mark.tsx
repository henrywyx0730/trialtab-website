import { caseSideLabel, type CaseSide } from "@/lib/case-sides";

// Compact π / Δ side mark with a spelled-out accessible name ("Plaintiff").
export default function CaseSideMark({ side }: Readonly<{ side: CaseSide }>) {
  const label = caseSideLabel(side);
  return (
    <abbr title={label.name} className="no-underline" data-case-side={side}>
      <span aria-hidden="true">{label.symbol}</span>
      <span className="sr-only">{label.name}</span>
    </abbr>
  );
}
