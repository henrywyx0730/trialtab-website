import {
  formatAuthenticationOtp,
  type AuthenticationChallengePurpose,
} from "./authentication-challenge";

type RenderInput = {
  purpose: AuthenticationChallengePurpose;
  otp: string;
  expiresAt: Date;
};

function copyForPurpose(purpose: AuthenticationChallengePurpose) {
  if (purpose === "SIGN_IN") {
    return {
      subject: "Your TrialTab sign-in code",
      action: "sign in to TrialTab",
    };
  }
  if (purpose === "ACCOUNT_ESTABLISHMENT") {
    return {
      subject: "Your TrialTab verification code",
      action: "verify your email for TrialTab account setup",
    };
  }
  if (purpose === "ADMIN_BOOTSTRAP") {
    return {
      subject: "Your TrialTab administrator setup code",
      action:
        "complete the one-time administrator setup initiated by a trusted TrialTab operator",
    };
  }
  throw new Error("Authentication email purpose is invalid.");
}

export function renderAuthenticationOtpEmail(input: RenderInput) {
  if (!Number.isFinite(input.expiresAt.getTime())) {
    throw new Error("Authentication code expiration is invalid.");
  }
  const otp = formatAuthenticationOtp(input.otp);
  const copy = copyForPurpose(input.purpose);
  const text = [
    copy.subject,
    "",
    `Use this single-use code to ${copy.action}:`,
    "",
    otp,
    "",
    "This code expires in 10 minutes.",
    "If you did not request this code, ignore this message. Do not share the code.",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#ffffff;color:#000000;font-family:Arial,sans-serif;line-height:1.5">
    <main style="max-width:560px;margin:0 auto">
      <h1 style="font-size:24px;margin:0 0 24px">${copy.subject}</h1>
      <p>Use this single-use code to ${copy.action}:</p>
      <p style="font-size:28px;font-weight:700;letter-spacing:2px"><code>${otp}</code></p>
      <p>This code expires in 10 minutes.</p>
      <p>If you did not request this code, ignore this message. Do not share the code.</p>
    </main>
  </body>
</html>`;

  return { subject: copy.subject, text, html };
}
