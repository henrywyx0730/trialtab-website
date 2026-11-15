import type { CSSProperties, RefObject } from "react";

// Shown only after the server confirms that a Judge's Ballot was submitted and stored. The burst
// is decorative and plays once per mount (about 1.1s, CSS only); `animate={false}` and
// prefers-reduced-motion both render the same final state without motion. The text lives inside
// the page's polite live region, so it is announced, and the panel takes focus like any notice.

type Piece = Readonly<{ x: number; y: number; rotate: number; delay: number; color: string; round: boolean }>;

const COLORS = ["#0727bd", "#5b74ff", "#111827", "#b9c4ff"] as const;

// Fixed geometry (no randomness): the same burst on every render, server or client.
const PIECES: readonly Piece[] = Array.from({ length: 14 }, (_, index) => {
  const angle = (index / 14) * Math.PI * 2 - Math.PI / 2;
  const distance = index % 2 === 0 ? 40 : 28;
  return {
    x: Math.round(Math.cos(angle) * distance),
    y: Math.round(Math.sin(angle) * distance),
    rotate: (index % 3 === 0 ? -1 : 1) * (120 + index * 17),
    delay: (index % 4) * 25,
    color: COLORS[index % COLORS.length],
    round: index % 3 === 1,
  };
});

export default function BallotSubmittedConfirmation({
  animate,
  focusRef,
}: Readonly<{ animate: boolean; focusRef?: RefObject<HTMLDivElement | null> }>) {
  return (
    <div
      ref={focusRef}
      tabIndex={-1}
      data-ballot-submitted=""
      data-notice-kind="SUCCESS"
      data-animate={animate ? "true" : "false"}
      className="trialtab-ballot-success flex max-w-md items-start gap-3 rounded-md border border-[#0727bd]/25 bg-[#f4f6ff] p-4 text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
    >
      <span className="relative flex h-10 w-10 shrink-0 items-center justify-center">
        <span aria-hidden="true" className="trialtab-ballot-success-burst pointer-events-none absolute inset-0">
          {PIECES.map((piece, index) => (
            <span
              key={index}
              className={`trialtab-ballot-success-piece ${piece.round ? "h-1.5 w-1.5 rounded-full" : "h-1 w-2 rounded-[1px]"}`}
              style={
                {
                  backgroundColor: piece.color,
                  "--tx": `${piece.x}px`,
                  "--ty": `${piece.y}px`,
                  "--r": `${piece.rotate}deg`,
                  "--d": `${piece.delay}ms`,
                } as CSSProperties
              }
            />
          ))}
        </span>
        <span
          aria-hidden="true"
          className="trialtab-ballot-success-badge relative flex h-10 w-10 items-center justify-center rounded-full bg-[#0727bd]"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none">
            <path
              className="trialtab-ballot-success-check"
              d="M5 12.5l4.5 4.5L19 7.5"
              stroke="#ffffff"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
            />
          </svg>
        </span>
      </span>
      <div className="min-w-0">
        <p className="font-semibold">Ballot Submitted Successfully</p>
        <p className="mt-1 text-sm leading-6 text-neutral-700">
          Your Ballot was saved and is now locked.
        </p>
      </div>
    </div>
  );
}
