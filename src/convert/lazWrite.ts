/**
 * lazWrite.ts: LAZ output, written from the bytes the LAS writers produced.
 *
 * `lasToLaz` takes a whole LAS file from `writeLas` (LAS 1.2, point formats
 * 0 to 3) or `writeLas14` (LAS 1.4, point formats 6 to 8, with or without
 * Extra Bytes) and returns the same file as LAZ:
 *
 *   - the header and every VLR are copied as written, so the CRS records, the
 *     Extra Bytes description, the class lookup and the text area are the
 *     LAS file's own. Four header fields change: the point format gains the
 *     compression bit (128), the offset to the point data and the VLR count
 *     grow by the LASzip VLR, and a LAS 1.4 file's EVLR offset moves to after
 *     the chunk table;
 *   - the LASzip VLR follows the copied VLRs;
 *   - the point data is the 8-byte offset of the chunk table, the chunks of
 *     50,000 records (the LASzip default), then the chunk table, as LASzip
 *     and PDAL lay it out;
 *   - an EVLR (a WKT too long for a VLR) is copied after the chunk table.
 *
 * The records are compressed as written, byte for byte, by the las-laz-js
 * chunk compressor (formats 0 to 3 point-wise, item version 2; formats 6 to 8
 * layered, item version 3; Extra Bytes in the Byte or Byte14 item).
 * tests/lazWrite.test.ts decodes the result with laz-perf and compares every
 * record with the LAS file's.
 *
 * Pure and synchronous: `lazWriteWorker.ts` runs it off the main thread.
 */

import { createChunkCompressor } from 'las-laz-js/src/laz/compressChunk.js';
import { LASZIP_RECORD_ID, LASZIP_USER_ID, lazVlrFor } from 'las-laz-js/src/laz/LazVlr.js';
import { encodeChunkTable } from 'las-laz-js/src/laz/chunkTable.js';

/** Points per LAZ chunk: the LASzip default. */
export const LAZ_CHUNK_SIZE = 50_000;

/** The point formats `lasToLaz` writes: those the LAS writers produce. */
export const LAZ_POINT_FORMATS: readonly number[] = [0, 1, 2, 3, 6, 7, 8];

const VLR_HEADER_SIZE = 54;
const COMPRESSED_BIT = 0x80;
/** The LASzip VLR's description, as PDAL writes it. */
const LASZIP_DESCRIPTION = 'http://laszip.org';

/** Refusal for bytes that are not a LAS file the writers produce. */
export class LazWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LazWriteError';
  }
}

interface LasLayout {
  readonly minor: number;
  readonly pointFormat: number;
  readonly recordLength: number;
  readonly pointDataOffset: number;
  readonly pointCount: number;
  /** Where the EVLRs start (LAS 1.4), or 0 when there are none. */
  readonly evlrStart: number;
  readonly evlrCount: number;
}

function readLayout(las: Uint8Array): LasLayout {
  if (las.length < 227 || las[0] !== 0x4c || las[1] !== 0x41 || las[2] !== 0x53 || las[3] !== 0x46) {
    throw new LazWriteError('The LAS bytes do not start with a LAS header, so no LAZ was written.');
  }
  const v = new DataView(las.buffer, las.byteOffset, las.byteLength);
  const minor = las[25];
  const headerSize = v.getUint16(94, true);
  const pointDataOffset = v.getUint32(96, true);
  const pointFormat = las[104];
  const recordLength = v.getUint16(105, true);
  if (!LAZ_POINT_FORMATS.includes(pointFormat)) {
    throw new LazWriteError(`LAZ is written for point formats 0 to 3 and 6 to 8; this LAS file has point format ${pointFormat}.`);
  }
  const extended = minor >= 4 && headerSize >= 375;
  const pointCount = extended ? Number(v.getBigUint64(247, true)) : v.getUint32(107, true);
  const evlrStart = extended ? Number(v.getBigUint64(235, true)) : 0;
  const evlrCount = extended ? v.getUint32(243, true) : 0;
  const pointsEnd = pointDataOffset + pointCount * recordLength;
  if (pointDataOffset < headerSize || pointsEnd > las.length || (evlrCount > 0 && evlrStart < pointsEnd)) {
    throw new LazWriteError('The LAS file is shorter than its header declares, so no LAZ was written.');
  }
  return { minor, pointFormat, recordLength, pointDataOffset, pointCount, evlrStart: evlrCount > 0 ? evlrStart : 0, evlrCount };
}

function asciiInto(out: Uint8Array, at: number, width: number, text: string): void {
  for (let i = 0; i < width; i++) out[at + i] = i < text.length ? text.charCodeAt(i) & 0x7f : 0;
}

/** The LASzip VLR with its 54-byte header. */
function laszipVlr(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(VLR_HEADER_SIZE + payload.length);
  const v = new DataView(out.buffer);
  asciiInto(out, 2, 16, LASZIP_USER_ID);
  v.setUint16(18, LASZIP_RECORD_ID, true);
  v.setUint16(20, payload.length, true);
  asciiInto(out, 22, 32, LASZIP_DESCRIPTION);
  out.set(payload, VLR_HEADER_SIZE);
  return out;
}

/**
 * The LAS file `las` as LAZ. Throws {@link LazWriteError} for bytes that are
 * not a LAS file in one of {@link LAZ_POINT_FORMATS}, or are shorter than
 * their header declares.
 */
export function lasToLaz(las: Uint8Array, chunkSize: number = LAZ_CHUNK_SIZE): Uint8Array {
  const layout = readLayout(las);
  const { pointFormat, recordLength, pointDataOffset, pointCount } = layout;
  const made = lazVlrFor(pointFormat, recordLength, chunkSize);
  const vlr = laszipVlr(made.bytes);
  const compress = createChunkCompressor(made.vlr, recordLength);

  const chunks: Uint8Array[] = [];
  const sizes: { pointCount: number; byteCount: number }[] = [];
  for (let first = 0; first < pointCount; first += chunkSize) {
    const count = Math.min(chunkSize, pointCount - first);
    const chunk = compress(las, pointDataOffset + first * recordLength, count);
    chunks.push(chunk);
    sizes.push({ pointCount: count, byteCount: chunk.length });
  }
  const table = encodeChunkTable(sizes, false);

  const lazPointData = pointDataOffset + vlr.length;
  const tableAt = lazPointData + 8 + sizes.reduce((n, c) => n + c.byteCount, 0);
  const evlrs = layout.evlrCount > 0 ? las.subarray(layout.evlrStart) : new Uint8Array(0);
  const evlrAt = tableAt + table.length;
  const out = new Uint8Array(evlrAt + evlrs.length);
  const v = new DataView(out.buffer);

  out.set(las.subarray(0, pointDataOffset), 0);
  out.set(vlr, pointDataOffset);
  v.setBigInt64(lazPointData, BigInt(tableAt), true);
  let at = lazPointData + 8;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  out.set(table, tableAt);
  out.set(evlrs, evlrAt);

  v.setUint32(96, lazPointData, true);
  v.setUint32(100, v.getUint32(100, true) + 1, true);
  out[104] = pointFormat | COMPRESSED_BIT;
  if (layout.evlrCount > 0) v.setBigUint64(235, BigInt(evlrAt), true);
  return out;
}

/** `name.las` → `name.laz`; any other name gains `.laz`. */
export function lazFileName(filename: string): string {
  return /\.las$/i.test(filename) ? filename.replace(/\.las$/i, '.laz') : `${filename}.laz`;
}
