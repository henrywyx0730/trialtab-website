export type BallotReviewOperation = "DELETE" | "REOPEN";

export type BallotReviewProvenance =
  | "HISTORICAL_UNATTRIBUTED"
  | "ADMIN_PAPER"
  | "JUDGE_ONLINE";

export type BallotReviewLifecycleStatus = "DRAFT" | "SUBMITTED" | "REOPENED";

export function ballotReviewSourceLabel(provenance: BallotReviewProvenance) {
  if (provenance === "JUDGE_ONLINE") return "Online";
  if (provenance === "ADMIN_PAPER") return "Paper";
  return "Historical";
}

export function ballotReviewLifecycleLabel(input: {
  lifecycleStatus: BallotReviewLifecycleStatus;
  submitted: boolean;
}) {
  if (input.lifecycleStatus === "SUBMITTED" && input.submitted) {
    return "Submitted · counted";
  }
  if (input.lifecycleStatus === "REOPENED" && !input.submitted) {
    return "Reopened · not counted";
  }
  if (input.lifecycleStatus === "DRAFT" && !input.submitted) {
    return "Draft · not counted";
  }
  return "Review required";
}

export function ballotReviewCanDelete(input: {
  lifecycleStatus: BallotReviewLifecycleStatus;
  submitted: boolean;
  revisionNumber: number;
}) {
  return (
    input.lifecycleStatus === "DRAFT" &&
    !input.submitted &&
    input.revisionNumber === 0
  );
}

export function ballotReviewErrorMessage(
  error: unknown,
  operation: BallotReviewOperation,
  status?: number
) {
  if (error === "AUTHENTICATION_REQUIRED" || status === 401) {
    return "Your Session expired. Sign in again before changing this Ballot.";
  }
  if (error === "REQUEST_REJECTED") {
    return "TrialTab rejected this request's security verification. Refresh the page before trying again.";
  }
  if (error === "FORBIDDEN" || status === 403) {
    return "Your account is no longer authorized to change this Ballot.";
  }
  if (error === "COMMITTED_HISTORY") {
    return "This Ballot has committed scoring or audit history and cannot be deleted through TrialTab. Do not retry deletion or enter replacement scoring without completing the documented reconciliation procedure.";
  }
  if (error === "CONCURRENT_MODIFICATION") {
    return "This Ballot changed after the list loaded. Reload before trying again.";
  }
  if (error === "INVALID_TRANSITION") {
    return operation === "REOPEN"
      ? "This Ballot cannot be reopened in its current state. It may already be reopened or no longer have an active assigned Judge. Reload Ballot Review before deciding what to do next."
      : "This Ballot cannot be deleted because its lifecycle or permanent audit history requires it to be preserved.";
  }
  if (error === "BALLOT_NOT_FOUND" || error === "RESOURCE_NOT_FOUND") {
    return "This Ballot is no longer available. Reload Ballot Review.";
  }
  if (error === "MUTATION_CONFLICT" || status === 409) {
    return "This Ballot changed during the operation. Reload Ballot Review before deciding what to do next.";
  }
  if (error === "SERVICE_UNAVAILABLE" || status === 503) {
    return "TrialTab could not verify or save this operation. No success was recorded. Try again after the service recovers.";
  }
  return operation === "REOPEN"
    ? "TrialTab could not reopen this Ballot. Try again."
    : "TrialTab could not delete this Ballot. Try again.";
}
