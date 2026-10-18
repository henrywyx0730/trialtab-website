"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import TrialTabBrand from "@/components/trialtab-brand";
import {
  canonicalizeActivationIdForEntry,
  claimActivationForAuthenticatedUser,
  completeAccountEstablishment,
  previewActivationInvitation,
  requestAccountEstablishmentCode,
  type ActivationIdentityPreview,
} from "@/lib/identity/activation-entry-client";
import {
  requestSignInCode,
  restoreAuthenticationContext,
  verifySignInCode,
  type AuthenticationContext,
  type AuthenticationContextResult,
} from "@/lib/identity/authentication-entry-client";

type FlowStep =
  | "LOADING"
  | "ENTRY"
  | "CONFIRM"
  | "ACCOUNT_CHOICE"
  | "ESTABLISH_EMAIL"
  | "ESTABLISH_OTP"
  | "SIGN_IN_EMAIL"
  | "SIGN_IN_OTP"
  | "SUCCESS";
type SessionState = "CHECKING" | "AUTHENTICATED" | "ANONYMOUS" | "UNAVAILABLE";
type RequestState =
  | "IDLE"
  | "PREVIEWING"
  | "REQUESTING_CODE"
  | "VERIFYING_CODE"
  | "CLAIMING";

const inputClass =
  "mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-base outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100";
const primaryButtonClass =
  "w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";
const secondaryButtonClass =
  "w-full rounded-md border border-black px-4 py-3 text-sm font-semibold hover:bg-neutral-100 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";

export default function ActivatePage() {
  const capturedFragmentId = useRef<string | null | undefined>(undefined);
  const [flowStep, setFlowStep] = useState<FlowStep>("LOADING");
  const [sessionState, setSessionState] = useState<SessionState>("CHECKING");
  const [authentication, setAuthentication] =
    useState<AuthenticationContext | null>(null);
  const [requestState, setRequestState] = useState<RequestState>("IDLE");
  const [activationId, setActivationId] = useState("");
  const [preview, setPreview] = useState<ActivationIdentityPreview | null>(null);
  const [accountEmail, setAccountEmail] = useState("");
  const [establishmentSelector, setEstablishmentSelector] = useState("");
  const [establishmentOtp, setEstablishmentOtp] = useState("");
  const [signInEmail, setSignInEmail] = useState("");
  const [signInSelector, setSignInSelector] = useState("");
  const [signInOtp, setSignInOtp] = useState("");
  const [message, setMessage] = useState("");

  const applyAuthenticationResult = useCallback(
    (result: AuthenticationContextResult) => {
      if (result.kind === "AUTHENTICATED") {
        setAuthentication(result.context);
        setSessionState("AUTHENTICATED");
      } else if (result.kind === "ANONYMOUS") {
        setAuthentication(null);
        setSessionState("ANONYMOUS");
      } else {
        setAuthentication(null);
        setSessionState("UNAVAILABLE");
      }
      return result.kind;
    },
    []
  );

  const loadPreview = useCallback(async (candidate: string) => {
    setRequestState("PREVIEWING");
    setMessage("");
    const result = await previewActivationInvitation(candidate);
    setRequestState("IDLE");
    if (result.kind === "AVAILABLE") {
      setActivationId(candidate);
      setPreview(result.identity);
      setFlowStep("CONFIRM");
      return;
    }
    setPreview(null);
    setFlowStep("ENTRY");
    if (result.kind === "RATE_LIMITED") {
      setMessage("Please wait before checking this invitation again.");
    } else if (result.kind === "INVALID_OR_UNAVAILABLE") {
      setMessage(
        "This invitation is invalid, expired, revoked, or already used. Check the Activation ID or contact the tournament administrator."
      );
    } else {
      setMessage(
        "TrialTab could not check this invitation. Check your connection and try again."
      );
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (capturedFragmentId.current === undefined) {
      const fragment = window.location.hash;
      capturedFragmentId.current = new URLSearchParams(
        fragment.startsWith("#") ? fragment.slice(1) : fragment
      ).get("id");
      if (fragment) {
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${window.location.search}`
        );
      }
    }
    const fragmentId = capturedFragmentId.current;

    void restoreAuthenticationContext().then((result) => {
      if (active) applyAuthenticationResult(result);
    });

    void Promise.resolve().then(() => {
      if (!active) return;
      if (!fragmentId) {
        setFlowStep("ENTRY");
        return;
      }

      const canonical = canonicalizeActivationIdForEntry(fragmentId);
      if (!canonical) {
        setFlowStep("ENTRY");
        setMessage("The invitation link contains an invalid Activation ID.");
      } else {
        setActivationId(canonical);
        void loadPreview(canonical);
      }
    });
    return () => {
      active = false;
    };
  }, [applyAuthenticationResult, loadPreview]);

  function clearSensitiveFlow() {
    setActivationId("");
    setPreview(null);
    setAccountEmail("");
    setEstablishmentSelector("");
    setEstablishmentOtp("");
    setSignInEmail("");
    setSignInSelector("");
    setSignInOtp("");
  }

  function rejectIdentity() {
    clearSensitiveFlow();
    setFlowStep("ENTRY");
    setMessage("Invitation cleared. No account or tournament access was changed.");
  }

  async function submitActivationId(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const canonical = canonicalizeActivationIdForEntry(activationId);
    if (!canonical) {
      setMessage("Enter the complete Activation ID from your invitation.");
      return;
    }
    setActivationId(canonical);
    await loadPreview(canonical);
  }

  async function refreshSessionAfterActivation() {
    const result = await restoreAuthenticationContext();
    applyAuthenticationResult(result);
    clearSensitiveFlow();
    setFlowStep("SUCCESS");
    setMessage(
      result.kind === "AUTHENTICATED"
        ? "Your invitation is activated and your TrialTab session is ready."
        : "Your invitation was activated, but TrialTab could not refresh your session. Sign in again to continue."
    );
  }

  async function claimWithCurrentAccount() {
    setRequestState("CLAIMING");
    setMessage("");
    const result = await claimActivationForAuthenticatedUser(activationId);
    setRequestState("IDLE");
    if (result.kind === "CLAIMED") {
      await refreshSessionAfterActivation();
    } else if (result.kind === "AUTHENTICATION_REQUIRED") {
      setAuthentication(null);
      setSessionState("ANONYMOUS");
      setFlowStep("SIGN_IN_EMAIL");
      setMessage("Your session expired. Sign in again to claim this invitation.");
    } else if (result.kind === "CONFLICT") {
      setMessage(
        "This invitation cannot be added to the signed-in account. No account was changed."
      );
    } else if (result.kind === "INVALID_OR_UNAVAILABLE") {
      setMessage(
        "This invitation is invalid, expired, revoked, or already used."
      );
    } else if (result.kind === "RATE_LIMITED") {
      setMessage("Please wait before trying to activate this invitation again.");
    } else {
      setMessage("TrialTab could not activate this invitation. Try again.");
    }
  }

  async function sendEstablishmentCode(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const email = accountEmail.trim();
    if (!email) {
      setMessage("Enter the email address you want to use for your TrialTab account.");
      return;
    }
    setRequestState("REQUESTING_CODE");
    setMessage("");
    const result = await requestAccountEstablishmentCode({ activationId, email });
    setRequestState("IDLE");
    if (result.kind === "RATE_LIMITED") {
      setMessage("Please wait before requesting another code.");
    } else if (result.kind === "UNAVAILABLE") {
      setMessage("TrialTab could not send a code. Check your connection and try again.");
    } else {
      setAccountEmail(email);
      setEstablishmentSelector(result.selector);
      setEstablishmentOtp("");
      setFlowStep("ESTABLISH_OTP");
      setMessage(
        "If this invitation and email can establish an account, a new code has been sent."
      );
    }
  }

  async function verifyEstablishmentCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const otp = establishmentOtp.trim();
    if (!establishmentSelector || !otp) {
      setMessage("Enter the code from your email.");
      return;
    }
    setRequestState("VERIFYING_CODE");
    setMessage("");
    const result = await completeAccountEstablishment({
      activationId,
      selector: establishmentSelector,
      otp,
    });
    setRequestState("IDLE");
    if (result.kind === "ESTABLISHED") {
      await refreshSessionAfterActivation();
    } else if (result.kind === "INVALID_OR_EXPIRED") {
      setMessage(
        "That code is incorrect or expired, or this email cannot establish a new account. Try again or sign in to an existing account."
      );
    } else if (result.kind === "CONFLICT") {
      setMessage(
        "This invitation conflicts with the current account context. No account was changed."
      );
    } else if (result.kind === "INVALID_OR_UNAVAILABLE") {
      setMessage("This invitation is no longer available.");
    } else if (result.kind === "RATE_LIMITED") {
      setMessage("Too many attempts. Please wait before trying again.");
    } else {
      setMessage("TrialTab could not complete activation. Check your connection and retry.");
    }
  }

  async function sendSignInCode(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const email = signInEmail.trim();
    if (!email) {
      setMessage("Enter the email address connected to your TrialTab account.");
      return;
    }
    setRequestState("REQUESTING_CODE");
    setMessage("");
    const result = await requestSignInCode(email);
    setRequestState("IDLE");
    if (result.kind === "RATE_LIMITED") {
      setMessage("Please wait before requesting another code.");
    } else if (result.kind === "UNAVAILABLE") {
      setMessage("TrialTab could not send a sign-in code. Try again.");
    } else {
      setSignInEmail(email);
      setSignInSelector(result.selector);
      setSignInOtp("");
      setFlowStep("SIGN_IN_OTP");
      setMessage(
        "If this email can sign in to TrialTab, a new code has been sent."
      );
    }
  }

  async function verifyExistingAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const otp = signInOtp.trim();
    if (!signInSelector || !otp) {
      setMessage("Enter the code from your email.");
      return;
    }
    setRequestState("VERIFYING_CODE");
    setMessage("");
    const result = await verifySignInCode({ selector: signInSelector, otp });
    if (result.kind === "VERIFIED") {
      const restored = await restoreAuthenticationContext();
      applyAuthenticationResult(restored);
      setRequestState("IDLE");
      setSignInSelector("");
      setSignInOtp("");
      if (restored.kind === "AUTHENTICATED") {
        setFlowStep("ACCOUNT_CHOICE");
        setMessage("Signed in. You can now claim this invitation.");
      } else {
        setFlowStep("SIGN_IN_EMAIL");
        setMessage("Your session could not be restored. Request a new code.");
      }
    } else {
      setRequestState("IDLE");
      setMessage(
        result.kind === "INVALID_OR_EXPIRED"
          ? "That code is incorrect or expired. Try again or request a new code."
          : result.kind === "RATE_LIMITED"
            ? "Too many attempts. Please wait before trying again."
            : "TrialTab could not complete sign-in. Check your connection and retry."
      );
    }
  }

  const busy = requestState !== "IDLE";
  const roleLabel = preview?.type === "JUDGE" ? "Judge" : "Participant";

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8 lg:px-12">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-6xl flex-col">
        <header className="flex items-center justify-between border-b-2 border-black py-4">
          <TrialTabBrand context="Invitation activation" />
          <Link href="/" className="text-sm font-semibold hover:underline">
            Home
          </Link>
        </header>

        <section className="grid flex-1 items-center gap-10 py-10 lg:grid-cols-[minmax(0,1fr)_minmax(380px,480px)] lg:gap-16 lg:py-16">
          <div className="max-w-2xl">
            <p className="text-sm font-bold uppercase tracking-[0.16em] text-neutral-600">
              Tournament invitation
            </p>
            <h1 className="mt-4 text-4xl font-semibold leading-tight sm:text-5xl">
              Activate your tournament access
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-neutral-700 sm:text-lg">
              Confirm the invitation, then use a verified email to create or sign in
              to your global TrialTab account.
            </p>
            <div className="mt-9 border-y border-neutral-300 py-4 text-sm leading-6 text-neutral-700">
              Your account email does not need to match the address that received the
              invitation. Possession of an email address alone never proves this
              tournament identity.
            </div>
          </div>

          <div className="rounded-lg border border-neutral-300 bg-white p-6 shadow-sm sm:p-8">
            {flowStep === "LOADING" ? (
              <div role="status" className="py-12 text-center">
                <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
                <p className="mt-4 text-sm font-medium">Checking your invitation...</p>
              </div>
            ) : null}

            {flowStep === "ENTRY" ? (
              <form onSubmit={submitActivationId}>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Invitation
                </p>
                <h2 className="mt-3 text-2xl font-semibold">Enter Activation ID</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Use the temporary ID from your invitation email.
                </p>
                <label htmlFor="activation-id" className="mt-6 block text-sm font-semibold">
                  Activation ID
                </label>
                <input
                  id="activation-id"
                  name="activation-id"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  required
                  value={activationId}
                  onChange={(event) => setActivationId(event.target.value.toUpperCase())}
                  disabled={busy}
                  className={`${inputClass} font-mono uppercase`}
                  placeholder="N1-2345-6789-ABCD-EFGH-JKMN-PQRS-TVWX"
                />
                <button type="submit" disabled={busy} className={`mt-6 ${primaryButtonClass}`}>
                  {requestState === "PREVIEWING" ? "Checking..." : "Check invitation"}
                </button>
              </form>
            ) : null}

            {flowStep === "CONFIRM" && preview ? (
              <div>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Confirm identity
                </p>
                <h2 className="mt-3 text-2xl font-semibold">Is this invitation yours?</h2>
                <dl className="mt-6 divide-y divide-neutral-300 border-y border-neutral-300 text-sm">
                  <div className="grid grid-cols-[100px_1fr] gap-4 py-3">
                    <dt className="font-medium text-neutral-600">Tournament</dt>
                    <dd className="font-semibold">{preview.tournament.name}</dd>
                  </div>
                  <div className="grid grid-cols-[100px_1fr] gap-4 py-3">
                    <dt className="font-medium text-neutral-600">Name</dt>
                    <dd className="font-semibold">{preview.displayName}</dd>
                  </div>
                  <div className="grid grid-cols-[100px_1fr] gap-4 py-3">
                    <dt className="font-medium text-neutral-600">Role</dt>
                    <dd className="font-semibold">{roleLabel}</dd>
                  </div>
                </dl>
                <div className="mt-6 grid gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setFlowStep("ACCOUNT_CHOICE");
                      setMessage("");
                    }}
                    className={primaryButtonClass}
                  >
                    Yes, this is me
                  </button>
                  <button type="button" onClick={rejectIdentity} className={secondaryButtonClass}>
                    This is not me
                  </button>
                </div>
              </div>
            ) : null}

            {flowStep === "ACCOUNT_CHOICE" ? (
              <div>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Account
                </p>
                <h2 className="mt-3 text-2xl font-semibold">
                  {sessionState === "AUTHENTICATED"
                    ? "Claim with your signed-in account"
                    : "Connect a TrialTab account"}
                </h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  {sessionState === "AUTHENTICATED"
                    ? "The server will recheck your current account and tournament authority before claiming this invitation."
                    : "Create a verified account or sign in to an existing one. Your invitation stays only on this page while you continue."}
                </p>
                {sessionState === "AUTHENTICATED" && authentication ? (
                  <button
                    type="button"
                    onClick={() => void claimWithCurrentAccount()}
                    disabled={busy}
                    className={`mt-6 ${primaryButtonClass}`}
                  >
                    {requestState === "CLAIMING" ? "Activating..." : "Activate invitation"}
                  </button>
                ) : (
                  <div className="mt-6 grid gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setFlowStep("ESTABLISH_EMAIL");
                        setMessage("");
                      }}
                      disabled={sessionState === "CHECKING"}
                      className={primaryButtonClass}
                    >
                      Create a TrialTab account
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFlowStep("SIGN_IN_EMAIL");
                        setMessage("");
                      }}
                      disabled={sessionState === "CHECKING"}
                      className={secondaryButtonClass}
                    >
                      Sign in to an existing account
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={rejectIdentity}
                  disabled={busy}
                  className="mt-5 text-sm font-semibold underline underline-offset-4 disabled:text-neutral-400"
                >
                  This is not me
                </button>
              </div>
            ) : null}

            {flowStep === "ESTABLISH_EMAIL" ? (
              <form onSubmit={sendEstablishmentCode}>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  New account
                </p>
                <h2 className="mt-3 text-2xl font-semibold">Choose your account email</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  This may be different from the email that received the invitation.
                </p>
                <label htmlFor="account-email" className="mt-6 block text-sm font-semibold">
                  Email address
                </label>
                <input
                  id="account-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  value={accountEmail}
                  onChange={(event) => setAccountEmail(event.target.value)}
                  disabled={busy}
                  className={inputClass}
                  placeholder="you@example.com"
                />
                <button type="submit" disabled={busy} className={`mt-6 ${primaryButtonClass}`}>
                  {requestState === "REQUESTING_CODE" ? "Sending..." : "Send verification code"}
                </button>
              </form>
            ) : null}

            {flowStep === "ESTABLISH_OTP" ? (
              <form onSubmit={verifyEstablishmentCode}>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Verify new account
                </p>
                <h2 className="mt-3 text-2xl font-semibold">Enter your email code</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Enter the eight-character code sent for <strong>{accountEmail}</strong>.
                </p>
                <label htmlFor="establishment-otp" className="mt-6 block text-sm font-semibold">
                  Verification code
                </label>
                <input
                  id="establishment-otp"
                  type="text"
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  spellCheck={false}
                  required
                  maxLength={9}
                  value={establishmentOtp}
                  onChange={(event) => setEstablishmentOtp(event.target.value.toUpperCase())}
                  disabled={busy}
                  className={`${inputClass} text-center font-mono text-xl font-semibold uppercase tracking-[0.16em]`}
                  placeholder="ABCD-2345"
                />
                <button type="submit" disabled={busy} className={`mt-6 ${primaryButtonClass}`}>
                  {requestState === "VERIFYING_CODE" ? "Activating..." : "Verify and activate"}
                </button>
                <div className="mt-5 flex flex-wrap justify-between gap-3 text-sm">
                  <button
                    type="button"
                    onClick={() => {
                      setEstablishmentSelector("");
                      setEstablishmentOtp("");
                      setFlowStep("ESTABLISH_EMAIL");
                      setMessage("");
                    }}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    Change email
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendEstablishmentCode()}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    {requestState === "REQUESTING_CODE" ? "Sending..." : "Send a new code"}
                  </button>
                </div>
              </form>
            ) : null}

            {flowStep === "SIGN_IN_EMAIL" ? (
              <form onSubmit={sendSignInCode}>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Existing account
                </p>
                <h2 className="mt-3 text-2xl font-semibold">Sign in without leaving</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Your invitation remains in memory while you sign in on this page.
                </p>
                <label htmlFor="sign-in-email" className="mt-6 block text-sm font-semibold">
                  Verified account email
                </label>
                <input
                  id="sign-in-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  value={signInEmail}
                  onChange={(event) => setSignInEmail(event.target.value)}
                  disabled={busy}
                  className={inputClass}
                  placeholder="you@example.com"
                />
                <button type="submit" disabled={busy} className={`mt-6 ${primaryButtonClass}`}>
                  {requestState === "REQUESTING_CODE" ? "Sending..." : "Send sign-in code"}
                </button>
              </form>
            ) : null}

            {flowStep === "SIGN_IN_OTP" ? (
              <form onSubmit={verifyExistingAccount}>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Existing account
                </p>
                <h2 className="mt-3 text-2xl font-semibold">Enter your sign-in code</h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Enter the code sent for <strong>{signInEmail}</strong>.
                </p>
                <label htmlFor="sign-in-otp" className="mt-6 block text-sm font-semibold">
                  Sign-in code
                </label>
                <input
                  id="sign-in-otp"
                  type="text"
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  spellCheck={false}
                  required
                  maxLength={9}
                  value={signInOtp}
                  onChange={(event) => setSignInOtp(event.target.value.toUpperCase())}
                  disabled={busy}
                  className={`${inputClass} text-center font-mono text-xl font-semibold uppercase tracking-[0.16em]`}
                  placeholder="ABCD-2345"
                />
                <button type="submit" disabled={busy} className={`mt-6 ${primaryButtonClass}`}>
                  {requestState === "VERIFYING_CODE" ? "Signing in..." : "Sign in and continue"}
                </button>
                <div className="mt-5 flex flex-wrap justify-between gap-3 text-sm">
                  <button
                    type="button"
                    onClick={() => {
                      setSignInSelector("");
                      setSignInOtp("");
                      setFlowStep("SIGN_IN_EMAIL");
                      setMessage("");
                    }}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    Change email
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendSignInCode()}
                    disabled={busy}
                    className="font-semibold underline underline-offset-4 disabled:text-neutral-400"
                  >
                    {requestState === "REQUESTING_CODE" ? "Sending..." : "Send a new code"}
                  </button>
                </div>
              </form>
            ) : null}

            {flowStep === "SUCCESS" ? (
              <div>
                <p className="text-sm font-bold uppercase tracking-[0.14em] text-neutral-600">
                  Activation complete
                </p>
                <h2 className="mt-3 text-2xl font-semibold">Your invitation is active</h2>
                <p className="mt-4 text-sm leading-6 text-neutral-700">{message}</p>
                <Link href="/" className={`mt-6 block text-center ${primaryButtonClass}`}>
                  Return to TrialTab
                </Link>
              </div>
            ) : null}

            {flowStep !== "LOADING" && flowStep !== "SUCCESS" && message ? (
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
          Activation establishes tournament access only after the server verifies the
          invitation, account, and current identity rules.
        </footer>
      </div>
    </main>
  );
}
