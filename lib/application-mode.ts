export type TrialTabApplicationMode = "official" | "beta";

type Environment = Readonly<Record<string, string | undefined>>;

export type TrialTabApplicationModeConfiguration = Readonly<{
  mode: TrialTabApplicationMode;
  dataPartition: TrialTabApplicationMode;
  currentOrigin: string | null;
  officialOrigin: string | null;
  betaOrigin: string | null;
  deployed: boolean;
}>;

export type PublicTrialTabApplicationModeConfiguration = Readonly<{
  mode: TrialTabApplicationMode;
  officialOrigin: string | null;
  betaOrigin: string | null;
}>;

const CONFIGURATION_ERROR = "TrialTab application mode configuration is invalid.";

export class TrialTabApplicationModeConfigurationError extends Error {
  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "TrialTabApplicationModeConfigurationError";
  }
}

function invalidConfiguration(): never {
  throw new TrialTabApplicationModeConfigurationError();
}

function parseMode(value: string | undefined, fallback?: TrialTabApplicationMode) {
  if (value === undefined && fallback) return fallback;
  if (value !== "official" && value !== "beta") invalidConfiguration();
  return value;
}

function parseExactOrigin(
  value: string | undefined,
  options: Readonly<{ required: boolean; deployed: boolean }>
) {
  if (!value) {
    if (options.required) invalidConfiguration();
    return null;
  }
  if (value !== value.trim()) invalidConfiguration();
  try {
    const parsed = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash ||
      !parsed.hostname ||
      parsed.hostname.includes("*") ||
      (parsed.protocol !== "https:" &&
        !(parsed.protocol === "http:" && local && !options.deployed))
    ) {
      invalidConfiguration();
    }
    return parsed.origin;
  } catch (error) {
    if (error instanceof TrialTabApplicationModeConfigurationError) throw error;
    invalidConfiguration();
  }
}

function hasDeploymentMarkers(environment: Environment) {
  return Boolean(
    environment.VERCEL !== undefined ||
      environment.VERCEL_ENV !== undefined ||
      environment.TRIALTAB_DEPLOYMENT_TARGET !== undefined
  );
}

export function resolvePublicApplicationModeConfiguration(
  environment: Environment
): PublicTrialTabApplicationModeConfiguration {
  const configured = Boolean(
    environment.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE ||
      environment.NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN ||
      environment.NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN
  );
  if (!configured) {
    return { mode: "beta", officialOrigin: null, betaOrigin: null };
  }
  const mode = parseMode(environment.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE);
  const officialOrigin = parseExactOrigin(
    environment.NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN,
    { required: true, deployed: false }
  );
  const betaOrigin = parseExactOrigin(
    environment.NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN,
    { required: true, deployed: false }
  );
  if (officialOrigin === betaOrigin) invalidConfiguration();
  return { mode, officialOrigin, betaOrigin };
}

export function resolveApplicationModeConfiguration(
  environment: Environment = process.env
): TrialTabApplicationModeConfiguration {
  const deployed = hasDeploymentMarkers(environment);
  const configured = Boolean(
    environment.TRIALTAB_APPLICATION_MODE ||
      environment.TRIALTAB_DATA_PARTITION ||
      environment.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE ||
      environment.NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN ||
      environment.NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN
  );
  if (!deployed && !configured) {
    return {
      mode: "beta",
      dataPartition: "beta",
      currentOrigin: null,
      officialOrigin: null,
      betaOrigin: null,
      deployed: false,
    };
  }

  const mode = parseMode(environment.TRIALTAB_APPLICATION_MODE);
  const dataPartition = parseMode(environment.TRIALTAB_DATA_PARTITION);
  const publicConfiguration = resolvePublicApplicationModeConfiguration(environment);
  const officialOrigin = parseExactOrigin(
    environment.NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN,
    { required: true, deployed }
  );
  const betaOrigin = parseExactOrigin(
    environment.NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN,
    { required: true, deployed }
  );
  if (officialOrigin === betaOrigin) invalidConfiguration();
  const currentOrigin = parseExactOrigin(environment.NUMT_PUBLIC_APP_ORIGIN, {
    required: true,
    deployed,
  });
  if (
    (deployed &&
      mode === "official" &&
      environment.VERCEL_ENV !== "production") ||
    mode !== dataPartition ||
    mode !== publicConfiguration.mode ||
    currentOrigin !==
      (mode === "official" ? officialOrigin : betaOrigin)
  ) {
    invalidConfiguration();
  }
  return {
    mode,
    dataPartition,
    currentOrigin,
    officialOrigin,
    betaOrigin,
    deployed,
  };
}

// NEXT_PUBLIC_* values are inlined when the application is built, while the
// server reads TRIALTAB_* at runtime. A deployment rebuilt for one mode and
// started with another mode's runtime variables must not serve requests.
export function assertBuildMatchesRuntimeMode(
  runtime: TrialTabApplicationModeConfiguration,
  build: PublicTrialTabApplicationModeConfiguration = PUBLIC_TRIALTAB_APPLICATION_MODE
) {
  if (!runtime.deployed) return;
  if (
    build.mode !== runtime.mode ||
    build.officialOrigin !== runtime.officialOrigin ||
    build.betaOrigin !== runtime.betaOrigin
  ) {
    invalidConfiguration();
  }
}

export const PUBLIC_TRIALTAB_APPLICATION_MODE =
  resolvePublicApplicationModeConfiguration({
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE:
      process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE,
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN:
      process.env.NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN,
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN:
      process.env.NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN,
  });

export function operationsHomeLink(mode: TrialTabApplicationMode) {
  return mode === "official"
    ? ({
        href: "/",
        navigationLabel: "Official workflow",
        backLabel: "Official workflow",
        returnLabel: "Return to Official workflow",
      } as const)
    : ({
        href: "/admin",
        navigationLabel: "Dashboard",
        backLabel: "Admin dashboard",
        returnLabel: "Return to dashboard",
      } as const);
}

export const OPERATIONS_HOME_LINK = operationsHomeLink(
  PUBLIC_TRIALTAB_APPLICATION_MODE.mode
);
