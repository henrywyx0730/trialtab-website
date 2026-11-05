import type { PrismaClient } from "../app/generated/prisma/client";

type RoleGrantDatabase = Pick<
  PrismaClient,
  "tournamentMembership" | "tournamentRoleGrant"
>;

export async function backfillFixtureRoleGrants(database: RoleGrantDatabase) {
  const memberships = await database.tournamentMembership.findMany({
    select: { id: true, role: true, createdAt: true },
  });
  if (memberships.length === 0) return;
  for (const membership of memberships) {
    await database.tournamentRoleGrant.upsert({
      where: {
        membershipId_role: {
          membershipId: membership.id,
          role: membership.role,
        },
      },
      update: {},
      create: {
        id: `fixture:${membership.id}:${membership.role}`,
        membershipId: membership.id,
        role: membership.role,
        createdAt: membership.createdAt,
      },
    });
  }
}
