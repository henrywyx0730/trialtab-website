import "server-only";

import { prisma } from "@/lib/prisma.server";

import { createInvitationDeliveryTrackingService } from "./invitation-delivery-tracking";

export const invitationDeliveryTrackingService =
  createInvitationDeliveryTrackingService({ database: prisma });
