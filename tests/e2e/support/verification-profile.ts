export type BrowserVerificationProfile =
  | "full"
  | "read-only"
  | "admin-judges";

type Environment = Readonly<Record<string, string | undefined>>;

export function resolveBrowserVerificationProfile(
  arguments_: readonly string[],
  environment: Environment
): BrowserVerificationProfile {
  const configured = environment.TRIALTAB_E2E_VERIFICATION_PROFILE?.trim();
  if (configured) {
    if (
      configured !== "full" &&
      configured !== "read-only" &&
      configured !== "admin-judges"
    ) {
      throw new Error("TrialTab E2E verification profile is invalid.");
    }
    return configured;
  }

  const selectedSpecs = arguments_.filter((value) => value.endsWith(".spec.ts"));
  if (
    selectedSpecs.length === 1 &&
    selectedSpecs[0].endsWith("/admin-judges.spec.ts")
  ) {
    return "admin-judges";
  }
  return "full";
}
