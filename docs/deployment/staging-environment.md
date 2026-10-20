# Staging environment manifest

Configure these values in the Railway **staging** environment. Do not reuse them in production and do not commit their values.

| Variable | Staging requirement |
| --- | --- |
| `DATABASE_URL` | `file:/data/trialtab-staging.db` |
| `TRIALTAB_DEPLOYMENT_RUNTIME` | `1` |
| `TRIALTAB_DATABASE_INITIALIZATION_MODE` | `initialize` only for the first empty-volume deployment; change to `existing` immediately after successful initialization |
| `TRIALTAB_SQLITE_VOLUME_ROOT` | `/data` |
| `TRIALTAB_BACKUP_ENVIRONMENT` | `staging` |
| `TRIALTAB_LITESTREAM_BINARY` | `/usr/local/bin/litestream` |
| `TRIALTAB_LITESTREAM_CONFIG` | `/etc/litestream.yml` |
| `TRIALTAB_LITESTREAM_DATABASE_PATH` | `/data/trialtab-staging.db` |
| `TRIALTAB_LITESTREAM_SOCKET_PATH` | `/data/.litestream.sock` |
| `TRIALTAB_LITESTREAM_HEALTH_PATH` | `/data/.litestream-health.json` |
| `TRIALTAB_LITESTREAM_R2_BUCKET` | Dedicated staging backup bucket; do not reuse production |
| `TRIALTAB_LITESTREAM_R2_PREFIX` | `staging/trialtab-staging` |
| `TRIALTAB_LITESTREAM_R2_ENDPOINT` | `https://<staging-account-id>.r2.cloudflarestorage.com` |
| `TRIALTAB_LITESTREAM_R2_ACCESS_KEY_ID` | Staging-only R2 object read/write/delete credential |
| `TRIALTAB_LITESTREAM_R2_SECRET_ACCESS_KEY` | Staging-only R2 secret credential |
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

The separate `cloudflared` Railway service receives only its provider-issued staging `TUNNEL_TOKEN`. It does not receive any variable from this application manifest and must not mount `/data`. Route its exact public hostname to `http://trialtab-staging-app.railway.internal:3000`; keep the application service free of public Railway domains, custom domains, and TCP proxies.

The R2 bucket, prefix, and credentials are environment-specific. Production must use a separate bucket and credential set with a `production/` prefix. Litestream configuration validates this prefix boundary before startup. R2 credentials are server-only and must never be added to Cloudflare browser configuration or the `cloudflared` service.

The trusted proxy secret must be exactly 32 random bytes encoded as 43 base64url characters without padding. Configure the same value in a Cloudflare Request Header Transform Rule that sets `X-TrialTab-Proxy-Secret` for `staging.trialtab.org`; never expose the value to browsers, logs, or client-side configuration. Use separate Redis databases, namespaces, tokens, and proxy secrets for staging and production.

Rotate keyrings by adding a new version, deploying it as active, retaining old versions while records still depend on them, and retiring old versions only after the corresponding retention window. Never copy staging secrets into production.

See [Private staging provisioning preflight](./staging-preflight.md) before configuring resources. It separates manual provider actions from repository-enforced startup checks and lists every Phase 1D.6B exposure gate.
