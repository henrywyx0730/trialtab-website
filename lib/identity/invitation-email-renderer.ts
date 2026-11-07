export type InvitationIdentityProjection =
  | {
      type: "PARTICIPANT";
      tournamentName: string;
      personName: string;
      teamDisplay: string;
    }
  | {
      type: "JUDGE";
      tournamentName: string;
      personName: string;
    };

type RenderActivationInvitationInput = {
  applicationOrigin: string;
  activationId: string;
  expiresAt: Date;
  identity: InvitationIdentityProjection;
};

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatExpiration(expiresAt: Date) {
  if (!Number.isFinite(expiresAt.getTime())) {
    throw new Error("Invitation expiration is invalid.");
  }

  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeStyle: "long",
    timeZone: "UTC",
  }).format(expiresAt);
}

function headerLine(value: string) {
  return value.split(/[\r\n]/, 1)[0].replace(/\s+/g, " ").trim();
}

export function buildActivationUrl(
  applicationOrigin: string,
  activationId: string
) {
  const url = new URL("/activate", applicationOrigin);
  url.hash = `id=${encodeURIComponent(activationId)}`;
  return url.toString();
}

export function renderActivationInvitation(
  input: RenderActivationInvitationInput
) {
  const role = input.identity.type === "PARTICIPANT" ? "Participant" : "Judge";
  const activationUrl = buildActivationUrl(
    input.applicationOrigin,
    input.activationId
  );
  // The long time style already names the UTC zone.
  const expiration = formatExpiration(input.expiresAt);
  const teamLine =
    input.identity.type === "PARTICIPANT"
      ? `Team: ${input.identity.teamDisplay}\n`
      : "";
  const invitedTo =
    input.identity.type === "PARTICIPANT"
      ? "You're invited to join a tournament in TrialTab."
      : "You're invited to judge a tournament in TrialTab.";
  const text = [
    "TrialTab invitation",
    "",
    invitedTo,
    "",
    `Tournament: ${input.identity.tournamentName}`,
    `For: ${input.identity.personName}`,
    `Role: ${role}`,
    ...(teamLine ? [teamLine.trimEnd()] : []),
    "",
    `Accept invitation: ${activationUrl}`,
    "",
    `This temporary link works once and expires ${expiration}.`,
    "Do not forward or share this invitation.",
    "If this invitation is not intended for you, ignore it and contact the tournament administrator.",
  ].join("\n");

  const tournamentName = escapeHtml(input.identity.tournamentName);
  const personName = escapeHtml(input.identity.personName);
  const teamHtml =
    input.identity.type === "PARTICIPANT"
      ? `<p style="margin:0 0 8px"><strong>Team:</strong> ${escapeHtml(input.identity.teamDisplay)}</p>`
      : "";
  const href = escapeHtml(activationUrl);
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#ffffff;color:#000000;font-family:Arial,sans-serif;line-height:1.5">
    <main style="max-width:560px;margin:0 auto">
      <h1 style="font-size:22px;margin:0 0 16px">TrialTab invitation</h1>
      <p style="margin:0 0 16px">${escapeHtml(invitedTo)}</p>
      <p style="margin:0 0 8px"><strong>Tournament:</strong> ${tournamentName}</p>
      <p style="margin:0 0 8px"><strong>For:</strong> ${personName}</p>
      <p style="margin:0 0 8px"><strong>Role:</strong> ${role}</p>
      ${teamHtml}
      <p style="margin:24px 0">
        <a href="${href}" style="display:inline-block;background:#000000;color:#ffffff;padding:12px 24px;border-radius:6px;font-weight:bold;text-decoration:none">Accept invitation</a>
      </p>
      <p style="margin:0 0 8px;font-size:14px">This temporary link works once and expires ${escapeHtml(expiration)}.</p>
      <p style="margin:0 0 8px;font-size:14px">Do not forward or share this invitation. If this invitation is not intended for you, ignore it and contact the tournament administrator.</p>
      <p style="margin:24px 0 0;font-size:12px;color:#525252">If the button doesn't work, copy this link into your browser:<br><span style="word-break:break-all">${href}</span></p>
    </main>
  </body>
</html>`;

  return {
    subject: `TrialTab invitation: ${headerLine(input.identity.tournamentName)}`,
    text,
    html,
  };
}
