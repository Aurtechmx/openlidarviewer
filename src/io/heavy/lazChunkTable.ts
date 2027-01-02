/**
 * lazChunkTable.ts — native random access into a plain LAZ file.
 *
 * A LAZ file's points are compressed in independent chunks, and the file
 * carries a table of chunk byte ranges — arithmetic-coded, which is why
 * whole-file decoders skip it and run one sequential coder over the entire
 * stream. This module reads the table through a {@link RangeSource} with
 * three partial reads (header, table head, table body), so a multi-gigabyte
 * file yields its chunk map without a whole-file buffer ever existing. Each
 * resulting {@link LazChunkRange} is an independent decode unit: the worker
 * pool decompresses them concurrently through the same per-chunk laz-perf
 * path the COPC reader uses.
 *
 * Fail-closed contract: a file whose table is absent (pointwise compressor,
 * no table offset), unreadable, or inconsistent with the header reports
 * `supported: false` with a reason. A `supported: false` result is NOT a licence
 * to read the file whole: the caller may fall back to the legacy whole-file path
 * ONLY when an independent load plan proves the whole-file path fits in memory.
 * A refusal driven by the byte-budget caps (a chunk over the decoded-byte budget,
 * a chunk table over the entry ceiling) means the file is too large for a bounded
 * decode, so a whole-file read of the same file would be larger still and must
 * not be attempted; those files are refused with convert-to-COPC/EPT guidance.
 * The fast path never guesses at a suspect index. The invariants enforced before
 * any chunk is trusted:
 *
 *   • chunk offsets strictly increase and stay inside the file;
 *   • the last chunk ends exactly where the table begins;
 *   • point counts sum to the header's count (fixed-size derives them,
 *     variable-size decodes them).
 *
 * Pure, RangeSource-only — unit-tested in Node over ArrayBufferRangeSource.
 */
import type { RangeSource } from '../range/RangeSource';
import { parseLasHeader, type LasHeader } from '../lasHeader';
import { ArithmeticDecoder, IntegerDecompressor } from './arithmeticCoder';
import { LoadError } from '../loadErrors';
import { lowCountWarning, noCountError, type RecordsPastCount } from '../lasRecordsPastCount';
import { assertCountIsInteger, minLazChunkBytes } from '../validateCount';
import {
  MAX_CHUNK_POINTS,
  MAX_CHUNK_TABLE_ENTRIES,
  MAX_DECODED_ALLOCATION_BYTES,
  withinDecodedByteBudget,
} from './heavyByteBudget';
import { minimumRecordLength } from '../../lasSemantics';

/** One independently decodable compressed chunk. */
export interface LazChunkRange {
  /** Absolute byte offset of the chunk's compressed bytes. */
  readonly byteOffset: number;
  /** Compressed byte length. */
  readonly byteLength: number;
  /** Number of points the chunk decodes to. */
  readonly pointCount: number;
  /** Index of the chunk's first point in file order. */
  readonly firstPointIndex: number;
}

export interface LazChunkTable {
  readonly supported: true;
  readonly header: LasHeader;
  /** 2 = chunked (PDRF 0–5), 3 = layered chunked (PDRF 6–10). */
  readonly compressor: 2 | 3;
  /** Fixed points-per-chunk, or 'variable' for layered files. */
  readonly chunkSize: number | 'variable';
  readonly chunks: readonly LazChunkRange[];
}

export interface LazChunkTableUnsupported {
  readonly supported: false;
  /** Why the fast path declined — recorded in load telemetry. */
  readonly reason: string;
}

export type LazChunkTableResult = LazChunkTable | LazChunkTableUnsupported;

// LAS public-header fields the VLR walk needs beyond what LasHeader carries.
const OFFSET_HEADER_SIZE = 94;
const OFFSET_VLR_COUNT = 100;
/** The point format byte; its top bit marks compressed points. */
const OFFSET_POINT_FORMAT = 104;
const COMPRESSED_BIT = 0x80;

// VLR framing (LAS 1.x): 2 reserved + 16 user id + 2 record id + 2 payload
// length + 32 description.
const VLR_HEADER_BYTES = 54;
const VLR_USER_ID_OFFSET = 2;
const VLR_USER_ID_LENGTH = 16;
const VLR_RECORD_ID_OFFSET = 18;
const VLR_RECORD_LENGTH_OFFSET = 20;

const LASZIP_USER_ID = 'laszip encoded';
const LASZIP_RECORD_ID = 22204;

/** Head read: the full VLR region, capped so a hostile header stays bounded. */
export const MAX_HEAD_BYTES = 4 * 1024 * 1024;
/**
 * Absurdity guard on the declared chunk count, checked BEFORE the two
 * `Float64Array(numChunks)` delta streams and the per-chunk range objects are
 * allocated. {@link MAX_CHUNK_TABLE_ENTRIES} derives it from a byte budget on
 * that staging, so the ceiling states the memory it protects; the old flat
 * 16,777,216 let the delta arrays alone reach ~256 MiB before a single chunk was
 * validated.
 */
const MAX_CHUNKS = MAX_CHUNK_TABLE_ENTRIES;

/**
 * Bounded-decode caps on a SINGLE chunk. A LAZ chunk table can be valid yet
 * hostile: a multi-gigabyte file may declare a handful of enormous chunks. The
 * out-of-core path decodes a chunk WHOLE — `new Uint8Array(points * record)`
 * plus raw position arrays — so one oversized chunk OOMs the worker before the
 * octree spill can protect anything. Refusing here, at table-read time, routes
 * the file through the existing fail-closed `supported: false` path (the heavy
 * executor turns it into a `heavy: true` refusal) instead of a whole-file
 * decode.
 */
// Real COPC-style chunks hold ~50 000 points. This admits ~40x that; at a
// ~16-byte minimum tile record it bounds one chunk's decode staging near 32 MiB,
// well under the 128 MiB build budget. A chunk above it is pathological.
export const MAX_LAZ_CHUNK_POINTS = 2_097_152;
// A compressed chunk of real points is sub-megabyte (50 000 PDRF-7 points
// compress to tens of KB). 64 MiB is far above any honest chunk, so a chunk
// whose compressed span exceeds it is refused rather than range-read whole.
export const MAX_LAZ_CHUNK_COMPRESSED_BYTES = 64 * 1024 * 1024;

const VARIABLE_CHUNK_SIZE = 0xffffffff;

function readAscii(view: DataView, offset: number, length: number): string {
  let s = '';
  for (let i = 0; i < length; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

interface LaszipVlr {
  compressor: number;
  chunkSize: number;
}

/** Find and parse the laszip VLR in the head slice, or null when absent. */
export function findLaszipVlr(head: ArrayBuffer): LaszipVlr | null {
  const view = new DataView(head);
  if (head.byteLength < OFFSET_VLR_COUNT + 4) return null;
  const headerSize = view.getUint16(OFFSET_HEADER_SIZE, true);
  const vlrCount = view.getUint32(OFFSET_VLR_COUNT, true);
  let cursor = headerSize;
  for (let i = 0; i < vlrCount; i++) {
    if (cursor + VLR_HEADER_BYTES > head.byteLength) break;
    const userId = readAscii(view, cursor + VLR_USER_ID_OFFSET, VLR_USER_ID_LENGTH);
    const recordId = view.getUint16(cursor + VLR_RECORD_ID_OFFSET, true);
    const payloadLength = view.getUint16(cursor + VLR_RECORD_LENGTH_OFFSET, true);
    const payloadStart = cursor + VLR_HEADER_BYTES;
    if (payloadStart + payloadLength > head.byteLength) break;
    if (userId === LASZIP_USER_ID && recordId === LASZIP_RECORD_ID) {
      // Payload: u16 compressor, u16 coder, version (4), u32 options,
      // u32 chunk_size, …
      if (payloadLength < 16) return null;
      return {
        compressor: view.getUint16(payloadStart, true),
        chunkSize: view.getUint32(payloadStart + 12, true),
      };
    }
    cursor = payloadStart + payloadLength;
  }
  return null;
}

function unsupported(reason: string): LazChunkTableUnsupported {
  return { supported: false, reason };
}

/** Whether the file's chunks store their fields in layers (formats 6 to 10, compressor 3). */
function isLayered(vlr: LaszipVlr, pointFormat: number): boolean {
  return vlr.compressor === 3 && pointFormat >= 6;
}

/** Why a file that holds -1 for its chunk table offset cannot be read. */
const NO_TABLE_OFFSET =
  'it has no chunk table offset: its field holds -1, and the last 8 bytes of the file point to no chunk table';

/**
 * Where the chunk table of a LAZ held in memory starts, or -1 when there is none
 * to read. A file written to a pipe stores -1 before its chunks and the offset
 * in its last 8 bytes.
 */
function findChunkTable(view: DataView, offsetToPointData: number): number {
  const chunksStart = offsetToPointData + 8;
  const size = view.byteLength;
  if (chunksStart > size) return -1;
  let offset = Number(view.getBigInt64(offsetToPointData, true));
  if (offset === -1) offset = Number(view.getBigInt64(size - 8, true));
  return offset >= chunksStart && offset + 8 <= size && view.getUint32(offset, true) === 0 ? offset : -1;
}

/**
 * The point count a chunk of formats 6 to 10 stores after its first record, or 0
 * when its layer sizes do not add up to its `bytes`: the table then gives a
 * wrong place for it, which the decoder does not use.
 */
function storedPoints(view: DataView, start: number, bytes: number, recordLength: number, least: number): number {
  let sum = least;
  for (let at = start + recordLength + 4; at < start + least; at += 4) sum += view.getUint32(at, true);
  return sum === bytes ? view.getUint32(start + recordLength, true) : 0;
}

/**
 * The byte length of each chunk and, for variable-size chunks, its point count.
 * Each value is predicted from the one before it.
 */
function decodeChunkDeltas(
  body: Uint8Array,
  numChunks: number,
  variable: boolean,
): { startDeltas: Float64Array; countDeltas: Float64Array | null } {
  const dec = new ArithmeticDecoder(body);
  dec.init();
  const ic = new IntegerDecompressor(dec, 2);
  const startDeltas = new Float64Array(numChunks);
  const countDeltas = variable ? new Float64Array(numChunks) : null;
  let prevCount = 0;
  let prevStart = 0;
  for (let i = 0; i < numChunks; i++) {
    if (countDeltas) {
      const c = ic.decompress(prevCount | 0, 0) >>> 0;
      countDeltas[i] = c;
      prevCount = c;
    }
    const s = ic.decompress(prevStart | 0, 1) >>> 0;
    startDeltas[i] = s;
    prevStart = s;
  }
  return { startDeltas, countDeltas };
}

/** The header fields {@link assertLazPointCount} reads. */
type LazCountHeader = Pick<LasHeader, 'pointCount' | 'offsetToPointData' | 'pointFormat' | 'pointDataRecordLength'>;

/** The chunk table {@link assertLazPointCount} read. */
export interface HeldChunkTable {
  /** Absolute byte offset of the table. */
  readonly offset: number;
  /**
   * The last chunk, when only the header says how many points it holds (formats
   * 0 to 5, chunks of one size): `assertLastChunkHoldsPoints` in lazDecode.ts
   * tests it. Absent too when the chunks do not end where the table starts,
   * since its place is then unknown.
   */
  readonly last?: LazChunkRange;
}

/**
 * Refuse a whole LAZ file held in memory whose header declares more points than
 * its chunks can hold, or whose chunk table cannot be true: a chunk that runs
 * past the table, one too short for its first record and layer sizes, or one
 * over {@link MAX_CHUNK_POINTS}. Call it before any output array is sized.
 *
 * A chunk of formats 6 to 10 stores its point count, which is compared too. An
 * empty chunk before one with points is refused when the decoder would take its
 * bytes, or its place at the start, for points.
 *
 * Without a readable chunk table (a cut file) the count is held to the chunks of
 * the declared size that fit in the bytes, and the decoder gives its own verdict
 * on the rest. A file with -1 for its table offset, and none in its last 8
 * bytes, is refused. Compressed points with no LASzip record cannot
 * be decoded and are refused; the pointwise compressor has no chunks to check
 * and is left to the decoder. The decoder also reads uncompressed records, and
 * their count is held to the records the bytes hold.
 *
 * Returns the chunk table, or null when there is none to read.
 */
export function assertLazPointCount(buffer: ArrayBuffer, header: LazCountHeader, context: string): HeldChunkTable | null {
  const declared = header.pointCount;
  assertCountIsInteger(declared, context);
  const view = new DataView(buffer);
  if (declared === 0) {
    const offset = findChunkTable(view, header.offsetToPointData);
    return offset === -1 ? null : { offset };
  }
  const n = (v: number): string => v.toLocaleString('en-US');
  const chunksOf = (v: number): string => `${n(v)} ${v === 1 ? 'chunk' : 'chunks'}`;
  const refuse = (why: string): LoadError => new LoadError('malformed-file', `malformed ${context}: ${why}.`);
  if ((view.getUint8(OFFSET_POINT_FORMAT) & COMPRESSED_BIT) === 0) {
    const held = Math.floor((buffer.byteLength - header.offsetToPointData) / header.pointDataRecordLength);
    if (declared > held) throw refuse(`the header declares ${n(declared)} points, but the file holds ${n(Math.max(0, held))} records`);
    return null;
  }
  const vlr = findLaszipVlr(buffer);
  if (!vlr) throw refuse('it has no LASzip record, so its compressed points cannot be read');
  if (vlr.compressor !== 2 && vlr.compressor !== 3) return null;

  // With no chunk size given, the decoder reads every point from the first chunk.
  const chunkSize = vlr.chunkSize || declared;
  const variable = vlr.chunkSize === VARIABLE_CHUNK_SIZE;
  const layered = isLayered(vlr, header.pointFormat);
  const least = minLazChunkBytes(header.pointFormat, header.pointDataRecordLength, layered);
  const chunksStart = header.offsetToPointData + 8;
  const tableOffset = findChunkTable(view, header.offsetToPointData);
  const hasTable = tableOffset !== -1;
  const room = Math.floor(Math.max(0, (hasTable ? tableOffset : buffer.byteLength) - chunksStart) / least);

  if (!hasTable) {
    if (!variable && declared > room * chunkSize) {
      throw refuse(
        `the header declares ${n(declared)} points, but its bytes have room for ` +
          `${chunksOf(room)} of ${n(chunkSize)} points at most`,
      );
    }
    if (chunksStart <= buffer.byteLength && view.getBigInt64(header.offsetToPointData, true) === -1n) throw refuse(NO_TABLE_OFFSET);
    return null;
  }

  const numChunks = view.getUint32(tableOffset + 4, true);
  if (vlr.chunkSize === 0 && numChunks !== 1) {
    throw refuse(`its LASzip record gives no chunk size, and the chunk table lists ${chunksOf(numChunks)}`);
  }
  if (!variable && declared > numChunks * chunkSize) {
    throw refuse(
      `the header declares ${n(declared)} points, but the chunk table lists ${chunksOf(numChunks)} of ` +
        `${n(chunkSize)} points at most`,
    );
  }
  // The chunks that hold the declared points, bounded by the bytes before the
  // table is decoded.
  const used = variable ? numChunks : Math.ceil(declared / chunkSize);
  if (used > room) {
    const needs = variable ? 'the chunk table lists' : `the ${n(declared)} declared points need`;
    throw refuse(`${needs} ${chunksOf(used)}, but the point data has room for ${n(room)} at most`);
  }
  const { startDeltas, countDeltas } = decodeChunkDeltas(new Uint8Array(buffer, tableOffset + 8), used, variable);
  let start = chunksStart;
  let end = chunksStart;
  let points = 0;
  let held = 0;
  let misread = 0;
  for (let i = 0; i < used; i++) {
    points = countDeltas ? countDeltas[i] : Math.min(chunkSize, declared - held);
    held += points;
    start = end;
    end += startDeltas[i];
    if (end > tableOffset) throw refuse(`chunk ${n(i + 1)} runs past the end of the point data`);
    // The decoder passes over an empty chunk only when it has no bytes and is not the first.
    if (points === 0 && (i === 0 || startDeltas[i] > 0)) misread ||= i + 1;
    else if (points > 0 && misread > 0) throw refuse(`chunk ${n(misread)} holds no points, and chunk ${n(i + 1)} does`);
    if (points > 0 && startDeltas[i] < least) {
      throw refuse(`chunk ${n(i + 1)} has ${n(startDeltas[i])} bytes, and any chunk of this format has at least ${n(least)}`);
    }
    if (points > MAX_CHUNK_POINTS) {
      throw refuse(`chunk ${n(i + 1)} declares ${n(points)} points (limit ${n(MAX_CHUNK_POINTS)})`);
    }
    // The decoder makes up the points a chunk lacks. A count of 0 is one the writer left unset.
    const stored = layered && points > 0 ? storedPoints(view, start, startDeltas[i], header.pointDataRecordLength, least) : 0;
    if (stored > 0 && stored < points) {
      throw refuse(`chunk ${n(i + 1)} should hold ${n(points)} of the ${n(declared)} declared points, but it stores ${n(stored)}`);
    }
  }
  if (declared > held) {
    throw refuse(`the header declares ${n(declared)} points, but its chunks hold ${n(held)}`);
  }
  if (layered || variable || end !== tableOffset) return { offset: tableOffset };
  return {
    offset: tableOffset,
    last: { byteOffset: start, byteLength: end - start, pointCount: points, firstPointIndex: held - points },
  };
}

/**
 * The points a LAZ holds past its declared count, or null when there are none
 * or its chunk table cannot say. A chunk of formats 6 to 10 stores its own
 * count. For the other formats only the chunks say it, so a full last chunk
 * past the count is found and a part of one is not. Throws when the header
 * declares no points over chunks that hold some.
 *
 * `head` holds the public header and the VLRs.
 */
export async function lazRecordsPastCount(header: LazCountHeader, head: ArrayBuffer, range: RangeSource, signal?: AbortSignal): Promise<RecordsPastCount | null> {
  const declared = header.pointCount;
  const vlr = findLaszipVlr(head);
  if (!vlr || (vlr.compressor !== 2 && vlr.compressor !== 3) || vlr.chunkSize === 0) return null;
  const size = await range.size();
  const chunksStart = header.offsetToPointData + 8;
  if (chunksStart + 8 > size) return null;
  const view = async (at: number, bytes: number): Promise<DataView> => new DataView(await range.readRange(at, Math.min(bytes, size - at), signal));
  let table = Number((await view(header.offsetToPointData, 8)).getBigInt64(0, true));
  if (table === -1) table = Number((await view(size - 8, 8)).getBigInt64(0, true));
  if (!(table >= chunksStart && table + 8 <= size)) return null;
  const tableHead = await view(table, 8);
  const listed = tableHead.getUint32(4, true);
  if (tableHead.getUint32(0, true) !== 0 || listed === 0 || listed > MAX_CHUNKS) return null;
  const variable = vlr.chunkSize === VARIABLE_CHUNK_SIZE;
  const layered = isLayered(vlr, header.pointFormat);
  if (!variable && !layered && listed <= Math.ceil(declared / vlr.chunkSize)) return null;

  const least = minLazChunkBytes(header.pointFormat, header.pointDataRecordLength, layered);
  const body = await view(table + 8, listed * 12 + 1024);
  const { startDeltas, countDeltas } = decodeChunkDeltas(new Uint8Array(body.buffer), listed, variable);
  let held = 0;
  let start = chunksStart;
  let last: { at: number; bytes: number } | null = null;
  for (let i = 0; i < listed; i++) {
    const bytes = startDeltas[i];
    if (start + bytes > table) return null;
    if (bytes >= least) {
      const points = countDeltas ? countDeltas[i] : vlr.chunkSize;
      if (countDeltas && points > MAX_CHUNK_POINTS) return null;
      held += points;
      last = { at: start, bytes };
    }
    start += bytes;
  }
  if (!last) return null;
  let atLeast = false;
  if (!variable) {
    const stored = layered ? storedPoints(await view(last.at, least), 0, last.bytes, header.pointDataRecordLength, least) : 0;
    atLeast = !(stored > 0 && stored <= vlr.chunkSize);
    // A writer that is given no more points can still close a chunk of a few bytes.
    const some = last.bytes > 2 * least + 64 ? 1 : 0;
    held += (atLeast ? some : stored) - vlr.chunkSize;
  }
  if (held <= declared) return null;
  if (declared === 0) throw noCountError('LAZ', `its chunks hold ${atLeast ? 'at least ' : ''}${held.toLocaleString('en-US')}`);
  return {
    truncation: { read: declared, declared: held, lowCount: true, ...(atLeast ? { atLeast } : {}) },
    warning: lowCountWarning('LAZ', declared, held, atLeast),
  };
}

/**
 * Read a plain LAZ file's chunk table over partial reads.
 *
 * Throws only what {@link parseLasHeader} throws (a file that is not LAS at
 * all); every table-level defect reports `supported: false` instead, so the
 * caller's fallback decision is one branch.
 *
 * `maxHeadBytes` caps the single prefix read that covers the public header and
 * the VLR region; it defaults to {@link MAX_HEAD_BYTES} and is clamped to that
 * cap. A caller that already knows `offsetToPointData` (every VLR precedes the
 * point data) passes it here so the prefix read stays a few hundred bytes on a
 * file whose header is small, instead of reading up to the 4 MiB default — which
 * on a file smaller than the default would be the whole file. All the VLRs must
 * still fall inside the prefix, so too small a cap simply reports `supported:
 * false` (no laszip VLR found), it never mis-reads the table.
 */
export async function readLazChunkTable(
  range: RangeSource,
  signal?: AbortSignal,
  maxHeadBytes: number = MAX_HEAD_BYTES,
  pointSemantics?: boolean,
): Promise<LazChunkTableResult> {
  const size = await range.size();
  const headCap = Math.min(MAX_HEAD_BYTES, Math.max(0, Math.floor(maxHeadBytes)));
  const headLength = Math.min(size, headCap);
  const head = await range.readRange(0, headLength, signal);
  const header = parseLasHeader(head);

  const vlr = findLaszipVlr(head);
  if (!vlr) {
    return unsupported('no laszip VLR in the head slice: not a LAZ file, or oversized VLRs');
  }
  if (vlr.compressor === 1) {
    return unsupported('pointwise compressor (pre-chunking LAZ) has no chunk table');
  }
  if (vlr.compressor !== 2 && vlr.compressor !== 3) {
    return unsupported(`unknown laszip compressor ${vlr.compressor}`);
  }
  if (vlr.chunkSize === 0) {
    return unsupported('laszip VLR declares a zero chunk size');
  }
  const variable = vlr.chunkSize === VARIABLE_CHUNK_SIZE;

  // The 8 bytes at the start of the point data hold the table's absolute
  // offset; the first chunk begins right after them.
  if (header.offsetToPointData + 8 > size) {
    return unsupported('file ends before the chunk-table offset field');
  }
  const offsetBytes = await range.readRange(header.offsetToPointData, 8, signal);
  const chunksStart = header.offsetToPointData + 8;
  let tableOffsetBig = new DataView(offsetBytes).getBigInt64(0, true);
  // A file written to a pipe stores -1 here and the offset in its last 8 bytes.
  const piped = tableOffsetBig === -1n;
  if (piped) {
    tableOffsetBig = new DataView(await range.readRange(size - 8, 8, signal)).getBigInt64(0, true);
    if (tableOffsetBig < BigInt(chunksStart) || tableOffsetBig > BigInt(size - 8)) return unsupported(NO_TABLE_OFFSET);
  }
  if (tableOffsetBig < 0n || tableOffsetBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    return unsupported('chunk-table offset is out of range');
  }
  const tableOffset = Number(tableOffsetBig);
  if (tableOffset < chunksStart || tableOffset + 8 > size) {
    return unsupported('chunk-table offset points outside the file');
  }

  // Table head: u32 version (0), u32 chunk count.
  const tableHead = new DataView(await range.readRange(tableOffset, 8, signal));
  const version = tableHead.getUint32(0, true);
  if (version !== 0) return unsupported(piped ? NO_TABLE_OFFSET : `chunk-table version ${version} is not 0`);
  const numChunks = tableHead.getUint32(4, true);
  if (numChunks === 0) {
    if (header.pointCount !== 0) {
      return unsupported('table declares zero chunks for a non-empty file');
    }
    return {
      supported: true,
      header,
      compressor: vlr.compressor,
      chunkSize: variable ? 'variable' : vlr.chunkSize,
      chunks: [],
    };
  }
  if (numChunks > MAX_CHUNKS) {
    return unsupported(`table declares ${numChunks} chunks: over the sanity cap`);
  }
  // A header whose count is too low leaves chunks over. The first ones hold the
  // declared points, and lazRecordsPastCount states what the others hold.
  const needed = Math.ceil(header.pointCount / vlr.chunkSize);
  const mismatch = `table declares ${numChunks} chunks; ${needed} follow from the header count`;
  if (needed === 0 || numChunks < needed) return unsupported(mismatch);

  // Table body: the arithmetic-coded delta streams. Each value costs a
  // bounded handful of bytes; 12 per chunk plus slack is a safe over-read.
  const bodyCap = Math.min(size - tableOffset - 8, numChunks * 12 + 1024);
  const body = new Uint8Array(await range.readRange(tableOffset + 8, bodyCap, signal));

  // starts[i] prefix-sums to the absolute offset of chunk i; the counts mirror
  // that for variable-size files.
  const { startDeltas, countDeltas } = decodeChunkDeltas(body, numChunks, variable);
  const leastBytes = minLazChunkBytes(header.pointFormat, header.pointDataRecordLength, isLayered(vlr, header.pointFormat));

  const chunks: LazChunkRange[] = [];
  let start = chunksStart;
  let firstPointIndex = 0;
  for (let i = 0; i < numChunks; i++) {
    const end = start + startDeltas[i];
    const left = header.pointCount - firstPointIndex;
    // lazRecordsPastCount gives no total for a count this high.
    if (countDeltas && countDeltas[i] > MAX_CHUNK_POINTS) return unsupported(`chunk ${i} has an impossible point count`);
    if (left === 0) {
      if (startDeltas[i] <= 0 || end > tableOffset) return unsupported(variable ? `chunk ${i} does not end before the chunk table` : mismatch);
      start = end;
      continue;
    }
    const pointCount = Math.min(countDeltas ? countDeltas[i] : vlr.chunkSize, left);
    if (startDeltas[i] <= 0) {
      return unsupported(`chunk ${i} has a non-positive byte length`);
    }
    // Bounded-decode caps come before the geometry checks: an oversized chunk is
    // refused on its declared size alone, never trusted far enough to range-read
    // or decode whole.
    if (startDeltas[i] > MAX_LAZ_CHUNK_COMPRESSED_BYTES) {
      return unsupported(
        `chunk ${i} is ${startDeltas[i]} compressed bytes, too large for bounded browser ` +
          'decoding; convert it to COPC or EPT',
      );
    }
    if (pointCount > MAX_LAZ_CHUNK_POINTS) {
      return unsupported(
        `chunk ${i} decodes to ${pointCount} points, too large for bounded browser decoding; ` +
          'convert it to COPC or EPT',
      );
    }
    // Decoded-byte cap: the point cap alone does not bound the staging, because
    // the byte cost is `pointCount * pointDataRecordLength` and LAS Extra Bytes
    // lets one record reach 65535 bytes. A modest-looking count over a huge
    // record still stages gigabytes, so refuse on the actual decoded size.
    // The whole-file decode and the out-of-core tile path both validate their
    // chunks through this one table parser; `pointSemantics` reflects which
    // one is calling (the whole-file caller passes its own choice, a tile-path
    // caller leaves it at its default of undefined/off, since a tile decode
    // never allocates those five channels).
    if (
      !withinDecodedByteBudget(
        pointCount,
        header.pointDataRecordLength,
        MAX_DECODED_ALLOCATION_BYTES,
        header.pointFormat,
        // The Extra Bytes are copied per point too when the semantics channels are.
        { pointSemantics, extraBytes: Math.max(0, header.pointDataRecordLength - (minimumRecordLength(header.pointFormat) ?? header.pointDataRecordLength)) },
      )
    ) {
      return unsupported(
        `chunk ${i} decodes to ${pointCount} points of ${header.pointDataRecordLength} bytes, ` +
          `over the ${MAX_DECODED_ALLOCATION_BYTES}-byte decode budget; convert it to COPC or EPT`,
      );
    }
    if (startDeltas[i] < leastBytes) {
      return unsupported(`chunk ${i} is ${startDeltas[i]} bytes, and a chunk of this format has at least ${leastBytes}`);
    }
    if (end > tableOffset) {
      return unsupported(`chunk ${i} runs past the chunk table`);
    }
    if (pointCount <= 0 || !Number.isSafeInteger(pointCount)) {
      return unsupported(`chunk ${i} has an impossible point count`);
    }
    chunks.push({ byteOffset: start, byteLength: startDeltas[i], pointCount, firstPointIndex });
    start = end;
    firstPointIndex += pointCount;
  }
  if (start !== tableOffset) {
    return unsupported(!variable && chunks.length < numChunks ? mismatch : 'the last chunk does not end at the chunk table');
  }
  if (firstPointIndex !== header.pointCount) {
    return unsupported(
      `chunk point counts sum to ${firstPointIndex}, header declares ${header.pointCount}`,
    );
  }

  return {
    supported: true,
    header,
    compressor: vlr.compressor,
    chunkSize: variable ? 'variable' : vlr.chunkSize,
    chunks,
  };
}
