import type { Metadata, MetadataRoute } from "next";

import type { TrialTabApplicationMode } from "@/lib/application-mode";

// Public search and sharing metadata. Only the Official production site
// (https://trialtab.org) is indexable; Beta and local builds are noindex.
// Nothing here may contain tournament, participant, Judge, ballot, invitation,
// or API data: it is static product copy only.

export const TRIALTAB_SITE_URL = "https://trialtab.org";
export const TRIALTAB_NAME = "TrialTab";
export const TRIALTAB_TITLE = "TrialTab | Mock Trial Tournament Management";
export const TRIALTAB_DESCRIPTION =
  "Official mock trial tournament management platform for NUMT (National United Mock Trial) and partner competitions — pairings, judge scheduling, digital ballots, and results.";

// The only publicly indexable pages. Every other route is a sign-in,
// invitation, or authorized tournament-operations page and is noindex.
export const PUBLIC_INDEXABLE_PATHS = ["/"] as const;

export function isIndexableMode(mode: TrialTabApplicationMode) {
  return mode === "official";
}

export function rootMetadata(mode: TrialTabApplicationMode): Metadata {
  const indexable = isIndexableMode(mode);
  return {
    metadataBase: new URL(TRIALTAB_SITE_URL),
    title: {
      default: TRIALTAB_TITLE,
      template: `%s | ${TRIALTAB_NAME}`,
    },
    description: TRIALTAB_DESCRIPTION,
    applicationName: TRIALTAB_NAME,
    ...(indexable ? { alternates: { canonical: "/" } } : {}),
    robots: indexable
      ? { index: true, follow: true }
      : { index: false, follow: false },
    openGraph: {
      type: "website",
      siteName: TRIALTAB_NAME,
      title: TRIALTAB_TITLE,
      description: TRIALTAB_DESCRIPTION,
      locale: "en_US",
      ...(indexable ? { url: "/" } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: TRIALTAB_TITLE,
      description: TRIALTAB_DESCRIPTION,
    },
  };
}

// Applied by the layout of every private route segment. Metadata merges
// shallowly, so this replaces the root robots and canonical for the segment.
export const PRIVATE_ROUTE_METADATA = {
  robots: { index: false, follow: false },
  alternates: { canonical: null },
} satisfies Metadata;

export function robotsFor(mode: TrialTabApplicationMode): MetadataRoute.Robots {
  // robots.txt only guides crawling; it is not access control. Private pages
  // stay crawlable so crawlers can read their noindex directive; API routes
  // return data, not pages, and are excluded.
  return {
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    ...(isIndexableMode(mode) ? { sitemap: `${TRIALTAB_SITE_URL}/sitemap.xml` } : {}),
  };
}

export function sitemapFor(mode: TrialTabApplicationMode): MetadataRoute.Sitemap {
  if (!isIndexableMode(mode)) return [];
  return PUBLIC_INDEXABLE_PATHS.map((path) => ({
    url: new URL(path, TRIALTAB_SITE_URL).toString(),
  }));
}

// Conservative Schema.org description of the public product. No operator,
// organization, address, price, rating, review, or endorsement is claimed.
export function structuredData() {
  const url = `${TRIALTAB_SITE_URL}/`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${url}#website`,
        name: TRIALTAB_NAME,
        url,
        description: TRIALTAB_DESCRIPTION,
        inLanguage: "en",
      },
      {
        "@type": "WebApplication",
        "@id": `${url}#application`,
        name: TRIALTAB_NAME,
        url,
        description: TRIALTAB_DESCRIPTION,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web browser",
        browserRequirements: "Requires JavaScript",
        image: `${TRIALTAB_SITE_URL}/branding/trialtab-icon-dark-512.png`,
        inLanguage: "en",
      },
    ],
  };
}

export function serializeStructuredData(data: unknown) {
  // Escape "<" so the payload can never close the script element.
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
