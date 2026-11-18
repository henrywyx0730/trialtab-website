import type { Metadata } from "next";

import AdminBootstrapOnboarding from "./admin-bootstrap-onboarding";

export const metadata: Metadata = {
  title: "Administrator setup",
  robots: { index: false, follow: false },
};

export default function AdminBootstrapPage() {
  return <AdminBootstrapOnboarding />;
}
