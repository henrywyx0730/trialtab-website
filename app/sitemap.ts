import type { MetadataRoute } from "next";

import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import { sitemapFor } from "@/lib/seo/site-metadata";

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapFor(PUBLIC_TRIALTAB_APPLICATION_MODE.mode);
}
