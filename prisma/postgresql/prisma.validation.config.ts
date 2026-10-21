import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  // Validation, generation, and schema-to-migration diffing do not connect.
  datasource: {
    url: "postgresql://invalid:invalid@127.0.0.1:1/trialtab_postgres_validation",
  },
});
