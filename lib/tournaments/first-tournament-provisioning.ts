import type { Prisma } from "@/app/generated/prisma/client";

export type FirstTournamentInput = Readonly<{
  // Optional operator-chosen exact ID (required for the Official target). When
  // omitted the database generates one, as the original staging flow did.
  id?: string;
  name: string;
  rounds: number;
  format: "4v4" | "6v6";
  rankingFormulaVersion: "opponent_adjusted_v2";
}>;

export type FirstTournamentProvisioningErrorCode =
  | "INVALID_INPUT"
  | "DATABASE_NOT_EMPTY"
  | "CONCURRENT_INITIALIZATION"
  | "STORE_FAILED";

export class FirstTournamentProvisioningError extends Error {
  constructor(readonly code: FirstTournamentProvisioningErrorCode) {
    super(code);
    this.name = "FirstTournamentProvisioningError";
  }
}

type Database = Readonly<{
  $transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>
  ): Promise<T>;
}>;
type Backend = "sqlite" | "postgresql";
const MAX_POSTGRESQL_INTEGER = 2_147_483_647;
// Lower-case slug, 3-64 characters, e.g. "numt-2026-fall-official".
export const FIRST_TOURNAMENT_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,62})[a-z0-9]$/u;

class FirstTournamentIntegrityError extends Error {}

function reject(code: FirstTournamentProvisioningErrorCode): never {
  throw new FirstTournamentProvisioningError(code);
}

export function validateFirstTournamentInput(input: FirstTournamentInput) {
  if (
    typeof input.name !== "string" ||
    !input.name ||
    input.name !== input.name.trim() ||
    /[\u0000-\u001F\u007F]/.test(input.name) ||
    !Number.isSafeInteger(input.rounds) ||
    input.rounds <= 0 ||
    input.rounds > MAX_POSTGRESQL_INTEGER ||
    !["4v4", "6v6"].includes(input.format) ||
    input.rankingFormulaVersion !== "opponent_adjusted_v2" ||
    (input.id !== undefined &&
      (typeof input.id !== "string" || !FIRST_TOURNAMENT_ID_PATTERN.test(input.id)))
  ) {
    reject("INVALID_INPUT");
  }
  return Object.freeze({ ...input });
}

export async function applicationRowCounts(transaction: Prisma.TransactionClient) {
  return Promise.all([
    transaction.tournament.count(),
    transaction.user.count(),
    transaction.session.count(),
    transaction.userEmail.count(),
    transaction.authenticationChallenge.count(),
    transaction.adminBootstrapGrant.count(),
    transaction.tournamentMembership.count(),
    transaction.tournamentRoleGrant.count(),
    transaction.tournamentIdentity.count(),
    transaction.activationCredential.count(),
    transaction.invitationDeliveryAttempt.count(),
    transaction.invitationDeliveryProviderEvent.count(),
    transaction.team.count(),
    transaction.teamMember.count(),
    transaction.judge.count(),
    transaction.judgeConflict.count(),
    transaction.pairing.count(),
    transaction.judgeAssignment.count(),
    transaction.roundRoleAssignment.count(),
    transaction.ballot.count(),
    transaction.ballotRevision.count(),
    transaction.score.count(),
    transaction.awardNomination.count(),
    transaction.userAccount.count(),
  ]);
}

async function requireEmptyApplicationDatabase(
  transaction: Prisma.TransactionClient
) {
  const counts = await applicationRowCounts(transaction);
  if (counts.some((count) => count !== 0)) reject("DATABASE_NOT_EMPTY");
}

export async function acquirePostgresqlInitializationLock(
  transaction: Prisma.TransactionClient
) {
  await transaction.$queryRawUnsafe(
    "SELECT pg_advisory_xact_lock(1414679636, 1)::text AS locked"
  );
}

export function isConcurrentDatabaseError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : "";
  return (
    ["P1008", "P2028", "P2034", "40001"].includes(code) ||
    /transaction|serializ|database is locked|write conflict/i.test(message)
  );
}

function sameTournament(
  stored: {
    id: string;
    name: string;
    rounds: number;
    format: string;
    rankingFormulaVersion: "legacy_v1" | "opponent_adjusted_v2";
  },
  created: {
    id: string;
    name: string;
    rounds: number;
    format: string;
    rankingFormulaVersion: "legacy_v1" | "opponent_adjusted_v2";
  }
) {
  return (
    stored.id === created.id &&
    stored.name === created.name &&
    stored.rounds === created.rounds &&
    stored.format === created.format &&
    stored.rankingFormulaVersion === created.rankingFormulaVersion
  );
}

export function createFirstTournamentProvisioningService(options: {
  database: Database;
  backend: Backend;
}) {
  async function preflight(input: FirstTournamentInput) {
    const validated = validateFirstTournamentInput(input);
    try {
      await options.database.$transaction(async (transaction) => {
        await requireEmptyApplicationDatabase(transaction);
      });
      return { kind: "ELIGIBLE" as const, input: validated };
    } catch (error) {
      if (error instanceof FirstTournamentProvisioningError) throw error;
      reject("STORE_FAILED");
    }
  }

  async function create(input: FirstTournamentInput) {
    const validated = validateFirstTournamentInput(input);
    try {
      return await options.database.$transaction(async (transaction) => {
        if (options.backend === "postgresql") {
          await acquirePostgresqlInitializationLock(transaction);
        }
        // A retry with the same explicit ID after a committed create (for
        // example, lost output) converges instead of failing or duplicating:
        // only when the database holds exactly that Tournament and nothing else.
        if (validated.id !== undefined) {
          const counts = await applicationRowCounts(transaction);
          if (counts[0] === 1 && counts.slice(1).every((count) => count === 0)) {
            const existing = await transaction.tournament.findUnique({
              where: { id: validated.id },
              select: { id: true, name: true, rounds: true, format: true, rankingFormulaVersion: true },
            });
            if (existing && sameTournament(existing, { ...validated, id: validated.id })) {
              return Object.freeze({ ...existing, alreadyProvisioned: true as const });
            }
          }
        }
        await requireEmptyApplicationDatabase(transaction);
        const created = await transaction.tournament.create({
          data: validated,
          select: {
            id: true,
            name: true,
            rounds: true,
            format: true,
            rankingFormulaVersion: true,
          },
        });
        const stored = await transaction.tournament.findMany({
          select: {
            id: true,
            name: true,
            rounds: true,
            format: true,
            rankingFormulaVersion: true,
          },
        });
        if (
          stored.length !== 1 ||
          !sameTournament(stored[0], created) ||
          (validated.id !== undefined && created.id !== validated.id)
        ) {
          throw new FirstTournamentIntegrityError();
        }
        return Object.freeze({ ...created, alreadyProvisioned: false as const });
      });
    } catch (error) {
      if (error instanceof FirstTournamentProvisioningError) throw error;
      if (isConcurrentDatabaseError(error)) {
        reject("CONCURRENT_INITIALIZATION");
      }
      reject("STORE_FAILED");
    }
  }

  return { preflight, create };
}
