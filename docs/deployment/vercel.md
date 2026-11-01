# Vercel deployment foundation

This is the active deployment path for TrialTab:

```text
GitHub -> Vercel -> Neon PostgreSQL
                  -> Upstash Redis
                  -> Resend
Cloudflare -> DNS only
```

Railway, Docker hosting, Cloudflare Tunnel, SQLite deployment startup, and
Litestream remain in the repository for the prior deployment design. They are
dormant and must not be configured on a Vercel project.

## Environment isolation

Use separate Vercel projects for Official Scoring and Beta Testing. This keeps
databases, Sessions, Redis namespaces, Resend configuration, keyrings,
deployment-protection bypass secrets, and environment access independently
revocable. Connect both projects to the same GitHub repository only after their
environment variables are complete. See
`docs/architecture/dual-mode-trialtab.md` for the complete isolation contract.

Vercel supplies `VERCEL=1` and `VERCEL_ENV`. TrialTab accepts Official Scoring
only in a Vercel `production` runtime. Preview deployments must never receive
Official database credentials and fail the application-mode guard if configured
as Official. Beta may use an independently isolated Preview or Production
deployment only when `TRIALTAB_DEPLOYMENT_TARGET=vercel` is explicit. Any
partial marker set fails closed. `package.json` selects Node
`24.x`, allowing Vercel to apply supported Node 24 security patches; `.nvmrc`
continues to pin local validation to Node 24.21.0.

### Beta application variables

Set these only on the staging Vercel project. Secret values belong in Vercel's
encrypted environment settings, never in Git or build logs.

| Variable | Required staging value or purpose |
| --- | --- |
| `TRIALTAB_DEPLOYMENT_TARGET` | Literal `vercel` |
| `TRIALTAB_APPLICATION_MODE` | Literal `beta` |
| `TRIALTAB_DATA_PARTITION` | Literal `beta` |
| `NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE` | Literal `beta` |
| `NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN` | Exact dedicated Official Scoring HTTPS origin |
| `NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN` | Exact dedicated Beta Testing HTTPS origin |
| `TRIALTAB_DATABASE_BACKEND` | Literal `postgresql` |
| `TRIALTAB_POSTGRES_DATABASE_URL` | Staging Neon pooled TLS URL; hostname must use Neon `-pooler` |
| `TRIALTAB_POSTGRES_EXPECTED_DATABASE` | Exact staging database name |
| `TRIALTAB_POSTGRES_EXPECTED_HOST` | Exact staging direct Neon hostname, without a scheme or port |
| `TRIALTAB_POSTGRES_EXPECTED_ROLE` | Exact staging database role |
| `TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID` | Exact staging Neon branch ID (`br-...`) |
| `NUMT_PUBLIC_APP_ORIGIN` | Exact dedicated Beta HTTPS origin |
| `NUMT_AUTH_TRUSTED_NETWORK_PROVIDER` | Literal `vercel` |
| `NUMT_AUTH_REDIS_REST_URL` | Staging Upstash HTTPS REST origin |
| `NUMT_AUTH_REDIS_REST_TOKEN` | Staging-only Upstash REST token |
| `NUMT_AUTH_RATE_LIMIT_NAMESPACE` | Unique staging namespace ending in `:beta`, for example `trialtab:auth:v1:beta` |
| `NUMT_AUTH_CSRF_HMAC_KEYS` | Staging CSRF keyring |
| `NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION` | Active staging CSRF key version |
| `NUMT_AUTH_OTP_HMAC_KEYS` | Staging OTP keyring |
| `NUMT_AUTH_OTP_ACTIVE_KEY_VERSION` | Active staging OTP key version |
| `NUMT_ACTIVATION_ENCRYPTION_KEYS` | Staging activation-encryption keyring |
| `NUMT_ACTIVATION_ACTIVE_KEY_VERSION` | Active staging activation key version |
| `NUMT_RESEND_API_KEY` | Staging-scoped Resend API key |
| `NUMT_AUTH_FROM_ADDRESS` | Verified staging authentication sender |
| `NUMT_INVITATION_FROM_ADDRESS` | Verified staging invitation sender |
| `NUMT_RESEND_WEBHOOK_SECRET` | Staging Resend webhook signing secret |

Do not set `DATABASE_URL`, `TRIALTAB_DEPLOYMENT_RUNTIME`, SQLite volume,
Litestream, R2, Railway, Cloudflare Tunnel, development rate-limit bypass, or
trusted-proxy-secret variables on Vercel.

### Production application variables

Set these only on the production Vercel project. Every value must be
production-specific; never copy staging secrets or attach both projects to the
same Neon database.

| Variable | Required production value or purpose |
| --- | --- |
| `TRIALTAB_DEPLOYMENT_TARGET` | Literal `vercel` |
| `TRIALTAB_APPLICATION_MODE` | Literal `official` |
| `TRIALTAB_DATA_PARTITION` | Literal `official` |
| `NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE` | Literal `official` |
| `NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN` | Exact dedicated Official Scoring HTTPS origin |
| `NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN` | Exact dedicated Beta Testing HTTPS origin |
| `TRIALTAB_DATABASE_BACKEND` | Literal `postgresql` |
| `TRIALTAB_POSTGRES_DATABASE_URL` | Production Neon pooled TLS URL |
| `TRIALTAB_POSTGRES_EXPECTED_DATABASE` | Exact Official database name |
| `TRIALTAB_POSTGRES_EXPECTED_HOST` | Exact Official direct Neon hostname, without a scheme or port |
| `TRIALTAB_POSTGRES_EXPECTED_ROLE` | Exact Official database role |
| `TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID` | Exact Official Neon branch ID (`br-...`) |
| `NUMT_PUBLIC_APP_ORIGIN` | Exact `https://trialtab.org` origin |
| `NUMT_AUTH_TRUSTED_NETWORK_PROVIDER` | Literal `vercel` |
| `NUMT_AUTH_REDIS_REST_URL` | Production Upstash HTTPS REST origin |
| `NUMT_AUTH_REDIS_REST_TOKEN` | Production-only Upstash REST token |
| `NUMT_AUTH_RATE_LIMIT_NAMESPACE` | Unique production namespace ending in `:official`, for example `trialtab:auth:v1:official` |
| `NUMT_AUTH_CSRF_HMAC_KEYS` | Production CSRF keyring |
| `NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION` | Active production CSRF key version |
| `NUMT_AUTH_OTP_HMAC_KEYS` | Production OTP keyring |
| `NUMT_AUTH_OTP_ACTIVE_KEY_VERSION` | Active production OTP key version |
| `NUMT_ACTIVATION_ENCRYPTION_KEYS` | Production activation keyring |
| `NUMT_ACTIVATION_ACTIVE_KEY_VERSION` | Active production activation key version |
| `NUMT_RESEND_API_KEY` | Production-scoped Resend API key |
| `NUMT_AUTH_FROM_ADDRESS` | Verified production authentication sender |
| `NUMT_INVITATION_FROM_ADDRESS` | Verified production invitation sender |
| `NUMT_RESEND_WEBHOOK_SECRET` | Production Resend webhook signing secret |

Retain old keyring entries while live records still reference them, rotate the
active version deliberately, and test old-record verification before removing
any key.

The Official and Beta projects must use different pooled database URLs, Neon
branches or databases, keyrings, Redis resources/namespaces, Resend credentials,
and webhook secrets. The application rejects a deployed mode whose mode,
partition, public mode, or exact current origin disagree. The mode selector is
only a cross-origin link; it does not switch the active database in one process.
On Vercel, the pooled runtime URL must match the configured expected database,
direct host, role, and branch ID. Because those expected values live in the
same Vercel environment, they are validation rather than independent proof. A
strict identity comment owned by the database supplies the independent binding
and is checked before model operations and by readiness.

`staging.trialtab.org` currently redirects to `trialtab.org`; it is not a usable
Beta origin while that redirect remains. Do not silently repurpose the hostname
or alter DNS. Before Beta deployment, the operator must approve a distinct Beta
origin and configure it consistently in both public origin variables and
`NUMT_PUBLIC_APP_ORIGIN`.

## Build behavior

Vercel runs `npm run build`. The existing `prebuild` generates both SQLite and
PostgreSQL Prisma clients. It does not connect to Neon, deploy migrations, seed
records, or initialize a database. A Vercel build therefore needs syntactically
valid runtime configuration but no live database access.

`NEXT_PUBLIC_TRIALTAB_*` values are inlined when the application is built;
`TRIALTAB_*` values are read at runtime. A deployed process refuses to create
its database client if the built mode or either built origin differs from the
runtime configuration, so a Beta build can never serve requests with Official
runtime variables, or the reverse. Redeploy after changing any mode or origin
variable. A deployed rate-limit namespace must also end in `:official` or
`:beta` to match the runtime mode; otherwise authentication rate limiting is
unavailable and sign-in fails closed.

The pooled `TRIALTAB_POSTGRES_DATABASE_URL` is the only application runtime
connection. `TRIALTAB_POSTGRES_DIRECT_URL` must not be configured in Vercel.

## Database-owned identity marker

After creating each empty database and before attaching runtime credentials, an
authorized operator must verify that the database has no existing comment, then
set one canonical identity comment through the direct connection. The database
owner may set this metadata without PostgreSQL superuser privileges. Replace
every placeholder below with the exact authorized values:

```sql
COMMENT ON DATABASE <database_name> IS
'{"kind":"trialtab.database.identity","version":1,"databaseName":"<database_name>","branchId":"<br-branch-id>","dataPartition":"official"}';
```

Use `beta` for the Beta database. The comment is public database metadata and
must never contain credentials or secrets. Reconnect, then verify with a
read-only query:

```sql
SELECT
  current_database()::text AS database_name,
  current_user::text AS role_name,
  shobj_description(databases.oid, 'pg_database')::text AS identity_marker
FROM pg_database AS databases
WHERE databases.datname = current_database();
```

TrialTab parses the JSON strictly and requires the database name, branch ID, and
partition to match independently configured expectations. Missing comments,
extra or malformed fields, a copied marker from another branch, and wrong-mode
markers fail closed. Neon branch creation and restore can inherit the source
database comment; an inherited marker must be replaced with the new branch ID
before migration credentials or application traffic are attached. Do not run
these statements against an existing live database without a separately
reviewed change window and recovery checkpoint. This repository task does not
execute them.

## PostgreSQL migrations

PostgreSQL migrations run only through the manually dispatched
`Deploy PostgreSQL migrations` GitHub Actions workflow. Configure distinct
GitHub Environments named `staging` and `production`, require reviewer approval,
and store the direct Neon URL as an environment secret. Store the expected
database, direct host, role, branch ID, data partition, and exact confirmation
value as environment variables. The branch and partition variable names are
`TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID` and
`TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION`.
The staging workflow accepts only `beta`; the production workflow accepts only
`official`.

Before Prisma writes, the migration command verifies all of the following:

- the requested environment is exactly staging or production;
- the URL is a direct TLS Neon URL, not a pooled URL;
- database, host, role, branch ID, and data partition equal the independently
  configured expectations;
- the operator confirmation equals `environment:database@host`;
- the database name is not a TrialTab PoC database;
- a live query confirms the current database and role and verifies the strict
  database-owned identity comment before Prisma can write.

Vercel builds and HTTP requests never run migrations. A migration failure stops
the workflow and does not trigger an application deployment.

## Trusted network identity and rate limiting

Cloudflare must remain DNS-only for the TrialTab Vercel hostnames. Requests
reach Vercel directly, and the server accepts only Vercel's
`x-vercel-forwarded-for` value as the authentication network identity. Missing,
multi-valued, whitespace-padded, bracketed, zone-qualified, or malformed IPv4
and IPv6 values fail closed. TrialTab never falls back to `X-Forwarded-For`,
`X-Real-IP`, `CF-Connecting-IP`, `Host`, or a caller-provided proxy secret.

The Upstash adapter performs one atomic `EVAL` for every required hashed scope.
Missing configuration, provider errors, timeouts, malformed replies, and
untrusted network identity return unavailable; they never grant authentication.

If Cloudflare proxying, another CDN, or a reverse proxy is enabled later, stop
and redesign this trust boundary before serving authentication traffic.

## Cookies, CSRF, and email

`NUMT_PUBLIC_APP_ORIGIN` must exactly match the HTTPS custom domain. TrialTab's
session cookie remains `Secure`, `HttpOnly`, `SameSite=Lax`, and host-only.
Authenticated mutations retain exact-origin and Fetch Metadata checks plus the
session-bound CSRF token.

Authentication and invitation email delivery continue through Resend from
Node-runtime route handlers. The signed Resend webhook remains bounded to its
existing raw-body limit and verifies the provider signature before database
reconciliation.

## Protected staging and the webhook

Attach `staging.trialtab.org` to the staging Vercel project and enable Vercel
Authentication for **All Deployments**. Confirm protection in a private browser
on both the custom domain and generated Vercel deployment domains.

Vercel Authentication also blocks third-party webhooks. Enable a staging-only
Protection Bypass for Automation and configure the Resend webhook URL with the
documented `x-vercel-protection-bypass` query parameter. Do not create a domain
exception: it would make the entire hostname public. Restrict access to the
Resend endpoint configuration, rotate the bypass after suspected disclosure,
and keep the signed Resend webhook verification as the application-level
security boundary. Verify this path with a real signed staging webhook before
inviting users.

## First staging deployment gate

Before staging is considered ready:

1. Create the isolated staging Neon, Upstash, Resend, and Vercel resources.
2. Configure every staging variable and Vercel system variables.
3. Protect all staging deployment domains with Vercel Authentication.
4. Run the manually approved staging PostgreSQL migration workflow.
5. Deploy and verify generic liveness plus database-backed readiness.
6. Confirm authentication fails closed when Redis or network identity is absent.
7. Verify HTTPS session cookies, exact-origin CSRF, OTP delivery, invitation links,
   and the signed webhook through the protection bypass.
8. Run staging-only Chromium smoke tests without production credentials or data.

This repository configuration does not create cloud resources, change DNS, or
prove those live checks. First protected staging deployment remains gated on
those operator actions.

## Vercel references

- [Supported Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)
- [Vercel request headers](https://vercel.com/docs/headers/request-headers)
- [Deployment Protection bypass methods](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection)
- [Production protection availability](https://vercel.com/changelog/protect-production-deployments-for-free-on-every-plan)
