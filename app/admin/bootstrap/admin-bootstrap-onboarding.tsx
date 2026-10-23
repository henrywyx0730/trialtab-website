"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import TrialTabBrand from "@/components/trialtab-brand";
import {
  completeAdminBootstrap,
  requestAdminBootstrapCode,
} from "@/lib/identity/admin-bootstrap-entry-client";
import { restoreAuthenticationContext } from "@/lib/identity/authentication-entry-client";

type Step = "GRANT" | "OTP" | "RESTORING" | "SUCCESS" | "SESSION_UNAVAILABLE";
type RequestState = "IDLE" | "REQUESTING" | "VERIFYING" | "RESTORING";

const inputClass =
  "mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-base text-black outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:cursor-not-allowed disabled:bg-neutral-100";
const primaryButtonClass =
  "w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";

export default function AdminBootstrapOnboarding() {
  const [step, setStep] = useState<Step>("GRANT");
  const [requestState, setRequestState] = useState<RequestState>("IDLE");
  const [grant, setGrant] = useState("");
  const [selector, setSelector] = useState("");
  const [otp, setOtp] = useState("");
  const [message, setMessage] = useState("");

  const busy = requestState !== "IDLE";

  async function requestCode(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const submittedGrant = grant.trim();
    if (!submittedGrant) {
      setMessage("Enter the one-time bootstrap credential provided by the operator.");
      return;
    }

    setRequestState("REQUESTING");
    setMessage("");
    const result = await requestAdminBootstrapCode(submittedGrant);
    setRequestState("IDLE");

    if (result.kind === "RATE_LIMITED") {
      setMessage("Please wait before requesting another code.");
      return;
    }
    if (result.kind === "UNAVAILABLE") {
      setMessage(
        "TrialTab could not request a setup code. Check your connection and try again."
      );
      return;
    }

    setGrant(submittedGrant);
    setSelector(result.selector);
    setOtp("");
    setStep("OTP");
    setMessage(
      "If this setup request is eligible, a new code has been sent to the authorized email."
    );
  }

  async function restoreCompletedSession() {
    setRequestState("RESTORING");
    const result = await restoreAuthenticationContext();
    setRequestState("IDLE");
    if (result.kind === "AUTHENTICATED") {
      setStep("SUCCESS");
      setMessage("");
      return;
    }

    setStep("SESSION_UNAVAILABLE");
    setMessage(
      "Administrator setup was accepted, but TrialTab could not restore the session. Sign in with the authorized email or check the session again."
    );
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submittedOtp = otp.trim();
    if (!grant || !selector || !submittedOtp) {
      setMessage("Enter the code from the authorization email.");
      return;
    }

    setRequestState("VERIFYING");
    setMessage("");
    const result = await completeAdminBootstrap({
      grant,
      selector,
      otp: submittedOtp,
    });

    if (result.kind === "INVALID_OR_EXPIRED") {
      setRequestState("IDLE");
      setOtp("");
      setMessage(
        "That credential or code is incorrect or has expired. Request a new code or start again."
      );
      return;
    }
    if (result.kind === "RATE_LIMITED") {
      setRequestState("IDLE");
      setMessage("Too many attempts. Please wait before trying again.");
      return;
    }
    if (result.kind === "UNAVAILABLE") {
      setRequestState("IDLE");
      setMessage(
        "TrialTab could not complete administrator setup. Check your connection and try again."
      );
      return;
    }

    setGrant("");
    setSelector("");
    setOtp("");
    setStep("RESTORING");
    await restoreCompletedSession();
  }

  function startOver() {
    setGrant("");
    setSelector("");
    setOtp("");
    setMessage("");
    setRequestState("IDLE");
    setStep("GRANT");
  }

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8 lg:px-12">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-6xl flex-col">
        <header className="flex items-center justify-between border-b-2 border-black py-4">
          <TrialTabBrand context="Administrator setup" />
          <Link href="/" className="text-sm font-semibold hover:underline">
            Home
          </Link>
        </header>

        <section className="grid flex-1 items-center gap-10 py-10 lg:grid-cols-[minmax(0,1fr)_minmax(360px,460px)] lg:gap-16 lg:py-16">
          <div className="max-w-2xl">
            <h1 className="text-4xl font-semibold leading-tight sm:text-5xl">
              Set up the first administrator
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-neutral-700 sm:text-lg">
              Use the one-time credential issued by the trusted operator, then
              verify the temporary code sent to the authorized email address.
            </p>

            {step === "GRANT" || step === "OTP" ? (
              <ol className="mt-9 grid max-w-xl grid-cols-2 border-y border-neutral-300 text-sm">
                <li
                  className={`border-r border-neutral-300 py-4 pr-4 ${
                    step === "GRANT" ? "font-bold text-black" : "text-neutral-500"
                  }`}
                >
                  <span className="mr-2 tabular-nums">01</span>
                  Enter credential
                </li>
                <li
                  className={`py-4 pl-4 ${
                    step === "OTP" ? "font-bold text-black" : "text-neutral-500"
                  }`}
                >
                  <span className="mr-2 tabular-nums">02</span>
                  Verify code
                </li>
              </ol>
            ) : null}
          </div>

          <div className="rounded-lg border border-neutral-300 bg-white p-6 shadow-sm sm:p-8">
            {step === "GRANT" ? (
              <form onSubmit={requestCode}>
                <h2 className="text-2xl font-semibold">Enter the setup credential</h2>
                <p id="grant-help" className="mt-3 text-sm leading-6 text-neutral-700">
                  This one-time credential is separate from the verification code.
                  Keep it private and use it only on this page.
                </p>
                <label htmlFor="bootstrap-grant" className="mt-6 block text-sm font-semibold">
                  Bootstrap credential
                </label>
                <input
                  id="bootstrap-grant"
                  name="bootstrap-grant"
                  type="password"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  maxLength={128}
                  aria-describedby="grant-help"
                  value={grant}
                  onChange={(event) => setGrant(event.target.value)}
                  disabled={busy}
                  className={`${inputClass} font-mono`}
                />
                <button type="submit" disabled={busy} className={`mt-6 ${primaryButtonClass}`}>
                  {requestState === "REQUESTING" ? "Requesting code..." : "Request verification code"}
                </button>
              </form>
            ) : null}

            {step === "OTP" ? (
              <form onSubmit={verifyCode}>
                <h2 className="text-2xl font-semibold">Enter the verification code</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Enter the temporary code from the administrator setup email.
                </p>
                <label htmlFor="bootstrap-otp" className="mt-6 block text-sm font-semibold">
                  Verification code
                </label>
                <input
                  id="bootstrap-otp"
                  type="text"
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  spellCheck={false}
                  required
                  maxLength={9}
                  value={otp}
                  onChange={(event) => setOtp(event.target.value.toUpperCase())}
                  disabled={busy}
                  className={`${inputClass} text-center font-mono text-xl font-semibold uppercase tracking-[0.16em]`}
                  placeholder="ABCD-2345"
                />
                <button type="submit" disabled={busy} className={`mt-6 ${primaryButtonClass}`}>
                  {requestState === "VERIFYING" ? "Verifying..." : "Complete administrator setup"}
                </button>
                <div className="mt-5 flex flex-wrap justify-between gap-3 text-sm">
                  <button
                    type="button"
                    onClick={startOver}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    Start again
                  </button>
                  <button
                    type="button"
                    onClick={() => void requestCode()}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    {requestState === "REQUESTING" ? "Sending..." : "Send a new code"}
                  </button>
                </div>
              </form>
            ) : null}

            {step === "RESTORING" ? (
              <div role="status" className="py-12 text-center">
                <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
                <p className="mt-4 text-sm font-medium">Restoring your secure session...</p>
              </div>
            ) : null}

            {step === "SUCCESS" ? (
              <div>
                <h2 className="text-2xl font-semibold">Administrator access is ready</h2>
                <p className="mt-4 text-sm leading-6 text-neutral-700">
                  Your secure TrialTab session is active. Tournament permissions will
                  continue to be verified by the server.
                </p>
                <Link href="/admin" className={`mt-6 block text-center ${primaryButtonClass}`}>
                  Open the Admin Portal
                </Link>
              </div>
            ) : null}

            {step === "SESSION_UNAVAILABLE" ? (
              <div>
                <h2 className="text-2xl font-semibold">Check your session</h2>
                <p className="mt-4 text-sm leading-6 text-neutral-700">{message}</p>
                <div className="mt-6 grid gap-3 sm:grid-cols-2">
                  <Link
                    href="/login"
                    className="rounded-md border border-black px-4 py-3 text-center text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                  >
                    Sign in
                  </Link>
                  <button
                    type="button"
                    onClick={() => void restoreCompletedSession()}
                    disabled={busy}
                    className={primaryButtonClass}
                  >
                    {requestState === "RESTORING" ? "Checking..." : "Check session again"}
                  </button>
                </div>
              </div>
            ) : null}

            {(step === "GRANT" || step === "OTP") && message ? (
              <p
                role="status"
                aria-live="polite"
                className="mt-5 border-l-2 border-black bg-neutral-100 px-4 py-3 text-sm leading-6"
              >
                {message}
              </p>
            ) : null}
          </div>
        </section>

        <footer className="border-t border-neutral-300 py-4 text-xs leading-5 text-neutral-600">
          Administrator setup succeeds only after TrialTab verifies the one-time
          credential, email code, and current account state.
        </footer>
      </div>
    </main>
  );
}
