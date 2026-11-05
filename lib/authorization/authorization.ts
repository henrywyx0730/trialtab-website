import type { TournamentMembershipRole } from "@/app/generated/prisma/client";

export type AuthorizationErrorCode =
  | "AUTHENTICATION_REQUIRED"
  | "FORBIDDEN"
  | "RESOURCE_NOT_FOUND"
  | "AUTHORIZATION_CONFLICT"
  | "SERVICE_UNAVAILABLE";

const messages: Record<AuthorizationErrorCode, string> = {
  AUTHENTICATION_REQUIRED: "Authentication is required.",
  FORBIDDEN: "The requested operation is not permitted.",
  RESOURCE_NOT_FOUND: "The requested resource is unavailable.",
  AUTHORIZATION_CONFLICT: "Authorization state is inconsistent.",
  SERVICE_UNAVAILABLE: "Authorization service is unavailable.",
};

export class AuthorizationError extends Error {
  constructor(readonly code: AuthorizationErrorCode) {
    super(messages[code]);
    this.name = "AuthorizationError";
  }
}

export type AuthorizationResource =
  | { type: "TEAM"; id: string }
  | { type: "TEAM_MEMBER"; id: string }
  | { type: "PAIRING"; id: string }
  | { type: "BALLOT"; id: string }
  | { type: "JUDGE"; id: string }
  | { type: "JUDGE_ASSIGNMENT"; id: string };

export type TournamentRoleContext = Readonly<{
  userId: string;
  tournamentId: string;
  membershipId: string;
  roles: readonly TournamentMembershipRole[];
}>;

export type TournamentAdminContext = Readonly<{
  userId: string;
  tournamentId: string;
  membershipId: string;
}>;

export type TournamentParticipantContext = Readonly<{
  userId: string;
  tournamentId: string;
  membershipId: string;
  identityId: string;
  teamMemberId: string;
  teamId: string;
}>;

export type TournamentJudgeContext = Readonly<{
  userId: string;
  tournamentId: string;
  membershipId: string;
  identityId: string;
  judgeId: string;
}>;

export type JudgePairingAssignmentContext = TournamentJudgeContext &
  Readonly<{
    pairingId: string;
    assignmentId: string;
  }>;

export type ResourceTournamentAdminContext = TournamentAdminContext &
  Readonly<{ resource: AuthorizationResource }>;
