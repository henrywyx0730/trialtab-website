import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import {
  assertBuildMatchesRuntimeMode,
  resolveApplicationModeConfiguration,
} from "@/lib/application-mode";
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

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const mode = resolveApplicationModeConfiguration();
  assertBuildMatchesRuntimeMode(mode);
  return (
    <html
      lang="en"
      data-trialtab-mode={mode.mode}
      className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
