# SQLite / PostgreSQL Constraint Parity

This matrix covers the significant database invariants in TrialTab's 20-migration SQLite history and their equivalents in the independently deployable PostgreSQL baseline. Prisma models portable structure; `prisma/postgresql/migrations/0001_complete_foundation/migration.sql` remains authoritative for CHECK constraints and partial indexes Prisma cannot express.

Every nullable PostgreSQL multi-column CHECK is wrapped in `IS TRUE`. This rejects SQL `UNKNOWN` instead of allowing missing values to bypass the invariant. Native PostgreSQL enums replace SQLite closed-value CHECKs where the column is non-null.

## Accounts and authentication

| Invariant | SQLite definition | PostgreSQL equivalent | Verification |
| --- | --- | --- | --- |
| User status timestamp | `User_status_disabledAt_check` | Same named null-safe CHECK over `UserStatus` | ACTIVE/disabled timestamp positive and negative inserts |
| Verified email uniqueness | unique `normalizedEmail` | Prisma unique index | Duplicate normalized email failure |
| One primary email | partial unique index where `isPrimary = 1` | Partial unique index where `isPrimary = true` | Duplicate primary email failure |
| Email normalization shape | nonempty/lowercase CHECK | Same named null-safe CHECK plus explicit trim equality | Whitespace and uppercase negative inserts |
| Session verifier | BLOB length 32 | BYTEA `octet_length = 32` | Short verifier failure |
| Session time ordering | `Session_time_check` | Same named null-safe timestamp CHECK | Invalid idle/absolute ordering failure |
| Session revocation pair | timestamp/reason nullability CHECK | Same named null-safe CHECK over enum reason | Partial revocation failure |
| Challenge selector | length and base64url GLOB | anchored PostgreSQL regex | Malformed selector failure |
| Challenge verifier | BLOB length 32 | BYTEA `octet_length = 32` | Short verifier failure |
| Challenge purpose/user | purpose-dependent nullable user | Same named null-safe CHECK over enum purpose | SIGN_IN without user failure |
| Challenge lifecycle | status/timestamp/attempt consistency | Same named null-safe CHECK | Invalid consumed/invalidated rows fail |
| One active challenge | partial unique index by normalized email | Equivalent enum-filtered partial unique index | Second active challenge failure |
| Bootstrap verifier | BLOB length 32 | BYTEA `octet_length = 32` | Short verifier failure |
| Bootstrap lifecycle | status/result/timestamp consistency | Same named null-safe CHECK | Invalid consumed grant failure |
| One active bootstrap grant | partial unique index by tournament | Equivalent enum-filtered partial unique index | Second active grant failure |

## Tournament identity and invitation delivery

| Invariant | SQLite definition | PostgreSQL equivalent | Verification |
| --- | --- | --- | --- |
| Membership uniqueness | unique user/tournament | Prisma unique index | Duplicate membership failure |
| Identity target shape | exactly Judge or Participant target | `TournamentIdentity_type_target_check` with `IS TRUE` | Missing or dual target failure |
| One identity per target | unique nullable Judge/TeamMember IDs | Prisma unique indexes | Duplicate target failure |
| Claimed identity uniqueness | unique claimant/tournament/type | Prisma unique index; PostgreSQL retains ordinary NULL semantics | Duplicate claimed identity failure |
| Activation verifier | BLOB length 32 and unique | BYTEA `octet_length = 32` and unique index | Short/duplicate verifier failures |
| Activation recovery material | active material lengths; terminal rows scrubbed | Null-safe BYTEA length CHECK | Invalid activation lifecycle failure |
| Activation lifecycle | exact terminal timestamp/reason fields | Same named null-safe CHECK | Invalid status metadata failure |
| One active activation | partial unique index per identity | Equivalent enum-filtered partial unique index | Second active activation failure |
| Delivery lifecycle | status-specific timestamps | Same named null-safe CHECK over enum status | Invalid delivered/failed rows fail |
| Provider event identity | provider name/event ID unique | Prisma composite unique index; PostgreSQL name is identifier-length-truncated | Duplicate provider event failure |
| Provider event text | nonempty provider fields | Same named null-safe CHECKs | Blank provider field failure |
| Delivery/event deletion | restrictive foreign keys | Explicit `ON DELETE RESTRICT` | Parent deletion failure |

Cross-tournament target consistency is not encoded by the current SQLite columns: `TournamentIdentity` targets do not include a composite tournament key. Existing identity claim and authorization services validate the target tournament live. PostgreSQL preserves this service-enforced boundary instead of introducing triggers or new fields. The behavioral SQL records this as a known test gap for Phase 1D.V3.2 application integration.

## Judge assignment and Ballot ownership

| Invariant | SQLite definition | PostgreSQL equivalent | Verification |
| --- | --- | --- | --- |
| Assignment uniqueness | unique Judge/Pairing | Prisma unique index | Duplicate assignment failure |
| Assignment position | nullable PRESIDING/SCORING CHECK | Native enum plus same named null-safe CHECK | Invalid enum failure |
| Assignment ownership key | unique assignment ID/Pairing | Prisma unique index | Composite Ballot FK target exists |
| Online Ballot owner | provenance requires or forbids assignment | `Ballot_online_owner_check` with `IS TRUE` | Missing/forbidden owner failures |
| Assignment/Pairing match | composite Ballot foreign key | Same composite restrictive FK | Cross-pairing Ballot owner failure |
| One online Ballot per assignment | unique nullable assignment/Pairing | Prisma unique index | Duplicate owned Ballot failure |
| Historical Ballot compatibility | nullable assignment and historical provenance | Same nullable relation and provenance enum | Unowned historical Ballot succeeds |
| Historical scoring retention | Score/Award/Ballot restrictive FKs | Explicit `ON DELETE RESTRICT` | Restrictive Ballot deletion failure |

Judge-to-Pairing tournament consistency remains enforced by assignment management and Judge authorization services because `JudgeAssignment` has no `tournamentId` column. No name-based or inferred ownership is added.

## Ballot lifecycle and revision history

| Invariant | SQLite definition | PostgreSQL equivalent | Verification |
| --- | --- | --- | --- |
| Submitted compatibility | lifecycle and Boolean agree | `Ballot_lifecycle_submitted_check` with `IS TRUE` | Mismatched state failure |
| Revision ordering | positive number and unique Ballot/number | Named CHECK plus unique index | Zero/duplicate revision failure |
| Action/lifecycle | action maps to DRAFT/SUBMITTED/REOPENED | Null-safe enum CHECK | Invalid action/state failure |
| ADMIN reasons | REOPENED/CORRECTED require ADMIN and reason | `BallotRevision_actor_reason_check` with `IS TRUE` | Wrong actor/blank reason failure |
| Judge reopened save | REOPENED_SAVED requires JUDGE | Same null-safe CHECK | Wrong actor failure |
| Snapshot version | exactly version 1 | Same named null-safe CHECK | Other version failure |
| Snapshot JSON | valid object; reopened save has complete sections | PostgreSQL JSONB cast/type checks wrapped in `IS TRUE` | Malformed REOPENED_SAVED snapshot failure |
| Revision retention | Ballot and actor restrictive FKs | Explicit `ON DELETE RESTRICT` | Ballot/User deletion failure |

## Legacy tournament operations

| Invariant | SQLite definition | PostgreSQL equivalent | Verification |
| --- | --- | --- | --- |
| Ranking version | closed text values with default | Native enum with `opponent_adjusted_v2` default | Schema and migration contract test |
| Historical ranking | `legacy_v1` enum value | Same enum value unchanged | Schema and migration contract test |
| Pairing All Loss | non-null Boolean defaults | Native PostgreSQL Boolean defaults | Schema and migration contract test |
| Championship marker | non-null Boolean default | Native PostgreSQL Boolean default | Schema and migration contract test |
| Legacy display metadata | free-text Judge/Ballot names retained | Same nullable/non-null text fields | Complete datamodel equality test |
| Operational deletion | restrictive relation defaults | Explicit restrictive foreign keys throughout baseline | pg_catalog and deletion suite when remotely executed |

The existing schema intentionally does not declare foreign keys for `Pairing.prosecutionId`, `Pairing.defenseId`, `RoundRoleAssignment.teamId`, `JudgeConflict.teamId`, `AwardNomination.teamId`, `Ballot.winnerTeamId`, or legacy `UserAccount.teamId`/`judgeId`. PostgreSQL preserves those historical semantics. Adding relational constraints requires historical-data profiling and a separately approved migration decision.
