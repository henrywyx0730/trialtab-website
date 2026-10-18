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
  const expiration = `${formatExpiration(input.expiresAt)} UTC`;
  const teamLine =
    input.identity.type === "PARTICIPANT"
      ? `Team: ${input.identity.teamDisplay}\n`
      : "";
  const text = [
    "TrialTab invitation",
    "",
    `Tournament: ${input.identity.tournamentName}`,
    `For: ${input.identity.personName}`,
    `Role: ${role}`,
    ...(teamLine ? [teamLine.trimEnd()] : []),
    "",
    "This invitation is intended for you. Use the temporary Activation ID below to claim your tournament identity.",
    "",
    `Activation ID: ${input.activationId}`,
    `Activation link: ${activationUrl}`,
    `Expires: ${expiration}`,
    "",
    "Do not forward or share this invitation.",
    "If this invitation is not intended for you, do not use it and contact the tournament administrator.",
  ].join("\n");

  const tournamentName = escapeHtml(input.identity.tournamentName);
  const personName = escapeHtml(input.identity.personName);
  const teamHtml =
    input.identity.type === "PARTICIPANT"
      ? `<p><strong>Team:</strong> ${escapeHtml(input.identity.teamDisplay)}</p>`
      : "";
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#ffffff;color:#000000;font-family:Arial,sans-serif;line-height:1.5">
    <main style="max-width:640px;margin:0 auto">
      <h1 style="font-size:24px;margin:0 0 24px">TrialTab invitation</h1>
      <p><strong>Tournament:</strong> ${tournamentName}</p>
      <p><strong>For:</strong> ${personName}</p>
      <p><strong>Role:</strong> ${role}</p>
      ${teamHtml}
      <p>This invitation is intended for you. Use the temporary Activation ID below to claim your tournament identity.</p>
      <p><strong>Activation ID:</strong><br><code>${escapeHtml(input.activationId)}</code></p>
      <p><a href="${escapeHtml(activationUrl)}">Open invitation in TrialTab</a></p>
      <p><strong>Expires:</strong> ${escapeHtml(expiration)}</p>
      <p>Do not forward or share this invitation.</p>
      <p>If this invitation is not intended for you, do not use it and contact the tournament administrator.</p>
    </main>
  </body>
</html>`;

  return {
    subject: `TrialTab invitation: ${headerLine(input.identity.tournamentName)}`,
    text,
    html,
  };
}
