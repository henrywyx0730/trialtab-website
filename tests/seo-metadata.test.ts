import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  PRIVATE_ROUTE_METADATA,
  PUBLIC_INDEXABLE_PATHS,
  robotsFor,
  rootMetadata,
  serializeStructuredData,
  sitemapFor,
  structuredData,
  TRIALTAB_DESCRIPTION,
  TRIALTAB_TITLE,
} from "../lib/seo/site-metadata";

const read = (path: string) => readFileSync(path, "utf8");

test("Official root metadata presents the product and is indexable at https://trialtab.org", () => {
  const metadata = rootMetadata("official");
  assert.equal(metadata.metadataBase?.toString(), "https://trialtab.org/");
  assert.deepEqual(metadata.title, {
    default: "TrialTab | Mock Trial Tournament Management",
    template: "%s | TrialTab",
  });
  assert.equal(
    metadata.description,
    "Official mock trial tournament management platform for NUMT (National United Mock Trial) and partner competitions — pairings, judge scheduling, digital ballots, and results."
  );
  assert.deepEqual(metadata.alternates, { canonical: "/" });
  assert.deepEqual(metadata.robots, { index: true, follow: true });
  assert.deepEqual(metadata.openGraph, {
    type: "website",
    siteName: "TrialTab",
    title: TRIALTAB_TITLE,
    description: TRIALTAB_DESCRIPTION,
    locale: "en_US",
    url: "/",
  });
  assert.deepEqual(metadata.twitter, {
    card: "summary_large_image",
    title: TRIALTAB_TITLE,
    description: TRIALTAB_DESCRIPTION,
  });
});

test("Beta and local builds are noindex and never claim the Official canonical URL", () => {
  const metadata = rootMetadata("beta");
  assert.deepEqual(metadata.robots, { index: false, follow: false });
  assert.equal(metadata.alternates, undefined);
  assert.equal((metadata.openGraph as { url?: string }).url, undefined);
  assert.deepEqual(robotsFor("beta"), { rules: { userAgent: "*", allow: "/", disallow: "/api/" } });
  assert.deepEqual(sitemapFor("beta"), []);
});

test("robots.txt allows the public site, excludes API routes, and points to the sitemap", () => {
  assert.deepEqual(robotsFor("official"), {
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    sitemap: "https://trialtab.org/sitemap.xml",
  });
});

test("the sitemap lists only the canonical public homepage", () => {
  assert.deepEqual(PUBLIC_INDEXABLE_PATHS, ["/"]);
  assert.deepEqual(sitemapFor("official"), [{ url: "https://trialtab.org/" }]);
});

test("every private top-level route segment is noindex through its layout", () => {
  assert.deepEqual(PRIVATE_ROUTE_METADATA, {
    robots: { index: false, follow: false },
    alternates: { canonical: null },
  });
  // Route segments are directories that contain a page (generated Prisma
  // clients under app/generated are not routes).
  const hasPage = (directory: string): boolean =>
    readdirSync(directory, { withFileTypes: true }).some((entry) =>
      entry.isDirectory()
        ? hasPage(join(directory, entry.name))
        : /^page\.(tsx|ts|jsx|js)$/.test(entry.name)
    );
  const segments = readdirSync("app").filter(
    (name) =>
      name !== "api" &&
      statSync(join("app", name)).isDirectory() &&
      hasPage(join("app", name))
  );
  assert.ok(segments.includes("admin") && segments.includes("judge") && segments.includes("activate"));
  // A new top-level route must be classified: it fails here until it has a
  // private layout (or is deliberately added to PUBLIC_INDEXABLE_PATHS).
  for (const segment of segments) {
    const layout = join("app", segment, "layout.tsx");
    assert.ok(existsSync(layout), `${layout} is missing`);
    assert.match(read(layout), /export const metadata = PRIVATE_ROUTE_METADATA;/, layout);
  }
});

test("no nested route re-enables indexing", () => {
  const offenders: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (path !== join("app", "api")) walk(path);
      } else if (/\.(tsx?|jsx?)$/.test(entry.name) && path !== join("app", "layout.tsx")) {
        if (/index:\s*true/.test(read(path))) offenders.push(path);
      }
    }
  };
  walk("app");
  assert.deepEqual(offenders, []);
});

test("structured data is conservative Schema.org with no invented business claims", () => {
  const data = structuredData();
  const text = JSON.stringify(data);
  assert.equal(data["@context"], "https://schema.org");
  assert.deepEqual(
    data["@graph"].map((node) => node["@type"]),
    ["WebSite", "WebApplication"]
  );
  for (const node of data["@graph"]) {
    assert.equal(node.name, "TrialTab");
    assert.equal(node.url, "https://trialtab.org/");
    assert.equal(node.description, TRIALTAB_DESCRIPTION);
  }
  for (const forbidden of [
    "offers", "price", "aggregateRating", "review", "award", "address",
    "publisher", "provider", "author", "creator", "Organization", "sameAs",
    "endorse", "IMT",
  ]) {
    assert.doesNotMatch(text, new RegExp(forbidden, "i"), forbidden);
  }
  // Script-safe serialization.
  assert.doesNotMatch(serializeStructuredData({ x: "</script><b>" }), /</);
});

test("metadata copy contains no participant, Judge, ballot, invitation, or API data", () => {
  const sources = [
    "lib/seo/site-metadata.ts",
    "lib/seo/social-image.tsx",
    "app/layout.tsx",
    "app/robots.ts",
    "app/sitemap.ts",
    "app/opengraph-image.tsx",
    "app/twitter-image.tsx",
  ].map(read).join("\n");
  assert.doesNotMatch(sources, /prisma|fetch\(|\bdatabase\b|@\w+\.\w+|accessCode|token|cookies\(|headers\(/i);
});

test("social preview reuses the approved lockup asset and app icons stay file-based", () => {
  const image = read("lib/seo/social-image.tsx");
  assert.match(image, /public\/branding\/trialtab-lockup-horizontal-transparent\.png/);
  assert.match(read("app/opengraph-image.tsx"), /renderSocialImage/);
  assert.match(read("app/twitter-image.tsx"), /renderSocialImage/);
  for (const file of ["app/icon.png", "app/apple-icon.png", "app/favicon.ico"]) {
    assert.ok(existsSync(file), file);
  }
  assert.doesNotMatch(read("lib/seo/site-metadata.ts"), /icons:\s*\{/);
});
