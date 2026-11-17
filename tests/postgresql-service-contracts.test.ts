import assert from "node:assert/strict";
import test from "node:test";

import type { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import type { createCriticalAdminMutationHandlers } from "../lib/authorization/critical-admin-mutations";
import type { createJudgeAssignmentManagementHandlers } from "../lib/authorization/judge-assignment-management";
import type { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";
import type { createRosterMutationHandlers } from "../lib/authorization/roster-mutations";
import type { createTeamRosterHandlers } from "../lib/authorization/team-roster-management";
import type { createBallotLifecycleService } from "../lib/ballots/ballot-lifecycle";
import type { createApplicationPrismaClient } from "../lib/database/application-prisma";
import type { createActivationClaimService } from "../lib/identity/activation-claim";
import type { createActivationCredentialLifecycleService } from "../lib/identity/activation-credential-lifecycle";
import type { createAdminBootstrapGrantService } from "../lib/identity/admin-bootstrap-lifecycle";
import type { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import type { createInvitationDeliveryReconciliationService } from "../lib/identity/invitation-delivery-reconciliation";
import type { createInvitationDeliveryTrackingService } from "../lib/identity/invitation-delivery-tracking";
import type { createInvitationSendingService } from "../lib/identity/invitation-sending";
import type { createSessionLifecycleService } from "../lib/identity/session-lifecycle";

type Assert<T extends true> = T;
type PostgresqlApplicationClient = ReturnType<
  typeof createApplicationPrismaClient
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
  activationCredential: Assert<
    AcceptsPostgresql<typeof createActivationCredentialLifecycleService>
  >;
  adminBootstrap: Assert<
    AcceptsPostgresql<typeof createAdminBootstrapGrantService>
  >;
  authorization: Assert<
    AcceptsPostgresql<typeof createAuthorizationPolicyService>
  >;
  adminMutations: Assert<
    AcceptsPostgresql<typeof createCriticalAdminMutationHandlers>
  >;
  assignments: Assert<
    AcceptsPostgresql<typeof createJudgeAssignmentManagementHandlers>
  >;
  protectedReads: Assert<
    AcceptsPostgresql<typeof createProtectedTournamentReadHandlers>
  >;
  rosters: Assert<AcceptsPostgresql<typeof createRosterMutationHandlers>>;
  teamRoster: Assert<AcceptsPostgresql<typeof createTeamRosterHandlers>>;
  deliveryTracking: Assert<
    AcceptsPostgresql<typeof createInvitationDeliveryTrackingService>
  >;
  deliveryReconciliation: Assert<
    AcceptsPostgresql<typeof createInvitationDeliveryReconciliationService>
  >;
  invitationSending: Assert<
    AcceptsPostgresql<typeof createInvitationSendingService>
  >;
}> = {
  ballot: true,
  session: true,
  challenge: true,
  activation: true,
  activationCredential: true,
  adminBootstrap: true,
  authorization: true,
  adminMutations: true,
  assignments: true,
  protectedReads: true,
  rosters: true,
  teamRoster: true,
  deliveryTracking: true,
  deliveryReconciliation: true,
  invitationSending: true,
};

test("critical transaction services accept the PostgreSQL Prisma client contract", () => {
  assert.deepEqual(serviceContracts, {
    ballot: true,
    session: true,
    challenge: true,
    activation: true,
    activationCredential: true,
    adminBootstrap: true,
    authorization: true,
    adminMutations: true,
    assignments: true,
    protectedReads: true,
    rosters: true,
    teamRoster: true,
    deliveryTracking: true,
    deliveryReconciliation: true,
    invitationSending: true,
  });
});
