import "server-only";

import { prisma } from "@/lib/prisma";
import { createSessionLifecycleService } from "./session-lifecycle";

export { createSessionInTransaction } from "./session-lifecycle";
export const sessionLifecycleService = createSessionLifecycleService({database: prisma});
