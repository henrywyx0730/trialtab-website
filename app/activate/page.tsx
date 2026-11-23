"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import PasswordSetupForm from "@/components/password-setup-form";
import TrialTabBrand from "@/components/trialtab-brand";
import { loadPasswordStatus } from "@/lib/identity/password-entry-client";
import {
  acceptJudgeInvitation,
  canonicalizeActivationIdForEntry,
  claimActivationForAuthenticatedUser,
  completeAccountEstablishment,
  previewActivationInvitation,
  requestAccountEstablishmentCode,
  type ActivationIdentityPreview,
  type ActivationUnavailableReason,
} from "@/lib/identity/activation-entry-client";
import {
  logoutAuthenticatedUser,
  requestSignInCode,
  restoreAuthenticationContext,
  verifySignInCode,
  type AuthenticationContext,
  type AuthenticationContextResult,
} from "@/lib/identity/authentication-entry-client";

type FlowStep =
  | "LOADING"
  | "NO_INVITATION"
  | "UNAVAILABLE"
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
  | "ACCEPTING"
  | "REQUESTING_CODE"
  | "VERIFYING_CODE"
  | "CLAIMING";
type UnavailableState = ActivationUnavailableReason | "INVALID";

const inputClass =
  "mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-base outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100";
const primaryButtonClass =
  "w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";
const secondaryButtonClass =
  "w-full rounded-md border border-black px-4 py-3 text-sm font-semibold hover:bg-neutral-100 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";
const textButtonClass =
  "text-sm font-semibold underline underline-offset-4 disabled:text-neutral-400";

const unavailableCopy: Record<UnavailableState, { title: string; body: string }> = {
  USED: {
    title: "This invitation has already been accepted",
    body: "If you accepted it, sign in with the invited email to open the Judge Portal.",
  },
  EXPIRED: {
    title: "This invitation has expired",
    body: "Ask the tournament administrator to send you a new invitation.",
  },
  REVOKED: {
    title: "This invitation was withdrawn",
    body: "Contact the tournament administrator if you still need access.",
  },
  INVALID: {
    title: "This invitation link isn't valid",
    body: "Open the link from your most recent TrialTab invitation email, or ask the tournament administrator to send it again.",
  },
};

function judgePortalHref(tournamentId: string) {
  return `/judge?tournamentId=${encodeURIComponent(tournamentId)}`;
}

export default function ActivatePage() {
  const router = useRouter();
  const capturedFragmentId = useRef<string | null | undefined>(undefined);
  const acceptInFlight = useRef(false);
  const [flowStep, setFlowStep] = useState<FlowStep>("LOADING");
  const [sessionState, setSessionState] = useState<SessionState>("CHECKING");
  const [authentication, setAuthentication] =
    useState<AuthenticationContext | null>(null);
  const [requestState, setRequestState] = useState<RequestState>("IDLE");
  const [activationId, setActivationId] = useState("");
  const [preview, setPreview] = useState<ActivationIdentityPreview | null>(null);
  const [unavailable, setUnavailable] = useState<UnavailableState>("INVALID");
  const [accountConflict, setAccountConflict] = useState(false);
  const [portalHref, setPortalHref] = useState("");
  // After activation, an account without a password may set one (optional, skippable).
  const [passwordOffer, setPasswordOffer] = useState<"NONE" | "OFFERED" | "SAVED">("NONE");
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

  // Previewing is read-only: opening the link, or a mail scanner rendering
  // it, never activates anything. Acceptance needs an explicit click.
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
    if (result.kind === "INVALID_OR_UNAVAILABLE") {
      setActivationId("");
      setUnavailable(result.reason ?? "INVALID");
      setFlowStep("UNAVAILABLE");
      return;
    }
    setFlowStep("NO_INVITATION");
    setMessage(
      result.kind === "RATE_LIMITED"
        ? "Please wait a moment before opening this invitation again."
        : "TrialTab could not check this invitation. Check your connection and reload the page."
    );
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
        setFlowStep("NO_INVITATION");
        return;
      }
      const canonical = canonicalizeActivationIdForEntry(fragmentId);
      if (!canonical) {
        setUnavailable("INVALID");
        setFlowStep("UNAVAILABLE");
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
    setAccountConflict(false);
    setFlowStep("NO_INVITATION");
    setMessage("Invitation cleared. No account or tournament access was changed.");
  }

  async function openJudgePortal(tournamentId: string) {
    const href = judgePortalHref(tournamentId);
    clearSensitiveFlow();
    setPortalHref(href);
    setFlowStep("SUCCESS");
    setMessage("");
    // The invitation is already active; this only decides whether to offer a password first.
    const status = await loadPasswordStatus();
    if (status.kind === "READY" && !status.hasPassword && status.recentAuthentication) {
      setPasswordOffer("OFFERED");
      return;
    }
    router.replace(href);
  }

  async function acceptInvitation(options?: { signOutFirst?: boolean }) {
    if (acceptInFlight.current || !activationId) return;
    acceptInFlight.current = true;
    setRequestState("ACCEPTING");
    setMessage("");
    try {
      if (options?.signOutFirst) {
        const signedOut = await logoutAuthenticatedUser();
        if (signedOut.kind !== "SIGNED_OUT") {
          setMessage("TrialTab could not sign you out. Try again.");
          return;
        }
        setAuthentication(null);
        setSessionState("ANONYMOUS");
      }
      const result = await acceptJudgeInvitation(activationId);
      if (result.kind === "ACTIVATED") {
        setAccountConflict(false);
        await openJudgePortal(result.tournamentId);
      } else if (result.kind === "ACCOUNT_CONFLICT") {
        setAccountConflict(true);
      } else if (result.kind === "SIGN_IN_REQUIRED") {
        setAccountConflict(false);
        setFlowStep("SIGN_IN_EMAIL");
        setMessage(
          "This email already has a TrialTab account. Sign in to accept the invitation."
        );
      } else if (result.kind === "ACCOUNT_STEP_REQUIRED") {
        setFlowStep("ACCOUNT_CHOICE");
      } else if (result.kind === "INVALID_OR_UNAVAILABLE") {
        await loadPreview(activationId);
      } else if (result.kind === "CLAIM_CONFLICT") {
        setMessage(
          "This invitation can't be added to this TrialTab account. Contact the tournament administrator. No access was changed."
        );
      } else if (result.kind === "RATE_LIMITED") {
        setMessage("Please wait a moment before trying again.");
      } else {
        setMessage("TrialTab could not accept the invitation. Check your connection and try again.");
      }
    } finally {
      acceptInFlight.current = false;
      setRequestState("IDLE");
    }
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
      await loadPreview(activationId);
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
      await loadPreview(activationId);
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
        setFlowStep(preview?.type === "JUDGE" ? "CONFIRM" : "ACCOUNT_CHOICE");
        setMessage(
          preview?.type === "JUDGE"
            ? "Signed in. Accept the invitation to continue."
            : "Signed in. You can now claim this invitation."
        );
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
  const isJudge = preview?.type === "JUDGE";

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-xl flex-col">
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b-2 border-black py-4">
          {/* "/" is the authorized home router: the Modern dashboard or Classic home for an
              ADMIN, the Judge Portal links for a Judge, and sign-in when signed out. */}
          <Link
            href="/"
            className="-ml-2 inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md px-2 text-sm font-semibold text-black hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
          >
            <span aria-hidden="true" className="text-base leading-none">
              ←
            </span>
            Back to Home
          </Link>
          {/* The "Invitation" context label needs more room than a phone header has. */}
          <TrialTabBrand
            context="Invitation"
            className="min-w-0 [&>span]:hidden sm:[&>span]:inline"
          />
        </header>

        <section className="flex-1 py-10 sm:py-16">
          <div className="rounded-lg border border-neutral-300 bg-white p-6 shadow-sm sm:p-8">
            {flowStep === "LOADING" ? (
              <div role="status" className="py-12 text-center">
                <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
                <p className="mt-4 text-sm font-medium">Checking your invitation...</p>
              </div>
            ) : null}

            {flowStep === "NO_INVITATION" ? (
              <div>
                <h1 className="text-2xl font-semibold">Open your invitation link</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Use the Accept invitation button in your TrialTab invitation email.
                  The link opens this page with your invitation.
                </p>
                <Link href="/login" className={`mt-6 block text-center ${secondaryButtonClass}`}>
                  Sign in to TrialTab
                </Link>
              </div>
            ) : null}

            {flowStep === "UNAVAILABLE" ? (
              <div>
                <h1 className="text-2xl font-semibold">{unavailableCopy[unavailable].title}</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  {unavailableCopy[unavailable].body}
                </p>
                {unavailable === "USED" ? (
                  <Link href="/login" className={`mt-6 block text-center ${primaryButtonClass}`}>
                    Sign in
                  </Link>
                ) : null}
              </div>
            ) : null}

            {flowStep === "CONFIRM" && preview && isJudge ? (
              <div>
                <h1 className="text-2xl font-semibold">You&rsquo;re invited to judge</h1>
                <dl className="mt-6 divide-y divide-neutral-300 border-y border-neutral-300 text-sm">
                  <div className="grid grid-cols-[100px_1fr] gap-4 py-3">
                    <dt className="font-medium text-neutral-600">Tournament</dt>
                    <dd className="font-semibold">{preview.tournament.name}</dd>
                  </div>
                  <div className="grid grid-cols-[100px_1fr] gap-4 py-3">
                    <dt className="font-medium text-neutral-600">Judge</dt>
                    <dd className="font-semibold">{preview.displayName}</dd>
                  </div>
                </dl>
                {accountConflict ? (
                  <div
                    role="alert"
                    className="mt-6 border-l-2 border-black bg-neutral-100 px-4 py-3 text-sm leading-6"
                  >
                    You&rsquo;re signed in to a different TrialTab account, so this
                    invitation wasn&rsquo;t added to it. Sign out to accept it with the
                    invited email.
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() =>
                    void acceptInvitation({ signOutFirst: accountConflict })
                  }
                  disabled={busy}
                  aria-busy={requestState === "ACCEPTING"}
                  className={`mt-6 ${primaryButtonClass}`}
                >
                  {requestState === "ACCEPTING"
                    ? "Opening Judge Portal..."
                    : accountConflict
                      ? "Sign out and accept"
                      : "Accept and open Judge Portal"}
                </button>
                <p className="mt-4 text-xs leading-5 text-neutral-600">
                  Only accept if this invitation was sent to you. Accepting signs you
                  in with the email address that received it.
                </p>
                <button
                  type="button"
                  onClick={rejectIdentity}
                  disabled={busy}
                  className={`mt-4 ${textButtonClass}`}
                >
                  This is not me
                </button>
              </div>
            ) : null}

            {flowStep === "CONFIRM" && preview && !isJudge ? (
              <div>
                <h1 className="text-2xl font-semibold">Is this invitation yours?</h1>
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
                    <dd className="font-semibold">Participant</dd>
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
                <h1 className="text-2xl font-semibold">
                  {sessionState === "AUTHENTICATED"
                    ? "Claim with your signed-in account"
                    : "Connect a TrialTab account"}
                </h1>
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
                  className={`mt-5 ${textButtonClass}`}
                >
                  This is not me
                </button>
              </div>
            ) : null}

            {flowStep === "ESTABLISH_EMAIL" ? (
              <form onSubmit={sendEstablishmentCode}>
                <h1 className="text-2xl font-semibold">Choose your account email</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Choose the verified email for your TrialTab account.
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
                <h1 className="text-2xl font-semibold">Enter your email code</h1>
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
                    className={textButtonClass}
                  >
                    Change email
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendEstablishmentCode()}
                    disabled={busy}
                    className={textButtonClass}
                  >
                    {requestState === "REQUESTING_CODE" ? "Sending..." : "Send a new code"}
                  </button>
                </div>
              </form>
            ) : null}

            {flowStep === "SIGN_IN_EMAIL" ? (
              <form onSubmit={sendSignInCode}>
                <h1 className="text-2xl font-semibold">Sign in to accept</h1>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  Your invitation stays on this page while you sign in.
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
                <h1 className="text-2xl font-semibold">Enter your sign-in code</h1>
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
                    className={textButtonClass}
                  >
                    Change email
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendSignInCode()}
                    disabled={busy}
                    className={textButtonClass}
                  >
                    {requestState === "REQUESTING_CODE" ? "Sending..." : "Send a new code"}
                  </button>
                </div>
              </form>
            ) : null}

            {flowStep === "SUCCESS" ? (
              <div role={passwordOffer === "OFFERED" ? undefined : "status"}>
                <h1 className="text-2xl font-semibold">Your invitation is active</h1>
                {portalHref && passwordOffer === "OFFERED" ? (
                  <>
                    <p className="mt-4 text-sm leading-6 text-neutral-700">
                      You&rsquo;re signed in. Optionally set a password so you can sign in
                      without an email code next time. Email codes keep working either way.
                    </p>
                    <PasswordSetupForm
                      requireCurrentPassword={false}
                      submitLabel="Save password"
                      onSaved={() => setPasswordOffer("SAVED")}
                      onReauthenticationRequired={() => router.replace(portalHref)}
                      secondaryAction={
                        <Link
                          href={portalHref}
                          className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4"
                        >
                          Skip for now and open the Judge Portal
                        </Link>
                      }
                    />
                  </>
                ) : portalHref ? (
                  <>
                    <p className="mt-4 text-sm leading-6 text-neutral-700">
                      {passwordOffer === "SAVED"
                        ? "Password saved. You can sign in with your email and password next time."
                        : "Opening the Judge Portal..."}
                    </p>
                    <Link href={portalHref} className={`mt-6 block text-center ${primaryButtonClass}`}>
                      Open Judge Portal
                    </Link>
                  </>
                ) : (
                  <>
                    <p className="mt-4 text-sm leading-6 text-neutral-700">{message}</p>
                    <Link href="/" className={`mt-6 block text-center ${primaryButtonClass}`}>
                      Return to TrialTab
                    </Link>
                  </>
                )}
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
      </div>
    </main>
  );
}
