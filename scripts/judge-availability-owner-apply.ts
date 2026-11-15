// Operator-only, one-time Judge availability apply through an existing
// database-owner connection. Deliberately does not load .env. The owner
// connection string is read only from hidden TTY input and never stored,
// printed, or logged. See docs/operations/judge-availability.md.
import { lstat, readFile } from "node:fs/promises";
import process from "node:process";
import { createInterface } from "node:readline/promises";

import { JUDGE_AVAILABILITY_SOURCE_MAX_BYTES } from "../lib/judges/judge-availability-apply";
import {
  OwnerApplyError,
  ownerApplyFailureReason,
  runOwnerApply,
  type OwnerApplyDependencies,
} from "./judge-availability-owner";

async function readSourceFile(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > JUDGE_AVAILABILITY_SOURCE_MAX_BYTES) {
    throw new Error("SOURCE_FILE_UNREADABLE");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
}

// Reads one line from a TTY without echoing it. Ctrl-C / Ctrl-D cancel.
function readHiddenLine(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    return Promise.reject(new OwnerApplyError("OWNER_CONNECTION_INVALID"));
  }
  process.stderr.write(prompt);
  input.setRawMode(true);
  input.setEncoding("utf8");
  input.resume();
  return new Promise((resolvePromise, rejectPromise) => {
    let value = "";
    const cleanup = () => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stderr.write("\n");
    };
    const onData = (chunk: string | Buffer) => {
      for (const character of String(chunk)) {
        if (character === "\r" || character === "\n") {
          cleanup();
          resolvePromise(value);
          return;
        }
        if (character === "\u0003" || character === "\u0004") {
          cleanup();
          rejectPromise(new OwnerApplyError("OWNER_CONNECTION_INVALID"));
          return;
        }
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };
    input.on("data", onData);
  });
}

const dependencies: OwnerApplyDependencies = {
  argv: process.argv.slice(2),
  environment: process.env,
  readSourceFile,
  readOwnerConnectionString: () =>
    readHiddenLine("Database-owner connection string for the direct host (hidden): "),
  async confirm(prompt) {
    if (!process.stdin.isTTY) throw new OwnerApplyError("CONFIRMATION_REJECTED");
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return await terminal.question(prompt);
    } finally {
      terminal.close();
    }
  },
  async connect(connectionString) {
    const { PrismaNeon } = await import("@prisma/adapter-neon");
    const { PrismaClient } = await import("../app/generated/prisma-postgresql/client");
    return new PrismaClient({
      adapter: new PrismaNeon({ connectionString }),
    }) as unknown as Awaited<ReturnType<OwnerApplyDependencies["connect"]>>;
  },
  log: (line) => process.stdout.write(`${line}\n`),
};

runOwnerApply(dependencies).catch((error: unknown) => {
  // Bounded: never echo the connection string, values, rows, or driver messages.
  process.stderr.write(
    `Judge availability owner apply stopped: ${ownerApplyFailureReason(error)}. No data was written unless "Result: APPLIED" was printed.\n`
  );
  process.exitCode = 1;
});
