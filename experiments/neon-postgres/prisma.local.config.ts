import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Validation and generation do not connect. This deliberately unreachable
  // URL prevents local commands from ever falling back to an application DB.
  datasource: {
    url: "postgresql://invalid:invalid@127.0.0.1:1/trialtab_poc_validation",
  },
});
