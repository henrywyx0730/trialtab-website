#!/bin/zsh
# Guarded operator wrapper for PostgreSQL migration 0004 (Independent Comments).
# Every step is run manually by the owner, one at a time, in an interactive
# terminal. See README.md in this directory for the order and approval gates.
#
#   zsh release-0004.zsh official-branch <direct-host> <step>   Neon child branch of Official (rehearsal)
#   zsh release-0004.zsh official <step>                        Official production
#   zsh release-0004.zsh beta <direct-host> <step>              Persistent Beta (br-sweet-bonus-b8zw7grz)
#
# Steps:
#   check       read only: schema-state-check.sql + readonly-check.sql
#   backup      read only on the database: pg_dump (custom format) to
#               ~/TrialTab-release-0004/backups, verified with pg_restore --list
#   migrate     npm run db:migrate:postgresql            [WRITES SCHEMA]
#               (applies every pending approved migration, in order)
#   beta-grant  beta only: runtime-role grants needed by 0002/0003 code  [WRITES ACL]
#
# - The owner password is typed ONLY at a hidden prompt. It is never echoed,
#   logged, or written to disk.
# - Logs (no secrets) and backups (contain participant data) go to
#   ~/TrialTab-release-0004, outside the repository and outside iCloud
#   Desktop/Documents.
# - Writes on official and beta ask for a typed confirmation and refuse to run
#   without a check log and a verified backup from the last 2 hours.
set -euo pipefail

HERE="${0:A:h}"
WORKTREE="${HERE:h:h:h}"
OUT="$HOME/TrialTab-release-0004"
PG_BIN=/opt/homebrew/opt/postgresql@18/bin
MIGRATION_SHA=1a808604370912fd360ed5cd88919a2b715bb851cb2d90b9ed68aa7a1265e79b
EXPECTED_MIGRATIONS="0001_complete_foundation 0002_add_tournament_role_grants 0003_add_judge_identity_retirement 0004_allow_draft_score_without_value "
OFFICIAL_HOST=ep-sweet-sun-bboxi6jj.c-15.us-east-1.aws.neon.tech
OFFICIAL_BRANCH=br-wispy-thunder-bbzu6f4e
BETA_ENDPOINT=ep-hidden-glade-b85kc0qk
BETA_BRANCH=br-sweet-bonus-b8zw7grz
DATABASE=neondb
OWNER_ROLE=neondb_owner

stop() { echo "STOP: $*"; exit 1; }

TARGET="${1:-}"
case "$TARGET" in
  official)
    HOST=$OFFICIAL_HOST; STEP="${2:-}"; BRANCH_ID=$OFFICIAL_BRANCH
    ENVIRONMENT=production; PARTITION=official; RUNTIME_ROLE=trialtab_official_runtime_01 ;;
  official-branch)
    # A child branch inherits Official's identity marker (branch ID included),
    # so only the host tells it apart. It must never be Official's own host.
    HOST="${2:-}"; STEP="${3:-}"; BRANCH_ID=$OFFICIAL_BRANCH
    ENVIRONMENT=production; PARTITION=official; RUNTIME_ROLE=trialtab_official_runtime_01
    [[ "$HOST" == ep-*.neon.tech && "$HOST" != "$OFFICIAL_HOST" && "$HOST" != *-pooler* ]] \
      || stop "give the rehearsal branch's direct (non-pooler) host, not Official's" ;;
  beta)
    HOST="${2:-}"; STEP="${3:-}"; BRANCH_ID=$BETA_BRANCH
    ENVIRONMENT=staging; PARTITION=beta; RUNTIME_ROLE=trialtab_beta_runtime_01
    [[ "$HOST" == "$BETA_ENDPOINT".*.neon.tech && "$HOST" != *-pooler* ]] \
      || stop "give Persistent Beta's direct host ($BETA_ENDPOINT.<region>.neon.tech), not a pooler or another branch" ;;
  *) echo "usage: $0 official <step> | $0 official-branch <host> <step> | $0 beta <host> <step>"; exit 1 ;;
esac
case "$STEP" in
  check|backup|migrate) ;;
  beta-grant) [[ "$TARGET" == beta ]] || stop "beta-grant is for Persistent Beta only" ;;
  *) stop "unknown step '$STEP' (check, backup, migrate, beta-grant)" ;;
esac
[[ -t 0 ]] || stop "run this in an interactive terminal"
[[ -x "$PG_BIN/psql" && -x "$PG_BIN/pg_dump" ]] || stop "PostgreSQL 18 client tools not found in $PG_BIN"

# The checkout must hold exactly the reviewed migrations.
MIGRATIONS="$(cd "$WORKTREE/prisma/postgresql/migrations" && ls -d 0*/ | tr -d / | tr '\n' ' ')"
[[ "$MIGRATIONS" == "$EXPECTED_MIGRATIONS" ]] || stop "unexpected PostgreSQL migrations in this checkout: $MIGRATIONS"
[[ "$(shasum -a 256 "$WORKTREE/prisma/postgresql/migrations/0004_allow_draft_score_without_value/migration.sql" | cut -d' ' -f1)" == "$MIGRATION_SHA" ]] \
  || stop "0004 checksum differs from the reviewed file"
if [[ "$STEP" == migrate && "$TARGET" != official-branch ]]; then
  [[ -z "$(git -C "$WORKTREE" status --porcelain -- prisma scripts lib app)" ]] \
    || stop "commit the reviewed change in this worktree first (do not push yet)"
fi

mkdir -p "$OUT/logs" "$OUT/backups"; chmod 700 "$OUT" "$OUT/logs" "$OUT/backups"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
LOG="$OUT/logs/$TARGET-$STEP-$STAMP.log"

recent() { # recent "<dir>/<pattern>": true if a matching file is younger than 2 hours
  local found
  found=$(find "${1:h}" -maxdepth 1 -name "${1:t}" -mmin -120 2>/dev/null | head -1)
  [[ -n "$found" ]]
}
confirm() {
  local phrase="$1" typed
  [[ "$TARGET" == official-branch ]] && return 0
  read -r "typed?Type \"$phrase\" to continue: "
  [[ "$typed" == "$phrase" ]] || stop "confirmation rejected; nothing was changed"
}
if [[ "$STEP" == migrate || "$STEP" == beta-grant ]]; then
  recent "$OUT/logs/$TARGET-check-*.log" || stop "run '$TARGET check' within the last 2 hours first"
  if [[ "$TARGET" != official-branch ]]; then
    recent "$OUT/backups/$TARGET-*.dump.verified" || stop "run '$TARGET backup' within the last 2 hours first"
  fi
fi
[[ "$STEP" == migrate ]] && confirm "MIGRATE ${(U)TARGET} 0004"
[[ "$STEP" == beta-grant ]] && confirm "GRANT BETA RUNTIME"

read -rs "PGPASSWORD?$OWNER_ROLE password for $HOST (hidden): "; echo
[[ -n "$PGPASSWORD" ]] || stop "empty password"

(
  cd "$WORKTREE"
  unset DATABASE_URL
  export PGPASSWORD PGHOST="$HOST" PGUSER="$OWNER_ROLE" PGDATABASE="$DATABASE" PGSSLMODE=require PGCONNECT_TIMEOUT=15
  echo "target=$TARGET host=$HOST step=$STEP at=$STAMP worktree_head=$(git -C "$WORKTREE" rev-parse --short HEAD)"
  case "$STEP" in
    check)
      "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -f "$HERE/schema-state-check.sql"
      "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -f "$HERE/readonly-check.sql"
      echo "Result: CHECK finished (read only)" ;;
    backup)
      DUMP="$OUT/backups/$TARGET-$STAMP.dump"
      ( umask 077; "$PG_BIN/pg_dump" --format=custom --file="$DUMP" )
      TABLES=$("$PG_BIN/pg_restore" --list "$DUMP" | grep -c 'TABLE DATA' || true)
      [[ "$TABLES" -ge 24 ]] || stop "backup lists only $TABLES tables with data; do not continue"
      shasum -a 256 "$DUMP" | tee "$DUMP.verified"
      echo "Result: BACKUP verified ($TABLES tables with data): $DUMP" ;;
    migrate)
      export TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT=$ENVIRONMENT
      export TRIALTAB_POSTGRES_EXPECTED_DATABASE=$DATABASE
      export TRIALTAB_POSTGRES_EXPECTED_HOST=$HOST
      export TRIALTAB_POSTGRES_EXPECTED_ROLE=$OWNER_ROLE
      export TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID=$BRANCH_ID
      export TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION=$PARTITION
      export TRIALTAB_POSTGRES_MIGRATION_CONFIRM="$ENVIRONMENT:$DATABASE@$HOST"
      TRIALTAB_POSTGRES_DIRECT_URL="$(node -e 'const e=process.env;process.stdout.write(`postgresql://${e.PGUSER}:${encodeURIComponent(e.PGPASSWORD)}@${e.PGHOST}/${e.PGDATABASE}?sslmode=require`)')" \
        npm run --silent db:migrate:postgresql
      echo "Result: MIGRATE finished. Post-migration state:"
      "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -f "$HERE/schema-state-check.sql"
      "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -f "$HERE/readonly-check.sql" ;;
    beta-grant)
      "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -v runtime="$RUNTIME_ROLE" <<'SQL'
BEGIN;
GRANT SELECT, INSERT, DELETE ON TABLE "public"."TournamentRoleGrant" TO :"runtime";
GRANT DELETE ON TABLE "public"."Judge" TO :"runtime";
GRANT UPDATE, DELETE ON TABLE "public"."TeamMember" TO :"runtime";
COMMIT;
SQL
      "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -f "$HERE/schema-state-check.sql"
      echo "Result: BETA GRANT finished" ;;
  esac
) 2>&1 | tee "$LOG"
unset PGPASSWORD
echo "Saved: $LOG"
