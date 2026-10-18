"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import TrialTabBrand from "@/components/trialtab-brand";
import {
  logoutAuthenticatedUser,
  requestSignInCode,
  restoreAuthenticationContext,
  verifySignInCode,
  type AuthenticationContext,
  type AuthenticationContextResult,
} from "@/lib/identity/authentication-entry-client";

type PageState = "CHECKING" | "SIGNED_OUT" | "SIGNED_IN" | "UNAVAILABLE";
type EntryStep = "EMAIL" | "OTP";
type RequestState = "IDLE" | "REQUESTING" | "VERIFYING" | "SIGNING_OUT";

export default function LoginPage() {
  const [pageState, setPageState] = useState<PageState>("CHECKING");
  const [entryStep, setEntryStep] = useState<EntryStep>("EMAIL");
  const [requestState, setRequestState] = useState<RequestState>("IDLE");
  const [authentication, setAuthentication] =
    useState<AuthenticationContext | null>(null);
  const [email, setEmail] = useState("");
  const [selector, setSelector] = useState("");
  const [otp, setOtp] = useState("");
  const [message, setMessage] = useState("");

  const applyAuthenticationResult = useCallback(
    (result: AuthenticationContextResult) => {
      if (result.kind === "AUTHENTICATED") {
        setAuthentication(result.context);
        setPageState("SIGNED_IN");
        setMessage("");
        return result.kind;
      }

      setAuthentication(null);
      if (result.kind === "ANONYMOUS") {
        setPageState("SIGNED_OUT");
        return result.kind;
      }

      setPageState("UNAVAILABLE");
      setMessage(
        "TrialTab could not check your session. Try again when your connection is available."
      );
      return result.kind;
    },
    []
  );

  const restoreSession = useCallback(async () => {
    const result = await restoreAuthenticationContext();
    return applyAuthenticationResult(result);
  }, [applyAuthenticationResult]);

  useEffect(() => {
    let active = true;
    void restoreAuthenticationContext().then((result) => {
      if (active) applyAuthenticationResult(result);
    });
    return () => {
      active = false;
    };
  }, [applyAuthenticationResult]);

  async function sendCode(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const requestedEmail = email.trim();
    if (!requestedEmail) {
      setMessage("Enter the email address connected to your TrialTab account.");
      return;
    }

    setRequestState("REQUESTING");
    setMessage("");
    const result = await requestSignInCode(requestedEmail);
    setRequestState("IDLE");

    if (result.kind === "RATE_LIMITED") {
      setMessage("Please wait before requesting another code.");
      return;
    }
    if (result.kind === "UNAVAILABLE") {
      setMessage(
        "TrialTab could not send a sign-in code. Check your connection and try again."
      );
      return;
    }

    setEmail(requestedEmail);
    setSelector(result.selector);
    setOtp("");
    setEntryStep("OTP");
    setMessage(
      "If this email can sign in to TrialTab, a new code has been sent. Check your inbox."
    );
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submittedOtp = otp.trim();
    if (!selector || !submittedOtp) {
      setMessage("Enter the code from your email.");
      return;
    }

    setRequestState("VERIFYING");
    setMessage("");
    const result = await verifySignInCode({ selector, otp: submittedOtp });

    if (result.kind === "INVALID_OR_EXPIRED") {
      setRequestState("IDLE");
      setMessage(
        "That code is incorrect or has expired. Try again or request a new code."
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
        "TrialTab could not complete sign-in. Check your connection and try again."
      );
      return;
    }

    setSelector("");
    setOtp("");
    const restored = await restoreSession();
    setRequestState("IDLE");
    if (restored === "ANONYMOUS") {
      setEntryStep("EMAIL");
      setMessage("Your sign-in session expired. Request a new code to continue.");
    }
  }

  async function signOut() {
    setRequestState("SIGNING_OUT");
    setMessage("");
    const result = await logoutAuthenticatedUser();
    setRequestState("IDLE");

    if (result.kind === "UNAVAILABLE") {
      setMessage("TrialTab could not sign you out. Check your connection and try again.");
      return;
    }

    setAuthentication(null);
    setEmail("");
    setSelector("");
    setOtp("");
    setEntryStep("EMAIL");
    setPageState("SIGNED_OUT");
    setMessage("You are signed out.");
  }

  function changeEmail() {
    setSelector("");
    setOtp("");
    setEntryStep("EMAIL");
    setMessage("");
  }

  const busy = requestState !== "IDLE";

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8 lg:px-12">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-6xl flex-col">
        <header className="flex items-center justify-between border-b-2 border-black py-4">
          <TrialTabBrand context="Secure access" />
          <Link href="/" className="text-sm font-semibold hover:underline">
            Home
          </Link>
        </header>

        <section className="grid flex-1 items-center gap-10 py-10 lg:grid-cols-[minmax(0,1fr)_minmax(360px,460px)] lg:gap-16 lg:py-16">
          <div className="max-w-2xl">
            <p className="text-sm font-bold uppercase tracking-[0.16em] text-neutral-600">
              Secure account access
            </p>
            <h1 className="mt-4 text-4xl font-semibold leading-tight sm:text-5xl">
              Sign in to TrialTab
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-neutral-700 sm:text-lg">
              Use the temporary code sent to your verified email. Your tournament
              access is checked separately whenever you open a protected workflow.
            </p>

            {pageState === "SIGNED_OUT" ? (
              <ol className="mt-9 grid max-w-xl grid-cols-2 border-y border-neutral-300 text-sm">
                <li
                  className={`border-r border-neutral-300 py-4 pr-4 ${
                    entryStep === "EMAIL"
                      ? "font-bold text-black"
                      : "text-neutral-500"
                  }`}
                >
                  <span className="mr-2 tabular-nums">01</span>
                  Enter email
                </li>
                <li
                  className={`py-4 pl-4 ${
                    entryStep === "OTP"
                      ? "font-bold text-black"
                      : "text-neutral-500"
                  }`}
                >
                  <span className="mr-2 tabular-nums">02</span>
                  Verify code
                </li>
              </ol>
            ) : null}
          </div>

          <div className="rounded-lg border border-neutral-300 bg-white p-6 shadow-sm sm:p-8">
            {pageState === "CHECKING" ? (
              <div role="status" className="py-12 text-center">
                <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
                <p className="mt-4 text-sm font-medium">Checking your session...</p>
              </div>
            ) : null}

            {pageState === "UNAVAILABLE" ? (
              <div className="py-6">
                <h2 className="text-xl font-semibold">Session check unavailable</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">{message}</p>
                <button
                  type="button"
                  onClick={() => {
                    setPageState("CHECKING");
                    void restoreSession();
                  }}
                  className="mt-6 w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  Try again
                </button>
              </div>
            ) : null}

            {pageState === "SIGNED_IN" && authentication ? (
              <div>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Signed in
                </p>
                <h2 className="mt-3 text-2xl font-semibold">
                  Your TrialTab session is active
                </h2>
                <p className="mt-4 text-sm leading-6 text-neutral-700">
                  You are authenticated as a global TrialTab user. Tournament roles and
                  permissions are checked by the server when you access each workflow.
                </p>
                <dl className="mt-6 border-y border-neutral-300 py-4 text-sm">
                  <div className="flex items-center justify-between gap-4">
                    <dt className="font-medium text-neutral-600">Account ID</dt>
                    <dd
                      className="max-w-[65%] truncate font-mono text-xs"
                      title={authentication.user.id}
                    >
                      {authentication.user.id}
                    </dd>
                  </div>
                </dl>
                <div className="mt-6 grid gap-3 sm:grid-cols-2">
                  <Link
                    href="/"
                    className="rounded-md border border-black px-4 py-3 text-center text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                  >
                    Return home
                  </Link>
                  <button
                    type="button"
                    onClick={() => void signOut()}
                    disabled={busy}
                    className="rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                  >
                    {requestState === "SIGNING_OUT" ? "Signing out..." : "Sign out"}
                  </button>
                </div>
              </div>
            ) : null}

            {pageState === "SIGNED_OUT" && entryStep === "EMAIL" ? (
              <form onSubmit={sendCode}>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Step 1 of 2
                </p>
                <h2 className="mt-3 text-2xl font-semibold">
                  Request a sign-in code
                </h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Enter the verified email address connected to your TrialTab account.
                </p>
                <label htmlFor="email" className="mt-6 block text-sm font-semibold">
                  Email address
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={busy}
                  className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-base outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100"
                  placeholder="you@example.com"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="mt-6 w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  {requestState === "REQUESTING"
                    ? "Requesting code..."
                    : "Send sign-in code"}
                </button>
              </form>
            ) : null}

            {pageState === "SIGNED_OUT" && entryStep === "OTP" ? (
              <form onSubmit={verifyCode}>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Step 2 of 2
                </p>
                <h2 className="mt-3 text-2xl font-semibold">
                  Enter your email code
                </h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Enter the eight-character code sent for{" "}
                  <span className="font-semibold">{email}</span>.
                </p>
                <label htmlFor="otp" className="mt-6 block text-sm font-semibold">
                  Sign-in code
                </label>
                <input
                  id="otp"
                  name="otp"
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
                  className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-center font-mono text-xl font-semibold uppercase tracking-[0.16em] outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100"
                  placeholder="ABCD-2345"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="mt-6 w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  {requestState === "VERIFYING" ? "Signing in..." : "Sign in"}
                </button>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm">
                  <button
                    type="button"
                    onClick={changeEmail}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    Use another email
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendCode()}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    {requestState === "REQUESTING"
                      ? "Sending..."
                      : "Send a new code"}
                  </button>
                </div>
              </form>
            ) : null}

            {pageState !== "CHECKING" &&
            pageState !== "UNAVAILABLE" &&
            message ? (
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
          Sign-in confirms your global TrialTab account only. Tournament access is always
          determined from current server records.
        </footer>
      </div>
    </main>
  );
}
