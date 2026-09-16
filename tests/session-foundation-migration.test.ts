import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

const root = join(process.cwd(), "prisma/migrations");
const migration = "20260916000000_add_session_foundation";
const now = "2030-01-01T00:00:00.000Z";
const idle = "2030-01-01T12:00:00.000Z";
const absolute = "2030-01-15T00:00:00.000Z";

test("fresh Session migration enforces verifier, timestamps, revocation and restrictive FK", () => {
  const temporary = createDisposableTestDatabase("numt-session-migration-");
  try {
    deployCommittedMigrations(process.cwd(), temporary);
    const db = temporary.openDatabase();
    db.exec("PRAGMA foreign_keys=ON");
    db.prepare(`INSERT INTO User (id, createdAt, updatedAt) VALUES ('u', ?, ?)`).run(now, now);
    const insert = db.prepare(`INSERT INTO Session (id, userId, tokenVerifier, createdAt, lastSeenAt, idleExpiresAt, absoluteExpiresAt, revokedAt, revokeReason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const values = ["u", Buffer.alloc(32, 1), now, now, idle, absolute, null, null];
    insert.run("s", ...values);
    assert.throws(() => insert.run("duplicate", ...values), /UNIQUE/);
    for (const overrides of [
      { 0: "missing" }, { 1: Buffer.alloc(31) }, { 4: now }, { 5: now },
      { 6: now }, { 7: "LOGOUT" }, { 6: now, 7: "UNKNOWN" },
    ]) {
      const row = [...values];
      row[1] = Buffer.alloc(32, 3);
      Object.assign(row, overrides);
      assert.throws(() => insert.run("bad", ...row));
    }
    insert.run("revoked", "u", Buffer.alloc(32, 2), now, now, idle, absolute, now, "LOGOUT");
    assert.throws(() => db.prepare(`DELETE FROM User WHERE id='u'`).run(), /FOREIGN KEY/);
    assert.deepEqual(db.prepare("PRAGMA integrity_check").all(), [{ integrity_check: "ok" }]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { temporary.cleanup(); }
});

test("Session migration preserves every preexisting table and creates no sessions", () => {
  const temporary = createDisposableTestDatabase("numt-session-upgrade-");
  try {
    const db = temporary.openDatabase();
    db.exec("PRAGMA foreign_keys=ON");
    for (const directory of readdirSync(root).sort()) {
      if (directory === migration) break;
      if (!/^\d/.test(directory)) continue;
      db.exec(readFileSync(join(root, directory, "migration.sql"), "utf8"));
    }
    db.prepare(`INSERT INTO Tournament (id,name,rounds,format,rankingFormulaVersion) VALUES ('t','NUMT 2026 Summer',4,'4v4','legacy_v1')`).run();
    db.prepare(`INSERT INTO Team (id,tournamentId,teamNumber) VALUES ('team','t','1')`).run();
    db.prepare(`INSERT INTO TeamMember (id,teamId,name) VALUES ('member','team','Person')`).run();
    db.prepare(`INSERT INTO Judge (id,tournamentId,name,accessCode) VALUES ('judge','t','Judge','legacy-judge-code')`).run();
    db.prepare(`INSERT INTO JudgeConflict (id,judgeId,teamId,note) VALUES ('conflict','judge','team','Legacy conflict')`).run();
    db.prepare(`INSERT INTO Pairing (id,tournamentId,roundNumber,prosecutionId,defenseId) VALUES ('pairing','t',1,'team','opponent')`).run();
    db.prepare(`INSERT INTO JudgeAssignment (id,pairingId,judgeId) VALUES ('assignment','pairing','judge')`).run();
    db.prepare(`INSERT INTO RoundRoleAssignment (id,pairingId,teamId,memberId,side,role) VALUES ('role','pairing','team','member','P','opening')`).run();
    db.prepare(`INSERT INTO Ballot (id,pairingId,judgeName,prosecutionTotal,defenseTotal,submitted) VALUES ('ballot','pairing','Judge',100,90,1)`).run();
    db.prepare(`INSERT INTO Score (id,ballotId,side,category,value) VALUES ('score','ballot','P','opening',10)`).run();
    db.prepare(`INSERT INTO AwardNomination (id,ballotId,teamId,studentName,category,side,rank,points) VALUES ('award','ballot','team','Person','attorney','P',1,5)`).run();
    db.prepare(`INSERT INTO UserAccount (id,tournamentId,role,name,email,accessCode,teamId) VALUES ('legacy','t','TEAM','Legacy','legacy@example.test','legacy-code','team')`).run();
    db.prepare(`INSERT INTO User (id,createdAt,updatedAt) VALUES ('u',?,?)`).run(now,now);
    db.prepare(`INSERT INTO UserEmail (id,userId,displayEmail,normalizedEmail,verifiedAt,createdAt,updatedAt) VALUES ('e','u','u@example.test','u@example.test',?,?,?)`).run(now,now,now);
    db.prepare(`INSERT INTO TournamentMembership (id,userId,tournamentId,role,createdAt,updatedAt) VALUES ('m','u','t','ADMIN',?,?)`).run(now,now);
    db.prepare(`INSERT INTO TournamentIdentity (id,tournamentId,type,teamMemberId,contactEmail,createdAt,updatedAt) VALUES ('i','t','PARTICIPANT','member','invitation@example.test',?,?)`).run(now,now);
    db.prepare(`INSERT INTO ActivationCredential (id,tournamentIdentityId,verifier,encryptedCiphertext,encryptionIv,authenticationTag,encryptionKeyVersion,createdAt,updatedAt,expiresAt) VALUES ('c','i',?,?,?,?,'test',?,?,?)`).run(Buffer.alloc(32),Buffer.alloc(28),Buffer.alloc(12),Buffer.alloc(16),now,now,idle);
    db.prepare(`INSERT INTO InvitationDeliveryAttempt (id,activationCredentialId,recipientEmail,createdAt,updatedAt) VALUES ('d','c','delivery@example.test',?,?)`).run(now,now);
    db.prepare(`INSERT INTO InvitationDeliveryProviderEvent (id,providerName,providerEventId,providerEventType,invitationDeliveryAttemptId,receivedAt,processedAt,processingOutcome) VALUES ('p','resend','event','email.sent','d',?,?,'IGNORED')`).run(now,now);
    db.prepare(`INSERT INTO AuthenticationChallenge (id,selector,purpose,normalizedEmail,userId,verifier,verifierKeyVersion,createdAt,updatedAt,expiresAt) VALUES ('a',?,'SIGN_IN','u@example.test','u',?,'test',?,?,?)`).run(Buffer.alloc(16).toString("base64url"),Buffer.alloc(32),now,now,idle);
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as {name:string}[];
    const before = tables.map(({name}) => db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all());
    const sql = readFileSync(join(root,migration,"migration.sql"),"utf8");
    assert.doesNotMatch(sql,/^\s*(UPDATE|DELETE|DROP|ALTER|INSERT|RENAME)\b/im);
    db.exec(sql);
    tables.forEach(({name},i) => assert.deepEqual(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(),before[i],`${name} changed`));
    assert.deepEqual(db.prepare("SELECT count(*) AS count FROM Session").get(),{count:0});
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  } finally { temporary.cleanup(); }
});
