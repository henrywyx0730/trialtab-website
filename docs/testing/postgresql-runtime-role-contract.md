# PostgreSQL Runtime-Role Contract Tests

These tests verify TrialTab's effective PostgreSQL privileges while authenticated
as `trialtab_beta_runtime_01`. They do not use an administrative database role.

## Execution modes

`read-only` is bound to the persistent Beta database `neondb` on branch
`br-sweet-bonus-b8zw7grz`. It performs only identity, catalog, privilege, and
aggregate-count reads. Each direct and pooled probe first executes
`SET TRANSACTION READ ONLY` and verifies `transaction_read_only` is `on`. It
also verifies that `_prisma_migrations` cannot be read.

`disposable-write` is accepted only for a separately authorized Beta branch and
a database whose name begins with `trialtab_runtime_contract_`. It rejects the
persistent Beta branch and `neondb`. The application tables must all be empty.
Its fixture writes and prohibited-operation probes run in transactions that are
forced to roll back, followed by an empty-database and identity recheck.

The write mode must never target Official, persistent Beta, staging application
data, or a database containing pre-existing application rows.

## Required process-local configuration

All variables are mandatory when the suite is enabled. Supplying only some of
them fails closed.

- `TRIALTAB_RUNTIME_ROLE_DATABASE_URL`
- `TRIALTAB_RUNTIME_ROLE_DIRECT_URL`
- `TRIALTAB_RUNTIME_ROLE_EXPECTED_DATABASE`
- `TRIALTAB_RUNTIME_ROLE_EXPECTED_DIRECT_HOST`
- `TRIALTAB_RUNTIME_ROLE_EXPECTED_ROLE`
- `TRIALTAB_RUNTIME_ROLE_EXPECTED_BRANCH_ID`
- `TRIALTAB_RUNTIME_ROLE_EXPECTED_DATA_PARTITION`
- `TRIALTAB_RUNTIME_ROLE_CONTRACT_MODE`
- `TRIALTAB_RUNTIME_ROLE_CONFIRMATION`

Both URLs must authenticate as `trialtab_beta_runtime_01`, use
`sslmode=verify-full` for certificate and hostname verification, require channel
binding, and identify the same endpoint, database, and role. Credentials
must be handed to the test process without command-line arguments, repository
files, shell history, logs, or test snapshots.

Read-only confirmation:

```text
READ_ONLY_RUNTIME_ROLE:<database>@<branch-id>
```

Disposable-write confirmation:

```text
DISPOSABLE_RUNTIME_ROLE_WRITE:<database>@<branch-id>
```

Run only the contract suite under Node.js 24.21.0:

```text
node --import tsx --test --test-concurrency=1 tests/postgresql-runtime-role-contract.test.ts
```

## Contract coverage

The suite verifies the canonical database identity marker, exact Beta partition,
runtime role, direct/pooled endpoint correspondence, schema catalog, and all 24
application table privileges. It requires no access to `_prisma_migrations`, no
database or schema creation, no temporary objects, no administrative role
attributes, no `neon_superuser` membership, and no `TRUNCATE`, `REFERENCES`,
`TRIGGER`, or `MAINTAIN` privileges.

The disposable-write mode additionally proves nested Ballot and Score creation,
replacement, and deletion and confirms that schema creation and truncation are
rejected. A failure must be treated as evidence; do not weaken the contract or
point the write suite at persistent data to obtain a passing result.

`TournamentRoleGrant` is intentionally limited to `SELECT`, `INSERT`, and
`DELETE`. Role grants are immutable authority records; changing a role is an
explicit revoke and grant, and the runtime role receives no schema, migration,
truncate, trigger, reference, or grant-option authority.

