import type { MetadataRoute } from "next";

import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import { robotsFor } from "@/lib/seo/site-metadata";

export default function robots(): MetadataRoute.Robots {
  return robotsFor(PUBLIC_TRIALTAB_APPLICATION_MODE.mode);
}
