import assert from "node:assert/strict";
import test from "node:test";

import { parseStrictJson } from "../lib/reconciliation/strict-json";

test("valid JSON is read into prototype-free objects", () => {
  const result = parseStrictJson('{"a":[1,-2.5e3,true,false,null,"x\\u00e9\\n"],"b":{"c":"d"}}');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const value = result.value as Record<string, unknown>;
  assert.deepEqual(JSON.parse(JSON.stringify(value)), {
    a: [1, -2500, true, false, null, "xé\n"],
    b: { c: "d" },
  });
  assert.equal(Object.getPrototypeOf(value), null);
});

test("prototype-polluting keys are rejected anywhere in the document", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    for (const text of [
      `{"${key}":{}}`,
      `{"teams":[{"${key}":1}]}`,
      `{"a":{"b":{"${key}":"x"}}}`,
      `{"\\u005f_proto__":1}`.replace("\\u005f_proto__", key === "__proto__" ? "\\u005f_proto__" : key),
    ]) {
      const result = parseStrictJson(text);
      assert.equal(result.ok, false, text);
    }
  }
  assert.equal(parseStrictJson('{"name":"__proto__"}').ok, true, "values may contain any text");
});

test("duplicate keys are rejected instead of silently overwritten", () => {
  assert.equal(parseStrictJson('{"value":8,"value":9}').ok, false);
  assert.equal(parseStrictJson('{"a":{"x":1,"x":1}}').ok, false);
  assert.equal(parseStrictJson('{"a":1,"b":{"a":2}}').ok, true);
});

test("nesting depth and document size are bounded", () => {
  assert.equal(parseStrictJson("[".repeat(11) + "]".repeat(11), { maximumDepth: 10 }).ok, false);
  assert.equal(parseStrictJson("[".repeat(10) + "]".repeat(10), { maximumDepth: 10 }).ok, true);
  assert.equal(parseStrictJson(`"${"x".repeat(100)}"`, { maximumLength: 50 }).ok, false);
});

test("malformed JSON is rejected", () => {
  for (const text of [
    "",
    "{",
    '{"a":1,}',
    "[1,]",
    "{'a':1}",
    '{"a":01}',
    '{"a":1} trailing',
    '{"a":NaN}',
    '{"a":"\\x41"}',
    '{"a":"line\nbreak"}',
    "1e999",
  ]) {
    assert.equal(parseStrictJson(text).ok, false, JSON.stringify(text));
  }
});
