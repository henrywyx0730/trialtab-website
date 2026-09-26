import "server-only";

import { Resend } from "resend";
import {
  AUTHENTICATION_FROM_ADDRESS_ENV,
  RESEND_API_KEY_ENV,
  createResendAuthenticationEmailSender,
  parseAuthenticationEmailConfiguration,
} from "./resend-authentication-email-sender-core";

export function loadAuthenticationEmailConfiguration(
  environment: NodeJS.ProcessEnv = process.env
) {
  return parseAuthenticationEmailConfiguration({
    apiKey: environment[RESEND_API_KEY_ENV],
    fromAddress: environment[AUTHENTICATION_FROM_ADDRESS_ENV],
  });
}

export function createConfiguredResendAuthenticationEmailSender(
  environment: NodeJS.ProcessEnv = process.env
) {
  const configuration = loadAuthenticationEmailConfiguration(environment);
  return createResendAuthenticationEmailSender({
    client: new Resend(configuration.apiKey),
    fromAddress: configuration.fromAddress,
  });
}
