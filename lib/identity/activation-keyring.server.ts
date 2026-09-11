import "server-only";

import {
  parseActivationEncryptionKeyring,
  type ActivationEncryptionKeyring,
} from "./activation-credential";

export const ACTIVATION_ENCRYPTION_KEYS_ENV =
  "NUMT_ACTIVATION_ENCRYPTION_KEYS";
export const ACTIVATION_ACTIVE_KEY_VERSION_ENV =
  "NUMT_ACTIVATION_ACTIVE_KEY_VERSION";

export function loadActivationEncryptionKeyring(
  environment: NodeJS.ProcessEnv = process.env
): ActivationEncryptionKeyring {
  return parseActivationEncryptionKeyring({
    encodedKeys: environment[ACTIVATION_ENCRYPTION_KEYS_ENV],
    activeKeyVersion: environment[ACTIVATION_ACTIVE_KEY_VERSION_ENV],
  });
}
