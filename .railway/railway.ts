import {
  defineRailway,
  preserve,
  project,
  service,
  volume,
} from "railway/iac";

export const partial = "trialtab-staging-app";

export default defineRailway(() => {
  const applicationData = volume("trialtab-staging-data", {
    sizeMB: 1024,
  });

  const application = service("trialtab-staging-app", {
    replicas: 1,
    healthcheck: "/api/health/ready",
    healthcheckTimeout: 300,
    volumeMounts: {
      "/data": applicationData,
    },
    env: {
      DATABASE_URL: "file:/data/trialtab-staging.db",
      TRIALTAB_DEPLOYMENT_RUNTIME: "1",
      TRIALTAB_DATABASE_INITIALIZATION_MODE: preserve(),
      TRIALTAB_SQLITE_VOLUME_ROOT: "/data",
      TRIALTAB_BACKUP_ENVIRONMENT: "staging",
      TRIALTAB_LITESTREAM_BINARY: "/usr/local/bin/litestream",
      TRIALTAB_LITESTREAM_CONFIG: "/etc/litestream.yml",
      TRIALTAB_LITESTREAM_DATABASE_PATH: "/data/trialtab-staging.db",
      TRIALTAB_LITESTREAM_SOCKET_PATH: "/data/.litestream.sock",
      TRIALTAB_LITESTREAM_HEALTH_PATH: "/data/.litestream-health.json",
      TRIALTAB_LITESTREAM_R2_BUCKET: preserve(),
      TRIALTAB_LITESTREAM_R2_PREFIX: "staging/trialtab-staging",
      TRIALTAB_LITESTREAM_R2_ENDPOINT: preserve(),
      TRIALTAB_LITESTREAM_R2_ACCESS_KEY_ID: preserve(),
      TRIALTAB_LITESTREAM_R2_SECRET_ACCESS_KEY: preserve(),
      NUMT_PUBLIC_APP_ORIGIN: "https://staging.trialtab.org",
      NUMT_ACTIVATION_ENCRYPTION_KEYS: preserve(),
      NUMT_ACTIVATION_ACTIVE_KEY_VERSION: preserve(),
      NUMT_AUTH_OTP_HMAC_KEYS: preserve(),
      NUMT_AUTH_OTP_ACTIVE_KEY_VERSION: preserve(),
      NUMT_AUTH_CSRF_HMAC_KEYS: preserve(),
      NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION: preserve(),
      NUMT_AUTH_REDIS_REST_URL: preserve(),
      NUMT_AUTH_REDIS_REST_TOKEN: preserve(),
      NUMT_AUTH_RATE_LIMIT_NAMESPACE: preserve(),
      NUMT_AUTH_TRUSTED_PROXY_SECRET: preserve(),
      NUMT_RESEND_API_KEY: preserve(),
      NUMT_AUTH_FROM_ADDRESS: preserve(),
      NUMT_INVITATION_FROM_ADDRESS: preserve(),
      NUMT_RESEND_WEBHOOK_SECRET: preserve(),
    },
  });

  return project("trialtab", {
    resources: [application, applicationData],
  });
});
