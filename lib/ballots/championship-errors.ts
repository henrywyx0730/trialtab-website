export type ChampionshipOperation = "LOAD" | "SAVE_FINALISTS" | "SAVE_BALLOT";

// Plain-language Championship messages; API error codes are never shown.
export function championshipErrorMessage(
  error: unknown,
  operation: ChampionshipOperation,
  status?: number
) {
  if (error === "AUTHENTICATION_REQUIRED" || status === 401) {
    return "Your Session expired. Sign in again before continuing.";
  }
  if (error === "REQUEST_REJECTED") {
    return "TrialTab rejected this request's security verification. Refresh the page before trying again.";
  }
  if (error === "FORBIDDEN" || status === 403) {
    return "This tournament is unavailable or your ADMIN access has changed.";
  }
  if (error === "CHAMPIONSHIP_CONFLICT") {
    return "This tournament has more than one championship pairing, so TrialTab will not show or change a championship result. Contact TrialTab support before entering championship ballots.";
  }
  if (error === "CONCURRENT_MODIFICATION") {
    return operation === "SAVE_BALLOT"
      ? "This championship ballot changed after it loaded. Reload before correcting it."
      : "The championship changed while it was being saved. Reload and try again.";
  }
  if (error === "MUTATION_CONFLICT" && operation === "SAVE_FINALISTS") {
    return "The finalists cannot change after championship ballots are saved.";
  }
  if (error === "DUPLICATE_JUDGE_BALLOT") {
    return "This championship round already has a saved ballot from this Judge, so it was not saved again. Reload the page to see it, and correct that ballot if it needs changes.";
  }
  if (error === "INVALID_SCORING") {
    return "Complete every score with a whole number from 0 to 10.";
  }
  if (error === "REASON_REQUIRED") {
    return "Enter a correction reason before saving a change to a saved ballot.";
  }
  if (error === "INVALID_REQUEST" || error === "INVALID_INPUT") {
    return operation === "SAVE_FINALISTS"
      ? "Choose two different finalist teams from this tournament."
      : "Check the championship ballot details and try again.";
  }
  if (error === "RESOURCE_NOT_FOUND" || error === "BALLOT_NOT_FOUND") {
    return "This championship record no longer exists. Reload the page.";
  }
  if (operation === "LOAD") {
    return "TrialTab could not load the championship round. Try again.";
  }
  return operation === "SAVE_FINALISTS"
    ? "TrialTab could not save the championship pairing. Try again."
    : "TrialTab could not confirm this championship ballot was saved. Reload the page to check before saving it again.";
}
