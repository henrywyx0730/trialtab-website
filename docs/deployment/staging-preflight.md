# Private staging provisioning preflight

This checklist prepares `staging.trialtab.org` for a private invited-user rehearsal. It does not authorize public exposure. Complete every required manual gate in the staging environment, record the tested commit and resource identifiers in the operator log, and keep production resources separate.

## Automated repository checks

- Manually dispatch **Linux container validation** for the exact commit selected for staging. The workflow builds `linux/amd64`, confirms the startup entrypoint, and validates the standalone Next.js output, Prisma runtime and migrations, SQLite native module, Litestream 0.5.17, and public assets with container networking disabled.
- Do not publish or deploy the image from this validation workflow. A passing workflow validates the image build only; it does not validate Railway storage, Cloudflare ingress, Upstash, R2, Resend, or HTTPS cookies.
- Run the repository regression, Playwright, Prisma, TypeScript, ESLint, and webpack build gates before provisioning.

## Railway application and storage

Manual actions:

1. Apply the checked-in `trialtab-staging-app` Railway configuration in the staging environment only.
2. Confirm exactly one application replica and one persistent volume mounted at `/data`. Do not attach the volume to `cloudflared` or any other service.
3. Confirm there is no generated Railway domain, custom domain, TCP proxy, or other public route on the application service.
4. Configure the application variables in [Staging environment manifest](./staging-environment.md). Keep `TRIALTAB_DATABASE_INITIALIZATION_MODE=initialize` only for the first verified empty volume; change it to `existing` after initialization succeeds.
5. Do not configure build-time or pre-deploy database commands. The container entrypoint is the only migration path.
6. Verify startup on the mounted volume, SQLite locking, readiness, and expected brief single-volume deployment downtime.

Automated by the application entrypoint: persistent-path validation, missing-database protection, migration locking, pre-migration backup, Prisma deployment and drift checks, SQLite integrity and foreign-key checks, and Litestream-supervised application startup.

## Cloudflare Tunnel, Access, and trusted ingress

Manual actions:

1. Create one dedicated staging Tunnel and run its `cloudflared` connector as a separate Railway service in the same project and staging environment. Pin a currently supported `cloudflare/cloudflared` image, use `tunnel --no-autoupdate run`, and give that service only the provider-issued `TUNNEL_TOKEN`. Do not mount `/data` and do not copy application, Redis, R2, Resend, or keyring secrets into it.
2. Route only `staging.trialtab.org` to `http://trialtab-staging-app.railway.internal:3000`. Add a final catch-all ingress rule returning `http_status:404`.
3. Create a Cloudflare Access self-hosted application for `staging.trialtab.org/*` with a default-deny policy and an Allow policy limited to named staging testers. Use a short staging session duration.
4. Create a second, more-specific Access application for `staging.trialtab.org/api/webhooks/resend` with a narrowly scoped Bypass policy so Resend can deliver signed webhooks. Do not bypass Access for health endpoints or any other path. The webhook remains protected by its body limit, Svix signature verification, replay protection, and durable deduplication. Cloudflare does not log Access identity for bypassed requests, so retain provider and application monitoring.
5. Add a Request Header Transform Rule matching exactly `http.host eq "staging.trialtab.org"`. Set the literal header `X-TrialTab-Proxy-Secret` to the same 43-character base64url value stored only as `NUMT_AUTH_TRUSTED_PROXY_SECRET` on the application. Use **Set**, not Add, so a visitor-supplied value is overwritten.
6. Keep Pseudo IPv4 Off. Add the documented WAF block for same-zone Worker subrequests (`cf.worker.upstream_zone ne ""`) on this hostname.
7. Verify Cloudflare Trace, the Access policy, the exact transform rule, canonical IPv4 and IPv6 delivery, and rejection of missing or forged proxy headers. Confirm that no alternate Railway origin path reaches the application.

Do not expose invited users until both the trusted header path and absence of direct-origin bypass are demonstrated from outside Railway.

## Upstash Redis

Manual actions:

1. Create a staging-only Redis database and use its HTTPS REST endpoint. Do not share the database, token, or namespace with production.
2. Configure a unique `NUMT_AUTH_RATE_LIMIT_NAMESPACE`. Use a server-side read/write REST token; a read-only token cannot execute the atomic Lua policy. Where the Upstash plan supports ACL tokens, restrict the token to the staging namespace and the commands needed by the existing `EVAL` policy.
3. Test allowed, denied, concurrent, timeout, invalid-token, and unavailable-provider behavior through the deployed ingress. Every infrastructure failure must remain fail closed with the generic unavailable response.

## Cloudflare R2 and recovery

Manual actions:

1. Create a dedicated staging R2 bucket. Issue a staging-only S3-compatible credential with Object Read & Write access limited to that bucket.
2. Configure the staging endpoint, bucket, and `staging/trialtab-staging` prefix from the environment manifest. Do not apply an R2 lifecycle expiration shorter than the documented Litestream 720-hour retention window.
3. Confirm live replication, forced pre-migration snapshots, marker freshness, and readiness behavior. Restore a representative database into a new path, run integrity and foreign-key checks, verify migration compatibility and BallotRevision history, and promote only through the operator-controlled recovery procedure.
4. Configure Railway volume backups as secondary protection and record an actual restore rehearsal. Neither snapshots nor R2 recovery is operational until tested.

## Resend and application keys

Manual actions:

1. Verify the TrialTab sending domain. Create a staging Resend API key with Sending access restricted to that domain where supported. Configure authentication and invitation sender addresses on the verified domain.
2. Register only `https://staging.trialtab.org/api/webhooks/resend`, store its signing secret in `NUMT_RESEND_WEBHOOK_SECRET`, and verify signed delivery through the exact Access bypass path.
3. Generate independent staging activation-encryption, OTP-HMAC, and CSRF-HMAC keyrings. Record active versions and the rotation inventory in the secret manager; never copy production keys.
4. Create the first ADMIN bootstrap grant with the existing server-side operator command after the database and mail path are healthy. Keep its one-time selector out of logs and deliver it through an approved private channel.

## First initialization and private smoke test

1. Confirm the volume is explicitly empty and the environment is staging before selecting `initialize`.
2. Start the application and require readiness to pass only after migration, integrity, and Litestream health checks.
3. Change initialization mode to `existing` and restart once to prove missing-database protection and durable startup.
4. Run staging-only browser smoke tests with disposable staging fixtures: HTTPS Session and CSRF cookies, OTP sign-in, activation, assignment-scoped Judge reads, draft/save/submit, ADMIN reopen, and logout. Remove the fixtures after the rehearsal using an approved operator procedure.
5. Rehearse backup and replacement-path restoration before any tournament data is entered.

## Phase 1D.6B exposure gate

Private staging remains blocked until all of the following have evidence:

- the exact commit's Linux amd64 image workflow passes;
- the application starts from the Railway `/data` volume and survives a restart without reinitialization;
- Upstash permits normal authentication and fails closed during a controlled outage;
- Cloudflare Access protects every browser route, with only the exact signed Resend webhook path bypassed;
- the Tunnel is the sole origin path and the trusted proxy header cannot be forged or bypassed;
- Secure `__Host-` Session cookies and CSRF checks work through HTTPS;
- Litestream replicates to staging R2 and a replacement-path restore passes integrity, foreign-key, migration, and representative scoring-history checks;
- Railway volume backup restoration has been rehearsed;
- invited-user Playwright/browser smoke tests pass against staging-only data;
- no production resource, credential, database, bucket, namespace, or sender configuration is shared with staging.
