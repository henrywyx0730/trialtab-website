import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createCriticalAdminMutationHandlers } from "./critical-admin-mutations";

const handlers = createCriticalAdminMutationHandlers({
  database: prisma,
  authenticateMutation:
    authenticatedAuthorizationService.authenticateMutation,
});

export const handleTournamentCreation = handlers.createTournament;
export const handleTournamentUpdate = handlers.updateTournament;
export const handleTeamCreation = handlers.createTeam;
export const handleTeamUpdate = handlers.updateTeam;
export const handleTeamMemberCreation = handlers.createTeamMember;
export const handleTeamMemberUpdate = handlers.updateTeamMember;
export const handleTeamMemberDeletion = handlers.deleteTeamMember;
export const handlePairingCreation = handlers.createPairing;
export const handlePairingUpdate = handlers.updatePairing;
export const handlePairingDeletion = handlers.deletePairing;
export const handleBallotCreation = handlers.createBallot;
export const handleBallotUpdate = handlers.updateBallot;
export const handleBallotReopen = handlers.reopenBallot;
export const handleBallotDeletion = handlers.deleteBallot;
export const handleChampionshipSave = handlers.saveChampionship;
export const handleChampionshipBallotSave = handlers.saveChampionshipBallot;
export const handleChampionshipBallotDeletion =
  handlers.deleteChampionshipBallot;
