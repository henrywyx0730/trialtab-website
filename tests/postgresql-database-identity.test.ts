import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresqlDatabaseIdentityError,
  createPostgresqlDatabaseIdentityComment,
  parsePostgresqlDatabaseIdentityComment,
} from "../lib/database/postgresql-database-identity";

const identity = {
  databaseName: "trialtab_concurrency_beta_01",
  branchId: "br-rough-shape-b7kecmah",
  dataPartition: "beta" as const,
};

test("database identity comments round-trip through one canonical format", () => {
  const comment = createPostgresqlDatabaseIdentityComment(identity);

  assert.equal(
    comment,
    '{"kind":"trialtab.database.identity","version":1,"databaseName":"trialtab_concurrency_beta_01","branchId":"br-rough-shape-b7kecmah","dataPartition":"beta"}'
  );
  assert.deepEqual(parsePostgresqlDatabaseIdentityComment(comment), identity);
});

test("database identity comments reject missing, malformed, and ambiguous metadata", () => {
  const invalid = [
    null,
    "",
    "not-json",
    "{}",
    '{"kind":"trialtab.database.identity","version":1,"databaseName":"trialtab_concurrency_beta_01","branchId":"br-rough-shape-b7kecmah"}',
    '{"kind":"trialtab.database.identity","version":1,"databaseName":"trialtab_concurrency_beta_01","branchId":"main","dataPartition":"beta"}',
    '{"kind":"trialtab.database.identity","version":1,"databaseName":"trialtab_concurrency_beta_01","branchId":"br-rough-shape-b7kecmah","dataPartition":"staging"}',
    '{"kind":"trialtab.database.identity","version":1,"databaseName":"trialtab_concurrency_beta_01","branchId":"br-rough-shape-b7kecmah","dataPartition":"beta","extra":true}',
    '{ "kind":"trialtab.database.identity", "version":1, "databaseName":"trialtab_concurrency_beta_01", "branchId":"br-rough-shape-b7kecmah", "dataPartition":"beta" }',
    '[{"kind":"trialtab.database.identity"}]',
  ];

  for (const comment of invalid) {
    assert.throws(
      () => parsePostgresqlDatabaseIdentityComment(comment),
      PostgresqlDatabaseIdentityError
    );
  }
});

test("database identity comments preserve Official and Beta as distinct partitions", () => {
  const official = createPostgresqlDatabaseIdentityComment({
    databaseName: "trialtab_official",
    branchId: "br-official-12345678",
    dataPartition: "official",
  });
  const beta = createPostgresqlDatabaseIdentityComment({
    databaseName: "trialtab_beta",
    branchId: "br-beta-1234567890",
    dataPartition: "beta",
  });

  assert.equal(parsePostgresqlDatabaseIdentityComment(official).dataPartition, "official");
  assert.equal(parsePostgresqlDatabaseIdentityComment(beta).dataPartition, "beta");
  assert.notEqual(official, beta);
});
