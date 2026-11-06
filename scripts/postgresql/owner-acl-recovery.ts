// PostgreSQL owner ACL-only recovery (B.6.9 follow-up).
//
// Restores the neondb_owner privileges that pre-7b87dc3 migration-acceptance
// harness runs revoked from "public"."TournamentRoleGrant" on the pinned
// disposable child branch. The only write statement is
//
//   GRANT UPDATE, TRUNCATE, REFERENCES, TRIGGER
//   ON TABLE "public"."TournamentRoleGrant" TO "neondb_owner"
//
// Everything else (pinned target, Neon branch/endpoint verification, hidden
// secret input, read-only preflight baseline, always-rollback rehearsal,
// atomic apply with pre-COMMIT checks, and fresh postflight) is the shared,
// tested runtime ACL recovery machinery with the owner repair profile.

import { pathToFileURL } from "node:url";

import { OWNER_ACL_REPAIR, runAclRecoveryCli } from "./runtime-acl-recovery";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runAclRecoveryCli(OWNER_ACL_REPAIR);
}
