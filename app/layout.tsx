import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { cookies } from "next/headers";
import { TrialTabInterfaceProvider } from "@/components/trialtab-interface-context";
import {
  assertBuildMatchesRuntimeMode,
  resolveApplicationModeConfiguration,
} from "@/lib/application-mode";
import {
  INTERFACE_COOKIE_NAME,
  parseInterfacePreference,
} from "@/lib/interface-navigation";
import "./globals.css";

export const metadata: Metadata = {
  title: "TrialTab",
  description: "Mock Trial Tournament Management & Tabulation",
  applicationName: "TrialTab",
  openGraph: {
    title: "TrialTab",
    description: "Mock Trial Tournament Management & Tabulation",
    siteName: "TrialTab",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "TrialTab",
    description: "Mock Trial Tournament Management & Tabulation",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const mode = resolveApplicationModeConfiguration();
  assertBuildMatchesRuntimeMode(mode);
  // Only Official offers Classic and Modern, so only Official reads the presentation cookie
  // (and renders per request); Beta stays Modern and statically rendered.
  const initialInterface =
    mode.mode === "official"
      ? parseInterfacePreference((await cookies()).get(INTERFACE_COOKIE_NAME)?.value)
      : "modern";
  return (
    <html
      lang="en"
      data-trialtab-mode={mode.mode}
      className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <TrialTabInterfaceProvider initial={initialInterface}>
          {children}
        </TrialTabInterfaceProvider>
      </body>
    </html>
  );
}
