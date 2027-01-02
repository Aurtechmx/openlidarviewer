/**
 * lasFileCrop.ts: every record of a LAS or LAZ file that a keep test accepts,
 * read from the File in bounded parts, as one cloud.
 *
 * A file streamed from disk is drawn from a tile store that holds none of the
 * stored attributes, so its point-cloud export reads the file again. The file
 * is read twice, a part at a time: the first pass counts the records the test
 * keeps and gathers the whole-file facts a full load decides from (the colour
 * depth and which validity fields hold a value other than a flag), and the
 * second decodes the kept records into arrays sized to them. Memory is one
 * part plus the kept records, never the file.
 *
 * Records are decoded by the shared record decoder, so a kept point's values
 * are the ones a full load of the file gives it, and the cloud is built by
 * {@link lasCropCloud} with the same metadata, declarations and sanitising.
 */
import { boundLasRecords, lasRecordsToRead, recordsPastCount } from './lasRecordsPastCount';
import { parseLasHeader, assertReadableLaszipVlr, type LasHeader } from './lasHeader';
import { attachEvlrCrs, getLazPerf, lasCropCloud, readLasHead } from './loadLas';
import {
  allocRawPoints,
  decodeContext,
  decodeRecord,
  type DecodeContext,
  type RawPoints,
} from './lasDecodeShared';
import { FLAG_NOT_A_FLAG, GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, RGB_VALID_FIELD } from './lasExtraBytes';
import { findLaszipVlr, lazRecordsPastCount, readLazChunkTable } from './heavy/lazChunkTable';
import { CHUNK_DECODE_FORMATS, decodeLazChunkLocal, jobFor, placeChunk, type PlannedChunk } from './heavy/decodeLazChunked';
import { LocalFileRangeSource } from './range/LocalFileRangeSource';
import { LoadError } from './loadErrors';
import type { PointCloud } from '../model/PointCloud';

/** Bytes of uncompressed records read per part. */
const LAS_PART_BYTES = 8 * 1024 * 1024;

/** Accepts a point by its position relative to the crop origin. */
export type CropKeep = (x: number, y: number, z: number) => boolean;

export interface LasFileCropOptions {
  readonly file: File;
  readonly name: string;
  /** Positions in the cloud are relative to this world point. */
  readonly origin: readonly [number, number, number];
  readonly keep: CropKeep;
  /** The most records the crop may keep; past it the read is refused. */
  readonly maxKept: number;
  /** A tighter ceiling from the file's record length, when given. */
  readonly maxKeptFor?: (recordLength: number) => number;
  /** Bytes per part of an uncompressed file; for tests. */
  readonly partBytes?: number;
  readonly signal?: AbortSignal;
  /** Records read so far, of the file's total, and how many are kept; `pass` is 1 or 2. */
  readonly onProgress?: (p: { readonly pass: 1 | 2; readonly done: number; readonly total: number; readonly kept: number }) => void;
}

export interface LasFileCrop {
  readonly cloud: PointCloud;
  readonly kept: number;
  /** Records the file holds. */
  readonly total: number;
  readonly header: LasHeader;
}

/** Thrown when the crop keeps more records than it may hold. */
export class LasCropTooLargeError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super(`more than ${limit.toLocaleString('en-US')} points`);
    this.limit = limit;
  }
}

/** Whole-file facts gathered on the first pass. */
interface FileFacts {
  maxRgb: number;
  exact: boolean;
  notFlag: number;
}

const NOT_INTENSITY = 1;
const NOT_RGB = 2;
const NOT_TIME = 4;

/** One part of decoded records, colours still staged. */
type PartSink = (part: RawPoints, firstIndex: number) => void;

function noteFacts(part: RawPoints, n: number, facts: FileFacts): void {
  const c = part.colors16;
  if (c) {
    for (let i = 0; i < n * 3; i++) {
      const v = c[i];
      if (v > facts.maxRgb) facts.maxRgb = v;
      if (v >> 8 !== (v & 0xff)) facts.exact = false;
    }
  }
  if (part.intensityValid?.subarray(0, n).includes(FLAG_NOT_A_FLAG)) facts.notFlag |= NOT_INTENSITY;
  if (part.rgbValid?.subarray(0, n).includes(FLAG_NOT_A_FLAG)) facts.notFlag |= NOT_RGB;
  if (part.timeValid?.subarray(0, n).includes(FLAG_NOT_A_FLAG)) facts.notFlag |= NOT_TIME;
}

function alloc(n: number, ctx: DecodeContext): RawPoints {
  return allocRawPoints(n, ctx.gpsTimeOffset !== null, ctx.rgbOffset !== null, ctx.extended, {
    pointSemantics: true, hasNir: ctx.nirOffset !== null, extraBytes: ctx.extraWidth, validity: ctx.validity,
  });
}

/** Narrow the staged colours with the whole file's decision, as a full load does. */
function finalizeWithFileFacts(raw: RawPoints, facts: FileFacts): void {
  const src = raw.colors16;
  if (!src) return;
  const eightBit = facts.maxRgb <= 255;
  const out = new Uint8Array(src.length);
  if (eightBit) out.set(src);
  else for (let i = 0; i < src.length; i++) out[i] = src[i] >> 8;
  raw.colors = out;
  raw.rgbDepth = facts.exact ? 'exact' : eightBit ? 'low-byte' : 'full';
  raw.rgb16 = raw.scanAngle !== null && !facts.exact ? src : null;
  raw.colors16 = null;
}

/** Walk an uncompressed LAS a part at a time. */
async function walkLas(file: File, header: LasHeader, ctx: DecodeContext, count: number, signal: AbortSignal | undefined, sink: PartSink, partBytes = LAS_PART_BYTES): Promise<void> {
  const len = header.pointDataRecordLength;
  const per = Math.max(1, Math.floor(partBytes / len));
  const part = alloc(Math.min(per, Math.max(1, count)), ctx);
  for (let first = 0; first < count; first += per) {
    signal?.throwIfAborted();
    const n = Math.min(per, count - first);
    const from = header.offsetToPointData + first * len;
    const view = new DataView(await file.slice(from, from + n * len).arrayBuffer());
    if (view.byteLength < n * len) throw new LoadError('malformed-file', `${file.name} ended inside its point records.`);
    for (let j = 0; j < n; j++) decodeRecord(view, j * len, j, ctx, part);
    sink(n === part.intensity.length ? part : sliceParts(part, n), first);
  }
}

/** The first `n` points of `raw`, as views. */
function sliceParts(raw: RawPoints, n: number): RawPoints {
  const total = raw.intensity.length;
  const out: Record<string, unknown> = { ...raw };
  for (const [k, v] of Object.entries(raw)) {
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
      const arr = v as Uint8Array;
      out[k] = arr.subarray(0, (arr.length / total) * n);
    }
  }
  return out as unknown as RawPoints;
}

/** Walk a LAZ chunk by chunk; null when its chunk table cannot be used. */
async function walkLaz(file: File, header: LasHeader, ctx: DecodeContext, signal: AbortSignal | undefined, keepFor: ((chunk: number) => Uint32Array | undefined) | null, sink: (part: RawPoints, firstIndex: number, chunk: number) => void): Promise<boolean> {
  const source = new LocalFileRangeSource(file);
  const table = await readLazChunkTable(source, signal, header.offsetToPointData, true);
  if (!table.supported || !CHUNK_DECODE_FORMATS.has(header.pointFormat)) return false;
  if (table.chunks.reduce((a, c) => a + c.pointCount, 0) !== header.pointCount) return false;
  const lazPerf = await getLazPerf();
  for (let i = 0; i < table.chunks.length; i++) {
    signal?.throwIfAborted();
    const range = table.chunks[i];
    const keep = keepFor ? keepFor(i) : undefined;
    if (keep && keep.length === 0) continue;
    const planned: PlannedChunk = { range, outIndex: range.firstPointIndex, ...(keep ? { keep } : {}) };
    const job = await jobFor(source, header, ctx, planned, signal, true);
    sink(decodeLazChunkLocal(lazPerf, job), range.firstPointIndex, i);
  }
  return true;
}

/**
 * Read the records of `file` that `keep` accepts. Throws
 * {@link LasCropTooLargeError} past `maxKept`, a LoadError for a file the
 * reader cannot read in parts or whose header declares fewer points than it
 * holds, and the abort reason when cancelled.
 */
export async function readLasFileCrop(o: LasFileCropOptions): Promise<LasFileCrop> {
  const { file, signal } = o;
  const head = await readLasHead(file, o.name);
  const header = parseLasHeader(head);
  const read = async (offset: number, length: number): Promise<ArrayBuffer> => file.slice(offset, offset + length).arrayBuffer();
  await attachEvlrCrs(header, head, read, file.size);
  const origin: [number, number, number] = [o.origin[0], o.origin[1], o.origin[2]];
  const ctx = decodeContext(header, origin);
  const laz = findLaszipVlr(head) !== null;
  if (laz) assertReadableLaszipVlr(head, o.name);
  const len = header.pointDataRecordLength;
  if (!laz) await boundLasRecords(header, file.size, read);
  const past = laz
    ? await lazRecordsPastCount(header, head, new LocalFileRangeSource(file), signal)
    : await recordsPastCount(header, file.size, read);
  if (past) throw new LoadError('malformed-file', past.warning);
  const total = laz ? header.pointCount : lasRecordsToRead(header, file.size);
  const facts: FileFacts = { maxRgb: 0, exact: true, notFlag: 0 };
  const keepTest = (part: RawPoints, n: number, push: (j: number) => void): void => {
    const p = part.positions;
    for (let j = 0; j < n; j++) if (o.keep(p[j * 3], p[j * 3 + 1], p[j * 3 + 2])) push(j);
  };
  let kept = 0;
  let done = 0;
  const limit = Math.min(o.maxKept, o.maxKeptFor ? o.maxKeptFor(len) : o.maxKept);
  const over = (): void => {
    if (kept > limit) throw new LasCropTooLargeError(limit);
  };

  if (laz) {
    // Pass 1: decode every chunk, note the facts, list the kept records per chunk.
    const lists: Uint32Array[] = [];
    const ok = await walkLaz(file, header, ctx, signal, null, (part, _first, chunk) => {
      const n = part.intensity.length;
      noteFacts(part, n, facts);
      const idx: number[] = [];
      keepTest(part, n, (j) => idx.push(j));
      lists[chunk] = Uint32Array.from(idx);
      kept += idx.length;
      done += n;
      over();
      o.onProgress?.({ pass: 1, done, total, kept });
    });
    if (!ok) throw new LoadError('unsupported-format', `${o.name} has no chunk table this reader can use, so it cannot be read in parts for export.`);
    const out = alloc(kept, ctx);
    let at = 0;
    done = 0;
    const again = await walkLaz(file, header, ctx, signal, (chunk) => lists[chunk], (part) => {
      if (at + part.intensity.length > kept) throw changedBetweenPasses(o.name);
      placeChunk(out, part, at);
      at += part.intensity.length;
      done += part.intensity.length;
      o.onProgress?.({ pass: 2, done, total: kept, kept });
    });
    if (!again || at !== kept) throw changedBetweenPasses(o.name);
    finalizeWithFileFacts(out, facts);
    return { cloud: lasCropCloud(out, header, origin, 'laz', o.name, notFlagFields(facts)), kept, total, header };
  }

  // Uncompressed: pass 1 counts, pass 2 decodes the kept records straight into place.
  await walkLas(file, header, ctx, total, signal, (part) => {
    const n = part.intensity.length;
    noteFacts(part, n, facts);
    keepTest(part, n, () => { kept++; });
    done += n;
    over();
    o.onProgress?.({ pass: 1, done, total, kept });
  }, o.partBytes);
  const out = alloc(kept, ctx);
  let at = 0;
  done = 0;
  await walkLas(file, header, ctx, total, signal, (part) => {
    const n = part.intensity.length;
    const idx: number[] = [];
    keepTest(part, n, (j) => idx.push(j));
    if (at + idx.length > kept) throw changedBetweenPasses(o.name);
    if (idx.length > 0) placeChunk(out, sliceIndices(part, idx), at);
    at += idx.length;
    done += n;
    o.onProgress?.({ pass: 2, done, total, kept });
  }, o.partBytes);
  if (at !== kept) throw changedBetweenPasses(o.name);
  finalizeWithFileFacts(out, facts);
  return { cloud: lasCropCloud(out, header, origin, 'las', o.name, notFlagFields(facts)), kept, total, header };
}

/** The file gave a different set of records on the second read: nothing is written. */
function changedBetweenPasses(name: string): LoadError {
  return new LoadError('malformed-file', `${name} read back differently on the second pass, so nothing was exported. Check that the file is not being changed, then export again.`);
}

/** The listed points of `raw`, copied into a part of their own. */
function sliceIndices(raw: RawPoints, idx: readonly number[]): RawPoints {
  const total = raw.intensity.length;
  const out: Record<string, unknown> = { ...raw };
  for (const [k, v] of Object.entries(raw)) {
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
      const arr = v as Uint8Array;
      const w = arr.length / total;
      const dst = new (arr.constructor as new (n: number) => Uint8Array)(idx.length * w);
      for (let i = 0; i < idx.length; i++) dst.set(arr.subarray(idx[i] * w, idx[i] * w + w), i * w);
      out[k] = dst;
    }
  }
  return out as unknown as RawPoints;
}

function notFlagFields(facts: FileFacts): string[] {
  return [
    ...(facts.notFlag & NOT_INTENSITY ? [INTENSITY_VALID_FIELD] : []),
    ...(facts.notFlag & NOT_RGB ? [RGB_VALID_FIELD] : []),
    ...(facts.notFlag & NOT_TIME ? [GPS_TIME_VALID_FIELD] : []),
  ];
}
