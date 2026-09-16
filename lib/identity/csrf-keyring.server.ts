import "server-only";

import { parseCsrfKeyring } from "./csrf";

export function loadCsrfKeyring(environment: NodeJS.ProcessEnv = process.env) {
  return parseCsrfKeyring({encodedKeys: environment.NUMT_AUTH_CSRF_HMAC_KEYS, activeKeyVersion: environment.NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION});
}
