const VERCEL_ENVIRONMENTS = new Set(["preview", "production"]);

/** @param {Record<string, string | undefined>} environment */
export function hasVercelDeploymentMarkers(environment = process.env) {
  return Boolean(
    environment.VERCEL !== undefined ||
      environment.VERCEL_ENV !== undefined ||
      environment.TRIALTAB_DEPLOYMENT_TARGET !== undefined
  );
}

/** @param {Record<string, string | undefined>} environment */
export function isVerifiedVercelDeployment(environment = process.env) {
  return (
    environment.VERCEL === "1" &&
    VERCEL_ENVIRONMENTS.has(environment.VERCEL_ENV ?? "") &&
    environment.TRIALTAB_DEPLOYMENT_TARGET === "vercel"
  );
}
