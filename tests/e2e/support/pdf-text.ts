import { inflateSync } from "node:zlib";

// Minimal, dependency-free text extraction for PDFs produced by Chromium
// (page.pdf / Print → Save as PDF). It decodes Flate content streams and maps
// glyph codes through each font's ToUnicode CMap, which is exactly the text a
// PDF reader would let a recipient select, search, or copy. Tests always pair
// negative assertions (no score appears) with positive ones (every expected
// comment appears), so an extractor failure cannot pass silently.

type PdfObject = Readonly<{ dictionary: string; stream: Buffer | null }>;

function parseObjects(pdf: Buffer) {
  const text = pdf.toString("latin1");
  const objects = new Map<number, PdfObject>();
  const pattern = /(\d+)\s+0\s+obj\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const id = Number(match[1]);
    const start = match.index + match[0].length;
    const end = text.indexOf("endobj", start);
    if (end < 0) break;
    const body = text.slice(start, end);
    const streamAt = body.search(/\bstream\r?\n/);
    if (streamAt < 0) {
      objects.set(id, { dictionary: body, stream: null });
      continue;
    }
    const dictionary = body.slice(0, streamAt);
    const dataStart = start + streamAt + body.slice(streamAt).match(/^stream\r?\n/)![0].length;
    const lengthMatch = dictionary.match(/\/Length\s+(\d+)(?!\s+0\s+R)/);
    const dataEnd = lengthMatch
      ? dataStart + Number(lengthMatch[1])
      : text.lastIndexOf("endstream", end);
    let data = pdf.subarray(dataStart, dataEnd);
    if (/\/FlateDecode/.test(dictionary)) {
      try {
        data = inflateSync(data);
      } catch {
        data = Buffer.alloc(0);
      }
    }
    objects.set(id, { dictionary, stream: data });
    pattern.lastIndex = end;
  }
  return objects;
}

function reference(dictionary: string, key: string) {
  const match = dictionary.match(new RegExp(`/${key}\\s+(\\d+)\\s+0\\s+R`));
  return match ? Number(match[1]) : null;
}

// Returns the body of an inline dictionary value (<< ... >>) for a key, or the
// dictionary of the referenced object.
function dictionaryValue(objects: Map<number, PdfObject>, dictionary: string, key: string) {
  const at = dictionary.search(new RegExp(`/${key}\\s*<<`));
  if (at >= 0) {
    let depth = 0;
    let index = dictionary.indexOf("<<", at);
    const begin = index;
    while (index < dictionary.length) {
      if (dictionary.startsWith("<<", index)) {
        depth += 1;
        index += 2;
      } else if (dictionary.startsWith(">>", index)) {
        depth -= 1;
        index += 2;
        if (depth === 0) return dictionary.slice(begin, index);
      } else {
        index += 1;
      }
    }
  }
  const id = reference(dictionary, key);
  return id === null ? null : objects.get(id)?.dictionary ?? null;
}

function hexToBytes(hex: string) {
  const clean = hex.replace(/\s+/g, "");
  const padded = clean.length % 2 ? `${clean}0` : clean;
  return Buffer.from(padded, "hex");
}

function utf16(hex: string) {
  const bytes = hexToBytes(hex);
  let result = "";
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    result += String.fromCharCode(bytes.readUInt16BE(index));
  }
  return result;
}

type CMap = Readonly<{ map: Map<number, string>; codeLength: number }>;

function parseCMap(source: string): CMap {
  const map = new Map<number, string>();
  const codespace = source.match(/begincodespacerange\s*<([0-9A-Fa-f]+)>/);
  const codeLength = codespace ? codespace[1].length / 2 : 2;
  for (const block of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const entry of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) {
      map.set(parseInt(entry[1], 16), utf16(entry[2]));
    }
  }
  for (const block of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const ranges = block[1].matchAll(
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])/g
    );
    for (const range of ranges) {
      const low = parseInt(range[1], 16);
      const high = parseInt(range[2], 16);
      if (range[3].startsWith("[")) {
        const values = [...range[3].matchAll(/<([0-9A-Fa-f]*)>/g)].map((value) => utf16(value[1]));
        for (let code = low; code <= high; code += 1) {
          map.set(code, values[code - low] ?? "");
        }
      } else {
        const start = hexToBytes(range[3].slice(1, -1));
        for (let code = low; code <= high; code += 1) {
          const bytes = Buffer.from(start);
          bytes.writeUInt16BE(bytes.readUInt16BE(bytes.length - 2) + (code - low), bytes.length - 2);
          map.set(code, utf16(bytes.toString("hex")));
        }
      }
    }
  }
  return { map, codeLength };
}

function decodeString(bytes: Buffer, cmap: CMap | undefined) {
  if (!cmap) return bytes.toString("latin1");
  let result = "";
  for (let index = 0; index + cmap.codeLength <= bytes.length; index += cmap.codeLength) {
    const code = cmap.codeLength === 1 ? bytes[index] : bytes.readUInt16BE(index);
    result += cmap.map.get(code) ?? "";
  }
  return result;
}

function literalBytes(literal: string) {
  const out: number[] = [];
  for (let index = 0; index < literal.length; index += 1) {
    const char = literal[index];
    if (char !== "\\") {
      out.push(char.charCodeAt(0) & 0xff);
      continue;
    }
    const next = literal[++index];
    const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
    if (next in escapes) out.push(escapes[next]);
    else if (/[0-7]/.test(next)) {
      let octal = next;
      while (octal.length < 3 && /[0-7]/.test(literal[index + 1] ?? "")) octal += literal[++index];
      out.push(parseInt(octal, 8));
    }
  }
  return Buffer.from(out);
}

function contentText(content: string, fonts: Map<string, CMap | undefined>) {
  let font: CMap | undefined;
  let output = "";
  const tokens = content.matchAll(
    /\/([^\s/<>[\]()]+)\s+[-\d.]+\s+Tf|<([0-9A-Fa-f\s]*)>|\(((?:\\.|[^\\)])*)\)|\b(TJ|Tj|'|"|T\*|Td|TD|Tm|ET)\b/g
  );
  for (const token of tokens) {
    if (token[1] !== undefined) {
      font = fonts.get(token[1]);
    } else if (token[2] !== undefined) {
      output += decodeString(hexToBytes(token[2]), font);
    } else if (token[3] !== undefined) {
      output += decodeString(literalBytes(token[3]), font);
    } else if (token[4] && token[4] !== "TJ" && token[4] !== "Tj") {
      output += "\n";
    }
  }
  return output;
}

// Text of every page, in page order.
export function extractPdfPages(pdf: Buffer): string[] {
  const objects = parseObjects(pdf);
  const cmaps = new Map<number, CMap>();
  const pages: string[] = [];
  const pageIds = [...objects.entries()]
    .filter(([, object]) => /\/Type\s*\/Page\b(?!s)/.test(object.dictionary))
    .map(([id]) => id);
  // Page order follows the /Kids array of the page tree when present.
  const tree = [...objects.values()].find((object) => /\/Type\s*\/Pages\b/.test(object.dictionary));
  const kids = tree?.dictionary.match(/\/Kids\s*\[([^\]]*)\]/)?.[1];
  const ordered = kids
    ? [...kids.matchAll(/(\d+)\s+0\s+R/g)].map((entry) => Number(entry[1])).filter((id) => pageIds.includes(id))
    : pageIds;
  for (const pageId of ordered.length ? ordered : pageIds) {
    const page = objects.get(pageId)!;
    const resources = dictionaryValue(objects, page.dictionary, "Resources") ?? "";
    const fontDictionary = dictionaryValue(objects, resources, "Font") ?? "";
    const fonts = new Map<string, CMap | undefined>();
    for (const entry of fontDictionary.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+0\s+R/g)) {
      const fontObject = objects.get(Number(entry[2]));
      const toUnicode = fontObject ? reference(fontObject.dictionary, "ToUnicode") : null;
      if (toUnicode !== null && !cmaps.has(toUnicode)) {
        const stream = objects.get(toUnicode)?.stream;
        if (stream) cmaps.set(toUnicode, parseCMap(stream.toString("latin1")));
      }
      fonts.set(entry[1], toUnicode === null ? undefined : cmaps.get(toUnicode));
    }
    const contents = page.dictionary.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/)?.[1] ?? "";
    let text = "";
    for (const id of [...contents.matchAll(/(\d+)\s+0\s+R/g)].map((entry) => Number(entry[1]))) {
      const stream = objects.get(id)?.stream;
      if (stream) text += contentText(stream.toString("latin1"), fonts);
    }
    pages.push(text);
  }
  return pages;
}

export function extractPdfText(pdf: Buffer) {
  return extractPdfPages(pdf).join("\n");
}

// Whitespace-insensitive comparison: wrapping inserts line breaks inside long
// comments, and Chinese text has no word spaces. NFKC folds compatibility code
// points: Chromium's ToUnicode maps some shared CJK glyphs (for example 力) to
// the visually identical Kangxi radical (⼒).
export function compactText(text: string) {
  return text.normalize("NFKC").replace(/\s+/g, "");
}

// Decoded page content streams, in page order (drawing operators included).
export function extractPdfContentStreams(pdf: Buffer): string[] {
  const objects = parseObjects(pdf);
  const streams: string[] = [];
  for (const object of objects.values()) {
    if (!/\/Type\s*\/Page\b(?!s)/.test(object.dictionary)) continue;
    const contents = object.dictionary.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/)?.[1] ?? "";
    for (const id of [...contents.matchAll(/(\d+)\s+0\s+R/g)].map((entry) => Number(entry[1]))) {
      const stream = objects.get(id)?.stream;
      if (stream) streams.push(stream.toString("latin1"));
    }
  }
  return streams;
}
