import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import BallotSubmittedConfirmation from "../components/ballot-submitted-confirmation";

const read = (path: string) => readFileSync(path, "utf8");

test("the invitation page offers one Back to Home control in the upper left", () => {
  const source = read("app/activate/page.tsx");
  const header = source.slice(source.indexOf("<header"), source.indexOf("</header>"));
  // The back control is the header's first item and returns to the authorized home router.
  assert.ok(header.indexOf('href="/"') < header.indexOf("<TrialTabBrand"));
  assert.match(header, /<span aria-hidden="true" className="text-base leading-none">\s*←\s*<\/span>\s*Back to Home/u);
  assert.match(header, /min-h-11/u);
  assert.match(header, /focus-visible:outline-2/u);
  assert.doesNotMatch(header, /Dashboard|\/admin|\/judge/u);
  // The old bare "Home" link is gone; only one link in the header leaves the page.
  assert.equal(header.match(/<Link\b/gu)?.length, 1);
  assert.match(header, /flex-wrap/u);
});

test("invitation validation and activation calls are untouched by the navigation change", () => {
  const source = read("app/activate/page.tsx");
  for (const call of [
    "previewActivationInvitation(",
    "acceptJudgeInvitation(",
    "claimActivationForAuthenticatedUser(",
    "requestAccountEstablishmentCode(",
    "completeAccountEstablishment(",
  ]) {
    assert.ok(source.includes(call), call);
  }
});

test("the Ballot success panel is accessible, decorative motion is hidden from assistive tech", () => {
  const markup = renderToStaticMarkup(
    createElement(BallotSubmittedConfirmation, { animate: true })
  );
  assert.match(markup, /Ballot Submitted Successfully/u);
  assert.match(markup, /Your Ballot was saved and is now locked\./u);
  assert.match(markup, /tabindex="-1"/u);
  assert.match(markup, /data-notice-kind="SUCCESS"/u);
  assert.match(markup, /data-animate="true"/u);
  // Burst and check icon are decorative.
  assert.match(markup, /aria-hidden="true" class="trialtab-ballot-success-burst/u);
  assert.match(markup, /aria-hidden="true" class="trialtab-ballot-success-badge/u);
  assert.equal(markup.match(/trialtab-ballot-success-piece/gu)?.length, 14);
  // No randomness: two renders are identical, so hydration and re-renders never differ.
  assert.equal(
    markup,
    renderToStaticMarkup(createElement(BallotSubmittedConfirmation, { animate: true }))
  );

  const still = renderToStaticMarkup(
    createElement(BallotSubmittedConfirmation, { animate: false })
  );
  assert.match(still, /data-animate="false"/u);
  assert.match(still, /Ballot Submitted Successfully/u);
});

test("the success motion is short, restrained, and disabled for reduced motion", () => {
  const css = read("app/globals.css");
  const durations = [...css.matchAll(/animation: trialtab-success-[a-z]+ (\d+)ms/gu)].map((match) =>
    Number(match[1])
  );
  assert.ok(durations.length >= 3);
  assert.ok(Math.max(...durations) <= 1200, `longest animation ${Math.max(...durations)}ms`);
  assert.doesNotMatch(css, /infinite/u);

  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.trialtab-ballot-success-badge \{\s*animation: none;/u);
  assert.match(reduced, /\.trialtab-ballot-success-check \{\s*animation: none;\s*stroke-dashoffset: 0;/u);
  assert.match(reduced, /\.trialtab-ballot-success-burst \{\s*display: none;/u);
});

test("the Judge Portal celebrates only a server-confirmed SUBMITTED Ballot, once per revision", () => {
  const source = read("app/judge/judge-portal.tsx");
  const submit = source.slice(
    source.indexOf("async function confirmSubmission()"),
    source.indexOf("async function refreshSelectedBallot()")
  );
  const success = submit.indexOf("submission: { key: submissionKey, animate }");
  assert.ok(success > 0);
  // Every failure path returns before the success state is set.
  assert.ok(submit.indexOf('if (result.kind !== "OK") {') < success);
  assert.ok(submit.indexOf('if (result.kind === "FORBIDDEN") {') < success);
  assert.ok(submit.indexOf('if (result.kind === "AUTHENTICATION_REQUIRED") {') < success);
  assert.ok(submit.indexOf("if (!isCurrentEditorRequest(generation, pairingId)) return;") < success);
  assert.match(submit, /if \(result\.ballot\.lifecycleStatus !== "SUBMITTED"\) \{/u);
  assert.match(submit, /const submissionKey = `\$\{result\.ballot\.id\}:\$\{result\.revisionNumber\}`;/u);
  assert.match(submit, /const animate = !celebratedSubmissions\.current\.has\(submissionKey\);/u);
  // The panel is keyed by the submission, so re-renders never replay it.
  assert.match(source, /<BallotSubmittedConfirmation\s+key=\{notice\.submission\.key\}/u);
  // It renders inside the existing polite live region.
  const live = source.indexOf('aria-live="polite"\n                            aria-atomic="true"');
  assert.ok(live > 0 && live < source.indexOf("<BallotSubmittedConfirmation"));
  // The submission request itself is unchanged.
  assert.match(source, /const result = await submitJudgeBallot\(\{\s*ballotId,\s*expectedRevisionNumber,\s*content: content\.content,\s*\}\);/u);
});
