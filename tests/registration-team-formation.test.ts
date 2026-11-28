import assert from "node:assert/strict";
import test from "node:test";

import { parseEnglishLevel } from "../lib/registration/english-level";
import {
  parseTeammateNames,
  planTournamentTeamFormation,
  type RegistrationEntry,
} from "../lib/registration/team-formation";

function entry(
  overrides: Partial<RegistrationEntry> & { id: string }
): RegistrationEntry {
  return {
    submittedAt: `2026-03-01T00:00:${String(Number(overrides.id.replace(/\D/g, "")) || 1).padStart(2, "0")}.000Z`,
    chineseName: null,
    englishName: null,
    registrationType: "FREE_AGENT",
    teammateNamesRaw: null,
    englishLevelRaw: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Multi-scale English proficiency normalization
// ---------------------------------------------------------------------------

test("parses old TOEFL iBT, 2026 New TOEFL (1-6), IELTS, Duolingo, CEFR, SAT, CET, and backgrounds", () => {
  const oldToefl = parseEnglishLevel("老托福 108");
  assert.equal(oldToefl.kind, "PARSED");
  assert.equal(oldToefl.source, "TOEFL_IBT");
  assert.equal(oldToefl.normalizedScore, 90);

  const newToefl = parseEnglishLevel("新托福 5.5");
  assert.equal(newToefl.kind, "PARSED");
  assert.equal(newToefl.source, "TOEFL_NEW_6");
  assert.equal(newToefl.normalizedScore, 92);

  // Auto-disambiguates "托福 5.0" as New TOEFL (1-6) rather than old iBT
  const implicitNewToefl = parseEnglishLevel("TOEFL 5.0");
  assert.equal(implicitNewToefl.kind, "PARSED");
  assert.equal(implicitNewToefl.source, "TOEFL_NEW_6");
  assert.equal(implicitNewToefl.normalizedScore, 84);

  const ielts = parseEnglishLevel("雅思7.5");
  assert.equal(ielts.kind, "PARSED");
  assert.equal(ielts.source, "IELTS");
  assert.equal(ielts.normalizedScore, 86);

  const duolingo = parseEnglishLevel("多邻国 130");
  assert.equal(duolingo.kind, "PARSED");
  assert.equal(duolingo.source, "DUOLINGO");
  assert.equal(duolingo.normalizedScore, 84);

  const cefr = parseEnglishLevel("C1 level");
  assert.equal(cefr.kind, "PARSED");
  assert.equal(cefr.source, "CEFR");
  assert.equal(cefr.normalizedScore, 84);

  const native = parseEnglishLevel("英语母语");
  assert.equal(native.kind, "PARSED");
  assert.equal(native.source, "BACKGROUND");
  assert.equal(native.normalizedScore, 96);

  // Standardized score takes priority over qualitative background text
  const mixed = parseEnglishLevel("美高在读，托福 114 / 雅思 7.5");
  assert.equal(mixed.kind, "PARSED");
  assert.equal(mixed.source, "TOEFL_IBT");
  assert.equal(mixed.normalizedScore, 95);

  // Admin override always wins cleanly
  const overridden = parseEnglishLevel("乱写的内容", 78);
  assert.equal(overridden.kind, "PARSED");
  assert.equal(overridden.source, "ADMIN_OVERRIDE");
  assert.equal(overridden.normalizedScore, 78);
});

test("ambiguous or unrecognized English descriptions fail safely as NEEDS_REVIEW", () => {
  for (const raw of ["", "   ", "还可以", "一般般", "7", "85", "挺好的"]) {
    const result = parseEnglishLevel(raw);
    assert.equal(result.kind, "NEEDS_REVIEW", raw);
    assert.equal(result.normalizedScore, null);
  }
});

// ---------------------------------------------------------------------------
// 2. Teammate list parsing & full-team graph clustering
// ---------------------------------------------------------------------------

test("parses messy Chinese/English teammate separators and ignores self or placeholders", () => {
  assert.deepEqual(
    parseTeammateNames("1. 张三，李四、Wang Wu / Alice Chen\n- 赵六"),
    ["张三", "李四", "Wang Wu", "Alice Chen", "赵六"]
  );
  assert.deepEqual(parseTeammateNames("无"), []);
  assert.deepEqual(parseTeammateNames("N/A"), []);
});

test("clusters individually submitted full-team members via mutual or chain references (4 to 8 members)", () => {
  const entries: RegistrationEntry[] = [
    entry({
      id: "s1",
      registrationType: "FULL_TEAM",
      chineseName: "张三",
      englishName: "Alice Zhang",
      teammateNamesRaw: "张三、李四, 王五, Bob Zhao, 陈七",
    }),
    entry({
      id: "s2",
      registrationType: "FULL_TEAM",
      chineseName: "李四",
      englishName: "Li Si",
      teammateNamesRaw: "Alice Zhang / 王五 / 赵六 / 陈七",
    }),
    entry({
      id: "s3",
      registrationType: "FULL_TEAM",
      chineseName: "王五",
      teammateNamesRaw: "张三, 李四, 赵六, 陈七",
    }),
    entry({
      id: "s4",
      registrationType: "FULL_TEAM",
      chineseName: "赵六",
      englishName: "Bob Zhao",
      teammateNamesRaw: "张三, 李四, 王五, 陈七",
    }),
    entry({
      id: "s5",
      registrationType: "FULL_TEAM",
      chineseName: "陈七",
      teammateNamesRaw: "张三、李四、王五、赵六",
    }),
  ];

  const plan = planTournamentTeamFormation(entries);
  assert.equal(plan.fullTeams.length, 1);
  assert.equal(plan.fullTeams[0].status, "READY");
  assert.equal(plan.fullTeams[0].members.length, 5);
  assert.deepEqual(plan.fullTeams[0].missingTeammates, []);
  assert.deepEqual(plan.fullTeams[0].issues, []);
});

test("flags incomplete full teams, missing teammates, oversized teams (>8), and cross-pool free-agent references", () => {
  const entries: RegistrationEntry[] = [
    // Incomplete 3-person full team missing "周八"
    entry({
      id: "a1",
      registrationType: "FULL_TEAM",
      chineseName: "甲一",
      teammateNamesRaw: "甲二, 甲三, 周八",
    }),
    entry({
      id: "a2",
      registrationType: "FULL_TEAM",
      chineseName: "甲二",
      teammateNamesRaw: "甲一, 甲三",
    }),
    entry({
      id: "a3",
      registrationType: "FULL_TEAM",
      chineseName: "甲三",
      teammateNamesRaw: "甲一, 甲二, 散人小王",
    }),
    entry({
      id: "f1",
      registrationType: "FREE_AGENT",
      chineseName: "散人小王",
      englishLevelRaw: "托福 100",
    }),
    // Oversized 9-person full team
    ...Array.from({ length: 9 }, (_, index) =>
      entry({
        id: `big-${index + 1}`,
        registrationType: "FULL_TEAM",
        chineseName: `大队${index + 1}`,
        teammateNamesRaw: index === 0 ? "大队2" : `大队${index}`,
      })
    ),
  ];

  const plan = planTournamentTeamFormation(entries);
  assert.equal(plan.fullTeams.length, 2);

  const incomplete = plan.fullTeams.find((team) => team.members.length === 3)!;
  assert.equal(incomplete.status, "INCOMPLETE");
  assert.deepEqual(incomplete.missingTeammates, ["周八"]);
  assert.ok(
    incomplete.issues.some((issue) => issue.kind === "REFERENCED_FREE_AGENT")
  );

  const oversized = plan.fullTeams.find((team) => team.members.length === 9)!;
  assert.equal(oversized.status, "OVERSIZED");
});

// ---------------------------------------------------------------------------
// 3. Free-agent same-level grouping with [4..8] bounds
// ---------------------------------------------------------------------------

test("free agents always partition cleanly into [4..8] teams for every count from 4 to 25 with zero leftovers", () => {
  for (let count = 4; count <= 25; count += 1) {
    const entries = Array.from({ length: count }, (_, index) =>
      entry({
        id: `fa-${index + 1}`,
        registrationType: "FREE_AGENT",
        englishName: `Student ${index + 1}`,
        englishLevelRaw: `TOEFL ${Math.min(120, 75 + index * 2)}`,
      })
    );
    const plan = planTournamentTeamFormation(entries);
    assert.equal(plan.unparsedFreeAgents.length, 0);
    const totalPlaced = plan.freeAgentTeams.reduce(
      (sum, team) => sum + team.members.length,
      0
    );
    assert.equal(totalPlaced, count, `count=${count}`);
    for (const team of plan.freeAgentTeams) {
      assert.equal(team.status, "READY", `count=${count}`);
      assert.ok(
        team.members.length >= 4 && team.members.length <= 8,
        `team size ${team.members.length} out of [4..8] for count=${count}`
      );
    }
  }
});

test("DP cuts free-agent teams at natural English proficiency gaps instead of mixing high and low levels", () => {
  // 4 high-tier students (92-96) + 6 mid-tier students (65-70) = 10 total.
  // Should split [4, 6] instead of forcing a 70-point student into the 92+ team.
  const scores = [
    "托福 115", // 96
    "新托福 5.5", // 92
    "雅思 8.0", // 92
    "英语母语", // 96
    "雅思 6.5", // 71
    "B2", // 68
    "托福 82", // 68
    "新托福 4.0", // 66
    "多邻国 110", // 67
    "托福 80", // 67
  ];
  const entries = scores.map((raw, index) =>
    entry({
      id: `fa-${index + 1}`,
      registrationType: "FREE_AGENT",
      englishName: `Agent ${index + 1}`,
      englishLevelRaw: raw,
    })
  );

  const plan = planTournamentTeamFormation(entries);
  assert.equal(plan.freeAgentTeams.length, 2);
  assert.deepEqual(
    plan.freeAgentTeams.map((team) => team.members.length),
    [4, 6]
  );
  assert.ok(plan.freeAgentTeams[0].minScore >= 92);
  assert.ok(plan.freeAgentTeams[1].maxScore <= 71);
  assert.ok(plan.freeAgentTeams[0].spread <= 4);
  assert.ok(plan.freeAgentTeams[1].spread <= 5);
});

test("free agents with unrecognized English level stay in unparsedFreeAgents instead of getting a guessed score", () => {
  const entries = [
    entry({ id: "fa-1", englishLevelRaw: "托福 108" }),
    entry({ id: "fa-2", englishLevelRaw: "雅思 7.5" }),
    entry({ id: "fa-3", englishLevelRaw: "新托福 5.0" }),
    entry({ id: "fa-4", englishLevelRaw: "多邻国 135" }),
    entry({ id: "fa-5", englishLevelRaw: "还行吧" }),
  ];

  const plan = planTournamentTeamFormation(entries);
  assert.equal(plan.freeAgentTeams.length, 1);
  assert.equal(plan.freeAgentTeams[0].members.length, 4);
  assert.equal(plan.unparsedFreeAgents.length, 1);
  assert.equal(plan.unparsedFreeAgents[0].entry.id, "fa-5");
});
