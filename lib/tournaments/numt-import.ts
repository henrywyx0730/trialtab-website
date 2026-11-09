// NUMT Fall guarded importer (B.9.3): plans, applies and reconciles an
// additive import of Teams, participants (TeamMembers), staged Judges and
// preliminary Pairings into ONE existing Tournament.
//
// - Never creates, renames or reconfigures a Tournament.
// - Never updates or deletes an existing row: a source row that differs from
//   what is already stored is a conflict and stops the whole import.
// - Judges are staged as a Judge plus an unclaimed JUDGE TournamentIdentity
//   (contact email), exactly as POST /api/judges creates them, but no
//   activation credential is issued and no email is sent. Invitations are sent
//   later, per Judge, from the Judges page ("Send invitation").
// - Apply re-plans inside one Serializable transaction and refuses unless the
//   plan matches the digest the operator reviewed, so a concurrent change or a
//   second run can never write a different plan.
// - Plan and verify run in a READ ONLY transaction on PostgreSQL.
//
// Results carry only counts, team numbers, round numbers, CSV line numbers
// and allowlisted codes: never names, email addresses or raw rows.

import { createHash, randomBytes } from "node:crypto";

import type { Prisma } from "@/app/generated/prisma/client";
import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "@/lib/database/serializable-transaction";
import {
  InvalidAuthenticationEmailError,
  normalizeAuthenticationEmail,
} from "@/lib/identity/user-email";

import {
  importNameKey,
  validateNumtImportSource,
  type NumtImportFileKind,
  type NumtImportIssue,
  type NumtImportSource,
  type NumtImportSourceFiles,
} from "./numt-import-source";

export const NUMT_IMPORT_ERROR_CODES = [
  "TOURNAMENT_NOT_FOUND",
  "TOURNAMENT_CONFIGURATION_MISMATCH",
  "TOURNAMENT_FORMULA_UNSUPPORTED",
  "SOURCE_INVALID",
  "IMPORT_CONFLICT",
  "PLAN_CHANGED",
  "CONCURRENT_MODIFICATION",
  "POST_IMPORT_VERIFICATION_FAILED",
  "NOT_RECONCILED",
] as const;
export type NumtImportErrorCode = (typeof NUMT_IMPORT_ERROR_CODES)[number];

export class NumtImportError extends Error {
  constructor(
    readonly code: NumtImportErrorCode,
    readonly issues: readonly NumtImportIssue[] = [],
    readonly conflicts: readonly NumtImportConflict[] = []
  ) {
    super(code);
    this.name = "NumtImportError";
  }
}

export const NUMT_IMPORT_CONFLICT_CODES = [
  "EXISTING_DUPLICATE_TEAM_NUMBER",
  "TEAM_EXISTS_WITH_DIFFERENT_NAME",
  "PARTICIPANT_EXISTS_WITH_DIFFERENT_ROLE",
  "PARTICIPANT_MATCHES_MULTIPLE_EXISTING",
  "JUDGE_EMAIL_EXISTS_WITH_DIFFERENT_DETAILS",
  "JUDGE_NAME_EXISTS_WITHOUT_IDENTITY",
  "EXISTING_JUDGE_EMAIL_UNREADABLE",
  "PAIRING_CONFLICTS_WITH_EXISTING",
] as const;
export type NumtImportConflictCode = (typeof NUMT_IMPORT_CONFLICT_CODES)[number];

export type NumtImportConflict = Readonly<{
  file: NumtImportFileKind | "database";
  line: number;
  code: NumtImportConflictCode;
}>;

export type NumtImportExpectation = Readonly<{
  tournamentId: string;
  format: "4v4" | "6v6";
  rounds: number;
}>;

type Database = Readonly<{
  $transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
    options?: { isolationLevel?: Prisma.TransactionIsolationLevel }
  ): Promise<T>;
}>;

type Snapshot = Readonly<{
  tournament: Readonly<{ id: string; name: string; format: string; rounds: number; rankingFormulaVersion: string }>;
  teams: ReadonlyArray<Readonly<{
    id: string;
    teamNumber: string;
    name: string | null;
    members: ReadonlyArray<Readonly<{ id: string; name: string; preferredRole: string | null }>>;
  }>>;
  judges: ReadonlyArray<Readonly<{
    id: string;
    name: string;
    canJudgeFinal: boolean;
    identity: Readonly<{ type: string; contactEmail: string | null }> | null;
  }>>;
  pairings: ReadonlyArray<Readonly<{
    roundNumber: number;
    isChampionship: boolean;
    prosecutionId: string;
    defenseId: string;
  }>>;
}>;

export type NumtImportPlan = Readonly<{
  tournament: Readonly<{ id: string; name: string; format: string; rounds: number }>;
  create: Readonly<{
    teams: ReadonlyArray<Readonly<{ line: number; teamNumber: string; teamName: string | null }>>;
    participants: ReadonlyArray<Readonly<{ line: number; teamNumber: string; name: string; preferredRole: string | null }>>;
    judges: ReadonlyArray<Readonly<{ line: number; name: string; displayEmail: string; normalizedEmail: string; canJudgeFinal: boolean }>>;
    pairings: ReadonlyArray<Readonly<{ line: number; roundNumber: number; prosecutionTeamNumber: string; defenseTeamNumber: string }>>;
  }>;
  unchanged: Readonly<Record<NumtImportFileKind, number>>;
  conflicts: readonly NumtImportConflict[];
  digest: string;
}>;

// ---------------------------------------------------------------------------
// Snapshot and planning
// ---------------------------------------------------------------------------

async function readSnapshot(transaction: Prisma.TransactionClient, tournamentId: string): Promise<Snapshot | null> {
  const tournament = await transaction.tournament.findUnique({
    where: { id: tournamentId },
    select: { id: true, name: true, format: true, rounds: true, rankingFormulaVersion: true },
  });
  if (!tournament) return null;
  const [teams, judges, pairings] = await Promise.all([
    transaction.team.findMany({
      where: { tournamentId },
      select: { id: true, teamNumber: true, name: true, members: { select: { id: true, name: true, preferredRole: true } } },
    }),
    transaction.judge.findMany({
      where: { tournamentId },
      select: { id: true, name: true, canJudgeFinal: true, tournamentIdentity: { select: { type: true, contactEmail: true } } },
    }),
    transaction.pairing.findMany({
      where: { tournamentId },
      select: { roundNumber: true, isChampionship: true, prosecutionId: true, defenseId: true },
    }),
  ]);
  return {
    tournament: { ...tournament, rankingFormulaVersion: String(tournament.rankingFormulaVersion) },
    teams,
    judges: judges.map(({ tournamentIdentity, ...judge }) => ({ ...judge, identity: tournamentIdentity })),
    pairings,
  };
}

function assertExpectedTournament(snapshot: Snapshot | null, expected: NumtImportExpectation): asserts snapshot is Snapshot {
  if (!snapshot) throw new NumtImportError("TOURNAMENT_NOT_FOUND");
  if (snapshot.tournament.format !== expected.format || snapshot.tournament.rounds !== expected.rounds) {
    throw new NumtImportError("TOURNAMENT_CONFIGURATION_MISMATCH");
  }
  if (snapshot.tournament.rankingFormulaVersion !== "opponent_adjusted_v2") {
    throw new NumtImportError("TOURNAMENT_FORMULA_UNSUPPORTED");
  }
}

function digestOf(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function planNumtImport(snapshot: Snapshot, source: NumtImportSource): NumtImportPlan {
  const conflicts: NumtImportConflict[] = [];
  const unchanged: Record<NumtImportFileKind, number> = { teams: 0, participants: 0, judges: 0, pairings: 0 };

  const teamsByNumber = new Map<string, Snapshot["teams"][number]>();
  for (const team of snapshot.teams) {
    if (teamsByNumber.has(team.teamNumber)) conflicts.push({ file: "database", line: 0, code: "EXISTING_DUPLICATE_TEAM_NUMBER" });
    teamsByNumber.set(team.teamNumber, team);
  }

  const createTeams: Array<NumtImportPlan["create"]["teams"][number]> = [];
  for (const team of source.teams ?? []) {
    const existing = teamsByNumber.get(team.teamNumber);
    if (!existing) { createTeams.push({ line: team.line, teamNumber: team.teamNumber, teamName: team.teamName }); continue; }
    // A blank source name never clears a stored name; a stated name must match.
    if (team.teamName !== null && team.teamName !== existing.name) {
      conflicts.push({ file: "teams", line: team.line, code: "TEAM_EXISTS_WITH_DIFFERENT_NAME" });
    } else {
      unchanged.teams += 1;
    }
  }

  const createParticipants: Array<NumtImportPlan["create"]["participants"][number]> = [];
  for (const participant of source.participants ?? []) {
    const team = teamsByNumber.get(participant.teamNumber);
    const matches = team ? team.members.filter((member) => importNameKey(member.name) === participant.nameKey) : [];
    if (matches.length === 0) {
      createParticipants.push({ line: participant.line, teamNumber: participant.teamNumber, name: participant.name, preferredRole: participant.preferredRole });
    } else if (matches.length > 1) {
      conflicts.push({ file: "participants", line: participant.line, code: "PARTICIPANT_MATCHES_MULTIPLE_EXISTING" });
    } else if (participant.preferredRole !== null && participant.preferredRole !== matches[0]!.preferredRole) {
      conflicts.push({ file: "participants", line: participant.line, code: "PARTICIPANT_EXISTS_WITH_DIFFERENT_ROLE" });
    } else {
      unchanged.participants += 1;
    }
  }

  // Existing Judges are matched by the normalized contact email of their JUDGE
  // identity, the same rule POST /api/judges uses to refuse duplicates.
  const judgesByEmail = new Map<string, Snapshot["judges"][number]>();
  const legacyJudgeNames = new Set<string>();
  for (const judge of snapshot.judges) {
    if (judge.identity?.type === "JUDGE" && judge.identity.contactEmail) {
      try {
        judgesByEmail.set(normalizeAuthenticationEmail(judge.identity.contactEmail).normalizedEmail, judge);
      } catch (error) {
        if (!(error instanceof InvalidAuthenticationEmailError)) throw error;
        conflicts.push({ file: "database", line: 0, code: "EXISTING_JUDGE_EMAIL_UNREADABLE" });
      }
    } else if (!judge.identity) {
      legacyJudgeNames.add(importNameKey(judge.name));
    }
  }
  const createJudges: Array<NumtImportPlan["create"]["judges"][number]> = [];
  for (const judge of source.judges ?? []) {
    const existing = judgesByEmail.get(judge.normalizedEmail);
    if (existing) {
      if (importNameKey(existing.name) !== importNameKey(judge.name) || existing.canJudgeFinal !== judge.canJudgeFinal) {
        conflicts.push({ file: "judges", line: judge.line, code: "JUDGE_EMAIL_EXISTS_WITH_DIFFERENT_DETAILS" });
      } else {
        unchanged.judges += 1;
      }
    } else if (legacyJudgeNames.has(importNameKey(judge.name))) {
      // A legacy Judge without an identity may be the same person; the ADMIN
      // must invite that record from the Judges page instead.
      conflicts.push({ file: "judges", line: judge.line, code: "JUDGE_NAME_EXISTS_WITHOUT_IDENTITY" });
    } else {
      createJudges.push({ line: judge.line, name: judge.name, displayEmail: judge.displayEmail, normalizedEmail: judge.normalizedEmail, canJudgeFinal: judge.canJudgeFinal });
    }
  }

  // Preliminary pairings: identical rows are unchanged; anything that would
  // double-book a team in a round or repeat a matchup conflicts.
  const numberById = new Map(snapshot.teams.map((team) => [team.id, team.teamNumber]));
  const existingPairings = snapshot.pairings
    .filter((pairing) => !pairing.isChampionship)
    .map((pairing) => ({
      roundNumber: pairing.roundNumber,
      prosecution: numberById.get(pairing.prosecutionId) ?? `#${pairing.prosecutionId}`,
      defense: numberById.get(pairing.defenseId) ?? `#${pairing.defenseId}`,
    }));
  const createPairings: Array<NumtImportPlan["create"]["pairings"][number]> = [];
  for (const pairing of source.pairings ?? []) {
    const identical = existingPairings.some((existing) =>
      existing.roundNumber === pairing.roundNumber &&
      existing.prosecution === pairing.prosecutionTeamNumber &&
      existing.defense === pairing.defenseTeamNumber
    );
    if (identical) { unchanged.pairings += 1; continue; }
    const clash = existingPairings.some((existing) => {
      const sameMatchup = [existing.prosecution, existing.defense].sort().join("\u0000") ===
        [pairing.prosecutionTeamNumber, pairing.defenseTeamNumber].sort().join("\u0000");
      const sameRoundTeam = existing.roundNumber === pairing.roundNumber &&
        [existing.prosecution, existing.defense].some((team) => team === pairing.prosecutionTeamNumber || team === pairing.defenseTeamNumber);
      return sameMatchup || sameRoundTeam;
    });
    if (clash) conflicts.push({ file: "pairings", line: pairing.line, code: "PAIRING_CONFLICTS_WITH_EXISTING" });
    else createPairings.push({ line: pairing.line, roundNumber: pairing.roundNumber, prosecutionTeamNumber: pairing.prosecutionTeamNumber, defenseTeamNumber: pairing.defenseTeamNumber });
  }

  const create = {
    teams: createTeams,
    participants: createParticipants,
    judges: createJudges,
    pairings: createPairings,
  };
  const digest = digestOf({
    version: 1,
    tournamentId: snapshot.tournament.id,
    create: {
      teams: createTeams.map(({ teamNumber, teamName }) => [teamNumber, teamName]),
      participants: createParticipants.map(({ teamNumber, name, preferredRole }) => [teamNumber, name, preferredRole]),
      judges: createJudges.map(({ name, normalizedEmail, canJudgeFinal }) => [name, normalizedEmail, canJudgeFinal]),
      pairings: createPairings.map(({ roundNumber, prosecutionTeamNumber, defenseTeamNumber }) => [roundNumber, prosecutionTeamNumber, defenseTeamNumber]),
    },
    unchanged,
    conflicts: conflicts.map(({ file, line, code }) => [file, line, code]),
  });
  return Object.freeze({
    tournament: Object.freeze({
      id: snapshot.tournament.id,
      name: snapshot.tournament.name,
      format: snapshot.tournament.format,
      rounds: snapshot.tournament.rounds,
    }),
    create: Object.freeze(create),
    unchanged: Object.freeze(unchanged),
    conflicts: Object.freeze(conflicts),
    digest,
  });
}

function validateAgainstSnapshot(snapshot: Snapshot, files: NumtImportSourceFiles) {
  const validation = validateNumtImportSource(files, {
    rounds: snapshot.tournament.rounds,
    existingTeamNumbers: new Set(snapshot.teams.map(({ teamNumber }) => teamNumber)),
  });
  if (!validation.ok) throw new NumtImportError("SOURCE_INVALID", validation.issues);
  return validation.source;
}

// ---------------------------------------------------------------------------
// Business-level structure fingerprint (for Official/Beta mirror comparison)
// ---------------------------------------------------------------------------

// Depends only on business identifiers (format, rounds, team numbers, member
// counts, preliminary pairings by round and team number, Judge count), never
// on database IDs, so two isolated databases holding the same tournament have
// the same fingerprint.
export function numtStructureFingerprint(snapshot: Snapshot) {
  const numberById = new Map(snapshot.teams.map((team) => [team.id, team.teamNumber]));
  const structure = {
    version: 1,
    format: snapshot.tournament.format,
    rounds: snapshot.tournament.rounds,
    teams: snapshot.teams.map((team) => [team.teamNumber, team.members.length]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    pairings: snapshot.pairings
      .filter((pairing) => !pairing.isChampionship)
      .map((pairing) => [pairing.roundNumber, numberById.get(pairing.prosecutionId) ?? "?", numberById.get(pairing.defenseId) ?? "?"])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
  return {
    structureDigest: digestOf(structure),
    teamCount: snapshot.teams.length,
    participantCount: snapshot.teams.reduce((total, team) => total + team.members.length, 0),
    judgeCount: snapshot.judges.length,
    preliminaryPairingCount: structure.pairings.length,
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export type NumtImportBackend = "postgresql" | "sqlite";

export function createNumtImportService(options: Readonly<{ database: Database; backend: NumtImportBackend }>) {
  async function readOnly<T>(operation: (transaction: Prisma.TransactionClient) => Promise<T>) {
    return options.database.$transaction(async (transaction) => {
      if (options.backend === "postgresql") {
        await transaction.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      }
      return operation(transaction);
    });
  }

  // Dry run (default): validates the files and returns the plan. No writes.
  async function plan(expected: NumtImportExpectation, files: NumtImportSourceFiles) {
    return readOnly(async (transaction) => {
      const snapshot = await readSnapshot(transaction, expected.tournamentId);
      assertExpectedTournament(snapshot, expected);
      return planNumtImport(snapshot, validateAgainstSnapshot(snapshot, files));
    });
  }

  // Applies exactly the reviewed plan, atomically.
  async function apply(expected: NumtImportExpectation, files: NumtImportSourceFiles, confirmedDigest: string) {
    try {
      return await runSerializableTransactionWithRetry(options.database, async (transaction) => {
        const snapshot = await readSnapshot(transaction, expected.tournamentId);
        assertExpectedTournament(snapshot, expected);
        const planned = planNumtImport(snapshot, validateAgainstSnapshot(snapshot, files));
        if (planned.conflicts.length > 0) throw new NumtImportError("IMPORT_CONFLICT", [], planned.conflicts);
        if (planned.digest !== confirmedDigest) throw new NumtImportError("PLAN_CHANGED");

        const teamIds = new Map(snapshot.teams.map((team) => [team.teamNumber, team.id]));
        for (const team of planned.create.teams) {
          const created = await transaction.team.create({
            data: { tournamentId: expected.tournamentId, teamNumber: team.teamNumber, name: team.teamName },
            select: { id: true },
          });
          teamIds.set(team.teamNumber, created.id);
        }
        for (const participant of planned.create.participants) {
          await transaction.teamMember.create({
            data: {
              teamId: teamIds.get(participant.teamNumber)!,
              name: participant.name,
              preferredRole: participant.preferredRole,
              sidePreference: null,
              characterName: null,
              notes: null,
            },
          });
        }
        for (const judge of planned.create.judges) {
          // Same records POST /api/judges creates, minus the invitation.
          const created = await transaction.judge.create({
            data: {
              tournamentId: expected.tournamentId,
              name: judge.name,
              accessCode: randomBytes(32).toString("base64url"),
              canJudgeFinal: judge.canJudgeFinal,
            },
            select: { id: true },
          });
          await transaction.tournamentIdentity.create({
            data: {
              tournamentId: expected.tournamentId,
              type: "JUDGE",
              judgeId: created.id,
              contactEmail: judge.displayEmail,
            },
          });
        }
        for (const pairing of planned.create.pairings) {
          await transaction.pairing.create({
            data: {
              tournamentId: expected.tournamentId,
              roundNumber: pairing.roundNumber,
              prosecutionId: teamIds.get(pairing.prosecutionTeamNumber)!,
              defenseId: teamIds.get(pairing.defenseTeamNumber)!,
              room: null,
              isChampionship: false,
              prosecutionAllLossPenalty: false,
              defenseAllLossPenalty: false,
            },
          });
        }

        // Inside the same transaction: the source must now be fully present.
        const after = await readSnapshot(transaction, expected.tournamentId);
        assertExpectedTournament(after, expected);
        const remaining = planNumtImport(after, validateAgainstSnapshot(after, files));
        const outstanding = Object.values(remaining.create).reduce((total, list) => total + list.length, 0);
        if (outstanding > 0 || remaining.conflicts.length > 0) {
          throw new NumtImportError("POST_IMPORT_VERIFICATION_FAILED");
        }
        return Object.freeze({
          tournament: planned.tournament,
          created: Object.freeze({
            teams: planned.create.teams.length,
            participants: planned.create.participants.length,
            judges: planned.create.judges.length,
            pairings: planned.create.pairings.length,
          }),
          unchanged: planned.unchanged,
          fingerprint: numtStructureFingerprint(after),
        });
      });
    } catch (error) {
      if (error instanceof NumtImportError) throw error;
      if (isRetryableSerializableTransactionError(error)) throw new NumtImportError("CONCURRENT_MODIFICATION");
      throw error;
    }
  }

  // Read-only reconciliation: every source row must be present and identical.
  async function verify(expected: NumtImportExpectation, files: NumtImportSourceFiles) {
    return readOnly(async (transaction) => {
      const snapshot = await readSnapshot(transaction, expected.tournamentId);
      assertExpectedTournament(snapshot, expected);
      const planned = planNumtImport(snapshot, validateAgainstSnapshot(snapshot, files));
      const missing = Object.fromEntries(
        Object.entries(planned.create).map(([kind, list]) => [kind, list.length])
      ) as Record<NumtImportFileKind, number>;
      return Object.freeze({
        tournament: planned.tournament,
        reconciled:
          planned.conflicts.length === 0 &&
          Object.values(missing).every((count) => count === 0),
        present: planned.unchanged,
        missing: Object.freeze(missing),
        conflicts: planned.conflicts,
        fingerprint: numtStructureFingerprint(snapshot),
      });
    });
  }

  return { plan, apply, verify };
}
