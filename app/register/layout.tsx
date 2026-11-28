import { PRIVATE_ROUTE_METADATA } from "@/lib/seo/site-metadata";

// Tournament registration forms are shared directly with participants rather
// than indexed by search engines.
export const metadata = PRIVATE_ROUTE_METADATA;

export default function RegisterSegmentLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
