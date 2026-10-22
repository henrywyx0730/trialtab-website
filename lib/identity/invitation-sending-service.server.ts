import "server-only";

import { prisma } from "@/lib/prisma.server";

import { activationCredentialLifecycleService } from "./activation-credential-service.server";
import { invitationDeliveryTrackingService } from "./invitation-delivery-tracking-service.server";
import { createInvitationSendingService } from "./invitation-sending";
import { createConfiguredResendInvitationEmailSender } from "./resend-invitation-email-sender.server";

export function createConfiguredInvitationSendingService(
  environment: NodeJS.ProcessEnv = process.env
) {
  const { applicationOrigin, emailSender } =
    createConfiguredResendInvitationEmailSender(environment);

  return createInvitationSendingService({
    database: prisma,
    activationCredentials: activationCredentialLifecycleService,
    deliveryTracking: invitationDeliveryTrackingService,
    emailSender,
    applicationOrigin,
  });
}
