// Reduces a TrueType font to the glyphs one document needs.
//
// Glyph IDs are preserved (unused outlines are emptied, not renumbered), so
// widths, cmap, and the PDF text layer stay consistent. Glyph substitution and
// positioning tables (GSUB/GPOS and friends) are dropped: feedback text is set
// plainly, and substitutions are what made the general-purpose subsetter in
// @pdf-lib/fontkit lose glyphs. The result is embedded whole by pdf-lib.

type Table = Readonly<{ tag: string; data: Buffer }>;

const KEEP_TABLES = new Set([
  "OS/2",
  "cmap",
  "cvt ",
  "fpgm",
  "gasp",
  "glyf",
  "head",
  "hhea",
  "hmtx",
  "loca",
  "maxp",
  "name",
  "post",
  "prep",
]);

function readTables(font: Buffer) {
  const tables = new Map<string, Buffer>();
  const count = font.readUInt16BE(4);
  for (let index = 0; index < count; index += 1) {
    const record = 12 + index * 16;
    const tag = font.toString("latin1", record, record + 4);
    const offset = font.readUInt32BE(record + 8);
    const length = font.readUInt32BE(record + 12);
    tables.set(tag, font.subarray(offset, offset + length));
  }
  return tables;
}

function glyphOffsets(tables: Map<string, Buffer>, glyphCount: number) {
  const head = tables.get("head")!;
  const loca = tables.get("loca")!;
  const long = head.readInt16BE(50) === 1;
  const offsets = new Array<number>(glyphCount + 1);
  for (let index = 0; index <= glyphCount; index += 1) {
    offsets[index] = long ? loca.readUInt32BE(index * 4) : loca.readUInt16BE(index * 2) * 2;
  }
  return offsets;
}

// Composite glyphs reference other glyphs; keep those too.
function componentGlyphs(glyph: Buffer) {
  const components: number[] = [];
  if (glyph.length < 10 || glyph.readInt16BE(0) >= 0) return components;
  let position = 10;
  for (;;) {
    const flags = glyph.readUInt16BE(position);
    components.push(glyph.readUInt16BE(position + 2));
    position += 4 + (flags & 0x0001 ? 4 : 2);
    if (flags & 0x0008) position += 2;
    else if (flags & 0x0040) position += 4;
    else if (flags & 0x0080) position += 8;
    if (!(flags & 0x0020)) break;
  }
  return components;
}

function pad4(buffer: Buffer) {
  const padding = (4 - (buffer.length % 4)) % 4;
  return padding ? Buffer.concat([buffer, Buffer.alloc(padding)]) : buffer;
}

function checksum(buffer: Buffer) {
  const padded = pad4(buffer);
  let sum = 0;
  for (let index = 0; index < padded.length; index += 4) {
    sum = (sum + padded.readUInt32BE(index)) >>> 0;
  }
  return sum;
}

// cmap with one format 12 subtable (Windows, Unicode full repertoire).
function buildCmap(mapping: ReadonlyMap<number, number>) {
  const entries = [...mapping.entries()].sort((a, b) => a[0] - b[0]);
  const subtable = Buffer.alloc(16 + entries.length * 12);
  subtable.writeUInt16BE(12, 0);
  subtable.writeUInt32BE(subtable.length, 4);
  subtable.writeUInt32BE(entries.length, 12);
  entries.forEach(([codePoint, glyph], index) => {
    const at = 16 + index * 12;
    subtable.writeUInt32BE(codePoint, at);
    subtable.writeUInt32BE(codePoint, at + 4);
    subtable.writeUInt32BE(glyph, at + 8);
  });
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(1, 2);
  header.writeUInt16BE(3, 4);
  header.writeUInt16BE(10, 6);
  header.writeUInt32BE(12, 8);
  return Buffer.concat([header, subtable]);
}

function writeFont(tables: readonly Table[]) {
  const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const count = sorted.length;
  const entrySelector = Math.floor(Math.log2(count));
  const searchRange = 2 ** entrySelector * 16;
  const header = Buffer.alloc(12 + count * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(count, 4);
  header.writeUInt16BE(searchRange, 6);
  header.writeUInt16BE(entrySelector, 8);
  header.writeUInt16BE(count * 16 - searchRange, 10);
  let offset = header.length;
  const bodies: Buffer[] = [];
  sorted.forEach((table, index) => {
    const record = 12 + index * 16;
    header.write(table.tag, record, 4, "latin1");
    header.writeUInt32BE(checksum(table.data), record + 4);
    header.writeUInt32BE(offset, record + 8);
    header.writeUInt32BE(table.data.length, record + 12);
    const body = pad4(table.data);
    bodies.push(body);
    offset += body.length;
  });
  return Buffer.concat([header, ...bodies]);
}

export type GlyphLookup = (codePoint: number) => number;

// codePoints: every character the document will draw. glyphFor: the original
// font's cmap lookup (0 when the font has no glyph for a character).
export function reduceTrueTypeFont(
  font: Buffer,
  codePoints: Iterable<number>,
  glyphFor: GlyphLookup
): Buffer {
  const tables = readTables(font);
  for (const required of ["head", "hhea", "hmtx", "loca", "glyf", "maxp", "cmap"]) {
    if (!tables.has(required)) throw new Error(`Font is missing the ${required} table.`);
  }
  const glyphCount = tables.get("maxp")!.readUInt16BE(4);
  const offsets = glyphOffsets(tables, glyphCount);
  const glyf = tables.get("glyf")!;
  const glyphData = (id: number) => glyf.subarray(offsets[id], offsets[id + 1]);

  const mapping = new Map<number, number>();
  const keep = new Set<number>([0]);
  const pending: number[] = [];
  for (const codePoint of codePoints) {
    const glyph = glyphFor(codePoint);
    if (glyph > 0 && glyph < glyphCount) {
      mapping.set(codePoint, glyph);
      pending.push(glyph);
    }
  }
  while (pending.length) {
    const glyph = pending.pop()!;
    if (keep.has(glyph) && glyph !== 0) continue;
    keep.add(glyph);
    for (const component of componentGlyphs(glyphData(glyph))) {
      if (component < glyphCount && !keep.has(component)) pending.push(component);
    }
  }

  const loca = Buffer.alloc((glyphCount + 1) * 4);
  const parts: Buffer[] = [];
  let position = 0;
  for (let id = 0; id < glyphCount; id += 1) {
    loca.writeUInt32BE(position, id * 4);
    if (keep.has(id)) {
      const data = pad4(Buffer.from(glyphData(id)));
      parts.push(data);
      position += data.length;
    }
  }
  loca.writeUInt32BE(position, glyphCount * 4);

  const head = Buffer.from(tables.get("head")!);
  head.writeUInt32BE(0, 8); // checkSumAdjustment: not required by PDF readers
  head.writeInt16BE(1, 50); // long loca offsets

  const output: Table[] = [];
  for (const [tag, data] of tables) {
    if (!KEEP_TABLES.has(tag)) continue;
    if (tag === "glyf") output.push({ tag, data: Buffer.concat(parts) });
    else if (tag === "loca") output.push({ tag, data: loca });
    else if (tag === "head") output.push({ tag, data: head });
    else if (tag === "cmap") output.push({ tag, data: buildCmap(mapping) });
    else output.push({ tag, data: Buffer.from(data) });
  }
  return writeFont(output);
}
