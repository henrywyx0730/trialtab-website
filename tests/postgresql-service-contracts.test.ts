import assert from "node:assert/strict";
import test from "node:test";

import type { createBallotLifecycleService } from "../lib/ballots/ballot-lifecycle";
import type { createPostgresqlPrismaClient } from "../lib/database/postgresql-prisma";
import type { createActivationClaimService } from "../lib/identity/activation-claim";
import type { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import type { createSessionLifecycleService } from "../lib/identity/session-lifecycle";

type Assert<T extends true> = T;
type PostgresqlApplicationClient = ReturnType<
  typeof createPostgresqlPrismaClient
>;
type AcceptsPostgresql<Factory extends (...args: never[]) => unknown> =
  PostgresqlApplicationClient extends Parameters<Factory>[0]["database"]
    ? true
    : false;

const serviceContracts: Readonly<{
  ballot: Assert<AcceptsPostgresql<typeof createBallotLifecycleService>>;
  session: Assert<AcceptsPostgresql<typeof createSessionLifecycleService>>;
  challenge: Assert<
    AcceptsPostgresql<typeof createAuthenticationChallengeLifecycleService>
  >;
  activation: Assert<AcceptsPostgresql<typeof createActivationClaimService>>;
}> = {
  ballot: true,
  session: true,
  challenge: true,
  activation: true,
};

test("critical transaction services accept the PostgreSQL Prisma client contract", () => {
  assert.deepEqual(serviceContracts, {
    ballot: true,
    session: true,
    challenge: true,
    activation: true,
  });
});
