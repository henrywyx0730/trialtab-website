"use client";

import { useEffect, useMemo, useState } from "react";

import type { AwardField, ScoreField } from "@/lib/ballots/judge-ballot-portal";
import { trialSequenceSections } from "@/lib/ballots/trial-sequence";

type BallotNavItem = Readonly<{
  id: string;
  label: string;
  shortLabel: string;
  done: number | null;
  total: number | null;
}>;

function isValidScoreValue(value: string) {
  const trimmed = value.trim();
  if (!/^\d+$/u.test(trimmed)) return false;
  const numeric = Number(trimmed);
  return Number.isSafeInteger(numeric) && numeric >= 1 && numeric <= 10;
}

function buildNavItems(
  format: "4v4" | "6v6",
  scoreFields: readonly ScoreField[],
  awardFields: readonly AwardField[]
): readonly BallotNavItem[] {
  const scoreMap = new Map(scoreFields.map((field) => [field.key, field.value]));
  const countKeys = (keys: readonly string[]) =>
    keys.reduce((count, key) => count + (isValidScoreValue(scoreMap.get(key) ?? "") ? 1 : 0), 0);

  const sections = trialSequenceSections(format);
  const openingKeys = sections
    .filter((section) => section.phase === "opening")
    .flatMap((section) => section.keys);
  const closingKeys = sections
    .filter((section) => section.phase === "closing")
    .flatMap((section) => section.keys);

  const witnessItems: BallotNavItem[] = sections
    .filter((section) => section.phase === "case_in_chief")
    .flatMap((section) =>
      section.witnesses.map((witness) => ({
        id: `judge-witness-${section.side}-${witness.slot}`,
        label: `${section.side} Witness ${witness.slot}`,
        shortLabel: `${section.side} W${witness.slot}`,
        done: countKeys(witness.keys),
        total: witness.keys.length,
      }))
    );

  const filledAwards = awardFields.filter(
    (award) => award.studentName.trim().length > 0
  ).length;

  return [
    {
      id: "judge-section-openings",
      label: "Openings (P · D)",
      shortLabel: "Openings",
      done: countKeys(openingKeys),
      total: openingKeys.length,
    },
    ...witnessItems,
    {
      id: "judge-section-closings",
      label: "Closings (P · D)",
      shortLabel: "Closings",
      done: countKeys(closingKeys),
      total: closingKeys.length,
    },
    {
      id: "judge-section-awards",
      label: "Individual Awards",
      shortLabel: "Awards",
      done: filledAwards,
      total: awardFields.length,
    },
    {
      id: "judge-section-general-comments",
      label: "General Comments",
      shortLabel: "Comments",
      done: null,
      total: null,
    },
    {
      id: "judge-section-submit",
      label: "Summary & Submit",
      shortLabel: "Submit",
      done: null,
      total: null,
    },
  ];
}

function jumpToSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({
    behavior: reduced ? "auto" : "smooth",
    block: "start",
  });
}

export function useBallotNavState(
  format: "4v4" | "6v6",
  scoreFields: readonly ScoreField[],
  awardFields: readonly AwardField[]
) {
  const items = useMemo(
    () => buildNavItems(format, scoreFields, awardFields),
    [format, scoreFields, awardFields]
  );

  const totalScores = scoreFields.length;
  const scoredCount = useMemo(
    () =>
      scoreFields.reduce(
        (count, field) => count + (isValidScoreValue(field.value) ? 1 : 0),
        0
      ),
    [scoreFields]
  );

  const [activeId, setActiveId] = useState<string>(
    items[0]?.id ?? "judge-section-openings"
  );

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const elements = items
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null);
    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) {
          setActiveId(visible[0].target.id);
        }
      },
      { rootMargin: "-10% 0px -70% 0px", threshold: 0 }
    );

    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [items]);

  return { items, scoredCount, totalScores, activeId, setActiveId };
}

export function JudgeBallotMobileNav(props: Readonly<{
  items: readonly BallotNavItem[];
  scoredCount: number;
  totalScores: number;
  activeId: string;
  prosecutionTotal: number;
  defenseTotal: number;
  differential: number;
  onSelect: (id: string) => void;
}>) {
  const diffLabel =
    props.differential > 0
      ? `+${props.differential}`
      : String(props.differential);

  return (
    <nav
      aria-label="Ballot sections"
      className="sticky top-0 z-20 -mx-4 border-b border-black bg-white px-4 py-2.5 sm:-mx-6 sm:px-6 lg:hidden print:hidden"
    >
      <div className="flex items-center justify-between text-xs font-semibold">
        <span className="tabular-nums">
          {props.scoredCount} / {props.totalScores} scored
        </span>
        <span className="tabular-nums text-[#0727bd]">
          P {props.prosecutionTotal} · D {props.defenseTotal} ({diffLabel})
        </span>
      </div>
      <div className="mt-2 flex gap-4 overflow-x-auto pb-0.5">
        {props.items.map((item) => {
          const active = props.activeId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                props.onSelect(item.id);
                jumpToSection(item.id);
              }}
              className={`shrink-0 border-b-2 pb-1 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
                active
                  ? "border-[#0727bd] text-black"
                  : "border-transparent text-neutral-600 hover:text-black"
              }`}
            >
              {item.shortLabel}
              {item.done !== null && item.total !== null
                ? ` (${item.done}/${item.total})`
                : ""}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

export function JudgeBallotSidebarNav(props: Readonly<{
  items: readonly BallotNavItem[];
  scoredCount: number;
  totalScores: number;
  activeId: string;
  prosecutionTotal: number;
  defenseTotal: number;
  differential: number;
  dirty: boolean;
  editable: boolean;
  saving: boolean;
  disabled: boolean;
  onSelect: (id: string) => void;
}>) {
  const pct =
    props.totalScores > 0
      ? Math.round((props.scoredCount / props.totalScores) * 100)
      : 0;
  const diffLabel =
    props.differential > 0
      ? `+${props.differential}`
      : String(props.differential);

  return (
    <aside
      aria-label="Ballot navigation"
      className="hidden lg:sticky lg:top-6 lg:block print:hidden"
    >
      <div className="border-b border-neutral-200 pb-3">
        <p className="text-xs font-semibold text-neutral-600">Ballot progress</p>
        <div className="mt-1 flex items-baseline justify-between gap-2">
          <span className="text-base font-bold tabular-nums text-black">
            {props.scoredCount} / {props.totalScores} scored
          </span>
          <span className="text-xs tabular-nums text-neutral-500">{pct}%</span>
        </div>
        <div
          className="mt-2 h-1 w-full bg-neutral-200"
          role="progressbar"
          aria-valuenow={props.scoredCount}
          aria-valuemin={0}
          aria-valuemax={props.totalScores}
          aria-label="Ballot scoring progress"
        >
          <div
            className="h-full bg-[#0727bd] transition-[width] duration-150 motion-reduce:transition-none"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      <ul className="mt-3 space-y-0.5">
        {props.items.map((item) => {
          const active = props.activeId === item.id;
          const complete =
            item.done !== null &&
            item.total !== null &&
            item.total > 0 &&
            item.done === item.total;
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  props.onSelect(item.id);
                  jumpToSection(item.id);
                }}
                className={`flex w-full items-center justify-between gap-2 border-l-2 py-1.5 pl-3 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
                  active
                    ? "border-[#0727bd] font-semibold text-black"
                    : "border-neutral-200 text-neutral-600 hover:border-black hover:text-black"
                }`}
              >
                <span className="truncate">{item.label}</span>
                {item.done !== null && item.total !== null ? (
                  <span
                    className={`shrink-0 tabular-nums ${
                      complete
                        ? "font-semibold text-emerald-800"
                        : "text-neutral-500"
                    }`}
                  >
                    {item.done}/{item.total}
                    {complete ? " ✓" : ""}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-4 border-t border-neutral-200 pt-3">
        <p className="text-xs tabular-nums text-neutral-600">
          <strong className="text-black">P {props.prosecutionTotal}</strong> ·{" "}
          <strong className="text-black">D {props.defenseTotal}</strong> (Diff{" "}
          {diffLabel})
        </p>
        {props.dirty ? (
          <p className="mt-1 text-xs font-semibold text-[#0727bd]">
            Unsaved changes
          </p>
        ) : null}
        {props.editable ? (
          <button
            type="submit"
            disabled={props.disabled}
            className="mt-3 min-h-10 w-full rounded-md border border-black bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
          >
            {props.saving ? "Saving…" : "Save Draft"}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
