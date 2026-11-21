-- A Judge's draft may hold a Comment for an item before its score is entered.
-- Score.value becomes nullable for those draft rows only; submission still
-- requires every score (enforced by the Ballot lifecycle). Existing rows are
-- copied unchanged: every current value stays exactly as it was.
--
-- SQLite cannot drop NOT NULL in place. Rebuild only the Score table,
-- preserving every row and its foreign key.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_Score" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ballotId" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "slot" INTEGER,
    "value" INTEGER,
    "comment" TEXT,
    CONSTRAINT "Score_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "new_Score" ("id", "ballotId", "side", "category", "slot", "value", "comment")
SELECT "id", "ballotId", "side", "category", "slot", "value", "comment" FROM "Score";

DROP TABLE "Score";

ALTER TABLE "new_Score" RENAME TO "Score";

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
