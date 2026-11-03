// Local production-runtime smoke verification.
//
// Builds the application, starts the generated Next.js standalone server on
// 127.0.0.1, and verifies liveness, readiness, the homepage, and the
// unauthenticated authentication boundary against a disposable SQLite database.
//
// This validates local standalone production behavior only. It must not be
// used to prove the Vercel serverless runtime, and it never connects to Neon,
// Upstash, Resend, or any remote database.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED_NODE_VERSION = "v24.21.0";
const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const STARTUP_TIMEOUT_MS = 120_000;
const TERMINATION_TIMEOUT_MS = 5_000;

// Only these process-environment variables are inherited into production build
// subprocesses. Every deployment variable (Vercel, Neon, Upstash, Resend, and
// unrelated secrets) is excluded unless explicitly supplied.
const INHERITED_SYSTEM_ENVIRONMENT_NAMES = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TMP",
  "TEMP",
];

export class SmokeFailure extends Error {
  constructor(message) {
    super(`production smoke: ${message}`);
    this.name = "SmokeFailure";
  }
}

export function fail(message) {
  throw new SmokeFailure(message);
}

export function isolatedEnvironment(extra) {
  const environment = {};
  for (const name of INHERITED_SYSTEM_ENVIRONMENT_NAMES) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  return { ...environment, ...extra };
}

export function assertAuthenticationBoundary(status) {
  if (status !== 401) {
    fail(`/api/auth/me returned ${status}; expected exactly 401.`);
  }
}

export function terminateChild(child, timeoutMs = TERMINATION_TIMEOUT_MS) {
  return new Promise((resolveTerminate) => {
    if (!child) {
      resolveTerminate();
      return;
    }
    // Swallow an asynchronous spawn error so it never surfaces as an uncaught
    // exception after this function resolves.
    child.on("error", () => {});
    if (
      child.pid === undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      resolveTerminate();
      return;
    }
    let settled = false;
    let forceKill;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceKill);
      resolveTerminate();
    };
    forceKill = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The child is already gone; there is nothing else to terminate.
      }
      settle();
    }, timeoutMs);
    child.once("exit", settle);
    try {
      if (!child.kill("SIGTERM")) settle();
    } catch {
      settle();
    }
  });
}

function availablePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function keyring() {
  return `smoke:${Buffer.from(randomBytes(32)).toString("base64")}`;
}

function runCommand(args, environment, cwd = REPOSITORY_ROOT) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    env: isolatedEnvironment(environment),
    encoding: "utf8",
    shell: false,
    stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    fail(`command failed (status ${result.status}): ${args.join(" ")}`);
  }
}

function buildApplication(environment) {
  // Reproduce the Vercel `npm run build` sequence: prebuild generates both
  // Prisma clients, then `next build` compiles the application.
  runCommand(
    [resolve(REPOSITORY_ROOT, "node_modules/prisma/build/index.js"), "generate"],
    environment
  );
  runCommand(
    [
      resolve(REPOSITORY_ROOT, "node_modules/prisma/build/index.js"),
      "generate",
      "--config",
      "prisma/postgresql/prisma.validation.config.ts",
    ],
    environment
  );
  runCommand(
    [resolve(REPOSITORY_ROOT, "node_modules/next/dist/bin/next"), "build"],
    environment
  );
}

async function probe(baseUrl, path) {
  return fetch(`${baseUrl}${path}`, { redirect: "manual" });
}

async function waitForServer(baseUrl) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health/live`);
      if (response.status === 200) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  fail(`server did not become ready: ${lastError ?? "timeout"}`);
}

async function main() {
  const port = await availablePort();
  const betaOrigin = `https://127.0.0.1:${port}`;
  const officialOrigin = `https://127.0.0.1:${port + 1}`;
  let temporaryDirectory;
  let server;

  try {
    if (process.version !== REQUIRED_NODE_VERSION) {
      fail(`requires Node ${REQUIRED_NODE_VERSION}; received ${process.version}.`);
    }
    temporaryDirectory = mkdtempSync(join(tmpdir(), "trialtab-smoke-"));

    // The email sink cannot activate here: NODE_ENV is production and no
    // TRIALTAB_E2E_EMAIL_SINK_PATH is present. The smoke test never sends
    // external email.
    const productionEnvironment = {
      NODE_ENV: "production",
      TRIALTAB_DATABASE_BACKEND: "sqlite",
      DATABASE_URL: `file:${join(temporaryDirectory, "smoke.db")}`,
      TRIALTAB_APPLICATION_MODE: "beta",
      TRIALTAB_DATA_PARTITION: "beta",
      NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
      NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: officialOrigin,
      NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: betaOrigin,
      NUMT_PUBLIC_APP_ORIGIN: betaOrigin,
      NUMT_AUTH_CSRF_HMAC_KEYS: keyring(),
      NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION: "smoke",
      NUMT_AUTH_OTP_HMAC_KEYS: keyring(),
      NUMT_AUTH_OTP_ACTIVE_KEY_VERSION: "smoke",
      NUMT_ACTIVATION_ENCRYPTION_KEYS: keyring(),
      NUMT_ACTIVATION_ACTIVE_KEY_VERSION: "smoke",
    };

    process.stdout.write("production smoke: building application\n");
    buildApplication(productionEnvironment);

    const standalone = resolve(REPOSITORY_ROOT, ".next/standalone");
    if (!existsSync(resolve(standalone, "server.js"))) {
      fail("standalone server was not generated.");
    }
    cpSync(
      resolve(REPOSITORY_ROOT, ".next/static"),
      resolve(standalone, ".next/static"),
      { recursive: true }
    );
    cpSync(resolve(REPOSITORY_ROOT, "public"), resolve(standalone, "public"), {
      recursive: true,
    });

    process.stdout.write(
      `production smoke: starting server on 127.0.0.1:${port}\n`
    );
    server = spawn(process.execPath, [resolve(standalone, "server.js")], {
      cwd: standalone,
      env: isolatedEnvironment({
        ...productionEnvironment,
        HOSTNAME: "127.0.0.1",
        PORT: String(port),
      }),
      stdio: "ignore",
      shell: false,
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForServer(baseUrl);

    const live = await probe(baseUrl, "/api/health/live");
    if (live.status !== 200) {
      fail(`/api/health/live returned ${live.status}.`);
    }

    const ready = await probe(baseUrl, "/api/health/ready");
    if (ready.status !== 200) {
      fail(`/api/health/ready returned ${ready.status}.`);
    }

    const home = await probe(baseUrl, "/");
    if (home.status !== 200) {
      fail(`homepage returned ${home.status}.`);
    }

    const auth = await probe(baseUrl, "/api/auth/me");
    assertAuthenticationBoundary(auth.status);

    process.stdout.write(
      [
        "production smoke: PASS",
        `  /api/health/live -> ${live.status}`,
        `  /api/health/ready -> ${ready.status}`,
        `  / -> ${home.status}`,
        `  /api/auth/me (unauthenticated) -> ${auth.status}`,
      ].join("\n") + "\n"
    );
  } finally {
    if (server) await terminateChild(server);
    if (temporaryDirectory) {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) {
  void main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
