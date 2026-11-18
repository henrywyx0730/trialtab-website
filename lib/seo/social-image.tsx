import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { ImageResponse } from "next/og";

// Shared Open Graph / X card image: the approved TrialTab horizontal lockup
// (unchanged raster asset) on white, with a plain Geist caption. Generated at
// build time; contains no tournament or account data.
export const SOCIAL_IMAGE_SIZE = { width: 1200, height: 630 };
export const SOCIAL_IMAGE_ALT = "TrialTab — Mock Trial Tournament Management";
const LOCKUP = { width: 752, height: 138 }; // 940 x 172 source, scaled 0.8

export async function renderSocialImage() {
  const [lockup, geist] = await Promise.all([
    readFile(join(process.cwd(), "public/branding/trialtab-lockup-horizontal-transparent.png")),
    readFile(join(process.cwd(), "node_modules/geist/dist/fonts/geist-sans/Geist-Medium.ttf")),
  ]);
  const lockupSource = `data:image/png;base64,${lockup.toString("base64")}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "#ffffff",
          fontFamily: "Geist",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse renders plain img elements */}
        <img src={lockupSource} width={LOCKUP.width} height={LOCKUP.height} alt="" />
        <div style={{ marginTop: 48, width: LOCKUP.width, height: 2, background: "#000000" }} />
        <div style={{ marginTop: 36, fontSize: 40, color: "#404040" }}>
          Mock Trial Tournament Management
        </div>
      </div>
    ),
    {
      ...SOCIAL_IMAGE_SIZE,
      fonts: [{ name: "Geist", data: geist, weight: 500, style: "normal" }],
    }
  );
}
