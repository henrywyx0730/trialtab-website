import "server-only";

import { prisma } from "@/lib/prisma.server";
import { resolveApplicationModeConfiguration } from "@/lib/application-mode";

import { activationCredentialLifecycleService } from "./activation-credential-service.server";
import { invitationDeliveryTrackingService } from "./invitation-delivery-tracking-service.server";
import { createInvitationSendingService } from "./invitation-sending";
import { createE2eInvitationEmailSender } from "./e2e-email-sink.server";
import { createConfiguredResendInvitationEmailSender } from "./resend-invitation-email-sender.server";

export function createConfiguredInvitationSendingService(
  environment: NodeJS.ProcessEnv = process.env
) {
  const e2eSender = createE2eInvitationEmailSender(environment);
  if (e2eSender) {
    const applicationOrigin = resolveApplicationModeConfiguration(environment).currentOrigin;
    if (!applicationOrigin) {
      throw new Error("Browser email sink configuration is invalid.");
    }
    return createInvitationSendingService({
      database: prisma,
      activationCredentials: activationCredentialLifecycleService,
      deliveryTracking: invitationDeliveryTrackingService,
      emailSender: e2eSender,
      applicationOrigin,
    });
  }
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
