# Native Tournament Registration (`0006_add_tournament_registrations`) — PostgreSQL Deployment

Migration `prisma/postgresql/migrations/0006_add_tournament_registrations/migration.sql` is additive-only and introduces two new enums and two new tables:

- Enums: `"RegistrationFormStatus"`, `"RegistrationType"`
- Tables: `"RegistrationForm"`, `"RegistrationSubmission"`

No existing tables, columns, or rows are modified.

## 1. Apply Migration

Run the PostgreSQL migration runner as the schema owner (`neondb_owner` / migration role) against the target database before serving the new routes:

```bash
DATABASE_URL="$POSTGRES_MIGRATION_URL" npm run postgresql:migrate
```

## 2. Grant Least-Privileged Runtime Role Privileges

Before opening `/register/[slug]` or `/registrations` against a least-privileged PostgreSQL runtime role (such as Official Neon), run as the schema owner (`neondb_owner`):

```sql
GRANT SELECT, INSERT, UPDATE ON TABLE "public"."RegistrationForm" TO "<runtime_role>";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."RegistrationSubmission" TO "<runtime_role>";
```

Notes:
- `RegistrationForm` never needs `DELETE` at runtime (forms transition `OPEN` → `CLOSED` → `LOCKED`).
- `RegistrationSubmission` uses `DELETE` only when an Admin removes a withdrawn participant before the form is locked and synced to `Team` / `TeamMember`.
- Existing `Team` and `TeamMember` `INSERT` / `SELECT` privileges already granted for Admin setup are reused by `POST /api/registrations/sync`.
