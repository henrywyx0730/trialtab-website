import "server-only";

import { prisma } from "@/lib/prisma";

import { createInvitationDeliveryReconciliationService } from "./invitation-delivery-reconciliation";

export const invitationDeliveryReconciliationService =
  createInvitationDeliveryReconciliationService({ database: prisma });
