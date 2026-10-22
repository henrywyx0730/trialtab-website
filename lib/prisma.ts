import {
  createApplicationPrismaClient,
  type ApplicationPrismaClient,
} from "@/lib/database/application-prisma";

const globalForPrisma = globalThis as unknown as {
  prisma?: ApplicationPrismaClient;
};

export const createPrismaClient = createApplicationPrismaClient;

export const prisma =
  globalForPrisma.prisma ?? createApplicationPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
