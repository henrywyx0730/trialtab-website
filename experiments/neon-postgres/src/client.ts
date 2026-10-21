import { PrismaNeon } from "@prisma/adapter-neon";

import { PrismaClient } from "../generated/client/client";
import { parseNeonPocEnvironment } from "./environment";

export function createPocClient(
  environment: Readonly<Record<string, string | undefined>> = process.env
) {
  const configuration = parseNeonPocEnvironment(environment);
  const adapter = new PrismaNeon({ connectionString: configuration.runtimeUrl });
  return new PrismaClient({ adapter });
}
