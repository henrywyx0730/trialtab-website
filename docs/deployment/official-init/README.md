# Official database initialization files (O3–O4)

These are the reviewed psql files for initializing the Official Neon database `neondb` on branch `br-wispy-thunder-bbzu6f4e`. The procedure, the exact commands and the authorization points are in `../b94-official-beta-execution.md` (O3, O4, O4.4).

| File | Connect as | Writes |
| --- | --- | --- |
| `o3-preflight.sql` | `neondb_owner` | none (`READ ONLY`) |
| `o3-marker.sql` | `neondb_owner` | database comment only; refuses if one exists |
| `o3-verify.sql` / `.expected` | `neondb_owner` | none (`READ ONLY`) |
| `o4-runtime-role.sql` (+ `o4-grants.sql`) | `neondb_owner` | the runtime role and its grants, in one transaction |
| `o4-verify-runtime.sql` / `.expected` | `trialtab_official_runtime_01` | none (`READ ONLY`) |

These are not migrations, and `scripts/postgresql/migration-registry.ts` never reads them. Migrations still run only through `npm run db:migrate:postgresql`.

`o4-grants.sql` is generated from the frozen `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002` map in `tests/support/postgresql-runtime-role-target.ts`, the runtime privileges at O4 time. Later releases add grants outside these files, and the live `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES` map includes them: `DELETE` on `Judge` (`../judge-deletion-0003-release.md`) and `UPDATE, DELETE` on `TeamMember` (`../team-roster-privileges/README.md`). To confirm the copy still matches the O4 privilege map:

```zsh
node --import tsx -e 'const m=await import("./tests/support/postgresql-runtime-role-target.ts");for(const[t,p]of Object.entries(m.POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002))console.log(`GRANT ${p.join(", ")} ON TABLE "public"."${t}" TO trialtab_official_runtime_01;`)' | diff - docs/deployment/official-init/o4-grants.sql && echo MATCH
```

Before use, run `shasum -a 256 -c SHA256SUMS` in this directory. No file contains or accepts a credential on its command line: the runtime password is read only from `TT_RUNTIME_PW` through psql's `\getenv`.
