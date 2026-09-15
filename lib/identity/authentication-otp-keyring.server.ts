import "server-only";

import {
  parseAuthenticationOtpKeyring,
  type AuthenticationOtpKeyring,
} from "./authentication-challenge";

export const AUTHENTICATION_OTP_HMAC_KEYS_ENV = "NUMT_AUTH_OTP_HMAC_KEYS";
export const AUTHENTICATION_OTP_ACTIVE_KEY_VERSION_ENV =
  "NUMT_AUTH_OTP_ACTIVE_KEY_VERSION";

export function loadAuthenticationOtpKeyring(
  environment: NodeJS.ProcessEnv = process.env
): AuthenticationOtpKeyring {
  return parseAuthenticationOtpKeyring({
    encodedKeys: environment[AUTHENTICATION_OTP_HMAC_KEYS_ENV],
    activeKeyVersion:
      environment[AUTHENTICATION_OTP_ACTIVE_KEY_VERSION_ENV],
  });
}
