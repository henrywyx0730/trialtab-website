import "server-only";

import { prisma } from "@/lib/prisma";

import { createInvitationDeliveryTrackingService } from "./invitation-delivery-tracking";

export const invitationDeliveryTrackingService =
  createInvitationDeliveryTrackingService({ database: prisma });
