import { PRIVATE_ROUTE_METADATA } from "@/lib/seo/site-metadata";

// Sign-in, invitation, and tournament-operations pages are not for search
// engines. This is a crawler directive only; authorization is unchanged.
export const metadata = PRIVATE_ROUTE_METADATA;

export default function RegistrationsSegmentLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
