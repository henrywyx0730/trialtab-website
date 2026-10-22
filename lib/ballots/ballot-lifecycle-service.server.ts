import "server-only";

import { prisma } from "@/lib/prisma.server";

import { createBallotLifecycleService } from "./ballot-lifecycle";

export const ballotLifecycleService = createBallotLifecycleService({
  database: prisma,
});
