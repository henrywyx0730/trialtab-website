# Judge Self-Service Availability & Conflicts — PostgreSQL Runtime Privileges

Judge self-service preferences (`PUT /api/judge/preferences`) store:

- Round and position availability in `Judge.preferences` (existing v1 JSON format, or `NULL` for unrestricted).
- Conflict declaration confirmation metadata (`NO_CONFLICTS` / `HAS_CONFLICTS`, `updatedAt`) in `Judge.notes`.
- Declared team conflicts in `JudgeConflict` (`judgeId`, `teamId`, `note`).

No schema migration is required. Before enabling this feature against a least-privileged PostgreSQL runtime role (such as Official Neon), grant only the minimum required privileges as the schema owner (`neondb_owner`):

```sql
GRANT UPDATE (preferences, notes) ON TABLE "public"."Judge" TO "<runtime_role>";
GRANT INSERT, DELETE ON TABLE "public"."JudgeConflict" TO "<runtime_role>";
```

Column-scoped `UPDATE (preferences, notes)` keeps `Judge.name`, `Judge.email`, `Judge.tournamentId`, and `Judge.accessCode` read-only for the web runtime role.
