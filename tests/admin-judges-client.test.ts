import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  adminJudgeNeedsAttention,
  assignAdminJudge,
  deleteAdminJudge,
  describeAdminJudgeAssignment,
  inviteAdminJudge,
  loadAdminJudges,
  removeAdminJudgeAssignment,
  reactivateAdminJudgeAssignment,
  resendAdminJudgeInvitation,
  restoreAdminJudgeAccess,
  revokeAdminJudgeAccess,
  revokeAdminJudgeInvitation,
  sendAdminJudgeInvitation,
  type AdminJudge,
} from "../lib/authorization/admin-judges-client";

type FetchCall = Readonly<{
  input: RequestInfo | URL;
  init: RequestInit | undefined;
}>;

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function queuedFetch(...responses: Array<Response | Error>) {
  const calls: FetchCall[] = [];
  const implementation = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    calls.push({ input, init });
    const next = responses.shift();
    if (!next) throw new Error("Unexpected fetch call");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { calls, implementation };
}

const judge = {
  id: "judge-a",
  name: "Judge Rivera",
  legacyContactEmail: null,
  identityContactEmail: "invited@example.test",
  verifiedAccountEmail: "verified@example.test",
  identityStatus: "CLAIMED",
  invitationStatus: "CLAIMED",
  accessStatus: "ACTIVE",
  assignments: [
    {
      id: "assignment-a",
      pairingId: "pairing-a",
      roundNumber: 1,
      room: "Courtroom 1",
      position: "PRESIDING",
      status: "submitted",
      ballotStatus: "SUBMITTED",
      ballotSubmitted: true,
    },
  ],
} as const;

function judgeWithAssignment(
  accessStatus: AdminJudge["accessStatus"],
  assignment: AdminJudge["assignments"][number]
): AdminJudge {
  return {
    ...judge,
    accessStatus,
    assignments: [assignment],
  };
}

const authenticated = {
  authenticated: true,
  user: { id: "admin-a" },
  csrfToken: "csrf-token",
};

test("Judge directory client accepts only the minimized authoritative projection", async () => {
  const fetcher = queuedFetch(json([judge]));
  // A missing deletion flag fails closed to "not deletable".
  assert.deepEqual(
    await loadAdminJudges("tournament/a", fetcher.implementation),
    { kind: "SUCCESS", judges: [{ ...judge, deletable: false }] }
  );
  assert.equal(fetcher.calls[0].input, "/api/judges?tournamentId=tournament%2Fa");
  assert.equal(fetcher.calls[0].init?.cache, "no-store");
  assert.equal(fetcher.calls[0].init?.credentials, "same-origin");

  for (const invalid of [
    [{ ...judge, accessStatus: "SUPERADMIN" }],
    [{ ...judge, assignments: [{ ...judge.assignments[0], position: "CHAIR" }] }],
    [{ ...judge, verifiedAccountEmail: 42 }],
    [{ ...judge, deletable: "yes" }],
    { judges: [judge] },
  ]) {
    assert.deepEqual(
      await loadAdminJudges(
        "tournament-a",
        queuedFetch(json(invalid)).implementation
      ),
      { kind: "UNAVAILABLE" }
    );
  }
});

test("Judge assignment presentation distinguishes counted, unfinished, and actionable states", () => {
  const base = judge.assignments[0];
  const submitted = judgeWithAssignment("REVOKED", base);
  assert.deepEqual(describeAdminJudgeAssignment(submitted, base), {
    label: "Submitted · counted",
    needsAttention: false,
    canRemove: false,
    canReactivate: false,
    needsBallotReview: false,
  });
  assert.equal(adminJudgeNeedsAttention(submitted), false);

  const revokedDraftAssignment = {
    ...base,
    status: "membership_revoked",
    ballotStatus: "DRAFT" as const,
    ballotSubmitted: false,
  };
  const revokedDraft = judgeWithAssignment("REVOKED", revokedDraftAssignment);
  assert.deepEqual(
    describeAdminJudgeAssignment(revokedDraft, revokedDraftAssignment),
    {
      label: "Draft saved · not counted · manual review required",
      needsAttention: true,
      canRemove: false,
      canReactivate: false,
      needsBallotReview: true,
    }
  );
  assert.equal(adminJudgeNeedsAttention(revokedDraft), true);

  const reopenedAssignment = {
    ...revokedDraftAssignment,
    ballotStatus: "REOPENED" as const,
  };
  const reopened = judgeWithAssignment("REVOKED", reopenedAssignment);
  assert.equal(
    describeAdminJudgeAssignment(reopened, reopenedAssignment).label,
    "Reopened · not counted · manual review required"
  );
  assert.equal(adminJudgeNeedsAttention(reopened), true);

  const restored = judgeWithAssignment("ACTIVE", revokedDraftAssignment);
  assert.equal(
    describeAdminJudgeAssignment(restored, revokedDraftAssignment).canReactivate,
    true
  );
  assert.equal(adminJudgeNeedsAttention(restored), true);

  const removableAssignment = {
    ...base,
    status: "membership_revoked",
    ballotStatus: null,
    ballotSubmitted: null,
  };
  const removable = judgeWithAssignment("REVOKED", removableAssignment);
  const removableState = describeAdminJudgeAssignment(
    removable,
    removableAssignment
  );
  assert.equal(removableState.canRemove, true);
  assert.match(removableState.label, /removed to free this position/);

  const inconsistentSubmitted = {
    ...base,
    ballotSubmitted: false,
  };
  const inconsistent = judgeWithAssignment("REVOKED", inconsistentSubmitted);
  assert.equal(adminJudgeNeedsAttention(inconsistent), true);
  assert.equal(
    describeAdminJudgeAssignment(inconsistent, inconsistentSubmitted).label,
    "Submitted Ballot data needs review"
  );
});

test("Judge directory keeps authentication, scope, and infrastructure failures bounded", async () => {
  assert.deepEqual(
    await loadAdminJudges(
      "tournament-a",
      queuedFetch(json({}, 401)).implementation
    ),
    { kind: "ANONYMOUS" }
  );
  assert.deepEqual(
    await loadAdminJudges(
      "tournament-a",
      queuedFetch(json({}, 403)).implementation
    ),
    { kind: "FORBIDDEN" }
  );
  assert.deepEqual(
    await loadAdminJudges(
      "tournament-a",
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("Judge mutations distinguish missing resources from lost ADMIN authority", async () => {
  const missing = queuedFetch(
    json(authenticated),
    json({ error: "RESOURCE_NOT_FOUND" }, 404)
  );
  assert.deepEqual(
    await reactivateAdminJudgeAssignment(
      "missing-assignment",
      missing.implementation
    ),
    { kind: "NOT_FOUND" }
  );

  const forbidden = queuedFetch(json(authenticated), json({}, 403));
  assert.deepEqual(
    await reactivateAdminJudgeAssignment(
      "assignment-a",
      forbidden.implementation
    ),
    { kind: "FORBIDDEN" }
  );
});

test("Judge invitation and revocation mutations use fresh Session CSRF context", async () => {
  const invitation = queuedFetch(
    json(authenticated),
    json({ invited: true, deliveryAccepted: true }, 201)
  );
  assert.deepEqual(
    await inviteAdminJudge(
      {
        tournamentId: "tournament-a",
        name: "Judge Rivera",
        email: "judge@example.test",
      },
      invitation.implementation
    ),
    { kind: "SUCCESS", deliveryAccepted: true }
  );
  assert.equal(invitation.calls[0].input, "/api/auth/me");
  assert.equal(invitation.calls[1].input, "/api/judges");
  assert.equal(invitation.calls[1].init?.method, "POST");
  assert.equal(
    new Headers(invitation.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-token"
  );

  for (const operation of [
    (fetcher: typeof fetch) =>
      sendAdminJudgeInvitation(
        { tournamentId: "tournament-a", judgeId: "judge-a" },
        fetcher
      ),
    (fetcher: typeof fetch) =>
      resendAdminJudgeInvitation(
        { tournamentId: "tournament-a", judgeId: "judge-a" },
        fetcher
      ),
    (fetcher: typeof fetch) =>
      revokeAdminJudgeInvitation(
        {
          tournamentId: "tournament-a",
          judgeId: "judge-a",
          reason: "No longer attending",
        },
        fetcher
      ),
    (fetcher: typeof fetch) =>
      restoreAdminJudgeAccess(
        { tournamentId: "tournament-a", judgeId: "judge-a" },
        fetcher
      ),
    (fetcher: typeof fetch) =>
      revokeAdminJudgeAccess(
        { tournamentId: "tournament-a", judgeId: "judge-a" },
        fetcher
      ),
    (fetcher: typeof fetch) =>
      deleteAdminJudge(
        { tournamentId: "tournament-a", judgeId: "judge-a" },
        fetcher
      ),
  ]) {
    const fetcher = queuedFetch(json(authenticated), json({ revoked: true }));
    assert.equal((await operation(fetcher.implementation)).kind, "SUCCESS");
    assert.equal(fetcher.calls[1].init?.method, "PATCH");
    assert.equal(
      new Headers(fetcher.calls[1].init?.headers).get("x-numt-csrf"),
      "csrf-token"
    );
  }
});

test("Judge assignment mutations use the existing CSRF-protected route", async () => {
  const assigned = queuedFetch(json(authenticated), json({ assignment: {} }, 201));
  assert.deepEqual(
    await assignAdminJudge(
      {
        judgeId: "judge-a",
        pairingId: "pairing-a",
        position: "PRESIDING",
      },
      assigned.implementation
    ),
    { kind: "SUCCESS" }
  );
  assert.equal(assigned.calls[1].input, "/api/judge-assignments");
  assert.equal(assigned.calls[1].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(assigned.calls[1].init?.body)), {
    judgeId: "judge-a",
    pairingId: "pairing-a",
    position: "PRESIDING",
  });

  const removed = queuedFetch(json(authenticated), json({ deleted: true }));
  assert.deepEqual(
    await removeAdminJudgeAssignment(
      "assignment-a",
      removed.implementation
    ),
    { kind: "SUCCESS" }
  );
  assert.equal(removed.calls[1].input, "/api/judge-assignments");
  assert.equal(removed.calls[1].init?.method, "DELETE");
  assert.deepEqual(JSON.parse(String(removed.calls[1].init?.body)), {
    assignmentId: "assignment-a",
  });

  const reactivated = queuedFetch(
    json(authenticated),
    json({ reactivated: true })
  );
  assert.deepEqual(
    await reactivateAdminJudgeAssignment(
      "assignment-a",
      reactivated.implementation
    ),
    { kind: "SUCCESS" }
  );
  assert.equal(reactivated.calls[1].input, "/api/judge-assignments");
  assert.equal(reactivated.calls[1].init?.method, "PATCH");
});

test("Judges workspace uses authorized tournament context and exposes no legacy authority", () => {
  const page = readFileSync("app/judges/page.tsx", "utf8");
  const roster = readFileSync("components/judge-roster.tsx", "utf8");
  const dialog = readFileSync("components/judge-invitation-dialog.tsx", "utf8");
  const presentation = readFileSync(
    "lib/authorization/admin-judges-presentation.ts",
    "utf8"
  );
  const admin = readFileSync("app/admin/page.tsx", "utf8");
  const workspace = [page, roster, dialog, presentation].join("\n");

  assert.match(page, /TournamentOperationsShell/);
  assert.match(page, /loadAdminDashboard/);
  assert.match(page, /selectAuthorizedAdminTournament/);
  assert.match(page, /loadAdminJudges/);
  assert.match(page, /JudgeRoster/);
  assert.match(page, /JudgeInvitationDialog/);
  assert.match(roster, /Verified account email/);
  assert.match(roster, /Contact email · not verified/);
  assert.match(presentation, /Not invited/);
  assert.match(presentation, /describeAdminJudgeAssignment/);
  assert.match(presentation, /adminJudgeNeedsAttention/);
  assert.match(roster, /Restore access/);
  assert.match(dialog, /must verify this email address/);
  assert.match(presentation, /OPERATION_CONFLICT/);
  assert.match(page, /OperationNotice/);
  assert.match(roster, /Send invitation/);
  assert.match(roster, /Resend invitation/);
  assert.match(page, /Search Judges/);
  assert.match(page, /Historical Ballots, scores, comments, and revisions/);
  assert.match(page, /pageState\.tournaments\.length > 1/);
  assert.match(page, /<dialog/);
  assert.match(dialog, /<dialog/);
  assert.match(admin, /href: "\/judges"/);
  assert.doesNotMatch(workspace, /numtAccount|accessCode|\/api\/login/);
  assert.doesNotMatch(workspace, /needs reassignment/);
  assert.doesNotMatch(workspace, /eligible for removal or reassignment/);
  assert.doesNotMatch(page, /noticeRef/);
  assert.doesNotMatch(
    workspace,
    /<h[1-6][^>]*className="[^"]*(?:uppercase|tracking-\[)/i
  );
});

test("Judges manages access only; per-pairing assignment lives exclusively in Pairings", () => {
  const judgesWorkspace = [
    readFileSync("app/judges/page.tsx", "utf8"),
    readFileSync("components/judge-roster.tsx", "utf8"),
    readFileSync("components/judge-invitation-dialog.tsx", "utf8"),
  ].join("\n");
  const pairings = readFileSync("app/pairings/page.tsx", "utf8");
  const assignmentPanel = readFileSync(
    "components/pairing-judge-assignments.tsx",
    "utf8"
  );

  // Judges no longer renders or calls any assignment mutation.
  assert.doesNotMatch(judgesWorkspace, /Pairing assignments/);
  assert.doesNotMatch(
    judgesWorkspace,
    /assignAdminJudge|removeAdminJudgeAssignment|reactivateAdminJudgeAssignment/
  );
  assert.doesNotMatch(judgesWorkspace, /loadAdminPairings|PairingJudgeAssignments/);
  assert.doesNotMatch(judgesWorkspace, /selectedRound|name: "Round"/);
  assert.match(judgesWorkspace, /View in Pairings/);

  // Pairings is the single home of Presiding and Scoring assignment.
  assert.match(pairings, /PairingJudgeAssignments/);
  assert.match(pairings, /loadAdminJudges/);
  assert.match(assignmentPanel, /assignAdminJudge/);
  assert.match(assignmentPanel, /removeAdminJudgeAssignment/);
  assert.match(assignmentPanel, /reactivateAdminJudgeAssignment/);
  assert.match(assignmentPanel, /judgeEligibleForPairing/);
  assert.match(assignmentPanel, /Reactivate assignment/);
  assert.match(assignmentPanel, /Open Ballot Review/);
  assert.match(assignmentPanel, /<dialog/);

  // Exactly one assignment UI implementation exists in the application.
  for (const file of ["app/judges/page.tsx", "app/pairings/page.tsx", "app/courtrooms/page.tsx"]) {
    assert.doesNotMatch(
      readFileSync(file, "utf8"),
      /assignAdminJudge\(/,
      `${file} must use the shared Pairing assignment component`
    );
  }
});

test("revoked-Judge contingency preserves history and prevents duplicate counting", () => {
  const runbook = readFileSync(
    "docs/operations/revoked-judge-paper-ballot-contingency.md",
    "utf8"
  );

  assert.match(runbook, /Open \*\*Ballot Review\*\*/);
  assert.match(runbook, /already \*\*SUBMITTED\*\* and counted, stop/);
  assert.match(runbook, /Unsubmitted Draft/);
  assert.match(runbook, /Previously submitted Ballot that is REOPENED/);
  assert.match(runbook, /Revoked assignment without a Ballot/);
  assert.match(runbook, /counts exactly once/);
  assert.match(runbook, /cannot currently delete or exclude/);
  assert.match(runbook, /two people independently reconcile/);
  assert.match(runbook, /Both reviewers must confirm/);
  assert.match(runbook, /exact tournament, round, Pairing, Judge metadata/);
  assert.match(runbook, /does not provide the relational JudgeAssignment ownership/);
  assert.match(runbook, /cannot automatically identify every duplicate replacement/);
  assert.match(runbook, /Never combine reactivation and a replacement paper Ballot/);
});

test("Judge directory client carries the server deletion flag and Delete Judge sends one exact action", async () => {
  const pending = {
    ...judge,
    id: "cmwgydttu000108l2zp2k865t",
    name: "Henry",
    verifiedAccountEmail: null,
    identityStatus: "PENDING",
    invitationStatus: "REVOKED",
    accessStatus: "PENDING",
    assignments: [],
    deletable: true,
  } as const;
  const loaded = await loadAdminJudges(
    "tournament-a",
    queuedFetch(json([pending, { ...judge, deletable: false }])).implementation
  );
  assert.equal(loaded.kind, "SUCCESS");
  assert.deepEqual(
    loaded.kind === "SUCCESS" ? loaded.judges.map(({ deletable }) => deletable) : [],
    [true, false]
  );

  const fetcher = queuedFetch(json(authenticated), json({ deleted: true }));
  assert.deepEqual(
    await deleteAdminJudge(
      { tournamentId: "tournament-a", judgeId: pending.id },
      fetcher.implementation
    ),
    { kind: "SUCCESS" }
  );
  assert.equal(fetcher.calls[1].input, "/api/judges");
  assert.equal(fetcher.calls[1].init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(fetcher.calls[1].init?.body)), {
    action: "DELETE_JUDGE",
    tournamentId: "tournament-a",
    judgeId: pending.id,
  });

  const refused = queuedFetch(
    json(authenticated),
    json({ error: "JUDGE_NOT_DELETABLE" }, 409)
  );
  assert.deepEqual(
    await deleteAdminJudge(
      { tournamentId: "tournament-a", judgeId: "judge-a" },
      refused.implementation
    ),
    { kind: "INVALID", error: "JUDGE_NOT_DELETABLE" }
  );
});

test("Judges page confirms deletion with the Judge name and invitation email", () => {
  const page = readFileSync("app/judges/page.tsx", "utf8");
  assert.match(page, /"Delete Judge\?"/);
  assert.match(page, /data-testid="delete-judge-name"/);
  assert.match(page, /data-testid="delete-judge-email"/);
  assert.match(page, /judgeDeletionEmail\(confirmation\.judge\)/);
  assert.match(page, /deleteAdminJudge\(input\)/);
  assert.match(page, /cannot be undone/);
});
