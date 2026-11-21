import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createProtectedTournamentReadHandlers } from "./protected-tournament-reads";

const handlers = createProtectedTournamentReadHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
});

export const handleTournamentList = handlers.listTournaments;
export const handleTeamList = handlers.listTeams;
export const handleTeamMemberList = handlers.listTeamMembers;
export const handlePairingList = handlers.listPairings;
export const handleBallotRead = handlers.listBallots;
export const handleBallotFeedbackRead = handlers.getBallotFeedback;
export const handleStandingsRead = handlers.getStandings;
export const handleAwardsRead = handlers.getAwards;
export const handleBallotExport = handlers.exportBallots;
export const handleStandingsExport = handlers.exportStandings;
export const handleChampionshipRead = handlers.getChampionship;
export const handleRosterRead = handlers.getRoster;
