# Staging environment manifest

Configure these values in the Railway **staging** environment. Do not reuse them in production and do not commit their values.

| Variable | Staging requirement |
| --- | --- |
| `DATABASE_URL` | `file:/data/trialtab-staging.db` |
| `TRIALTAB_DEPLOYMENT_RUNTIME` | `1` |
| `TRIALTAB_SQLITE_VOLUME_ROOT` | `/data` |
| `NUMT_PUBLIC_APP_ORIGIN` | `https://staging.trialtab.org` |
| `NUMT_ACTIVATION_ENCRYPTION_KEYS` | Versioned activation encryption keyring |
| `NUMT_ACTIVATION_ACTIVE_KEY_VERSION` | Active activation key version |
| `NUMT_AUTH_OTP_HMAC_KEYS` | Versioned OTP HMAC keyring |
| `NUMT_AUTH_OTP_ACTIVE_KEY_VERSION` | Active OTP HMAC key version |
| `NUMT_AUTH_CSRF_HMAC_KEYS` | Versioned CSRF HMAC keyring |
| `NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION` | Active CSRF key version |
| `NUMT_RESEND_API_KEY` | Staging-only Resend API key |
| `NUMT_AUTH_FROM_ADDRESS` | Verified TrialTab authentication sender |
| `NUMT_INVITATION_FROM_ADDRESS` | Verified TrialTab invitation sender |
| `NUMT_RESEND_WEBHOOK_SECRET` | Staging webhook signing secret |

Railway supplies `RAILWAY_VOLUME_MOUNT_PATH`. Startup requires it to equal `/data` when the service is running on Railway. Authentication remains intentionally fail-closed in production mode until Phase 1D.3 provides shared rate limiting and trusted client-network identity.

Rotate keyrings by adding a new version, deploying it as active, retaining old versions while records still depend on them, and retiring old versions only after the corresponding retention window. Never copy staging secrets into production.
