import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  TrialTabApplicationModeConfigurationError,
  assertBuildMatchesRuntimeMode,
  operationsHomeLink,
  resolveApplicationModeConfiguration,
  resolvePublicApplicationModeConfiguration,
} from "../lib/application-mode";
import { resolveApplicationDatabaseBackend } from "../lib/database/application-prisma";

const officialOrigin = "https://trialtab.org";
const betaOrigin = "https://beta.trialtab.org";

function deployedOfficialEnvironment(
  overrides: Record<string, string | undefined> = {}
) {
  return {
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "production",
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL:
      "postgresql://role:password@ep-official-pooler.us-east-1.aws.neon.tech/official?sslmode=require",
    TRIALTAB_APPLICATION_MODE: "official",
    TRIALTAB_DATA_PARTITION: "official",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: officialOrigin,
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: betaOrigin,
    NUMT_PUBLIC_APP_ORIGIN: officialOrigin,
    ...overrides,
  };
}

test("ordinary local development remains Beta Testing by default", () => {
  assert.deepEqual(resolveApplicationModeConfiguration({ NODE_ENV: "development" }), {
    mode: "beta",
    dataPartition: "beta",
    currentOrigin: null,
    officialOrigin: null,
    betaOrigin: null,
    deployed: false,
  });
  assert.deepEqual(resolvePublicApplicationModeConfiguration({}), {
    mode: "beta",
    officialOrigin: null,
    betaOrigin: null,
  });
});

test("explicit local modes may use distinct loopback HTTP origins", () => {
  assert.deepEqual(
    resolveApplicationModeConfiguration({
      NODE_ENV: "test",
      TRIALTAB_APPLICATION_MODE: "official",
      TRIALTAB_DATA_PARTITION: "official",
      NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
      NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "http://127.0.0.1:3417",
      NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "http://127.0.0.1:3418",
      NUMT_PUBLIC_APP_ORIGIN: "http://127.0.0.1:3417",
    }),
    {
      mode: "official",
      dataPartition: "official",
      currentOrigin: "http://127.0.0.1:3417",
      officialOrigin: "http://127.0.0.1:3417",
      betaOrigin: "http://127.0.0.1:3418",
      deployed: false,
    }
  );
});

test("an Official Scoring deployment requires a matching isolated partition and origins", () => {
  assert.deepEqual(
    resolveApplicationModeConfiguration(deployedOfficialEnvironment()),
    {
      mode: "official",
      dataPartition: "official",
      currentOrigin: officialOrigin,
      officialOrigin,
      betaOrigin,
      deployed: true,
    }
  );
  assert.equal(
    resolveApplicationDatabaseBackend(deployedOfficialEnvironment()),
    "postgresql"
  );
});

test("deployment mode configuration fails closed for missing or mismatched isolation", () => {
  for (const environment of [
    deployedOfficialEnvironment({ TRIALTAB_APPLICATION_MODE: undefined }),
    deployedOfficialEnvironment({ TRIALTAB_DATA_PARTITION: "beta" }),
    deployedOfficialEnvironment({ NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta" }),
    deployedOfficialEnvironment({ NUMT_PUBLIC_APP_ORIGIN: betaOrigin }),
    deployedOfficialEnvironment({ NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: officialOrigin }),
    deployedOfficialEnvironment({ NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "http://beta.trialtab.org" }),
  ]) {
    assert.throws(
      () => resolveApplicationModeConfiguration(environment),
      TrialTabApplicationModeConfigurationError
    );
    assert.throws(() => resolveApplicationDatabaseBackend(environment));
  }
});

test("Official Scoring is never available from a Vercel Preview deployment", () => {
  const preview = deployedOfficialEnvironment({ VERCEL_ENV: "preview" });
  assert.throws(
    () => resolveApplicationModeConfiguration(preview),
    TrialTabApplicationModeConfigurationError
  );
  assert.throws(() => resolveApplicationDatabaseBackend(preview));
});

test("public mode selection accepts only distinct exact HTTPS origins", () => {
  assert.deepEqual(
    resolvePublicApplicationModeConfiguration({
      NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
      NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: officialOrigin,
      NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: betaOrigin,
    }),
    { mode: "official", officialOrigin, betaOrigin }
  );
  assert.throws(
    () =>
      resolvePublicApplicationModeConfiguration({
        NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
        NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: officialOrigin,
        NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: officialOrigin,
      }),
    TrialTabApplicationModeConfigurationError
  );
});

test("the root server layout validates server and public mode together", () => {
  const source = readFileSync("app/layout.tsx", "utf8");
  assert.match(source, /resolveApplicationModeConfiguration\(\)/u);
  assert.match(source, /assertBuildMatchesRuntimeMode\(mode\)/u);
  assert.match(source, /data-trialtab-mode=\{mode\.mode\}/u);
});

test("operations pages return to the home of their own mode", () => {
  assert.deepEqual(operationsHomeLink("official"), {
    href: "/",
    navigationLabel: "Official workflow",
    backLabel: "Official workflow",
    returnLabel: "Return to Official workflow",
  });
  assert.deepEqual(operationsHomeLink("beta"), {
    href: "/admin",
    navigationLabel: "Dashboard",
    backLabel: "Admin dashboard",
    returnLabel: "Return to dashboard",
  });

  for (const path of [
    "app/teams/page.tsx",
    "app/pairings/page.tsx",
    "app/ballots/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.doesNotMatch(source, /"\/admin"/u, `${path} hard-codes the ADMIN dashboard`);
    assert.doesNotMatch(source, /Admin dashboard|Return to dashboard/u, path);
    // The home link follows the selected interface (Beta: dashboard; Official: Classic or Modern).
    assert.match(source, /useOperationsNavigation\(\)/u, path);
    assert.match(source, /homeLink\.href/u, path);
    assert.match(source, /homeLink\.backLabel/u, path);
    assert.doesNotMatch(source, /homeLink\.href\}?\?tournamentId/u, path);
  }
});

test("a deployed runtime must match the mode and origins inlined at build time", () => {
  const runtime = resolveApplicationModeConfiguration(deployedOfficialEnvironment());
  const build = { mode: "official", officialOrigin, betaOrigin } as const;
  assert.doesNotThrow(() => assertBuildMatchesRuntimeMode(runtime, build));

  for (const mismatched of [
    { ...build, mode: "beta" as const },
    { mode: "beta" as const, officialOrigin: null, betaOrigin: null },
    { ...build, betaOrigin: "https://other-beta.trialtab.org" },
    { ...build, officialOrigin: "https://other.trialtab.org" },
  ]) {
    assert.throws(
      () => assertBuildMatchesRuntimeMode(runtime, mismatched),
      TrialTabApplicationModeConfigurationError
    );
  }

  const local = resolveApplicationModeConfiguration({ NODE_ENV: "development" });
  assert.doesNotThrow(() =>
    assertBuildMatchesRuntimeMode(local, { ...build, mode: "official" })
  );

  const factory = readFileSync("lib/database/application-prisma.ts", "utf8");
  assert.match(factory, /assertBuildMatchesRuntimeMode\(/u);
});
