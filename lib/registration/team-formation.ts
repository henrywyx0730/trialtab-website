// Pure, deterministic team-formation engine for individual-submission
// tournament registration forms (e.g., Wenjuanxing / WJX):
//
// 1. Full teams: each member submits their own form listing their teammates'
//    names. Connected components over normalized name references cluster
//    teammates together and surface missing submissions, oversized teams,
//    ambiguous names, or cross-pool references without silently dropping anyone.
// 2. Free agents (4v4): teams must have between 4 and 8 members (default
//    min=4, max=8). Parsed free agents are sorted by normalized English level
//    and partitioned via exact contiguous dynamic programming to minimize
//    within-team English proficiency variance (same-level grouping).

import {
  parseEnglishLevel,
  type EnglishLevelParseResult,
} from "./english-level";

export const DEFAULT_MIN_TEAM_SIZE = 4;
export const DEFAULT_MAX_TEAM_SIZE = 8;
export const DEFAULT_PREFERRED_TEAM_SIZE = 4;

export type RegistrationEntry = Readonly<{
  id: string;
  submittedAt: string;
  chineseName: string | null;
  englishName: string | null;
  registrationType: "FULL_TEAM" | "FREE_AGENT";
  teammateNamesRaw: string | null;
  englishLevelRaw: string | null;
  englishScoreOverride?: number | null;
  preferredRole?: string | null;
}>;

export type TeamFormationOptions = Readonly<{
  minTeamSize?: number;
  maxTeamSize?: number;
  preferredTeamSize?: number;
}>;

export type FullTeamIssue =
  | Readonly<{ kind: "MISSING_TEAMMATE"; referencedById: string; name: string }>
  | Readonly<{ kind: "AMBIGUOUS_NAME"; referencedById: string; name: string }>
  | Readonly<{
      kind: "REFERENCED_FREE_AGENT";
      referencedById: string;
      targetId: string;
      name: string;
    }>;

export type FormedFullTeam = Readonly<{
  kind: "FULL_TEAM";
  status: "READY" | "INCOMPLETE" | "OVERSIZED" | "NEEDS_REVIEW";
  members: readonly RegistrationEntry[];
  missingTeammates: readonly string[];
  issues: readonly FullTeamIssue[];
}>;

export type ScoredFreeAgent = Readonly<{
  entry: RegistrationEntry;
  englishLevel: Extract<EnglishLevelParseResult, { kind: "PARSED" }>;
}>;

export type UnparsedFreeAgent = Readonly<{
  entry: RegistrationEntry;
  englishLevel: Extract<EnglishLevelParseResult, { kind: "NEEDS_REVIEW" }>;
}>;

export type FormedFreeAgentTeam = Readonly<{
  kind: "FREE_AGENT";
  status: "READY" | "INCOMPLETE";
  members: readonly ScoredFreeAgent[];
  minScore: number;
  maxScore: number;
  averageScore: number;
  spread: number;
}>;

export type TeamFormationPlan = Readonly<{
  fullTeams: readonly FormedFullTeam[];
  freeAgentTeams: readonly FormedFreeAgentTeam[];
  unparsedFreeAgents: readonly UnparsedFreeAgent[];
}>;

export function normalizeRegistrantName(value: string | null | undefined) {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[\s\u3000]+/gu, " ")
    .trim();
}

function compactNameKey(value: string) {
  return value.replace(/[\s·•._-]+/gu, "");
}

function candidateKeysForEntry(entry: RegistrationEntry): string[] {
  const keys = new Set<string>();
  const chinese = normalizeRegistrantName(entry.chineseName);
  const english = normalizeRegistrantName(entry.englishName);
  if (chinese) {
    keys.add(chinese);
    keys.add(compactNameKey(chinese));
  }
  if (english) {
    keys.add(english);
    keys.add(compactNameKey(english));
  }
  if (english && chinese) {
    keys.add(`${english} (${chinese})`);
    keys.add(`${english} ${chinese}`);
    keys.add(`${chinese} ${english}`);
  }
  return [...keys];
}

export function parseTeammateNames(raw: string | null | undefined): string[] {
  if (typeof raw !== "string" || raw.trim().length === 0) return [];
  const normalized = raw.normalize("NFKC").trim();
  if (/^(?:无|没有|暂无|none|n\/a|na|-+)$/iu.test(normalized)) return [];
  const segments = normalized.split(/[,，、;；/\n\r\t+&|]+/gu);
  const result: string[] = [];
  const seen = new Set<string>();

  for (const segment of segments) {
    // Strip leading numbering/bullets such as "1. ", "2、", "- "
    const cleaned = segment
      .replace(/^\s*(?:\d+\s*[.)、:：-]|[-*•])\s*/u, "")
      .replace(/\s+/gu, " ")
      .trim();
    if (!cleaned) continue;
    // Ignore explicit "none" placeholders
    if (/^(?:无|没有|暂无|none|n\/a|na|-+)$/iu.test(cleaned)) continue;
    const key = normalizeRegistrantName(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

function stableCompareEntries(left: RegistrationEntry, right: RegistrationEntry) {
  return (
    left.submittedAt.localeCompare(right.submittedAt) ||
    left.id.localeCompare(right.id)
  );
}

function clusterFullTeams(
  entries: readonly RegistrationEntry[],
  minTeamSize: number,
  maxTeamSize: number
): FormedFullTeam[] {
  const fullEntries = entries
    .filter((entry) => entry.registrationType === "FULL_TEAM")
    .sort(stableCompareEntries);
  if (fullEntries.length === 0) return [];

  const allByKey = new Map<string, RegistrationEntry[]>();
  const indexEntry = (entry: RegistrationEntry) => {
    for (const key of candidateKeysForEntry(entry)) {
      const existing = allByKey.get(key) ?? [];
      if (!existing.some((item) => item.id === entry.id)) {
        existing.push(entry);
        allByKey.set(key, existing);
      }
    }
  };
  for (const entry of entries) indexEntry(entry);

  const parent = new Map<string, string>(
    fullEntries.map((entry) => [entry.id, entry.id])
  );
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    let current = id;
    while (current !== root) {
      const next = parent.get(current)!;
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootB, rootA);
  };

  const issuesByEntry = new Map<string, FullTeamIssue[]>();
  const pushIssue = (entryId: string, issue: FullTeamIssue) => {
    const list = issuesByEntry.get(entryId) ?? [];
    list.push(issue);
    issuesByEntry.set(entryId, list);
  };

  for (const entry of fullEntries) {
    const selfKeys = new Set(candidateKeysForEntry(entry));
    const names = parseTeammateNames(entry.teammateNamesRaw);
    for (const rawName of names) {
      const key = normalizeRegistrantName(rawName);
      if (selfKeys.has(key) || selfKeys.has(compactNameKey(key))) continue;

      const matches =
        allByKey.get(key) ?? allByKey.get(compactNameKey(key)) ?? [];
      const nonSelfMatches = matches.filter((match) => match.id !== entry.id);

      if (nonSelfMatches.length === 0) {
        pushIssue(entry.id, {
          kind: "MISSING_TEAMMATE",
          referencedById: entry.id,
          name: rawName,
        });
        continue;
      }
      if (nonSelfMatches.length > 1) {
        pushIssue(entry.id, {
          kind: "AMBIGUOUS_NAME",
          referencedById: entry.id,
          name: rawName,
        });
        continue;
      }

      const target = nonSelfMatches[0];
      if (target.registrationType !== "FULL_TEAM") {
        pushIssue(entry.id, {
          kind: "REFERENCED_FREE_AGENT",
          referencedById: entry.id,
          targetId: target.id,
          name: rawName,
        });
        continue;
      }

      union(entry.id, target.id);
    }
  }

  const clusters = new Map<string, RegistrationEntry[]>();
  for (const entry of fullEntries) {
    const root = find(entry.id);
    const group = clusters.get(root) ?? [];
    group.push(entry);
    clusters.set(root, group);
  }

  return Array.from(clusters.values())
    .map((members): FormedFullTeam => {
      const sortedMembers = [...members].sort(stableCompareEntries);
      const issues = sortedMembers.flatMap(
        (member) => issuesByEntry.get(member.id) ?? []
      );
      const missingMap = new Map<string, string>();
      for (const issue of issues) {
        if (issue.kind === "MISSING_TEAMMATE") {
          const key = normalizeRegistrantName(issue.name);
          if (!missingMap.has(key)) missingMap.set(key, issue.name);
        }
      }
      const missingTeammates = [...missingMap.values()];

      let status: FormedFullTeam["status"] = "READY";
      if (sortedMembers.length > maxTeamSize) {
        status = "OVERSIZED";
      } else if (sortedMembers.length < minTeamSize) {
        status = "INCOMPLETE";
      } else if (issues.length > 0) {
        status = "NEEDS_REVIEW";
      }

      return {
        kind: "FULL_TEAM",
        status,
        members: sortedMembers,
        missingTeammates,
        issues,
      };
    })
    .sort((left, right) =>
      stableCompareEntries(left.members[0], right.members[0])
    );
}

// Tiny tiebreaker favoring preferredTeamSize when English levels are equal,
// without ever overriding a real skill gap between cohorts.
const SIZE_TIEBREAKER_WEIGHT = 0.5;

function sliceVarianceCost(
  sorted: readonly ScoredFreeAgent[],
  start: number,
  end: number,
  preferredTeamSize: number
) {
  const count = end - start;
  let sum = 0;
  for (let index = start; index < end; index += 1) {
    sum += sorted[index].englishLevel.normalizedScore;
  }
  const mean = sum / count;
  let sse = 0;
  for (let index = start; index < end; index += 1) {
    const diff = sorted[index].englishLevel.normalizedScore - mean;
    sse += diff * diff;
  }
  return sse + SIZE_TIEBREAKER_WEIGHT * Math.abs(count - preferredTeamSize);
}

function buildFreeAgentTeam(
  members: readonly ScoredFreeAgent[],
  status: FormedFreeAgentTeam["status"]
): FormedFreeAgentTeam {
  const scores = members.map((item) => item.englishLevel.normalizedScore);
  const minScore = Math.min(...scores);
  const maxScore = Math.max(...scores);
  const averageScore = Number(
    (scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(1)
  );
  return {
    kind: "FREE_AGENT",
    status,
    members,
    minScore,
    maxScore,
    averageScore,
    spread: maxScore - minScore,
  };
}

function partitionFreeAgents(
  sorted: readonly ScoredFreeAgent[],
  minTeamSize: number,
  maxTeamSize: number,
  preferredTeamSize: number
): FormedFreeAgentTeam[] {
  const n = sorted.length;
  if (n === 0) return [];
  if (n < minTeamSize) {
    return [buildFreeAgentTeam(sorted, "INCOMPLETE")];
  }

  const dp = new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY);
  const prev = new Array<number>(n + 1).fill(-1);
  dp[0] = 0;

  for (let end = minTeamSize; end <= n; end += 1) {
    for (
      let size = minTeamSize;
      size <= maxTeamSize && end - size >= 0;
      size += 1
    ) {
      const start = end - size;
      if (!Number.isFinite(dp[start])) continue;
      const candidateCost =
        dp[start] + sliceVarianceCost(sorted, start, end, preferredTeamSize);
      if (candidateCost < dp[end] - 1e-9) {
        dp[end] = candidateCost;
        prev[end] = start;
      }
    }
  }

  // Fallback for custom min/max configurations where an exact partition does
  // not exist (note: for default min=4, max=8, every n >= 4 partitions cleanly).
  if (prev[n] === -1) {
    const teams: FormedFreeAgentTeam[] = [];
    for (let index = 0; index < n; index += maxTeamSize) {
      const slice = sorted.slice(index, index + maxTeamSize);
      teams.push(
        buildFreeAgentTeam(
          slice,
          slice.length >= minTeamSize ? "READY" : "INCOMPLETE"
        )
      );
    }
    return teams;
  }

  const slices: Array<readonly ScoredFreeAgent[]> = [];
  let cursor = n;
  while (cursor > 0) {
    const start = prev[cursor];
    slices.push(sorted.slice(start, cursor));
    cursor = start;
  }
  slices.reverse();

  return slices.map((members) => buildFreeAgentTeam(members, "READY"));
}

export function planTournamentTeamFormation(
  entries: readonly RegistrationEntry[],
  options: TeamFormationOptions = {}
): TeamFormationPlan {
  const minTeamSize = options.minTeamSize ?? DEFAULT_MIN_TEAM_SIZE;
  const maxTeamSize = options.maxTeamSize ?? DEFAULT_MAX_TEAM_SIZE;
  const preferredTeamSize =
    options.preferredTeamSize ?? DEFAULT_PREFERRED_TEAM_SIZE;

  if (
    !Number.isSafeInteger(minTeamSize) ||
    !Number.isSafeInteger(maxTeamSize) ||
    minTeamSize < 1 ||
    maxTeamSize < minTeamSize
  ) {
    throw new Error("Invalid team size bounds.");
  }

  const fullTeams = clusterFullTeams(entries, minTeamSize, maxTeamSize);

  const scoredFreeAgents: ScoredFreeAgent[] = [];
  const unparsedFreeAgents: UnparsedFreeAgent[] = [];

  for (const entry of entries) {
    if (entry.registrationType !== "FREE_AGENT") continue;
    const parsed = parseEnglishLevel(
      entry.englishLevelRaw,
      entry.englishScoreOverride
    );
    if (parsed.kind === "PARSED") {
      scoredFreeAgents.push({ entry, englishLevel: parsed });
    } else {
      unparsedFreeAgents.push({ entry, englishLevel: parsed });
    }
  }

  scoredFreeAgents.sort(
    (left, right) =>
      right.englishLevel.normalizedScore - left.englishLevel.normalizedScore ||
      stableCompareEntries(left.entry, right.entry)
  );
  unparsedFreeAgents.sort((left, right) =>
    stableCompareEntries(left.entry, right.entry)
  );

  const freeAgentTeams = partitionFreeAgents(
    scoredFreeAgents,
    minTeamSize,
    maxTeamSize,
    preferredTeamSize
  );

  return {
    fullTeams,
    freeAgentTeams,
    unparsedFreeAgents,
  };
}

export type CodeBasedRegistrationRecord = Readonly<{
  id: string;
  createdAt: string;
  displayEmail: string;
  chineseName: string;
  englishName: string;
  certificateName?: string | null;
  gender?: string | null;
  graduationYear?: string | null;
  phone?: string | null;
  parentPhone?: string | null;
  counselorSupport?: string | null;
  mockTrialExperience?: string | null;
  preferredRole: string | null;
  school: string | null;
  wechatId: string | null;
  registrationType: "FULL_TEAM" | "FREE_AGENT";
  teamJoinCode: string | null;
  teamName: string | null;
  englishScoreType: string | null;
  englishScoreRaw: string | null;
  englishScoreNormalized: number | null;
  englishScoreOverride: number | null;
  assignedTeamId: string | null;
}>;

export type FormedCodeFullTeam = Readonly<{
  kind: "FULL_TEAM";
  // Internal grouping key shared by every member submitted together by one
  // captain. Never shown to participants.
  groupKey: string;
  status: "READY" | "INCOMPLETE" | "OVERSIZED";
  members: readonly CodeBasedRegistrationRecord[];
}>;

export type ScoredCodeFreeAgent = Readonly<{
  record: CodeBasedRegistrationRecord;
  effectiveScore: number;
  scoreSource: "ADMIN_OVERRIDE" | "SUBMITTED" | "PARSED";
}>;

export const FREE_AGENT_GROUP_PREFIX = "FA_GROUP:";

export function parseFreeAgentGroupOverride(
  value: string | null | undefined
): number | null {
  if (typeof value !== "string" || !value.startsWith(FREE_AGENT_GROUP_PREFIX)) {
    return null;
  }
  const raw = value.slice(FREE_AGENT_GROUP_PREFIX.length);
  if (!/^\d{1,3}$/u.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 200) return null;
  return parsed;
}

export function formatFreeAgentGroupOverride(groupNumber: number): string {
  return `${FREE_AGENT_GROUP_PREFIX}${groupNumber}`;
}

export type FormedCodeFreeAgentTeam = Readonly<{
  kind: "FREE_AGENT";
  groupNumber: number;
  isManual: boolean;
  status: "READY" | "INCOMPLETE" | "OVERSIZED";
  members: readonly ScoredCodeFreeAgent[];
  minScore: number;
  maxScore: number;
  averageScore: number;
  spread: number;
}>;

export type CodeBasedTeamFormationPlan = Readonly<{
  fullTeams: readonly FormedCodeFullTeam[];
  freeAgentTeams: readonly FormedCodeFreeAgentTeam[];
  unparsedFreeAgents: readonly CodeBasedRegistrationRecord[];
}>;

function stableCompareRecords(
  left: CodeBasedRegistrationRecord,
  right: CodeBasedRegistrationRecord
) {
  return (
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

function resolveEffectiveEnglishScore(
  record: CodeBasedRegistrationRecord
): Readonly<{ score: number; source: ScoredCodeFreeAgent["scoreSource"] }> | null {
  if (
    typeof record.englishScoreOverride === "number" &&
    Number.isSafeInteger(record.englishScoreOverride) &&
    record.englishScoreOverride >= 0 &&
    record.englishScoreOverride <= 100
  ) {
    return { score: record.englishScoreOverride, source: "ADMIN_OVERRIDE" };
  }
  if (
    typeof record.englishScoreNormalized === "number" &&
    Number.isSafeInteger(record.englishScoreNormalized) &&
    record.englishScoreNormalized >= 0 &&
    record.englishScoreNormalized <= 100
  ) {
    return { score: record.englishScoreNormalized, source: "SUBMITTED" };
  }
  const fallback = parseEnglishLevel(record.englishScoreRaw);
  if (fallback.kind === "PARSED") {
    return { score: fallback.normalizedScore, source: "PARSED" };
  }
  return null;
}

export function planCodeBasedTeamFormation(
  records: readonly CodeBasedRegistrationRecord[],
  options: TeamFormationOptions = {}
): CodeBasedTeamFormationPlan {
  const minTeamSize = options.minTeamSize ?? DEFAULT_MIN_TEAM_SIZE;
  const maxTeamSize = options.maxTeamSize ?? DEFAULT_MAX_TEAM_SIZE;
  const preferredTeamSize =
    options.preferredTeamSize ?? DEFAULT_PREFERRED_TEAM_SIZE;

  if (
    !Number.isSafeInteger(minTeamSize) ||
    !Number.isSafeInteger(maxTeamSize) ||
    minTeamSize < 1 ||
    maxTeamSize < minTeamSize
  ) {
    throw new Error("Invalid team size bounds.");
  }

  // 1. Group FULL_TEAM submissions by the internal key shared by one captain's submission.
  const fullByCode = new Map<string, CodeBasedRegistrationRecord[]>();
  for (const record of records) {
    if (record.registrationType !== "FULL_TEAM") continue;
    const code = (record.teamJoinCode ?? "UNASSIGNED").trim().toUpperCase();
    const list = fullByCode.get(code) ?? [];
    list.push(record);
    fullByCode.set(code, list);
  }

  const fullTeams: FormedCodeFullTeam[] = Array.from(fullByCode.entries())
    .map(([groupKey, group]): FormedCodeFullTeam => {
      const members = [...group].sort(stableCompareRecords);
      const status: FormedCodeFullTeam["status"] =
        members.length > maxTeamSize
          ? "OVERSIZED"
          : members.length < minTeamSize
            ? "INCOMPLETE"
            : "READY";
      return {
        kind: "FULL_TEAM",
        groupKey,
        status,
        members,
      };
    })
    .sort((left, right) =>
      stableCompareRecords(left.members[0], right.members[0])
    );

  // 2. Partition FREE_AGENT submissions via exact 1D contiguous DP on effective English score.
  const scored: ScoredCodeFreeAgent[] = [];
  const unparsedFreeAgents: CodeBasedRegistrationRecord[] = [];
  for (const record of records) {
    if (record.registrationType !== "FREE_AGENT") continue;
    const resolved = resolveEffectiveEnglishScore(record);
    if (!resolved) {
      unparsedFreeAgents.push(record);
    } else {
      scored.push({
        record,
        effectiveScore: resolved.score,
        scoreSource: resolved.source,
      });
    }
  }

  scored.sort(
    (left, right) =>
      right.effectiveScore - left.effectiveScore ||
      stableCompareRecords(left.record, right.record)
  );
  unparsedFreeAgents.sort(stableCompareRecords);

  // Adapt to partitionFreeAgents so both engines share the exact same DP core.
  const adapted: ScoredFreeAgent[] = scored.map((item) => ({
    entry: {
      id: item.record.id,
      submittedAt: item.record.createdAt,
      chineseName: item.record.chineseName,
      englishName: item.record.englishName,
      registrationType: "FREE_AGENT",
      teammateNamesRaw: null,
      englishLevelRaw: item.record.englishScoreRaw,
      englishScoreOverride: item.effectiveScore,
      preferredRole: item.record.preferredRole,
    },
    englishLevel: {
      kind: "PARSED",
      normalizedScore: item.effectiveScore,
      source: "ADMIN_OVERRIDE",
      label: String(item.effectiveScore),
      candidates: [],
      raw: item.record.englishScoreRaw ?? "",
    },
  }));

  const byId = new Map(scored.map((item) => [item.record.id, item]));

  // Check whether Admin has manually assigned any Free Agents to explicit groups.
  const manualBuckets = new Map<number, ScoredCodeFreeAgent[]>();
  const autoPool: ScoredCodeFreeAgent[] = [];
  for (const item of scored) {
    const manualGroup = parseFreeAgentGroupOverride(item.record.teamName);
    if (manualGroup !== null) {
      const list = manualBuckets.get(manualGroup) ?? [];
      list.push(item);
      manualBuckets.set(manualGroup, list);
    } else {
      autoPool.push(item);
    }
  }

  const buildCodeFreeAgentTeam = (
    groupNumber: number,
    isManual: boolean,
    members: readonly ScoredCodeFreeAgent[]
  ): FormedCodeFreeAgentTeam => {
    const scores = members.map((item) => item.effectiveScore);
    const minScore = Math.min(...scores);
    const maxScore = Math.max(...scores);
    const averageScore = Number(
      (scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(1)
    );
    const status: FormedCodeFreeAgentTeam["status"] =
      members.length > maxTeamSize
        ? "OVERSIZED"
        : members.length < minTeamSize
          ? "INCOMPLETE"
          : "READY";
    return {
      kind: "FREE_AGENT",
      groupNumber,
      isManual,
      status,
      members,
      minScore,
      maxScore,
      averageScore,
      spread: maxScore - minScore,
    };
  };

  const freeAgentTeams: FormedCodeFreeAgentTeam[] = [];

  if (manualBuckets.size > 0) {
    const sortedGroupNumbers = [...manualBuckets.keys()].sort((a, b) => a - b);
    for (const groupNumber of sortedGroupNumbers) {
      const members = manualBuckets.get(groupNumber)!;
      freeAgentTeams.push(buildCodeFreeAgentTeam(groupNumber, true, members));
    }
    let nextGroupNumber =
      (sortedGroupNumbers[sortedGroupNumbers.length - 1] ?? 0) + 1;
    if (autoPool.length > 0) {
      const autoAdapted = autoPool.map((item) =>
        adapted.find((candidate) => candidate.entry.id === item.record.id)!
      );
      const rawExtra = partitionFreeAgents(
        autoAdapted,
        minTeamSize,
        maxTeamSize,
        preferredTeamSize
      );
      for (const team of rawExtra) {
        freeAgentTeams.push(
          buildCodeFreeAgentTeam(
            nextGroupNumber,
            false,
            team.members.map((member) => byId.get(member.entry.id)!)
          )
        );
        nextGroupNumber += 1;
      }
    }
  } else {
    const rawTeams = partitionFreeAgents(
      adapted,
      minTeamSize,
      maxTeamSize,
      preferredTeamSize
    );
    rawTeams.forEach((team, index) => {
      freeAgentTeams.push(
        buildCodeFreeAgentTeam(
          index + 1,
          false,
          team.members.map((member) => byId.get(member.entry.id)!)
        )
      );
    });
  }

  return {
    fullTeams,
    freeAgentTeams,
    unparsedFreeAgents,
  };
}
