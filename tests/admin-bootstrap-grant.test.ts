import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalizeAdminBootstrapSelector,
  computeAdminBootstrapSelectorVerifier,
  generateAdminBootstrapSelector,
} from "../lib/identity/admin-bootstrap";

test("admin bootstrap selectors are canonical 256-bit bearer references", () => {
  const selectors = new Set(
    Array.from({ length: 32 }, () => generateAdminBootstrapSelector())
  );

  assert.equal(selectors.size, 32);
  for (const selector of selectors) {
    assert.match(selector, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(selector, "base64url").byteLength, 32);
    assert.equal(canonicalizeAdminBootstrapSelector(selector), selector);
  }
});

test("admin bootstrap selector verifiers are deterministic, separated, and non-recoverable", () => {
  const selector = Buffer.alloc(32, 17).toString("base64url");
  const otherSelector = Buffer.alloc(32, 18).toString("base64url");
  const verifier = computeAdminBootstrapSelectorVerifier(selector);

  assert.equal(verifier.byteLength, 32);
  assert.equal(
    verifier.toString("hex"),
    "383dfe0673813ebf0748727e379055d9721296009da2bc83f60f89911b4b1da5"
  );
  assert.deepEqual(computeAdminBootstrapSelectorVerifier(selector), verifier);
  assert.notDeepEqual(
    computeAdminBootstrapSelectorVerifier(otherSelector),
    verifier
  );
  assert.notDeepEqual(verifier, Buffer.from(selector, "base64url"));
  assert.doesNotMatch(verifier.toString("utf8"), new RegExp(selector));
});

test("malformed admin bootstrap selectors fail without echoing secret input", () => {
  for (const selector of [
    "",
    "short",
    `${"a".repeat(42)}+`,
    `${"a".repeat(43)}=`,
    "_".repeat(43),
  ]) {
    assert.throws(
      () => canonicalizeAdminBootstrapSelector(selector),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(
          `${error.message}\n${JSON.stringify(error)}`,
          new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") || "never")
        );
        return true;
      }
    );
  }
});
