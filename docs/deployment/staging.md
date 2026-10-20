# TrialTab staging deployment

## Topology

Staging uses one `trialtab-staging-app` Railway service and one persistent volume mounted at `/data`. The application has no public Railway domain. A separately managed `cloudflared` Railway service will connect to `http://trialtab-staging-app.railway.internal:3000` over Railway private networking and publish only `staging.trialtab.org` through a Cloudflare Tunnel.

The repository now contains the Upstash rate limiter and trusted-proxy verification boundary, but no tunnel, DNS record, Redis database, Transform Rule, Litestream replication, or R2 recovery store has been created. Do not expose the application until the ingress checklist below has been configured and tested. Backup and disaster recovery remain deferred to Phase 1D.5.

## Authentication ingress boundary

Railway private networking encrypts and isolates traffic by environment, but private networking alone does not authenticate the `cloudflared` service. Any sibling service in the same Railway project and environment can reach the application's private hostname and could forge `CF-Connecting-IP`.

Staging authentication therefore requires all of these controls together:

1. Keep every Railway public or custom domain disabled on `trialtab-staging-app`.
2. Publish `staging.trialtab.org` only through the dedicated Cloudflare Tunnel and the `cloudflared` Railway service.
3. Add a Cloudflare Request Header Transform Rule matching `staging.trialtab.org` that **sets** `X-TrialTab-Proxy-Secret` to the staging secret. Set overwrites a visitor-supplied value.
4. Put the same 256-bit base64url value in the app-only `NUMT_AUTH_TRUSTED_PROXY_SECRET` environment variable. Do not give this variable to `cloudflared` or unrelated Railway services.
5. Add a Cloudflare WAF rule that blocks Worker subrequests for this hostname (`cf.worker.upstream_zone ne ""`). Cloudflare documents that a same-zone Worker can alter the value later surfaced as `CF-Connecting-IP`; Worker routing for this hostname therefore requires a new security review.
6. Keep Pseudo IPv4 disabled for this hostname so `CF-Connecting-IP` remains the canonical visitor IPv4 or IPv6 address.
7. Verify with Cloudflare Trace that the Transform Rule applies, the Worker block runs, and the tunnel is the only origin path before enabling invited users.

The application accepts `CF-Connecting-IP` only when the edge secret matches. It rejects missing, duplicated, malformed, bracketed, zone-qualified, or ambiguous address values and never falls back to `X-Forwarded-For`, `X-Real-IP`, `Host`, or a caller-supplied identifier. A direct private-network request without the edge secret therefore leaves authentication unavailable.

## Shared rate limiting

Authentication, activation, and ADMIN bootstrap operations send only the existing SHA-256-scoped keys to Upstash Redis. The adapter uses one short Lua `EVAL` operation to increment every applicable network, email, selector, credential, grant, or user counter atomically. Every counter in a decision is incremented before the decision is returned, including denied attempts.

Limits use ten-minute windows anchored on the first request for each key. Email and credential issuance scopes are the narrowest (five attempts), selectors and sensitive completion scopes allow ten, and network scopes allow between ten and sixty depending on the operation. The exact policy is versioned in `lib/identity/upstash-authentication-rate-limit.ts`.

Redis HTTP errors, authentication failures, malformed replies, timeouts, missing variables, and script errors all produce `UNAVAILABLE`; the application returns its existing generic `503` response. There is no local fallback and no timeout-based allow behavior. Staging and production must use separate Redis databases, tokens, and namespaces.

`TRIALTAB_DEPLOYMENT_RUNTIME=1` also disables the legacy `/api/login` access-code route with a generic private `404` before request parsing or database access. The route remains available only for the current local legacy workflow until that workflow is retired in a later bounded phase.

## Browser security headers

TrialTab sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and a restrictive camera, microphone, geolocation, payment, and USB `Permissions-Policy` on every application response. API responses additionally receive `Cache-Control: private, no-store`, and application routes do not opt into credentialed cross-origin access.

Content Security Policy remains deferred until a nonce-compatible policy has been exercised against the Next.js runtime, authentication pages, and Judge Portal. HSTS remains deferred until the Cloudflare custom hostname, tunnel-only origin path, HTTPS redirects, and subdomain policy have been verified in staging. Neither header should be enabled speculatively during initial infrastructure setup.

## Startup sequence

The container entrypoint performs all database work at runtime, after Railway mounts the volume:

1. Require an absolute `file:` database URL inside `/data`.
2. Confirm the volume is present and writable.
3. Acquire an exclusive sibling migration lock.
4. Enable foreign keys, WAL, a 5-second busy timeout, and `synchronous=FULL`.
5. Verify the filesystem enforces SQLite write locks.
6. Apply committed Prisma migrations, verify migration status, and compare migration history with the schema.
7. Run SQLite integrity and foreign-key checks.
8. Release the migration lock and start the standalone Next.js server.

Migrations must not run during image build or Railway pre-deploy because the persistent volume is unavailable there. An existing migration lock fails closed and requires operator investigation; do not delete it until confirming that no startup process or migration is active.

## Deployment procedure

1. Take and verify a pre-migration backup before deploying any release that adds migrations.
2. Review the committed migration SQL and a disposable migration rehearsal.
3. Deploy exactly one application replica.
4. Wait for `/api/health/ready` to succeed before routing traffic.
5. Verify application logs, SQLite integrity, authentication fail-closed behavior, and a bounded smoke test.

Railway volumes prevent overlapping active deployments, so brief deployment downtime is expected. Do not enable a second application replica while SQLite is the primary database.

## Backup and recovery boundary

Phase 1D.5 must implement and test Litestream replication to a staging-only R2 bucket, retention, restore rehearsals, and pre-migration snapshots. Until that work is complete, backup and disaster recovery are not operational. A Railway volume alone is persistence, not a backup.

Rollback of application code is permitted only when its schema expectations remain compatible with the migrated database. If a migration or integrity check fails, keep the service unavailable, preserve the database and logs, and restore only through the tested Phase 1D.5 procedure.
