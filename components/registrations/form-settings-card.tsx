"use client";

import { useState, type FormEvent } from "react";

import RegistrationQrCode from "@/components/registration-qr-code";
import type { AdminRegistrationsData } from "@/lib/registration/registration-client";

function suggestSlugFromName(name: string) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return base.length >= 3 ? base : "tournament-registration";
}

export default function FormSettingsCard({
  tournament,
  form,
  busy,
  onSave,
}: Readonly<{
  tournament: AdminRegistrationsData["tournament"];
  form: AdminRegistrationsData["form"];
  busy: boolean;
  onSave: (input: {
    slug: string;
    status: "OPEN" | "CLOSED";
    minTeamSize: number;
    maxTeamSize: number;
  }) => Promise<void>;
}>) {
  const [slug, setSlug] = useState(
    form?.slug ?? suggestSlugFromName(tournament.name)
  );
  const [status, setStatus] = useState<"OPEN" | "CLOSED">(
    form?.status === "CLOSED" ? "CLOSED" : "OPEN"
  );
  const [minTeamSize, setMinTeamSize] = useState(String(form?.minTeamSize ?? 4));
  const [maxTeamSize, setMaxTeamSize] = useState(String(form?.maxTeamSize ?? 8));
  const [copied, setCopied] = useState(false);

  const isLocked = form?.status === "LOCKED";
  const publicUrl =
    form && typeof window !== "undefined"
      ? `${window.location.origin}/register/${encodeURIComponent(form.slug)}`
      : form
        ? `/register/${encodeURIComponent(form.slug)}`
        : null;

  async function handleCopy() {
    if (!publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onSave({
      slug: slug.trim().toLowerCase(),
      status,
      minTeamSize: Number(minTeamSize),
      maxTeamSize: Number(maxTeamSize),
    });
  }

  return (
    <section
      aria-labelledby="form-settings-heading"
      className="mt-8 rounded-md border border-neutral-300 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="form-settings-heading" className="text-xl font-semibold">
            Public Registration Form
          </h2>
          <p className="mt-1 text-sm text-neutral-600">
            Captains submit a whole Full Team in one form, or individuals sign up as Free Agents. Teams are numbered sequentially (Team 1, Team 2, …).
          </p>
        </div>
        {form ? (
          <span
            className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
              form.status === "OPEN"
                ? "bg-emerald-100 text-emerald-900"
                : form.status === "LOCKED"
                  ? "bg-neutral-200 text-neutral-900"
                  : "bg-amber-100 text-amber-900"
            }`}
          >
            {form.status}
          </span>
        ) : (
          <span className="inline-flex rounded-full bg-neutral-100 px-3 py-1 text-xs font-semibold text-neutral-700">
            NOT CONFIGURED
          </span>
        )}
      </div>

      {publicUrl && form ? (
        <div className="mt-4 space-y-4 rounded-md border border-neutral-300 bg-neutral-50 px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <span className="block text-xs text-neutral-500">Shareable URL</span>
              <span className="block break-all font-mono text-sm font-medium text-black">
                {publicUrl}
              </span>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="min-h-10 rounded-md border border-black bg-white px-3.5 py-2 text-xs font-semibold hover:bg-neutral-100"
              >
                {copied ? "Copied" : "Copy link"}
              </button>
              <a
                href={`/register/${encodeURIComponent(form.slug)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-10 items-center rounded-md bg-[#0727bd] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#061f94]"
              >
                Open form ↗
              </a>
            </div>
          </div>
          <RegistrationQrCode url={publicUrl} slug={form.slug} />
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(14rem,1.4fr)_10rem_6.5rem_6.5rem_auto] lg:items-end"
      >
        <label className="block text-sm font-medium">
          URL Slug (`/register/...`)
          <input
            type="text"
            required
            disabled={busy || isLocked}
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            placeholder="spring-2026"
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 font-mono text-sm disabled:bg-neutral-100"
          />
        </label>
        <label className="block text-sm font-medium">
          Form Status
          <select
            disabled={busy || isLocked}
            value={status}
            onChange={(event) =>
              setStatus(event.target.value as "OPEN" | "CLOSED")
            }
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
          >
            <option value="OPEN">OPEN</option>
            <option value="CLOSED">CLOSED</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Min Size
          <input
            type="number"
            min={1}
            max={20}
            required
            disabled={busy || isLocked}
            value={minTeamSize}
            onChange={(event) => setMinTeamSize(event.target.value)}
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
          />
        </label>
        <label className="block text-sm font-medium">
          Max Size
          <input
            type="number"
            min={1}
            max={20}
            required
            disabled={busy || isLocked}
            value={maxTeamSize}
            onChange={(event) => setMaxTeamSize(event.target.value)}
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
          />
        </label>
        <button
          type="submit"
          disabled={busy || isLocked}
          className="min-h-11 rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-400"
        >
          {isLocked ? "Locked" : form ? "Save settings" : "Enable form"}
        </button>
      </form>
    </section>
  );
}
