import { readFileSync } from "node:fs";
import { join } from "node:path";

import fontkit from "@pdf-lib/fontkit";

import type { FeedbackFont } from "./render-feedback-pdf";

// Noto Sans SC Regular (SIL Open Font License 1.1, see fonts/OFL.txt): one
// embedded font covers English, Greek (π, Δ), and Chinese feedback. Loaded once
// per server process; the build traces this file into the export route.
export const FEEDBACK_FONT_PATH = join(
  process.cwd(),
  "lib",
  "feedback-pdf",
  "fonts",
  "NotoSansSC-Regular.ttf"
);

let cached: FeedbackFont | null = null;

export function loadFeedbackFont(): FeedbackFont {
  if (cached) return cached;
  const bytes = readFileSync(FEEDBACK_FONT_PATH);
  const parsed = fontkit.create(bytes);
  const glyphFor = (codePoint: number) => parsed.glyphForCodePoint(codePoint)?.id ?? 0;
  cached = { bytes, glyphFor };
  return cached;
}
