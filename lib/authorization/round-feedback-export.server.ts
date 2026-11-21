import "server-only";

import { loadFeedbackFont } from "@/lib/feedback-pdf/feedback-font";
import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createRoundFeedbackExportHandlers } from "./round-feedback-export";

const handlers = createRoundFeedbackExportHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
  loadFont: loadFeedbackFont,
});

export const handleRoundFeedbackPreview = handlers.preview;
export const handleRoundFeedbackExport = handlers.exportArchive;
