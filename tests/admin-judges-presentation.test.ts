import assert from "node:assert/strict";
import test from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import JudgeInvitationDialog from "../components/judge-invitation-dialog";
import JudgeRoster from "../components/judge-roster";
import PairingJudgeAssignments from "../components/pairing-judge-assignments";
import {
  judgeAssignmentMutationMessage,
  judgeEligibleForPairing,
  pairingJudgeAssignments,
} from "../lib/authorization/admin-judge-assignment-presentation";
import type {
  AdminJudge,
  AdminJudgeAssignment,
} from "../lib/authorization/admin-judges-client";
import {
  filterJudgeRoster,
  judgeAccessActions,
  judgeAccessMutationMessage,
  judgeAssignmentSummary,
  judgeDeletionEmail,
  judgeRosterSummary,
  judgeStatusLabel,
  judgeStatusTone,
  validateJudgeInvitation,
} from "../lib/authorization/admin-judges-presentation";
import type { AdminPairing } from "../lib/authorization/admin-pairings-client";

function judge(overrides: Partial<AdminJudge> & Pick<AdminJudge, "id" | "name">): AdminJudge {
  return {
    legacyContactEmail: null,
    identityContactEmail: null,
    verifiedAccountEmail: null,
    identityStatus: "CLAIMED",
    invitationStatus: "CLAIMED",
    accessStatus: "ACTIVE",
    assignments: [],
    ...overrides,
  };
}

function assignment(
  overrides: Partial<AdminJudgeAssignment> & Pick<AdminJudgeAssignment, "id" | "pairingId">
): AdminJudgeAssignment {
  return {
    roundNumber: 1,
    room: "Courtroom 1",
    position: "PRESIDING",
    status: "assigned",
    ballotStatus: null,
    ballotSubmitted: null,
    ...overrides,
  };
}

const pairing: AdminPairing = {
  id: "pairing-r1",
  tournamentId: "tournament-1",
  roundNumber: 1,
  prosecutionId: "team-p",
  defenseId: "team-d",
  room: "Courtroom 1",
  presidingJudgeName: null,
  scoringJudgeNames: null,
  prosecutionTeam: { id: "team-p", teamNumber: "101", name: "Prosecution Academy" },
  defenseTeam: { id: "team-d", teamNumber: "202", name: "Defense Institute" },
} as AdminPairing;

const active = judge({
  id: "judge-active",
  name: "Avery Active",
  verifiedAccountEmail: "avery@example.test",
  identityContactEmail: "avery@example.test",
});
const pendingNotSent = judge({
  id: "judge-not-sent",
  name: "Nora NotSent",
  identityStatus: "PENDING",
  invitationStatus: "NOT_SENT",
  accessStatus: "PENDING",
  identityContactEmail: "nora@example.test",
});
const pendingDelivered = judge({
  id: "judge-delivered",
  name: "Dana Delivered",
  identityStatus: "PENDING",
  invitationStatus: "DELIVERED",
  accessStatus: "PENDING",
  identityContactEmail: "dana@example.test",
});
const failed = judge({
  id: "judge-failed",
  name: "Fay Failed",
  identityStatus: "PENDING",
  invitationStatus: "FAILED",
  accessStatus: "PENDING",
  identityContactEmail: "fay@example.test",
});
const legacy = judge({
  id: "judge-legacy",
  name: "Lee Legacy",
  identityStatus: "LEGACY_ONLY",
  invitationStatus: "NOT_CREATED",
  accessStatus: "PENDING",
  legacyContactEmail: "lee@example.test",
});
const revoked = judge({
  id: "judge-revoked",
  name: "Rae Revoked",
  accessStatus: "REVOKED",
  verifiedAccountEmail: "rae@example.test",
});

const noopHandlers = {
  onInvite: () => {},
  onSendInvitation: () => {},
  onResendInvitation: () => {},
  onRevokeInvitation: () => {},
  onRevokeAccess: () => {},
  onRestoreAccess: () => {},
  onDeleteJudge: () => {},
};

test("Judge status labels and tones reflect only backend-reported states", () => {
  assert.equal(judgeStatusLabel(active), "Active access");
  assert.equal(judgeStatusTone(active), "ACTIVE");
  assert.equal(judgeStatusLabel(pendingNotSent), "Invitation not sent");
  assert.equal(judgeStatusTone(pendingNotSent), "PENDING");
  assert.equal(judgeStatusLabel(pendingDelivered), "Email delivered");
  assert.equal(judgeStatusLabel(failed), "Delivery failed");
  assert.equal(judgeStatusTone(failed), "ATTENTION");
  assert.equal(judgeStatusLabel(legacy), "Not invited");
  assert.equal(judgeStatusLabel(revoked), "Access revoked");
  assert.equal(judgeStatusTone(revoked), "INACTIVE");
});

test("roster summary and filters count active, pending, and attention Judges", () => {
  const roster = [active, pendingNotSent, pendingDelivered, failed, legacy, revoked];
  assert.deepEqual(judgeRosterSummary(roster), {
    total: 6,
    active: 1,
    pending: 4,
    attention: 1,
  });
  assert.deepEqual(
    filterJudgeRoster(roster, "", "ACTIVE").map(({ id }) => id),
    ["judge-active"]
  );
  assert.deepEqual(
    filterJudgeRoster(roster, "", "ATTENTION").map(({ id }) => id),
    ["judge-failed"]
  );
  assert.deepEqual(
    filterJudgeRoster(roster, "  LEE@EXAMPLE ", "ALL").map(({ id }) => id),
    ["judge-legacy"]
  );
  assert.deepEqual(filterJudgeRoster([], "", "ALL"), []);
});

test("access actions are offered only for supported lifecycle transitions", () => {
  assert.deepEqual(judgeAccessActions(active), {
    canInvite: false,
    canSendInvitation: false,
    canResendInvitation: false,
    canRevokeInvitation: false,
    canRevokeAccess: true,
    canRestoreAccess: false,
    canDelete: false,
  });
  assert.equal(judgeAccessActions(pendingNotSent).canSendInvitation, true);
  assert.equal(judgeAccessActions(pendingNotSent).canResendInvitation, false);
  assert.equal(judgeAccessActions(pendingDelivered).canResendInvitation, true);
  assert.equal(judgeAccessActions(pendingDelivered).canRevokeInvitation, true);
  assert.equal(judgeAccessActions(failed).canRevokeInvitation, false);
  assert.equal(judgeAccessActions(legacy).canInvite, true);
  assert.equal(judgeAccessActions(revoked).canRestoreAccess, true);
  assert.equal(judgeAccessActions(revoked).canRevokeAccess, false);
});

test("invitation validation mirrors server limits with accessible messages", () => {
  assert.deepEqual(
    validateJudgeInvitation({ name: "  ", email: "", requireName: true }),
    {
      name: "Enter the Judge's name.",
      email: "Enter the Judge's email address.",
    }
  );
  assert.deepEqual(
    validateJudgeInvitation({ name: "x".repeat(201), email: "judge@example.org", requireName: true }),
    { name: "Judge name must be 200 characters or fewer." }
  );
  for (const email of ["judge", "judge@", "judge@example", "a b@example.org", "judge@example."]) {
    assert.equal(
      validateJudgeInvitation({ name: "Judge", email, requireName: true }).email,
      "Enter a valid email address, such as judge@example.org.",
      email
    );
  }
  assert.equal(
    validateJudgeInvitation({
      name: "Judge",
      email: `${"a".repeat(250)}@example.org`,
      requireName: true,
    }).email,
    "Email address must be 254 characters or fewer."
  );
  assert.deepEqual(
    validateJudgeInvitation({ name: " Judge ", email: " judge@example.org ", requireName: true }),
    {}
  );
  assert.deepEqual(
    validateJudgeInvitation({ name: "", email: "judge@example.org", requireName: false }),
    {}
  );
});

test("Judge access messages keep the existing conflict semantics", () => {
  assert.equal(
    judgeAccessMutationMessage({ kind: "INVALID", error: "JUDGE_CONFLICT" }, "INVITE"),
    "That email is already associated with a Judge in this tournament."
  );
  assert.match(
    judgeAccessMutationMessage({ kind: "INVALID", error: "ACCESS_CONFLICT" }, "REVOKE_ACCESS"),
    /Access was not changed/
  );
  assert.match(
    judgeAccessMutationMessage({ kind: "FORBIDDEN" }, "INVITE"),
    /tournament access changed/
  );
});

test("assignment eligibility excludes inactive, same-pairing, and same-round Judges", () => {
  const assignedElsewhere = judge({
    id: "judge-busy",
    name: "Busy Judge",
    assignments: [assignment({ id: "a-1", pairingId: "pairing-other", roundNumber: 1 })],
  });
  const freedInRound = judge({
    id: "judge-freed",
    name: "Freed Judge",
    assignments: [
      assignment({ id: "a-2", pairingId: "pairing-other", roundNumber: 1, status: "removed" }),
    ],
  });
  const onThisPairing = judge({
    id: "judge-here",
    name: "Here Judge",
    assignments: [assignment({ id: "a-3", pairingId: pairing.id, status: "removed" })],
  });
  const otherRound = judge({
    id: "judge-other-round",
    name: "Other Round",
    assignments: [assignment({ id: "a-4", pairingId: "pairing-r2", roundNumber: 2 })],
  });

  assert.equal(judgeEligibleForPairing(active, pairing), true);
  assert.equal(judgeEligibleForPairing(pendingDelivered, pairing), false);
  assert.equal(judgeEligibleForPairing(revoked, pairing), false);
  assert.equal(judgeEligibleForPairing(assignedElsewhere, pairing), false);
  assert.equal(judgeEligibleForPairing(freedInRound, pairing), true);
  assert.equal(judgeEligibleForPairing(onThisPairing, pairing), false);
  assert.equal(judgeEligibleForPairing(otherRound, pairing), true);
  assert.deepEqual(
    pairingJudgeAssignments([active, onThisPairing, otherRound], pairing.id).map(
      ({ judge: item, assignment: record }) => [item.id, record.id]
    ),
    [["judge-here", "a-3"]]
  );
  assert.match(
    judgeAssignmentMutationMessage(
      { kind: "INVALID", error: "ASSIGNMENT_CONFLICT" },
      "ASSIGN"
    ),
    /conflicts with another assignment/
  );
  assert.match(
    judgeAssignmentMutationMessage(
      { kind: "INVALID", error: "ASSIGNMENT_CONFLICT" },
      "REMOVE_ASSIGNMENT"
    ),
    /was not removed/
  );
});

test("Judge roster renders people, statuses, and access actions but no assignment controls", () => {
  const withAssignments = judge({
    ...active,
    assignments: [
      assignment({ id: "a-r1", pairingId: "pairing-r1", roundNumber: 1 }),
      assignment({
        id: "a-r2",
        pairingId: "pairing-r2",
        roundNumber: 2,
        position: "SCORING",
        ballotStatus: "SUBMITTED",
        ballotSubmitted: false,
      }),
    ],
  });
  assert.deepEqual(judgeAssignmentSummary(withAssignments), {
    total: 2,
    needsBallotReview: true,
  });
  const markup = renderToStaticMarkup(
    createElement(JudgeRoster, {
      judges: [withAssignments, pendingNotSent, legacy, revoked],
      tournamentId: "tournament 1",
      busyJudgeId: "",
      notice: { kind: "SUCCESS", text: "Invitation sent to Nora NotSent.", target: "judge:judge-not-sent" },
      handlers: noopHandlers,
    })
  );

  for (const name of ["Avery Active", "Nora NotSent", "Lee Legacy", "Rae Revoked"]) {
    assert.match(markup, new RegExp(`<h3[^>]*>${name}</h3>`));
  }
  assert.match(markup, /Active access/);
  assert.match(markup, /Invitation not sent/);
  assert.match(markup, /Not invited/);
  assert.match(markup, /Access revoked/);
  assert.match(markup, /avery@example\.test/);
  assert.match(markup, /Contact email · not verified/);
  assert.match(markup, /2 assignments/);
  assert.match(markup, /Ballot review needed/);
  assert.match(markup, /href="\/pairings\?tournamentId=tournament%201"/);
  assert.match(markup, />Revoke access</);
  assert.match(markup, />Send invitation</);
  assert.match(markup, />Invite</);
  assert.match(markup, />Restore access</);
  assert.match(markup, /role="status"[^>]*>Invitation sent to Nora NotSent\.</);
  assert.doesNotMatch(markup, /Pairing assignments|Presiding Judge|Scoring Judge|<select|>Assign</);
});

test("invitation dialog labels fields, reports progress, and surfaces server errors", () => {
  const idle = renderToStaticMarkup(
    createElement(JudgeInvitationDialog, {
      open: false,
      target: { kind: "NEW" },
      tournamentName: "Spring Invitational",
      submitting: false,
      serverError: null,
      onSubmit: () => {},
      onClose: () => {},
    })
  );
  assert.match(idle, /<dialog[^>]*aria-labelledby="[^"]+"/);
  assert.match(idle, />Invite Judge</);
  assert.match(idle, /Spring Invitational/);
  assert.match(idle, /<label[^>]*>Judge name<\/label>/);
  assert.match(idle, /<label[^>]*>Email address<\/label>/);
  assert.match(idle, /maxLength="200"|maxlength="200"/i);
  assert.match(idle, /maxLength="254"|maxlength="254"/i);
  assert.match(idle, /type="email"/);
  assert.match(idle, /<form[^>]*novalidate/i);
  assert.match(idle, />Send invitation</);
  assert.doesNotMatch(idle, /role="alert"/);

  const submitting = renderToStaticMarkup(
    createElement(JudgeInvitationDialog, {
      open: true,
      target: { kind: "EXISTING", judgeName: "Lee Legacy", initialEmail: "lee@example.test" },
      tournamentName: "Spring Invitational",
      submitting: true,
      serverError: "That email is already associated with a Judge in this tournament.",
      onSubmit: () => {},
      onClose: () => {},
    })
  );
  assert.match(submitting, />Invite Lee Legacy</);
  assert.doesNotMatch(submitting, />Judge name</);
  assert.match(submitting, /value="lee@example\.test"/);
  assert.match(submitting, /Sending invitation\.\.\./);
  assert.match(submitting, /aria-busy="true"/);
  assert.match(submitting, /<button type="submit" disabled=""/);
  assert.match(
    submitting,
    /role="alert"[^>]*>That email is already associated with a Judge in this tournament\.</
  );
});

test("Pairing assignment panel offers only eligible Judges and shows current assignments", () => {
  const presiding = judge({
    id: "judge-presiding",
    name: "Pat Presiding",
    assignments: [assignment({ id: "a-p", pairingId: pairing.id })],
  });
  const markup = renderToStaticMarkup(
    createElement(PairingJudgeAssignments, {
      tournamentId: "tournament-1",
      pairing,
      judges: [presiding, active, pendingDelivered, revoked],
      onReload: async () => {},
      onAccessLost: () => {},
    })
  );
  assert.match(markup, /aria-label="Presiding Judge assignment controls for Round 1"/);
  assert.match(markup, /aria-label="Scoring Judge assignment controls for Round 1"/);
  assert.match(markup, /Pat Presiding/);
  assert.match(markup, />Assigned</);
  assert.match(markup, />Remove</);
  assert.match(markup, /aria-label="Scoring Judge for Round 1, Courtroom 1"/);
  assert.match(markup, /<option value="judge-active">Avery Active<\/option>/);
  assert.doesNotMatch(markup, /<option value="judge-delivered">/);
  assert.doesNotMatch(markup, /<option value="judge-revoked">/);
  assert.doesNotMatch(markup, /<option value="judge-presiding">/);
});

test("Delete Judge is offered only for server-confirmed, unclaimed, unassigned Judges", () => {
  const erroneous = judge({
    id: "cmwgydttu000108l2zp2k865t",
    name: "Henry",
    identityContactEmail: "henry-typo@example.test",
    identityStatus: "PENDING",
    invitationStatus: "REVOKED",
    accessStatus: "PENDING",
    deletable: true,
  });
  const correct = judge({
    id: "cmwgyesjo000208l2q5yxrc5l",
    name: "Henry Wu",
    verifiedAccountEmail: "henry@example.test",
    identityContactEmail: "henry@example.test",
    deletable: false,
  });
  assert.equal(judgeAccessActions(erroneous).canDelete, true);
  assert.equal(judgeAccessActions(correct).canDelete, false);
  // The client never widens what the server allows, even on inconsistent data.
  assert.equal(judgeAccessActions({ ...erroneous, deletable: undefined }).canDelete, false);
  assert.equal(
    judgeAccessActions({ ...correct, deletable: true }).canDelete,
    false,
    "a claimed Judge is never deletable"
  );
  assert.equal(
    judgeAccessActions({
      ...erroneous,
      assignments: [assignment({ id: "a-1", pairingId: "pairing-r1" })],
    }).canDelete,
    false,
    "an assigned Judge is never deletable"
  );

  const markup = renderToStaticMarkup(
    createElement(JudgeRoster, {
      judges: [erroneous, correct],
      tournamentId: "tournament-1",
      busyJudgeId: "",
      notice: null,
      handlers: noopHandlers,
    })
  );
  const rows = markup.split("<li>").slice(1);
  const henryRow = rows.find((row) => row.includes(">Henry</h3>"));
  const henryWuRow = rows.find((row) => row.includes(">Henry Wu</h3>"));
  assert.ok(henryRow && henryWuRow);
  assert.match(henryRow, /<button type="button"[^>]*>Delete Judge<span class="sr-only"> Henry<\/span><\/button>/);
  assert.doesNotMatch(henryWuRow, /Delete Judge/);

  const busy = renderToStaticMarkup(
    createElement(JudgeRoster, {
      judges: [erroneous],
      tournamentId: "tournament-1",
      busyJudgeId: erroneous.id,
      notice: null,
      handlers: noopHandlers,
    })
  );
  assert.match(busy, /<button type="button" disabled=""[^>]*>Delete Judge/);
});

test("Delete Judge confirmation uses the invitation email and explicit conflict copy", () => {
  assert.equal(
    judgeDeletionEmail(
      judge({ id: "j1", name: "A", identityContactEmail: "invite@example.test", legacyContactEmail: "legacy@example.test" })
    ),
    "invite@example.test"
  );
  assert.equal(
    judgeDeletionEmail(judge({ id: "j2", name: "B", legacyContactEmail: "legacy@example.test" })),
    "legacy@example.test"
  );
  assert.equal(judgeDeletionEmail(judge({ id: "j3", name: "C" })), null);

  assert.match(
    judgeAccessMutationMessage({ kind: "INVALID", error: "JUDGE_NOT_DELETABLE" }, "DELETE_JUDGE"),
    /can no longer be deleted.*Nothing was deleted/
  );
  assert.match(
    judgeAccessMutationMessage({ kind: "INVALID", error: "OPERATION_CONFLICT" }, "DELETE_JUDGE"),
    /Nothing was deleted/
  );
  assert.match(
    judgeAccessMutationMessage({ kind: "NOT_FOUND" }, "DELETE_JUDGE"),
    /no longer in the roster/
  );
});
