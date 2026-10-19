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
| `NUMT_AUTH_REDIS_REST_URL` | Staging-only Upstash Redis HTTPS REST endpoint |
| `NUMT_AUTH_REDIS_REST_TOKEN` | Staging-only Upstash Redis read/write REST token |
| `NUMT_AUTH_RATE_LIMIT_NAMESPACE` | Unique lowercase namespace, for example `trialtab:staging:auth:v1` |
| `NUMT_AUTH_TRUSTED_PROXY_SECRET` | A staging-only 256-bit base64url secret also configured as the Cloudflare edge header value |
| `NUMT_RESEND_API_KEY` | Staging-only Resend API key |
| `NUMT_AUTH_FROM_ADDRESS` | Verified TrialTab authentication sender |
| `NUMT_INVITATION_FROM_ADDRESS` | Verified TrialTab invitation sender |
| `NUMT_RESEND_WEBHOOK_SECRET` | Staging webhook signing secret |

Railway supplies `RAILWAY_VOLUME_MOUNT_PATH`. Startup requires it to equal `/data` when the service is running on Railway. Production-mode authentication remains unavailable unless all four Redis and trusted-proxy variables are valid. A missing, malformed, unavailable, or timed-out Redis boundary fails closed.

The trusted proxy secret must be exactly 32 random bytes encoded as 43 base64url characters without padding. Configure the same value in a Cloudflare Request Header Transform Rule that sets `X-TrialTab-Proxy-Secret` for `staging.trialtab.org`; never expose the value to browsers, logs, or client-side configuration. Use separate Redis databases, namespaces, tokens, and proxy secrets for staging and production.

Rotate keyrings by adding a new version, deploying it as active, retaining old versions while records still depend on them, and retiring old versions only after the corresponding retention window. Never copy staging secrets into production.
