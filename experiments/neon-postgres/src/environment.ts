export const POC_DATABASE_PREFIX = "trialtab_poc_";

const CONFIGURATION_UNAVAILABLE =
  "Disposable Neon PoC configuration is unavailable.";
const CONFIGURATION_INVALID = "Disposable Neon PoC configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export type NeonPocEnvironment = Readonly<{
  runtimeUrl: string;
  directUrl: string;
  databaseName: string;
}>;

function rejectUnavailable(): never {
  throw new Error(CONFIGURATION_UNAVAILABLE);
}

function rejectInvalid(): never {
  throw new Error(CONFIGURATION_INVALID);
}

function parseConnectionUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    rejectInvalid();
  }

  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    !url.username ||
    !url.password ||
    !url.hostname.endsWith(".neon.tech") ||
    !["require", "verify-full"].includes(url.searchParams.get("sslmode") ?? "")
  ) {
    rejectInvalid();
  }

  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (
    !databaseName.startsWith(POC_DATABASE_PREFIX) ||
    !/^[a-z0-9_]+$/.test(databaseName)
  ) {
    rejectInvalid();
  }

  return { url, databaseName };
}

function branchName(hostname: string, pooled: boolean) {
  const [firstLabel] = hostname.split(".");
  if (!firstLabel) rejectInvalid();
  const isPooler = firstLabel.endsWith("-pooler");
  if (isPooler !== pooled) rejectInvalid();
  return pooled ? firstLabel.slice(0, -"-pooler".length) : firstLabel;
}

export function parseNeonPocEnvironment(
  environment: Environment
): NeonPocEnvironment {
  const runtimeUrl = environment.NEON_POC_DATABASE_URL;
  const directUrl = environment.NEON_POC_DIRECT_URL;
  const confirmation = environment.NEON_POC_CONFIRM_DISPOSABLE;
  if (!runtimeUrl || !directUrl || !confirmation) rejectUnavailable();

  const runtime = parseConnectionUrl(runtimeUrl);
  const direct = parseConnectionUrl(directUrl);
  if (
    branchName(runtime.url.hostname, true) !==
      branchName(direct.url.hostname, false) ||
    runtime.url.username !== direct.url.username ||
    runtime.databaseName !== direct.databaseName ||
    confirmation !== runtime.databaseName
  ) {
    rejectInvalid();
  }

  return {
    runtimeUrl,
    directUrl,
    databaseName: runtime.databaseName,
  };
}
