-- TournamentMembership remains the canonical tournament affiliation. The
-- historical role column is retained for compatibility, while this relation
-- becomes the authoritative source of independently revocable role grants.
CREATE TABLE "TournamentRoleGrant" (
    "id" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "role" "TournamentMembershipRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TournamentRoleGrant_pkey" PRIMARY KEY ("id")
);

-- Preserve every existing membership's exact authority without widening it.
INSERT INTO "TournamentRoleGrant" ("id", "membershipId", "role", "createdAt")
SELECT 'legacy:' || "id" || ':' || "role"::text, "id", "role", "createdAt"
FROM "TournamentMembership";

CREATE UNIQUE INDEX "TournamentRoleGrant_membershipId_role_key"
ON "TournamentRoleGrant"("membershipId", "role");

CREATE INDEX "TournamentRoleGrant_role_membershipId_idx"
ON "TournamentRoleGrant"("role", "membershipId");

ALTER TABLE "TournamentRoleGrant"
ADD CONSTRAINT "TournamentRoleGrant_membershipId_fkey"
FOREIGN KEY ("membershipId") REFERENCES "TournamentMembership"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
