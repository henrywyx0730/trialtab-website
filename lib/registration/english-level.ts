// Deterministic English proficiency parser for tournament registration forms.
// Normalizes heterogeneous test scores (old TOEFL iBT 0-120, 2026 New TOEFL 1-6,
// IELTS 0-9.0, Duolingo 10-160, CEFR A1-C2, SAT, CET-4/6, Gaokao, and common
// self-descriptions) onto a single 0-100 scale. Unrecognized free text fails
// safely as NEEDS_REVIEW instead of guessing a score.

export type EnglishLevelSource =
  | "ADMIN_OVERRIDE"
  | "TOEFL_IBT"
  | "TOEFL_NEW_6"
  | "IELTS"
  | "DUOLINGO"
  | "CEFR"
  | "SAT"
  | "CET6"
  | "CET4"
  | "GAOKAO"
  | "BACKGROUND";

export type EnglishLevelCandidate = Readonly<{
  source: EnglishLevelSource;
  normalizedScore: number;
  label: string;
}>;

export type EnglishLevelParseResult =
  | Readonly<{
      kind: "PARSED";
      normalizedScore: number;
      source: EnglishLevelSource;
      label: string;
      candidates: readonly EnglishLevelCandidate[];
      raw: string;
    }>
  | Readonly<{
      kind: "NEEDS_REVIEW";
      normalizedScore: null;
      reason: "EMPTY" | "UNRECOGNIZED";
      raw: string;
    }>;

type Point = readonly [number, number];

function clampScore(value: number) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function interpolateTable(value: number, table: readonly Point[]) {
  if (value <= table[0][0]) return table[0][1];
  const last = table[table.length - 1];
  if (value >= last[0]) return last[1];
  for (let index = 1; index < table.length; index += 1) {
    const [x0, y0] = table[index - 1];
    const [x1, y1] = table[index];
    if (value <= x1) {
      const ratio = (value - x0) / (x1 - x0);
      return y0 + ratio * (y1 - y0);
    }
  }
  return last[1];
}

// Aligned with ETS 2026 New TOEFL (1-6) <-> TOEFL iBT (0-120) / CEFR mapping.
const NEW_TOEFL_TABLE: readonly Point[] = [
  [1.0, 10],
  [1.5, 18],
  [2.0, 26],
  [2.5, 34],
  [3.0, 42],
  [3.5, 54],
  [4.0, 66],
  [4.5, 75],
  [5.0, 84],
  [5.5, 92],
  [6.0, 97],
];

// Aligned with standard IELTS <-> TOEFL iBT / CEFR concordance.
const IELTS_TABLE: readonly Point[] = [
  [0.0, 0],
  [4.0, 24],
  [4.5, 30],
  [5.0, 38],
  [5.5, 48],
  [6.0, 60],
  [6.5, 71],
  [7.0, 79],
  [7.5, 86],
  [8.0, 92],
  [8.5, 96],
  [9.0, 100],
];

// Aligned with Duolingo English Test <-> TOEFL iBT concordance.
const DUOLINGO_TABLE: readonly Point[] = [
  [10, 5],
  [60, 24],
  [80, 38],
  [90, 47],
  [100, 57],
  [110, 67],
  [120, 76],
  [130, 84],
  [140, 91],
  [150, 96],
  [160, 100],
];

const CET6_TABLE: readonly Point[] = [
  [425, 56],
  [500, 64],
  [550, 70],
  [600, 76],
  [650, 82],
  [710, 88],
];

const CET4_TABLE: readonly Point[] = [
  [425, 48],
  [500, 54],
  [550, 60],
  [600, 66],
  [650, 72],
  [710, 78],
];

const GAOKAO_TABLE: readonly Point[] = [
  [90, 38],
  [110, 48],
  [120, 54],
  [130, 60],
  [140, 68],
  [145, 73],
  [150, 78],
];

const CEFR_SCORES: Readonly<Record<string, number>> = {
  A1: 16,
  A2: 32,
  B1: 50,
  B2: 68,
  C1: 84,
  C2: 96,
};

function normalizeRawText(raw: string) {
  return raw.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

function collectMatches(
  text: string,
  pattern: RegExp,
  onMatch: (match: RegExpExecArray) => void
) {
  const regex = new RegExp(pattern.source, pattern.flags);
  let match = regex.exec(text);
  while (match !== null) {
    onMatch(match);
    match = regex.exec(text);
  }
}

export function parseEnglishLevel(
  rawInput: string | null | undefined,
  overrideScore?: number | null
): EnglishLevelParseResult {
  const raw = typeof rawInput === "string" ? normalizeRawText(rawInput) : "";

  if (overrideScore !== undefined && overrideScore !== null) {
    if (
      typeof overrideScore === "number" &&
      Number.isFinite(overrideScore) &&
      overrideScore >= 0 &&
      overrideScore <= 100
    ) {
      const normalizedScore = clampScore(overrideScore);
      const candidate: EnglishLevelCandidate = {
        source: "ADMIN_OVERRIDE",
        normalizedScore,
        label: `Admin override (${normalizedScore})`,
      };
      return {
        kind: "PARSED",
        normalizedScore,
        source: "ADMIN_OVERRIDE",
        label: candidate.label,
        candidates: [candidate],
        raw,
      };
    }
  }

  if (raw.length === 0) {
    return { kind: "NEEDS_REVIEW", normalizedScore: null, reason: "EMPTY", raw };
  }

  const standardized: EnglishLevelCandidate[] = [];
  const background: EnglishLevelCandidate[] = [];

  // 1. Explicit New TOEFL (1-6 scale)
  collectMatches(
    raw,
    /(?:新托福|new\s*toefl(?:\s*ibt)?|toefl\s*2026)[^0-9]{0,12}(\d(?:\.\d{1,2})?)/giu,
    (match) => {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 1 && value <= 6) {
        const normalizedScore = clampScore(interpolateTable(value, NEW_TOEFL_TABLE));
        standardized.push({
          source: "TOEFL_NEW_6",
          normalizedScore,
          label: `New TOEFL ${value} -> ${normalizedScore}`,
        });
      }
    }
  );

  // 2. General / Old TOEFL (auto-disambiguates 1-6 new scale vs 10-120 iBT scale)
  collectMatches(
    raw,
    /(?:老托福|托福|toefl(?:\s*ibt)?|ibt)[^0-9]{0,12}(\d{1,3}(?:\.\d{1,2})?)/giu,
    (match) => {
      const prefix = match[0].toLowerCase();
      if (prefix.includes("新托福") || prefix.includes("new toefl")) return;
      const value = Number(match[1]);
      if (!Number.isFinite(value)) return;
      if (value >= 1 && value <= 6 && !prefix.includes("老托福")) {
        const normalizedScore = clampScore(interpolateTable(value, NEW_TOEFL_TABLE));
        standardized.push({
          source: "TOEFL_NEW_6",
          normalizedScore,
          label: `New TOEFL ${value} -> ${normalizedScore}`,
        });
      } else if (value >= 10 && value <= 120) {
        const normalizedScore = clampScore((value / 120) * 100);
        standardized.push({
          source: "TOEFL_IBT",
          normalizedScore,
          label: `TOEFL iBT ${value} -> ${normalizedScore}`,
        });
      }
    }
  );

  // 2b. Explicit "/120" score without TOEFL keyword (e.g., "108/120")
  collectMatches(raw, /\b(\d{2,3})\s*\/\s*120\b/gu, (match) => {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 10 && value <= 120) {
      const normalizedScore = clampScore((value / 120) * 100);
      standardized.push({
        source: "TOEFL_IBT",
        normalizedScore,
        label: `TOEFL iBT ${value}/120 -> ${normalizedScore}`,
      });
    }
  });

  // 3. IELTS (0-9.0)
  collectMatches(
    raw,
    /(?:雅思|ielts)[^0-9]{0,12}(\d(?:\.\d)?)/giu,
    (match) => {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 0 && value <= 9) {
        const normalizedScore = clampScore(interpolateTable(value, IELTS_TABLE));
        standardized.push({
          source: "IELTS",
          normalizedScore,
          label: `IELTS ${value} -> ${normalizedScore}`,
        });
      }
    }
  );

  // 4. Duolingo English Test (10-160)
  collectMatches(
    raw,
    /(?:多邻国|duolingo|\bdet\b)[^0-9]{0,12}(\d{2,3})/giu,
    (match) => {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 10 && value <= 160) {
        const normalizedScore = clampScore(interpolateTable(value, DUOLINGO_TABLE));
        standardized.push({
          source: "DUOLINGO",
          normalizedScore,
          label: `Duolingo ${value} -> ${normalizedScore}`,
        });
      }
    }
  );

  // 5. CEFR (A1-C2)
  collectMatches(raw, /\b(A1|A2|B1|B2|C1|C2)\b/giu, (match) => {
    const level = match[1].toUpperCase();
    const normalizedScore = CEFR_SCORES[level];
    if (normalizedScore !== undefined) {
      standardized.push({
        source: "CEFR",
        normalizedScore,
        label: `CEFR ${level} -> ${normalizedScore}`,
      });
    }
  });

  // 6. SAT (400-1600 total or 200-800 R&W)
  collectMatches(raw, /\bsat\b[^0-9]{0,12}(\d{3,4})/giu, (match) => {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 1000 && value <= 1600) {
      const normalizedScore = clampScore(68 + ((value - 1000) / 600) * 30);
      standardized.push({
        source: "SAT",
        normalizedScore,
        label: `SAT ${value} -> ${normalizedScore}`,
      });
    } else if (Number.isFinite(value) && value >= 400 && value <= 800) {
      const normalizedScore = clampScore(60 + ((value - 400) / 400) * 38);
      standardized.push({
        source: "SAT",
        normalizedScore,
        label: `SAT R&W ${value} -> ${normalizedScore}`,
      });
    }
  });

  // 7. CET-6 / CET-4
  collectMatches(
    raw,
    /(?:cet[\s-]?6|英语六级|六级)[^0-9]{0,8}(\d{3})/giu,
    (match) => {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 300 && value <= 710) {
        const normalizedScore = clampScore(interpolateTable(value, CET6_TABLE));
        standardized.push({
          source: "CET6",
          normalizedScore,
          label: `CET-6 ${value} -> ${normalizedScore}`,
        });
      }
    }
  );
  collectMatches(
    raw,
    /(?:cet[\s-]?4|英语四级|四级)[^0-9]{0,8}(\d{3})/giu,
    (match) => {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 300 && value <= 710) {
        const normalizedScore = clampScore(interpolateTable(value, CET4_TABLE));
        standardized.push({
          source: "CET4",
          normalizedScore,
          label: `CET-4 ${value} -> ${normalizedScore}`,
        });
      }
    }
  );

  // 8. Gaokao English (out of 150)
  collectMatches(
    raw,
    /(?:高考英语|高考)[^0-9]{0,8}(\d{2,3})/giu,
    (match) => {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 60 && value <= 150) {
        const normalizedScore = clampScore(interpolateTable(value, GAOKAO_TABLE));
        standardized.push({
          source: "GAOKAO",
          normalizedScore,
          label: `Gaokao ${value}/150 -> ${normalizedScore}`,
        });
      }
    }
  );

  // 9. Background / qualitative fallbacks (used only when no test score is present)
  if (/(?:native|母语|英语母语|双语母语)/iu.test(raw)) {
    background.push({
      source: "BACKGROUND",
      normalizedScore: 96,
      label: "Native speaker -> 96",
    });
  } else if (/(?:美高|英高|美本|海外高中|国际学校|\bib\b|a-?level)/iu.test(raw)) {
    background.push({
      source: "BACKGROUND",
      normalizedScore: 84,
      label: "International / overseas curriculum -> 84",
    });
  } else if (/(?:过六级|通过六级|cet[\s-]?6|英语六级|六级)/iu.test(raw)) {
    background.push({
      source: "CET6",
      normalizedScore: 64,
      label: "CET-6 passed -> 64",
    });
  } else if (/(?:过四级|通过四级|cet[\s-]?4|英语四级|四级)/iu.test(raw)) {
    background.push({
      source: "CET4",
      normalizedScore: 52,
      label: "CET-4 passed -> 52",
    });
  }

  // Prefer standardized test scores over qualitative background labels;
  // when multiple standardized scores exist, take the highest verified signal.
  const pool = standardized.length > 0 ? standardized : background;
  if (pool.length === 0) {
    return {
      kind: "NEEDS_REVIEW",
      normalizedScore: null,
      reason: "UNRECOGNIZED",
      raw,
    };
  }

  const deduped = pool.filter(
    (item, index) =>
      pool.findIndex(
        (other) =>
          other.source === item.source &&
          other.normalizedScore === item.normalizedScore &&
          other.label === item.label
      ) === index
  );
  const best = [...deduped].sort(
    (left, right) => right.normalizedScore - left.normalizedScore
  )[0];

  return {
    kind: "PARSED",
    normalizedScore: best.normalizedScore,
    source: best.source,
    label: best.label,
    candidates: deduped,
    raw,
  };
}

export const STRUCTURED_ENGLISH_SCORE_TYPES = [
  "TOEFL_IBT",
  "TOEFL_NEW_6",
  "IELTS",
  "DUOLINGO",
  "QUALITATIVE",
] as const;

export type StructuredEnglishScoreType =
  (typeof STRUCTURED_ENGLISH_SCORE_TYPES)[number];

export const QUALITATIVE_ENGLISH_TIERS = [
  {
    code: "NATIVE",
    normalizedScore: 96,
    labelZh: "英语母语 / 双语母语（Native）",
    labelEn: "Native / Bilingual",
  },
  {
    code: "INTERNATIONAL_SCHOOL",
    normalizedScore: 84,
    labelZh: "海外高中/大学或全英文国际课程（IB / A-Level / AP）",
    labelEn: "International / Overseas Curriculum",
  },
  {
    code: "FLUENT",
    normalizedScore: 76,
    labelZh: "能流利进行英文辩论与即兴发言（相当于 TOEFL 90+ / IELTS 7.0+）",
    labelEn: "Fluent Debate & Public Speaking",
  },
  {
    code: "CONVERSATIONAL",
    normalizedScore: 60,
    labelZh: "具备日常英文交流与备稿发言能力（相当于 CET-6 / IELTS 6.0）",
    labelEn: "Conversational / Prepared Speaking",
  },
  {
    code: "BASIC",
    normalizedScore: 42,
    labelZh: "基础英文阅读与写作，首次参加英文 Mock Trial",
    labelEn: "Basic / First-Time English Mock Trial",
  },
] as const;

export type QualitativeEnglishTierCode =
  (typeof QUALITATIVE_ENGLISH_TIERS)[number]["code"];

export type StructuredEnglishScoreResult =
  | Readonly<{
      ok: true;
      type: StructuredEnglishScoreType;
      normalizedScore: number;
      rawStored: string;
      label: string;
    }>
  | Readonly<{
      ok: false;
      error: string;
    }>;

export function isStructuredEnglishScoreType(
  value: unknown
): value is StructuredEnglishScoreType {
  return (
    typeof value === "string" &&
    (STRUCTURED_ENGLISH_SCORE_TYPES as readonly string[]).includes(value)
  );
}

export function normalizeStructuredEnglishScore(
  type: StructuredEnglishScoreType,
  rawInput: string
): StructuredEnglishScoreResult {
  const cleaned = rawInput.normalize("NFKC").trim();
  if (!cleaned) {
    return { ok: false, error: "Please enter an English proficiency score or tier." };
  }

  switch (type) {
    case "TOEFL_IBT": {
      if (!/^\d{1,3}$/u.test(cleaned)) {
        return {
          ok: false,
          error: "Old TOEFL iBT score must be an integer between 0 and 120.",
        };
      }
      const value = Number(cleaned);
      if (!Number.isSafeInteger(value) || value < 0 || value > 120) {
        return {
          ok: false,
          error: "Old TOEFL iBT score must be between 0 and 120.",
        };
      }
      const normalizedScore = clampScore((value / 120) * 100);
      return {
        ok: true,
        type,
        normalizedScore,
        rawStored: String(value),
        label: `TOEFL iBT ${value}`,
      };
    }
    case "TOEFL_NEW_6": {
      if (!/^\d(?:\.\d)?$/u.test(cleaned)) {
        return {
          ok: false,
          error: "2026 New TOEFL score must be between 1.0 and 6.0.",
        };
      }
      const value = Number(cleaned);
      if (!Number.isFinite(value) || value < 1 || value > 6) {
        return {
          ok: false,
          error: "2026 New TOEFL score must be between 1.0 and 6.0.",
        };
      }
      const normalizedScore = clampScore(interpolateTable(value, NEW_TOEFL_TABLE));
      return {
        ok: true,
        type,
        normalizedScore,
        rawStored: value.toFixed(1),
        label: `New TOEFL ${value.toFixed(1)}`,
      };
    }
    case "IELTS": {
      if (!/^\d(?:\.[05])?$/u.test(cleaned)) {
        return {
          ok: false,
          error: "IELTS band must be between 0.0 and 9.0 in 0.5 increments.",
        };
      }
      const value = Number(cleaned);
      if (!Number.isFinite(value) || value < 0 || value > 9) {
        return {
          ok: false,
          error: "IELTS band must be between 0.0 and 9.0.",
        };
      }
      const normalizedScore = clampScore(interpolateTable(value, IELTS_TABLE));
      return {
        ok: true,
        type,
        normalizedScore,
        rawStored: value.toFixed(1),
        label: `IELTS ${value.toFixed(1)}`,
      };
    }
    case "DUOLINGO": {
      if (!/^\d{2,3}$/u.test(cleaned)) {
        return {
          ok: false,
          error: "Duolingo English Test score must be an integer between 10 and 160.",
        };
      }
      const value = Number(cleaned);
      if (!Number.isSafeInteger(value) || value < 10 || value > 160) {
        return {
          ok: false,
          error: "Duolingo English Test score must be between 10 and 160.",
        };
      }
      const normalizedScore = clampScore(interpolateTable(value, DUOLINGO_TABLE));
      return {
        ok: true,
        type,
        normalizedScore,
        rawStored: String(value),
        label: `Duolingo ${value}`,
      };
    }
    case "QUALITATIVE": {
      const code = cleaned.toUpperCase();
      const tier = QUALITATIVE_ENGLISH_TIERS.find((item) => item.code === code);
      if (!tier) {
        return {
          ok: false,
          error: "Please select a valid English proficiency tier.",
        };
      }
      return {
        ok: true,
        type,
        normalizedScore: tier.normalizedScore,
        rawStored: tier.code,
        label: tier.labelEn,
      };
    }
  }
}

export function formatStructuredEnglishScoreLabel(
  type: string | null | undefined,
  raw: string | null | undefined
): string | null {
  if (!type || !raw) return raw ?? null;
  if (isStructuredEnglishScoreType(type)) {
    const parsed = normalizeStructuredEnglishScore(type, raw);
    if (parsed.ok) return parsed.label;
  }
  return raw;
}
