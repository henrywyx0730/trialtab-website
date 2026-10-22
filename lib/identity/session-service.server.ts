import "server-only";

import { prisma } from "@/lib/prisma.server";
import { createSessionLifecycleService } from "./session-lifecycle";

export { createSessionInTransaction } from "./session-lifecycle";
export const sessionLifecycleService = createSessionLifecycleService({database: prisma});
