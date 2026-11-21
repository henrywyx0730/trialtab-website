import { inflateRawSync } from "node:zlib";

import { crc32 } from "../lib/feedback-pdf/zip";

// Test-side ZIP reader: parses the central directory and inflates every entry,
// verifying CRC and sizes, and reports any extra (non-entry) archive fields.
export type ArchiveEntry = Readonly<{ name: string; data: Buffer; method: number; utf8: boolean; extraLength: number; commentLength: number }>;

export function readZip(archive: Buffer) {
  const endAt = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new Error("No end of central directory.");
  const count = archive.readUInt16LE(endAt + 10);
  const centralOffset = archive.readUInt32LE(endAt + 16);
  const archiveComment = archive.readUInt16LE(endAt + 20);
  const entries: ArchiveEntry[] = [];
  let position = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(position) !== 0x02014b50) throw new Error("Bad central header.");
    const flags = archive.readUInt16LE(position + 8);
    const method = archive.readUInt16LE(position + 10);
    const crc = archive.readUInt32LE(position + 16);
    const compressedSize = archive.readUInt32LE(position + 20);
    const size = archive.readUInt32LE(position + 24);
    const nameLength = archive.readUInt16LE(position + 28);
    const extraLength = archive.readUInt16LE(position + 30);
    const commentLength = archive.readUInt16LE(position + 32);
    const localOffset = archive.readUInt32LE(position + 42);
    const name = archive.toString("utf8", position + 46, position + 46 + nameLength);
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtra = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtra;
    const compressed = archive.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed);
    if (data.length !== size || crc32(data) !== crc) throw new Error(`Corrupt entry ${name}.`);
    entries.push({ name, data, method, utf8: (flags & 0x0800) !== 0, extraLength: extraLength + localExtra, commentLength });
    position += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, archiveComment };
}

// Reads a round archive of team ZIPs: every outer entry must be a ZIP, and
// each inner entry is returned as "<team ZIP>/<PDF>".
export function readNestedZip(archive: Buffer) {
  const outer = readZip(archive);
  const teams = outer.entries.map((entry) => {
    if (entry.data.readUInt32LE(0) !== 0x04034b50) throw new Error(`${entry.name} is not a ZIP.`);
    const inner = readZip(entry.data);
    return { ...entry, inner };
  });
  const files = teams.flatMap((team) =>
    team.inner.entries.map((entry) => ({ ...entry, name: `${team.name}/${entry.name}` }))
  );
  return { archiveComment: outer.archiveComment, teams, files };
}
