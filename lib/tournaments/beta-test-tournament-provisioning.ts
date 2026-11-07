import type { Prisma } from "@/app/generated/prisma/client";

import {
  acquirePostgresqlInitializationLock,
  applicationRowCounts,
  isConcurrentDatabaseError,
  validateFirstTournamentInput,
} from "./first-tournament-provisioning";

// The one isolated acceptance-test Tournament that operators may add to the
// Persistent Beta database. Its identity is fixed so repeated or concurrent
// runs converge on the same row instead of creating duplicates.
export const BETA_TEST_TOURNAMENT = Object.freeze({
  id: "trialtab-beta-acceptance-test",
  name: "TrialTab Beta Acceptance Test",
  rounds: 1,
  format: "4v4" as const,
  rankingFormulaVersion: "opponent_adjusted_v2" as const,
});

export type BetaTestTournament = typeof BETA_TEST_TOURNAMENT;

export type BetaTestTournamentProvisioningErrorCode =
  | "TOURNAMENT_ID_CONFLICT"
  | "TOURNAMENT_NAME_CONFLICT"
  | "CONCURRENT_PROVISIONING"
  | "STORE_FAILED";

export class BetaTestTournamentProvisioningError extends Error {
  constructor(readonly code: BetaTestTournamentProvisioningErrorCode) {
    super(code);
    this.name = "BetaTestTournamentProvisioningError";
  }
}

type Database = Readonly<{
  $transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>
  ): Promise<T>;
}>;
type Backend = "sqlite" | "postgresql";

class BetaTestTournamentIntegrityError extends Error {}

function reject(code: BetaTestTournamentProvisioningErrorCode): never {
  throw new BetaTestTournamentProvisioningError(code);
}

function isUniqueConstraintError(error: unknown) {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    String(error.code) === "P2002"
  );
}

// Reuses the First-Tournament input rules so the fixed values stay valid.
const validated = validateFirstTournamentInput({
  name: BETA_TEST_TOURNAMENT.name,
  rounds: BETA_TEST_TOURNAMENT.rounds,
  format: BETA_TEST_TOURNAMENT.format,
  rankingFormulaVersion: BETA_TEST_TOURNAMENT.rankingFormulaVersion,
});

async function existingState(transaction: Prisma.TransactionClient) {
  const [byId, byName, tournamentCount] = await Promise.all([
    transaction.tournament.findUnique({
      where: { id: BETA_TEST_TOURNAMENT.id },
      select: {
        id: true,
        name: true,
        rounds: true,
        format: true,
        rankingFormulaVersion: true,
      },
    }),
    transaction.tournament.findMany({
      where: { name: BETA_TEST_TOURNAMENT.name },
      select: { id: true },
    }),
    transaction.tournament.count(),
  ]);

  if (byId) {
    const matches =
      byId.name === validated.name &&
      byId.rounds === validated.rounds &&
      byId.format === validated.format &&
      byId.rankingFormulaVersion === validated.rankingFormulaVersion;
    if (!matches) reject("TOURNAMENT_ID_CONFLICT");
  }
  if (byName.some((row) => row.id !== BETA_TEST_TOURNAMENT.id)) {
    reject("TOURNAMENT_NAME_CONFLICT");
  }
  return { provisioned: byId !== null, tournamentCount };
}

export function createBetaTestTournamentProvisioningService(options: {
  database: Database;
  backend: Backend;
}) {
  async function readState() {
    return options.database.$transaction(async (transaction) => {
      if (options.backend === "postgresql") {
        await transaction.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      }
      return existingState(transaction);
    });
  }

  async function preflight() {
    try {
      const state = await readState();
      return state.provisioned
        ? { kind: "ALREADY_PROVISIONED" as const, tournament: BETA_TEST_TOURNAMENT }
        : {
            kind: "ELIGIBLE" as const,
            tournament: BETA_TEST_TOURNAMENT,
            existingTournamentCount: state.tournamentCount,
          };
    } catch (error) {
      if (error instanceof BetaTestTournamentProvisioningError) throw error;
      reject("STORE_FAILED");
    }
  }

  async function create() {
    try {
      return await options.database.$transaction(async (transaction) => {
        if (options.backend === "postgresql") {
          await acquirePostgresqlInitializationLock(transaction);
        }
        const state = await existingState(transaction);
        if (state.provisioned) {
          return {
            kind: "ALREADY_PROVISIONED" as const,
            tournament: BETA_TEST_TOURNAMENT,
          };
        }

        // applicationRowCounts lists Tournament first; every other table must
        // be unchanged by this transaction.
        const [tournamentsBefore, ...othersBefore] =
          await applicationRowCounts(transaction);
        await transaction.tournament.create({
          data: { id: BETA_TEST_TOURNAMENT.id, ...validated },
          select: { id: true },
        });
        const [tournamentsAfter, ...othersAfter] =
          await applicationRowCounts(transaction);
        if (
          tournamentsAfter !== tournamentsBefore + 1 ||
          othersAfter.length !== othersBefore.length ||
          othersAfter.some((count, index) => count !== othersBefore[index])
        ) {
          throw new BetaTestTournamentIntegrityError();
        }
        const after = await existingState(transaction);
        if (!after.provisioned) throw new BetaTestTournamentIntegrityError();
        return { kind: "CREATED" as const, tournament: BETA_TEST_TOURNAMENT };
      });
    } catch (error) {
      if (error instanceof BetaTestTournamentProvisioningError) throw error;
      if (isUniqueConstraintError(error) || isConcurrentDatabaseError(error)) {
        // Another run committed first. Report the converged state, or refuse.
        try {
          const state = await readState();
          if (state.provisioned) {
            return {
              kind: "ALREADY_PROVISIONED" as const,
              tournament: BETA_TEST_TOURNAMENT,
            };
          }
        } catch (readError) {
          if (readError instanceof BetaTestTournamentProvisioningError) {
            throw readError;
          }
        }
        reject("CONCURRENT_PROVISIONING");
      }
      reject("STORE_FAILED");
    }
  }

  return { preflight, create };
}
