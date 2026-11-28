import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEPLOYMENT_MIGRATION_LOCK_SUFFIX,
  inspectDeploymentDatabase,
  prepareDeploymentDatabase,
} from "../scripts/deployment/database-startup.mjs";

type SqliteDatabase = {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): {
    get(): unknown;
  };
};

const require = createRequire(import.meta.url);
const BetterSqlite3 = require("better-sqlite3") as new (
  path: string,
  options?: { readonly?: boolean }
) => SqliteDatabase;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "trialtab-deployment-startup-"));
  const volumeRoot = join(directory, "volume");
  const databasePath = join(volumeRoot, "trialtab.db");
  mkdirSync(volumeRoot);

  return {
    databasePath,
    directory,
    environment: {
      TRIALTAB_DEPLOYMENT_RUNTIME: "1",
      TRIALTAB_DATABASE_INITIALIZATION_MODE: "initialize",
      TRIALTAB_SQLITE_VOLUME_ROOT: volumeRoot,
      DATABASE_URL: `file:${databasePath}`,
    },
    cleanup() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test("deployment preparation configures SQLite, verifies locks, and runs migrations", async () => {
  const temporary = fixture();
  let migrations = 0;

  try {
    const result = await prepareDeploymentDatabase({
      environment: temporary.environment,
      async runMigrations({ databasePath }) {
        migrations += 1;
        const database = new BetterSqlite3(databasePath);
        database.exec("CREATE TABLE StartupProof (id TEXT PRIMARY KEY)");
        database.close();
      },
    });

    assert.deepEqual(result, {
      busyTimeoutMs: 5_000,
      foreignKeys: true,
      integrity: "ok",
      journalMode: "wal",
      synchronous: "full",
    });
    assert.equal(migrations, 1);
    assert.equal(
      existsSync(`${temporary.databasePath}${DEPLOYMENT_MIGRATION_LOCK_SUFFIX}`),
      false
    );
    assert.deepEqual(inspectDeploymentDatabase(temporary.databasePath), result);
  } finally {
    temporary.cleanup();
  }
});

test("deployment preparation refuses to create a missing database without explicit initialization", async () => {
  const temporary = fixture();

  try {
    await assert.rejects(
      prepareDeploymentDatabase({
        environment: {
          ...temporary.environment,
          TRIALTAB_DATABASE_INITIALIZATION_MODE: "existing",
        },
        async runMigrations() {
          assert.fail("migrations must not run for a missing existing database");
        },
      }),
      /database is missing.*recovery/i
    );
    assert.equal(existsSync(temporary.databasePath), false);
  } finally {
    temporary.cleanup();
  }
});

test("an initialized volume marker prevents silent empty database replacement", async () => {
  const temporary = fixture();

  try {
    await prepareDeploymentDatabase({
      environment: temporary.environment,
      async runMigrations({ databasePath }) {
        const database = new BetterSqlite3(databasePath);
        database.exec("CREATE TABLE StartupProof (id TEXT PRIMARY KEY)");
        database.close();
      },
    });
    rmSync(temporary.databasePath);

    await assert.rejects(
      prepareDeploymentDatabase({
        environment: temporary.environment,
        async runMigrations() {
          assert.fail("migrations must not recreate a protected database");
        },
      }),
      /database is missing.*recovery/i
    );
    assert.equal(existsSync(temporary.databasePath), false);
  } finally {
    temporary.cleanup();
  }
});

test("existing databases are protected before migrations and failures abort migration", async () => {
  const temporary = fixture();
  const database = new BetterSqlite3(temporary.databasePath);
  database.exec("CREATE TABLE ExistingProof (id TEXT PRIMARY KEY)");
  database.close();
  const events: string[] = [];

  try {
    await assert.rejects(
      prepareDeploymentDatabase({
        environment: {
          ...temporary.environment,
          TRIALTAB_DATABASE_INITIALIZATION_MODE: "existing",
        },
        async protectExistingDatabase({ databasePath }) {
          events.push(`backup:${databasePath}`);
          throw new Error("controlled backup failure");
        },
        async runMigrations() {
          events.push("migrate");
        },
      }),
      /controlled backup failure/
    );
    assert.deepEqual(events, [`backup:${temporary.databasePath}`]);
  } finally {
    temporary.cleanup();
  }
});

test("migration failure aborts startup and releases the migration lock", async () => {
  const temporary = fixture();

  try {
    await assert.rejects(
      prepareDeploymentDatabase({
        environment: temporary.environment,
        async runMigrations() {
          throw new Error("controlled migration failure");
        },
      }),
      /controlled migration failure/
    );
    assert.equal(
      existsSync(`${temporary.databasePath}${DEPLOYMENT_MIGRATION_LOCK_SUFFIX}`),
      false
    );
  } finally {
    temporary.cleanup();
  }
});

test("an existing migration lock prevents concurrent migration execution", async () => {
  const temporary = fixture();
  const lockPath = `${temporary.databasePath}${DEPLOYMENT_MIGRATION_LOCK_SUFFIX}`;
  writeFileSync(lockPath, "occupied", { encoding: "utf8", mode: 0o600 });

  try {
    let called = false;
    await assert.rejects(
      prepareDeploymentDatabase({
        environment: temporary.environment,
        async runMigrations() {
          called = true;
        },
      }),
      /migration preparation is already active/i
    );
    assert.equal(called, false);
    assert.equal(existsSync(lockPath), true);
  } finally {
    temporary.cleanup();
  }
});

test("deployment preparation fails closed when the configured volume is absent", async () => {
  const temporary = fixture();
  rmSync(temporary.environment.TRIALTAB_SQLITE_VOLUME_ROOT, {
    recursive: true,
  });

  try {
    await assert.rejects(
      prepareDeploymentDatabase({ environment: temporary.environment }),
      /volume is unavailable/i
    );
  } finally {
    temporary.cleanup();
  }
});

test("deployment preparation rejects a database parent symlinked outside the volume", async () => {
  const temporary = fixture();
  const outside = join(temporary.directory, "outside");
  const linkedParent = join(
    temporary.environment.TRIALTAB_SQLITE_VOLUME_ROOT,
    "linked"
  );
  mkdirSync(outside);
  symlinkSync(outside, linkedParent);

  try {
    await assert.rejects(
      prepareDeploymentDatabase({
        environment: {
          ...temporary.environment,
          DATABASE_URL: `file:${join(linkedParent, "trialtab.db")}`,
        },
      }),
      /resolves outside the persistent volume/i
    );
  } finally {
    temporary.cleanup();
  }
});

test("the production migration runner deploys all committed migrations", async () => {
  const temporary = fixture();

  try {
    await prepareDeploymentDatabase({ environment: temporary.environment });
    const database = new BetterSqlite3(temporary.databasePath, {
      readonly: true,
    });
    const migrationCount = database
      .prepare("SELECT COUNT(*) AS count FROM _prisma_migrations")
      .get() as { count: number };
    database.close();

    assert.equal(migrationCount.count, 25);
  } finally {
    temporary.cleanup();
  }
});
