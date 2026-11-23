"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import PasswordSetupForm from "@/components/password-setup-form";
import TrialTabBrand from "@/components/trialtab-brand";
import {
  requestSignInCode,
  verifySignInCode,
} from "@/lib/identity/authentication-entry-client";
import {
  loadPasswordStatus,
  type PasswordStatusResult,
} from "@/lib/identity/password-entry-client";

type PageState = PasswordStatusResult | Readonly<{ kind: "LOADING" }> | Readonly<{ kind: "SAVED" }>;

const primaryButtonClass =
  "w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";

// Sets or changes the signed-in account's password. Passwords are an extra way to sign in to the
// same account: tournament access, memberships, and roles are unaffected, and email codes keep
// working. A recent sign-in (or the current password) is required; otherwise the page confirms
// the account with a single-use email code first.
export default function AccountPasswordPage() {
  const [state, setState] = useState<PageState>({ kind: "LOADING" });
  const [selector, setSelector] = useState("");
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [useEmailCode, setUseEmailCode] = useState(false);
  // Arriving from "Forgot password?" (read once the URL has settled after client navigation).
  const [reset, setReset] = useState(false);

  const refresh = useCallback(async () => {
    setState(await loadPasswordStatus());
  }, []);

  useEffect(() => {
    let active = true;
    void loadPasswordStatus().then((result) => {
      if (!active) return;
      setReset(new URLSearchParams(window.location.search).get("reset") === "1");
      setState(result);
    });
    return () => {
      active = false;
    };
  }, []);

  async function sendCode() {
    if (state.kind !== "READY" || !state.email || busy) return;
    setBusy(true);
    setMessage("");
    const result = await requestSignInCode(state.email);
    setBusy(false);
    if (result.kind === "ACCEPTED") {
      setSelector(result.selector);
      setOtp("");
      setMessage(`We sent a code to ${state.email}.`);
    } else {
      setMessage(
        result.kind === "RATE_LIMITED"
          ? "Please wait before requesting another code."
          : "TrialTab could not send a code. Check your connection and try again."
      );
    }
  }

  async function confirmCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selector || !otp.trim() || busy) return;
    setBusy(true);
    setMessage("");
    const result = await verifySignInCode({ selector, otp: otp.trim() });
    setBusy(false);
    if (result.kind === "VERIFIED") {
      setSelector("");
      setOtp("");
      setUseEmailCode(false);
      await refresh();
      return;
    }
    setMessage(
      result.kind === "INVALID_OR_EXPIRED"
        ? "That code is incorrect or has expired. Try again or request a new code."
        : result.kind === "RATE_LIMITED"
          ? "Too many attempts. Please wait before trying again."
          : "TrialTab could not check the code. Try again."
    );
  }

  const ready = state.kind === "READY" ? state : null;
  const needsCode = Boolean(
    ready && !ready.recentAuthentication && (!ready.hasPassword || useEmailCode)
  );
  const title = ready?.hasPassword ? "Change your password" : "Set a password";

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-xl flex-col">
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b-2 border-black py-4">
          <Link
            href="/"
            className="-ml-2 inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md px-2 text-sm font-semibold text-black hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
          >
            <span aria-hidden="true" className="text-base leading-none">
              ←
            </span>
            Back to Home
          </Link>
          <TrialTabBrand context="Account" className="min-w-0 [&>span]:hidden sm:[&>span]:inline" />
        </header>

        <section className="flex-1 py-10 sm:py-16">
          <div className="rounded-lg border border-neutral-300 bg-white p-6 shadow-sm sm:p-8">
            {state.kind === "LOADING" ? (
              <div role="status" className="py-12 text-center">
                <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
                <p className="mt-4 text-sm font-medium">Checking your session...</p>
              </div>
            ) : null}

            {state.kind === "AUTHENTICATION_REQUIRED" ? (
              <div>
                <h1 className="text-2xl font-semibold">Sign in to manage your password</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Forgot your password? Sign in with an email code, then choose a new one here.
                </p>
                <Link href="/login" className={`mt-6 block text-center ${primaryButtonClass}`}>
                  Sign in
                </Link>
              </div>
            ) : null}

            {state.kind === "UNAVAILABLE" ? (
              <div>
                <h1 className="text-2xl font-semibold">Password settings are unavailable</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Your account is unchanged. Check your connection and try again.
                </p>
                <button type="button" onClick={() => void refresh()} className={`mt-6 ${primaryButtonClass}`}>
                  Try again
                </button>
              </div>
            ) : null}

            {state.kind === "SAVED" ? (
              <div role="status">
                <h1 className="text-2xl font-semibold">Password saved</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  You can now sign in with your email and password. For your security, other
                  devices were signed out. Email codes still work.
                </p>
                <Link href="/" className={`mt-6 block text-center ${primaryButtonClass}`}>
                  Continue to TrialTab
                </Link>
              </div>
            ) : null}

            {ready ? (
              <div>
                <h1 className="text-2xl font-semibold">{reset ? "Choose a new password" : title}</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  {ready.email ? (
                    <>
                      For <span className="font-semibold">{ready.email}</span>.{" "}
                    </>
                  ) : null}
                  Your tournament access and roles stay exactly the same.
                </p>

                {needsCode ? (
                  <div className="mt-6 border-t border-neutral-200 pt-6">
                    <h2 className="text-lg font-semibold">Confirm it&rsquo;s you</h2>
                    <p className="mt-2 text-sm leading-6 text-neutral-700">
                      We&rsquo;ll email a one-time code before you set a password.
                    </p>
                    {selector ? (
                      <form onSubmit={confirmCode}>
                        <label htmlFor="account-otp" className="mt-5 block text-sm font-semibold">
                          Email code
                        </label>
                        <input
                          id="account-otp"
                          type="text"
                          autoComplete="one-time-code"
                          autoCapitalize="characters"
                          spellCheck={false}
                          maxLength={9}
                          value={otp}
                          onChange={(event) => setOtp(event.target.value.toUpperCase())}
                          disabled={busy}
                          className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-center font-mono text-xl font-semibold uppercase tracking-[0.16em] outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100"
                          placeholder="ABCD-2345"
                        />
                        <button type="submit" disabled={busy} className={`mt-5 ${primaryButtonClass}`}>
                          {busy ? "Checking..." : "Confirm code"}
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void sendCode()}
                        disabled={busy || !ready.email}
                        className={`mt-5 ${primaryButtonClass}`}
                      >
                        {busy ? "Sending..." : "Email me a code"}
                      </button>
                    )}
                  </div>
                ) : (
                  <PasswordSetupForm
                    requireCurrentPassword={ready.hasPassword && !ready.recentAuthentication}
                    submitLabel={ready.hasPassword ? "Change password" : "Save password"}
                    onSaved={() => setState({ kind: "SAVED" })}
                    onReauthenticationRequired={() => void refresh()}
                    secondaryAction={
                      ready.hasPassword && !ready.recentAuthentication ? (
                        <button
                          type="button"
                          onClick={() => setUseEmailCode(true)}
                          className="min-h-11 text-sm font-semibold underline underline-offset-4"
                        >
                          Forgot your current password? Use an email code
                        </button>
                      ) : undefined
                    }
                  />
                )}

                {message ? (
                  <p
                    role="status"
                    aria-live="polite"
                    className="mt-5 border-l-2 border-black bg-neutral-100 px-4 py-3 text-sm leading-6"
                  >
                    {message}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
