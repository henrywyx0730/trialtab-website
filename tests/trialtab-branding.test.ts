import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

function listTypeScriptReactFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listTypeScriptReactFiles(path);
    return entry.isFile() && path.endsWith(".tsx") ? [path] : [];
  });
}

test("public metadata uses the TrialTab product identity", () => {
  const layout = read("app/layout.tsx");
  const seo = read("lib/seo/site-metadata.ts");

  assert.match(layout, /rootMetadata\(PUBLIC_TRIALTAB_APPLICATION_MODE\.mode\)/);
  assert.match(seo, /TRIALTAB_NAME = "TrialTab"/);
  assert.match(seo, /applicationName:\s*TRIALTAB_NAME/);
  assert.match(seo, /TrialTab \| Mock Trial Tournament Management/);
  assert.match(seo, /openGraph:/);
  assert.match(seo, /twitter:/);
  for (const source of [layout, seo]) {
    assert.doesNotMatch(source, /NUMT Tabulator|for NUMT tournament operations/);
  }
});

test("primary public and authenticated shells share TrialTab branding", () => {
  const brand = read("components/trialtab-brand.tsx");
  const operationsShell = read("components/tournament-operations-shell.tsx");
  const adminPage = read("app/admin/page.tsx");
  assert.match(brand, /trialtab-lockup-horizontal-transparent\.png/);
  assert.doesNotMatch(brand, /trialtab-mark\.svg/);

  for (const path of [
    "app/page.tsx",
    "app/login/page.tsx",
    "app/activate/page.tsx",
    "app/judge/judge-portal.tsx",
  ]) {
    assert.match(read(path), /TrialTabBrand/);
  }

  assert.match(adminPage, /TournamentOperationsShell/);
  assert.match(operationsShell, /TrialTabBrand/);

  const publicCopy = [
    read("app/page.tsx"),
    read("app/login/page.tsx"),
    read("app/activate/page.tsx"),
  ].join("\n");
  assert.match(publicCopy, /Mock Trial Tournament Management &amp; Tabulation/);
  assert.doesNotMatch(
    publicCopy,
    /NUMT Tabulator|Back to NUMT|Sign in to NUMT|global NUMT|NUMT account/
  );
});

test("homepage presents the icon separately from selectable brand text", () => {
  const homepage = read("app/page.tsx");

  assert.match(homepage, /trialtab-icon-dark-512\.png/);
  assert.doesNotMatch(homepage, /trialtab-lockup-vertical-white\.png/);
  assert.match(homepage, /<h1[^>]*>[\s\S]*>Trial<[\s\S]*>Tab<[\s\S]*<\/h1>/);
  assert.match(homepage, /text-\[#0727bd\][^>]*>Tab</);
  assert.match(homepage, /Mock Trial Tournament Management &amp; Tabulation/);
  assert.doesNotMatch(
    homepage,
    />\s*(?:Tournament operations|Built for live rounds)\s*</i
  );
});

test("homepage icon interaction restrictions stay scoped to the decorative image", () => {
  const homepage = read("app/page.tsx");
  const globals = read("app/globals.css");

  assert.match(homepage, /alt=""/);
  assert.match(homepage, /aria-hidden="true"/);
  assert.match(homepage, /draggable=\{false\}/);
  assert.match(homepage, /onDragStart=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(homepage, /onContextMenu=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(homepage, /select-none/);
  assert.match(homepage, /-webkit-user-drag:none/);
  assert.equal(homepage.match(/select-none/g)?.length, 1);
  assert.doesNotMatch(globals, /user-select|contextmenu|dragstart/);
});

test("shared UI has no decorative uppercase eyebrow styling", () => {
  const userFacingSource = [
    ...listTypeScriptReactFiles("app"),
    ...listTypeScriptReactFiles("components"),
  ]
    .map(read)
    .join("\n");

  assert.doesNotMatch(
    userFacingSource,
    /<(?:h[1-6]|p|span)[^>]*className=(?:"[^"\n]*\buppercase\b[^"\n]*"|\{`[^`\n]*\buppercase\b[^`\n]*`\})/
  );
  assert.doesNotMatch(userFacingSource, />\s*(?:PLAINTIFF \/ PROSECUTION|DEFENSE)\s*</);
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
