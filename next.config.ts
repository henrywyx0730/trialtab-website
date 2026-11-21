import type { NextConfig } from "next";

const browserSecurityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

const nextConfig: NextConfig = {
  output: process.env.VERCEL === "1" ? undefined : "standalone",
  poweredByHeader: false,
  // The round feedback export embeds this OFL font in generated PDFs; include
  // it in that route's server bundle (Vercel functions and standalone output).
  outputFileTracingIncludes: {
    "/api/feedback/round": ["./lib/feedback-pdf/fonts/NotoSansSC-Regular.ttf"],
  },
  async headers() {
    return [
      { source: "/:path*", headers: browserSecurityHeaders },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};

export default nextConfig;
