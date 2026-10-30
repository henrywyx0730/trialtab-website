// A strict JSON reader for untrusted reconciliation files.
//
// JSON.parse silently keeps the last of duplicate keys, accepts unbounded
// nesting, and produces objects whose "__proto__", "constructor", or
// "prototype" keys can confuse later lookups. This reader rejects all three
// and returns prototype-free objects. Browser-safe and dependency-free.

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type StrictJsonResult =
  | Readonly<{ ok: true; value: unknown }>
  | Readonly<{ ok: false; error: string }>;

class StrictJsonError extends Error {}

export function parseStrictJson(
  text: string,
  options: Readonly<{ maximumDepth?: number; maximumLength?: number }> = {}
): StrictJsonResult {
  const maximumDepth = options.maximumDepth ?? 12;
  const maximumLength = options.maximumLength ?? 6 * 1024 * 1024;
  if (typeof text !== "string" || text.length > maximumLength) {
    return { ok: false, error: "The file is too large." };
  }
  let index = 0;

  const fail = (message: string): never => {
    throw new StrictJsonError(`${message} (character ${index + 1}).`);
  };

  const skipWhitespace = () => {
    while (index < text.length && " \t\n\r".includes(text[index])) index += 1;
  };

  const readString = () => {
    if (text[index] !== '"') fail("Expected text in double quotes");
    index += 1;
    let result = "";
    while (index < text.length) {
      const character = text[index];
      if (character === '"') {
        index += 1;
        return result;
      }
      if (character === "\\") {
        const escape = text[index + 1];
        const simple: Record<string, string> = {
          '"': '"',
          "\\": "\\",
          "/": "/",
          b: "\b",
          f: "\f",
          n: "\n",
          r: "\r",
          t: "\t",
        };
        if (escape === "u") {
          const hex = text.slice(index + 2, index + 6);
          if (!/^[0-9a-fA-F]{4}$/u.test(hex)) fail("Invalid Unicode escape");
          result += String.fromCharCode(Number.parseInt(hex, 16));
          index += 6;
        } else if (escape !== undefined && Object.hasOwn(simple, escape)) {
          result += simple[escape];
          index += 2;
        } else {
          fail("Invalid escape sequence");
        }
        continue;
      }
      if (character.charCodeAt(0) < 0x20) fail("Unescaped control character in text");
      result += character;
      index += 1;
    }
    return fail("Unterminated text");
  };

  const readNumber = () => {
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(text.slice(index));
    if (!match) fail("Invalid number");
    index += match![0].length;
    const value = Number(match![0]);
    if (!Number.isFinite(value)) fail("Number out of range");
    return value;
  };

  const readLiteral = (literal: string, value: unknown) => {
    if (text.startsWith(literal, index)) {
      index += literal.length;
      return value;
    }
    return fail("Unexpected value");
  };

  const readValue = (depth: number): unknown => {
    skipWhitespace();
    const character = text[index];
    if (character === "{" || character === "[") {
      if (depth >= maximumDepth) fail("The file is nested too deeply");
    }
    if (character === "{") {
      index += 1;
      const object: Record<string, unknown> = Object.create(null);
      skipWhitespace();
      if (text[index] === "}") {
        index += 1;
        return object;
      }
      while (true) {
        skipWhitespace();
        const key = readString();
        if (FORBIDDEN_KEYS.has(key)) fail(`The key "${key}" is not allowed`);
        if (Object.hasOwn(object, key)) fail(`The key "${key}" appears more than once`);
        skipWhitespace();
        if (text[index] !== ":") fail("Expected a colon");
        index += 1;
        object[key] = readValue(depth + 1);
        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "}") {
          index += 1;
          return object;
        }
        fail("Expected a comma or closing brace");
      }
    }
    if (character === "[") {
      index += 1;
      const array: unknown[] = [];
      skipWhitespace();
      if (text[index] === "]") {
        index += 1;
        return array;
      }
      while (true) {
        array.push(readValue(depth + 1));
        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "]") {
          index += 1;
          return array;
        }
        fail("Expected a comma or closing bracket");
      }
    }
    if (character === '"') return readString();
    if (character === "-" || (character >= "0" && character <= "9")) return readNumber();
    if (character === "t") return readLiteral("true", true);
    if (character === "f") return readLiteral("false", false);
    if (character === "n") return readLiteral("null", null);
    return fail("Unexpected character");
  };

  try {
    const value = readValue(0);
    skipWhitespace();
    if (index !== text.length) fail("Unexpected content after the document");
    return { ok: true, value };
  } catch (error) {
    if (error instanceof StrictJsonError) return { ok: false, error: error.message };
    return { ok: false, error: "The file is not valid JSON." };
  }
}
