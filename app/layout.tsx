import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { TrialTabInterfaceProvider } from "@/components/trialtab-interface-context";
import {
  assertBuildMatchesRuntimeMode,
  PUBLIC_TRIALTAB_APPLICATION_MODE,
  resolveApplicationModeConfiguration,
} from "@/lib/application-mode";
import {
  isIndexableMode,
  rootMetadata,
  serializeStructuredData,
  structuredData,
} from "@/lib/seo/site-metadata";
import "./globals.css";

export const metadata: Metadata = rootMetadata(PUBLIC_TRIALTAB_APPLICATION_MODE.mode);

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
      <body className="min-h-full flex flex-col">
        {isIndexableMode(PUBLIC_TRIALTAB_APPLICATION_MODE.mode) ? (
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: serializeStructuredData(structuredData()),
            }}
          />
        ) : null}
        {/* Modern TrialTab is the only interface; no presentation cookie is read. */}
        <TrialTabInterfaceProvider>
          {children}
        </TrialTabInterfaceProvider>
      </body>
    </html>
  );
}
