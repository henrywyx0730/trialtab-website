import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseNeonPocEnvironment } from "../src/environment.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

if (process.versions.node !== "24.21.0") {
  throw new Error("The Neon PoC must run under Node 24.21.0.");
}

parseNeonPocEnvironment(process.env);

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: process.env,
    encoding: "utf8",
    shell: false,
  });
  if (result.error || result.status !== 0) {
    throw new Error("The isolated Neon PoC command failed. Review provider logs without printing connection URLs.");
  }
}

run(process.execPath, [
  resolve(root, "node_modules/prisma/build/index.js"),
  "migrate",
  "deploy",
  "--config",
  "prisma.remote.config.ts",
]);
run(process.execPath, [
  "--import",
  "tsx",
  "--test",
  "--test-concurrency=1",
  "tests/remote-constraints.test.ts",
  "tests/remote-transactions.test.ts",
]);

process.stdout.write("Disposable Neon PoC migration and remote tests passed.\n");
