import { defineConfig } from "prisma/config";

import { parseNeonPocEnvironment } from "./src/environment";

const environment = parseNeonPocEnvironment(process.env);

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: environment.directUrl },
});
