# Revoked Judge Paper-Ballot Contingency

Use this procedure only when a Judge loses tournament access and will not return. TrialTab preserves the original assignment, Ballot, scores, comments, and revision history. The operator must reconcile the Pairing manually before entering any replacement paper Ballot.

> **Irreversible scoring warning:** Submitting an ADMIN paper Ballot creates a committed scoring record. TrialTab cannot currently delete or exclude that Ballot through the supported interface. A correction can amend its recorded contents with audit history, but it cannot remove the Ballot from scoring. Never submit a contingency Ballot until the checks below are complete.

## Review the existing record first

1. Open **Ballot Review** for the exact tournament and Pairing.
2. Have two people independently reconcile every existing authenticated online Ballot and ADMIN paper Ballot against the affected scoring position and the signed paper records. TrialTab cannot automatically identify every duplicate replacement by Judge position because an ADMIN paper Ballot has no relational JudgeAssignment ownership.
3. If the original online Ballot is already **SUBMITTED** and counted, stop. Do not create a replacement paper Ballot for that same scoring position.
4. Both reviewers must confirm the exact tournament, round, Pairing, Judge metadata, scoring position, and absence of a submitted online or paper Ballot that would duplicate the intended entry.
5. Record the decision, both reviewers, original assignment, replacement scorer, and reason in an external incident record before continuing.

## Choose the applicable case

- **Unsubmitted Draft:** The Draft is not counted. Do not submit, delete, transfer, reopen, or reactivate it if the original Judge will not return. After manual reconciliation, collect one signed replacement paper Ballot and follow the entry procedure below.
- **Submitted Ballot:** The Ballot is counted. Preserve it and stop; no replacement scoring is permitted for that position.
- **Previously submitted Ballot that is REOPENED:** The Ballot is currently not counted. Do not assume replacement is required. Review its revision history and the reason for reopening, then document an explicit administrative decision before either restoring the original Judge workflow or using the paper contingency. Never do both.
- **Revoked assignment without a Ballot:** Remove the inactive assignment to free the position when TrialTab permits it. Assign an eligible authenticated Judge through the normal workflow when possible; the paper contingency is a last resort.

## Enter the replacement Ballot

1. After completing the two-person Ballot Review reconciliation, open **ADMIN Ballot Entry** and select the exact tournament and Pairing.
2. Confirm again that the tournament, round, Pairing, and Judge metadata match the incident record and signed paper Ballot.
3. Confirm again that no submitted online Ballot or prior replacement paper Ballot already covers the affected scoring position. This is a manual control, not an automatic TrialTab guarantee.
4. Enter the paper Ballot once, using the replacement scorer's actual name and the scores, comments, and nominations shown on the signed paper record.
5. Read the irreversible scoring warning in the submission confirmation and attest that the independent reconciliation is complete.
6. Submit it through the normal ADMIN paper-Ballot workflow.
7. Return to Ballot Review and standings. Confirm that the preserved online Draft or reopened Ballot remains excluded and that the replacement paper Ballot counts exactly once.

## Audit limitations

The ADMIN paper Ballot preserves the replacement scorer's entered name and TrialTab's Ballot revision history, but it does not provide the relational JudgeAssignment ownership of an authenticated online Judge Ballot. Retain the signed paper Ballot and external incident record because the current schema cannot durably represent the full administrative decision or prove that every paper replacement is unique by Judge position.

If the original Judge returns before a replacement paper Ballot is entered, restore the Judge's membership and explicitly reactivate the exact assignment instead. Never combine reactivation and a replacement paper Ballot for the same scoring position.
