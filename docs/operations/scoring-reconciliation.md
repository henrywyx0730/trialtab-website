# Scoring Reconciliation

Scoring Reconciliation compares one tournament's records in **Official
Scoring** with an independently scored or re-entered copy in **Beta Testing**.

**Official Scoring, the live system, is the only authoritative record.** The
comparison is advisory and read-only: it never changes Official or Beta
Ballots, standings, rankings, assignments, or memberships, and it never
decides which side is correct.

## What is being compared

Reconciliation compares the **contents of two datasets**:

- **Uploaded file labelled Official.** An operator downloads it from Official
  Scoring and opens it in Beta. The file is **unsigned**. Its Official label,
  origin, and contents are self-reported. TrialTab treats it as
  operator-supplied, untrusted data and cannot prove where it came from.
  Only use a file you downloaded yourself.
- **Beta Testing.** This is read live from the Beta deployment for the selected
  tournament, using the signed-in ADMIN's live membership.

No result on the page proves that the uploaded file is genuine.

## How it works

1. An Official ADMIN opens **Standings / Export**, enters a comparison
   passphrase (at least 12 characters), and selects **Download reconciliation
   snapshot**. Nothing is written.
2. A Beta ADMIN opens **Scoring reconciliation** (`/reconciliation`), selects
   the Beta tournament, chooses the file, enters the same passphrase, and
   selects **Load and check**.
3. Beta creates its own dataset through `POST /api/reconciliation/snapshot`.
   The uploaded file is read only in that browser; it is never sent to Beta or
   anywhere else.
4. The page then shows three sections:
   - **Tournament correspondence**, which must be confirmed explicitly.
   - **Calculation integrity** for each dataset on its own.
   - **Scoring agreement** across the datasets, shown only after
     confirmation.

There is no connection between the deployments and no cross-environment
credential.

## Snapshot contents and privacy

A snapshot (format version 2) contains:

- Source: claimed mode, data partition, origin, and generation time.
- Tournament: name, format (`4v4` or `6v6`), rounds, and the
  `opponent_adjusted_v2` formula.
- Teams by number and name.
- Pairings by round, sides, and both Courtroom All Loss flags.
- Every Ballot:
  - Judge name, assignment position, entry method, and lifecycle status;
  - whether the standings count it;
  - all 20 or 28 scores, totals, winner, and margin;
  - comment fingerprints.
- Standings from the authoritative standings service.

There are no database identifiers and no comment text. Each comment is exported
as an HMAC-SHA256 fingerprint keyed by PBKDF2-SHA256 (310,000 iterations) of the
passphrase. The passphrase is sent only to the deployment that creates the
snapshot, and is not stored or logged. Snapshot files still contain Judge
names, team names, and scores. Treat them as confidential and delete them
afterwards.

Uploaded files are parsed strictly. The parser rejects:

- duplicate keys;
- the keys `__proto__`, `constructor`, and `prototype`;
- unexpected or missing fields, and extra nesting;
- oversize files, text, or lists;
- conflicting data, such as unknown teams, a team paired against itself,
  repeated pairings, a counted Ballot that is not submitted, or inconsistent
  standings rows.

## 1. Tournament correspondence

The page shows both tournaments side by side and checks:

| Check | Blocking |
| --- | --- |
| The file claims Official, and Beta is read live | Yes |
| Format | Yes |
| Preliminary round count | Yes |
| The exact set of team numbers | Yes |
| The team name for every team number (ignoring case and spacing) | Yes |
| Preliminary pairings with the same round and sides | No, listed per pairing |
| Tournament name | No, but a difference is highlighted |

If any blocking check fails, the datasets are **rejected** and cannot be
compared. Otherwise an ADMIN must still confirm that both describe the same
event. Matching team numbers alone never qualify a file.

## 2. Calculation integrity (each dataset on its own)

Each dataset is checked independently, with the current shared code:

- **Ballots.** For every counted Ballot, the totals, winner, and margin are
  recomputed from its scores with the same function the Ballot lifecycle uses.
  A missing score field, a wrong total, a wrong winner, or a wrong margin is a
  **calculation mismatch**.
- **Standings.** Standings are recomputed from the dataset's own counted Ballots
  with the `opponent_adjusted_v2` implementation and compared with its exported
  standings.

The result is **Calculations verified**, **Calculation mismatch**, or **Not
verified** (no counted Ballots, or standings unavailable). For the uploaded
file, "verified" means only that the file is internally consistent.

## 3. Scoring agreement (across datasets)

Pairings are matched by round and Prosecution and Defense team numbers. A
pairing whose sides are reversed is flagged as ambiguous.

Within a pairing, Ballots are matched as follows. Different Judges may score the
same pairing, for example Caldecott in Official and the project owner in Beta,
so Judge names are not required to match.

1. Same Judge name (ignoring case and spacing), when unique on both sides.
2. Same assignment position, when unique on both sides.
3. The only remaining Ballot on each side.
4. Anything else is **ambiguous** and waits for an explicit selection. The
   operator chooses the corresponding Beta Ballot, or "No corresponding Beta
   Ballot", for each uploaded Ballot. Nothing is matched by guesswork.

Every match shows its basis, and any automatic match can be overridden. Judge
names, positions, and entry methods are shown as information and never count
as differences.

| Category | Meaning |
| --- | --- |
| Matching values | Both Ballots are counted and every compared value is equal |
| Independent scoring difference | Corresponding Ballots carry different scores, comments, totals, or results. Different Judges may legitimately disagree; this is not an error. |
| Calculation mismatch | A Ballot's stored result does not follow from its own scores |
| Missing or incomplete | A Ballot or pairing is missing, Draft, Reopened, or not counted, or comments are not comparable |
| Ambiguous correspondence | Ballots need an explicit selection, the selection is invalid, or sides are reversed |

**Standings across datasets** are reported in one of three ways:

- **Identical.**
- **Differ because scores differ.**
- **Calculation mismatch.** Every corresponding counted Ballot has the same
  totals and the same All Loss flags, yet the standings still differ.

## Authorization

The snapshot endpoint requires all of the following:

- a current Session;
- a valid CSRF token with an exact `Origin`;
- live ADMIN membership in the exact requested tournament.

JUDGE and PARTICIPANT members, ADMINs of other tournaments, and revoked members
are refused. Caldecott, as a JUDGE, cannot export or compare.

## Limitations

- **Not compared:** award nominations and revision history.
- **Unsigned files:** snapshots are not signed, and nothing proves an uploaded
  file's origin.
- **Timing:** a snapshot taken while Judges are submitting reflects that
  moment. Export after a round closes.
- **Historical records:** score fields outside the enforced 4v4 or 6v6
  structure are not exported.
