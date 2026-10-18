import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("public metadata uses the TrialTab product identity", () => {
  const layout = read("app/layout.tsx");

  assert.match(layout, /title:\s*"TrialTab"/);
  assert.match(layout, /applicationName:\s*"TrialTab"/);
  assert.match(layout, /Mock Trial Tournament Management & Tabulation/);
  assert.match(layout, /openGraph:/);
  assert.match(layout, /twitter:/);
  assert.doesNotMatch(layout, /NUMT Tabulator|for NUMT tournament operations/);
});

test("primary public and authenticated shells share the TrialTab wordmark", () => {
  const brand = read("components/trialtab-brand.tsx");
  assert.match(brand, /trialtab-lockup-horizontal-transparent\.png/);
  assert.doesNotMatch(brand, /trialtab-mark\.svg/);

  for (const path of [
    "app/page.tsx",
    "app/login/page.tsx",
    "app/activate/page.tsx",
    "app/judge/judge-portal.tsx",
    "app/admin/page.tsx",
  ]) {
    assert.match(read(path), /TrialTabBrand/);
  }

  const publicCopy = [
    read("app/page.tsx"),
    read("app/login/page.tsx"),
    read("app/activate/page.tsx"),
  ].join("\n");
  assert.match(publicCopy, /Mock Trial Tournament Management & Tabulation/);
  assert.match(
    read("app/page.tsx"),
    /trialtab-lockup-vertical-white\.png/
  );
  assert.doesNotMatch(
    publicCopy,
    /NUMT Tabulator|Back to NUMT|Sign in to NUMT|global NUMT|NUMT account/
  );
});

test("Next.js app icons exactly match the approved gavel-T assets", () => {
  assert.deepEqual(
    readFileSync("app/icon.png"),
    readFileSync("public/branding/trialtab-icon-dark-512.png")
  );
  assert.deepEqual(
    readFileSync("app/apple-icon.png"),
    readFileSync("public/branding/trialtab-apple-touch-icon-180.png")
  );
  assert.deepEqual(
    readFileSync("app/favicon.ico"),
    readFileSync("public/branding/trialtab-favicon.ico")
  );
  assert.doesNotMatch(read("app/layout.tsx"), /icons:\s*\{/);
});

test("platform branding changes preserve tournament and internal NUMT identities", () => {
  assert.match(read("app/setup/page.tsx"), /NUMT 2026 Summer/);
  assert.match(
    read("lib/identity/invitation-email-renderer.ts"),
    /identity\.tournamentName/
  );
  assert.match(
    read("lib/identity/resend-invitation-email-sender-core.ts"),
    /NUMT_PUBLIC_APP_ORIGIN/
  );
  assert.match(
    read("lib/identity/resend-authentication-email-sender-core.ts"),
    /NUMT_AUTH_FROM_ADDRESS|numt_auth_challenge_id/
  );
  assert.match(read("lib/identity/authenticated-fetch.ts"), /x-numt-csrf/);
});
