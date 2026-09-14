import assert from "node:assert/strict";
import test from "node:test";

import {
  InvalidAuthenticationEmailError,
  normalizeAuthenticationEmail,
} from "../lib/identity/user-email";

test("normalizes authentication email case while preserving display form", () => {
  assert.deepEqual(
    normalizeAuthenticationEmail(" \tHenry.Wu+numt@EXAMPLE.COM\t "),
    {
      displayEmail: "Henry.Wu+numt@EXAMPLE.COM",
      normalizedEmail: "henry.wu+numt@example.com",
    }
  );

  assert.deepEqual(normalizeAuthenticationEmail("USER@EXAMPLE.COM"), {
    displayEmail: "USER@EXAMPLE.COM",
    normalizedEmail: "user@example.com",
  });
});

test("preserves plus aliases and dots as distinct authentication identifiers", () => {
  const plusOne = normalizeAuthenticationEmail("user+one@example.com");
  const plusTwo = normalizeAuthenticationEmail("user+two@example.com");
  const dotted = normalizeAuthenticationEmail("first.last@example.com");
  const undotted = normalizeAuthenticationEmail("firstlast@example.com");

  assert.notEqual(plusOne.normalizedEmail, plusTwo.normalizedEmail);
  assert.notEqual(dotted.normalizedEmail, undotted.normalizedEmail);
  assert.equal(plusOne.normalizedEmail, "user+one@example.com");
  assert.equal(dotted.normalizedEmail, "first.last@example.com");
});

test("normalizes supported IDN domains to lowercase ASCII", () => {
  assert.deepEqual(normalizeAuthenticationEmail("User@BÜCHER.example"), {
    displayEmail: "User@BÜCHER.example",
    normalizedEmail: "user@xn--bcher-kva.example",
  });
});

test("rejects malformed or unsupported authentication email input", () => {
  const invalidEmails = [
    "",
    "   ",
    "user.example.com",
    "@example.com",
    "user@",
    "user@example@com",
    "user\r\n@example.com",
    "user\u0000@example.com",
    "usér@example.com",
    ".user@example.com",
    "user.@example.com",
    "user..name@example.com",
    "user name@example.com",
    "user@-example.com",
    "user@example-.com",
    "user@example..com",
    "user@example.com.",
    "user@exa_mple.com",
    "user@example/com",
    "user@example\\com",
    "user@example?com",
    "user@example#com",
    "user@127.1",
    "user@0177.0.0.1",
    "user@0x7f.1",
    "user@127.0.0.1",
  ];

  for (const email of invalidEmails) {
    assert.throws(
      () => normalizeAuthenticationEmail(email),
      InvalidAuthenticationEmailError,
      `expected ${JSON.stringify(email)} to be rejected`
    );
  }
});
