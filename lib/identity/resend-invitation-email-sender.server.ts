import "server-only";

import { Resend } from "resend";

import {
  INVITATION_FROM_ADDRESS_ENV,
  PUBLIC_APP_ORIGIN_ENV,
  RESEND_API_KEY_ENV,
  createResendInvitationEmailSender,
  parseInvitationEmailConfiguration,
} from "./resend-invitation-email-sender-core";

export function loadInvitationEmailConfiguration(
  environment: NodeJS.ProcessEnv = process.env
) {
  return parseInvitationEmailConfiguration({
    apiKey: environment[RESEND_API_KEY_ENV],
    fromAddress: environment[INVITATION_FROM_ADDRESS_ENV],
    applicationOrigin: environment[PUBLIC_APP_ORIGIN_ENV],
  });
}

export function createConfiguredResendInvitationEmailSender(
  environment: NodeJS.ProcessEnv = process.env
) {
  const configuration = loadInvitationEmailConfiguration(environment);
  const client = new Resend(configuration.apiKey);

  return {
    applicationOrigin: configuration.applicationOrigin,
    emailSender: createResendInvitationEmailSender({
      client,
      fromAddress: configuration.fromAddress,
    }),
  };
}
