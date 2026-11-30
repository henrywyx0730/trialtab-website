# Tournament Lifecycle Status & Platform-Owner Creation (`0007_add_tournament_status`) — PostgreSQL & Vercel Deployment

Migration `prisma/postgresql/migrations/0007_add_tournament_status/migration.sql` is additive-only:
- Creates enum `"TournamentStatus"` (`'UPCOMING'`, `'IN_PROGRESS'`, `'PAST'`).
- Adds `"status"` column to `"Tournament"` (default `'UPCOMING'`), preserving all existing rows as `'IN_PROGRESS'`.

## 1. Apply Migration (`0007_add_tournament_status`)

Run the GitHub Actions workflow **Deploy PostgreSQL migrations** (`production`), or run as schema owner:

```bash
TRIALTAB_POSTGRES_DIRECT_URL="$POSTGRES_MIGRATION_URL" npx prisma migrate deploy --config prisma/postgresql/prisma.migrate.config.ts
```

## 2. Grant Least-Privileged Runtime Role Privileges

In Neon SQL Editor as `neondb_owner`, grant the minimal privileges needed for platform-owner tournament creation (`POST /api/tournaments`) and tournament admin status updates (`PATCH /api/tournaments`):

```sql
GRANT INSERT, UPDATE (name, status) ON TABLE "public"."Tournament" TO "trialtab_official_runtime_01";
GRANT INSERT ON TABLE "public"."TournamentMembership" TO "trialtab_official_runtime_01";
GRANT INSERT ON TABLE "public"."TournamentRoleGrant" TO "trialtab_official_runtime_01";
```

## 3. Configure Platform Owner Allowlist in Vercel

In Vercel → Project **Settings → Environment Variables** (Production), add:

- **Name**: `TRIALTAB_PLATFORM_ADMIN_EMAILS`
- **Value**: Your verified TrialTab login email (comma-separated if multiple platform owners are ever needed).

If `TRIALTAB_PLATFORM_ADMIN_EMAILS` is unset or empty, `POST /api/tournaments` fails closed (`403 FORBIDDEN`) for everyone.
