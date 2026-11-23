"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import PasswordSetupForm from "@/components/password-setup-form";
import TrialTabBrand from "@/components/trialtab-brand";
import {
  requestSignInCode,
  restoreAuthenticationContext,
  verifySignInCode,
  type AuthenticationContextResult,
} from "@/lib/identity/authentication-entry-client";
import {
  loadPasswordStatus,
  signInWithPassword,
} from "@/lib/identity/password-entry-client";

type PageState = "CHECKING" | "SIGNED_OUT" | "UNAVAILABLE" | "OFFER_PASSWORD";
type EntryStep = "EMAIL" | "OTP";
type RequestState = "IDLE" | "REQUESTING" | "VERIFYING";
type SignInMethod = "CODE" | "PASSWORD";

const methodButtonClass = (active: boolean) =>
  `min-h-11 flex-1 rounded-md px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black ${
    active ? "bg-black text-white" : "text-black hover:bg-neutral-100"
  }`;

export default function LoginPage() {
  const router = useRouter();
  const [pageState, setPageState] = useState<PageState>("CHECKING");
  const [entryStep, setEntryStep] = useState<EntryStep>("EMAIL");
  const [requestState, setRequestState] = useState<RequestState>("IDLE");
  const [email, setEmail] = useState("");
  const [selector, setSelector] = useState("");
  const [otp, setOtp] = useState("");
  const [message, setMessage] = useState("");
  const [method, setMethod] = useState<SignInMethod>("CODE");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [signingInWithPassword, setSigningInWithPassword] = useState(false);
  // "Forgot password": sign in with a single-use email code, then choose a new password.
  const [resetAfterSignIn, setResetAfterSignIn] = useState(false);

  const applyAuthenticationResult = useCallback(
    (result: AuthenticationContextResult) => {
      if (result.kind === "AUTHENTICATED") {
        router.replace("/");
        return result.kind;
      }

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
    [router]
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
    const restored = await restoreAuthenticationContext();
    if (restored.kind !== "AUTHENTICATED") {
      applyAuthenticationResult(restored);
      setRequestState("IDLE");
      if (restored.kind === "ANONYMOUS") {
        setEntryStep("EMAIL");
        setMessage("Your sign-in session expired. Request a new code to continue.");
      }
      return;
    }
    if (resetAfterSignIn) {
      router.replace("/account/password?reset=1");
      return;
    }
    // Accounts without a password are offered one after an email-code sign-in. The session was
    // just established, so the server accepts a new password without asking for anything else.
    // Nothing is remembered in the browser: declining simply continues.
    const status = await loadPasswordStatus();
    if (status.kind === "READY" && !status.hasPassword && status.recentAuthentication) {
      setPageState("OFFER_PASSWORD");
      setRequestState("IDLE");
      return;
    }
    router.replace("/");
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (signingInWithPassword) return;
    const requestedEmail = email.trim();
    if (!requestedEmail || !password) {
      setMessage("Enter your email address and password.");
      return;
    }
    setSigningInWithPassword(true);
    setMessage("");
    const result = await signInWithPassword({ email: requestedEmail, password });
    if (result.kind === "SIGNED_IN") {
      setPassword("");
      const restored = await restoreSession();
      setSigningInWithPassword(false);
      if (restored === "ANONYMOUS") {
        setMessage("TrialTab could not keep you signed in. Try again.");
      }
      return;
    }
    setSigningInWithPassword(false);
    setMessage(
      result.kind === "INVALID_CREDENTIALS"
        ? "That email and password don't match a TrialTab account with a password. Check them, or sign in with an email code."
        : result.kind === "RATE_LIMITED"
          ? "Too many attempts. Please wait a few minutes, or sign in with an email code."
          : "TrialTab could not sign you in. Check your connection and try again."
    );
  }

  function chooseMethod(next: SignInMethod) {
    setMethod(next);
    setMessage("");
    setPassword("");
    setResetAfterSignIn(false);
    if (next === "CODE") setEntryStep("EMAIL");
  }

  function forgotPassword() {
    setMethod("CODE");
    setPassword("");
    setEntryStep("EMAIL");
    setResetAfterSignIn(true);
    setMessage(
      "Enter your email and we'll send a one-time sign-in code. After you sign in, you can choose a new password."
    );
  }

  function dismissPasswordOffer() {
    router.replace("/");
  }

  function changeEmail() {
    setSelector("");
    setOtp("");
    setEntryStep("EMAIL");
    setMessage("");
  }

  const busy = requestState !== "IDLE" || signingInWithPassword;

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
            <h1 className="text-4xl font-semibold leading-tight sm:text-5xl">
              Sign in to TrialTab
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-neutral-700 sm:text-lg">
              Use your password, or a temporary code sent to your verified email.
              Your tournament access is checked separately whenever you open a
              protected workflow.
            </p>

            {pageState === "SIGNED_OUT" && method === "CODE" ? (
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

            {pageState === "SIGNED_OUT" && entryStep === "EMAIL" ? (
              <div
                role="group"
                aria-label="Sign-in method"
                className="mb-6 flex gap-1 rounded-lg border border-neutral-300 p-1"
              >
                <button
                  type="button"
                  aria-pressed={method === "CODE"}
                  onClick={() => chooseMethod("CODE")}
                  disabled={busy}
                  className={methodButtonClass(method === "CODE")}
                >
                  Email code
                </button>
                <button
                  type="button"
                  aria-pressed={method === "PASSWORD"}
                  onClick={() => chooseMethod("PASSWORD")}
                  disabled={busy}
                  className={methodButtonClass(method === "PASSWORD")}
                >
                  Password
                </button>
              </div>
            ) : null}

            {pageState === "SIGNED_OUT" && entryStep === "EMAIL" && method === "PASSWORD" ? (
              <form onSubmit={submitPassword}>
                <h2 className="text-2xl font-semibold">Sign in with password</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Available after you set a password for your TrialTab account.
                </p>
                <label htmlFor="password-email" className="mt-6 block text-sm font-semibold">
                  Email address
                </label>
                <input
                  id="password-email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={busy}
                  className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-base outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100"
                  placeholder="you@example.com"
                />
                <label htmlFor="password" className="mt-5 block text-sm font-semibold">
                  Password
                </label>
                <input
                  id="password"
                  name="password"
                  type={passwordVisible ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                  className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-base outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100"
                />
                {/* "Forgot password?" sits at the password field's lower right. */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4">
                  <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={passwordVisible}
                      onChange={(event) => setPasswordVisible(event.target.checked)}
                      className="h-4 w-4 accent-black"
                    />
                    Show password
                  </label>
                  <button
                    type="button"
                    onClick={forgotPassword}
                    disabled={busy}
                    className="ml-auto min-h-11 text-sm font-semibold underline underline-offset-4 disabled:text-neutral-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                  >
                    Forgot password?
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="mt-4 w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  {signingInWithPassword ? "Signing in..." : "Sign in"}
                </button>
              </form>
            ) : null}

            {pageState === "OFFER_PASSWORD" ? (
              <div>
                <h2 className="text-2xl font-semibold">Sign in faster next time</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  You&rsquo;re signed in. Set a password to skip the email code on
                  future visits. Email codes keep working either way.
                </p>
                <PasswordSetupForm
                  requireCurrentPassword={false}
                  submitLabel="Save password and continue"
                  onSaved={() => router.replace("/")}
                  onReauthenticationRequired={() => router.replace("/")}
                  secondaryAction={
                    <button
                      type="button"
                      onClick={dismissPasswordOffer}
                      className="min-h-11 text-sm font-semibold underline underline-offset-4"
                    >
                      Not now
                    </button>
                  }
                />
              </div>
            ) : null}

            {pageState === "SIGNED_OUT" && entryStep === "EMAIL" && method === "CODE" ? (
              <form onSubmit={sendCode}>
                <h2 className="text-2xl font-semibold">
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
                <h2 className="text-2xl font-semibold">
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
            pageState !== "OFFER_PASSWORD" &&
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
