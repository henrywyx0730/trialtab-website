import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  datasource: { url: process.env["TRIALTAB_POSTGRES_DATABASE_URL"] },
});
