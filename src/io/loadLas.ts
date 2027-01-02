/**
 * LAS / LAZ loader with full coordinate precision.
 *
 * ## Why this loader decodes point records by hand
 *
 * `@loaders.gl/las` returns vertex positions as **float32 global** UTM
 * coordinates. A float32 has only ~24 bits of mantissa, so a value such as
 * 4_100_876.789 snaps to roughly a 0.5 m grid — sub-metre detail is gone
 * before we can recenter it. On top of that, the bundled laz-perf build in
 * `@loaders.gl/las` rejects LAS 1.4 outright ("Only file versions <= 1.3 are
 * supported"), and its laz-rs loader fetches a WASM bundle from the network.
 *
 * To get reliable, offline, full-precision results this loader instead reads
 * the raw integer point records and converts them itself:
 *
 *  - **`.las`** (uncompressed): the point records are read straight from the
 *    file. Every LAS point record — for every point format — begins with
 *    int32 X, Y, Z. The point-data offset and record length come from the
 *    parsed public header. This path stays entirely inside this module.
 *  - **`.laz`** (compressed): the `laz-perf` WASM decoder is loaded LAZILY
 *    via `import('./lazDecode')` so that uncompressed `.las` files never pay
 *    the 290 KB WASM blob download cost. The decompressed record has the
 *    same int32 X/Y/Z prefix; the shared primitives in `lasDecodeShared.ts`
 *    do the actual record decode for both paths.
 *
 * ## Direct local-coordinate decode
 *
 * The render origin is computed from the header bounds *before* decoding, so
 * each record is converted straight into the local `Float32Array` the renderer
 * uses: `local = (int * scale + offset) - origin`. The whole right-hand side
 * is evaluated in float64 (JavaScript numbers are doubles) and only the final
 * store into the Float32Array narrows the small local residual.
 */

import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, PointCloud } from '../model/PointCloud';
import type { CloudMetadata } from '../model/PointCloud';
import { assertReadableLaszipVlr, parseLasHeader } from './lasHeader';
import { bufferRangeReader, MAX_RANGE_VLR_BLOCK_BYTES, resolveLasCrs, type ByteRangeReader } from './crs';
import { LoadError } from './loadErrors';
import type { LasHeader } from './lasHeader';
import { classMarkOf, type OlvDeclaration } from './olvDeclaration';
import { largestInBox, statedFloat32Step } from './statedSourceStep';
import { lasOriginFor, lasRecord0, type LasOriginChoice } from './lasDataOrigin';
import { assertLasCountWritten, boundLasRecords, lasRecordsToRead, recordsPastCount } from './lasRecordsPastCount';
import { holdsPointTime, lasSpectral } from './sourceSpectral';
import { FLAG_NOT_A_FLAG, GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, RGB_VALID_FIELD, flagOf, flaggedMeasured, maskFromFlags } from './lasExtraBytes';
import { minimumRecordLength } from '../lasSemantics';
import { sanitizeLocalCloud, withLoadWarning } from './sanitizeCloud';
import { truncationText, type Truncation } from './truncation';
import { exceedsWholeFileCap } from './loadPlan';
import { makePrng, pickInBucket, STRIDE_SAMPLE_SEED } from './strideSample';
import type { ProgressUpdate } from './loadProgress';
import type { RangeSource } from './range/RangeSource';
import { ArrayBufferRangeSource } from './range/ArrayBufferRangeSource';
import type { DecodePoolPolicy } from './heavy/worker/lazChunkWorkerClient';
import {
  allocRawPoints,
  decodeContext,
  decodeRecord,
  decodingUpdate,
  finalizeRawColors,
  NOT_FLAG_INTENSITY,
  NOT_FLAG_RGB,
  NOT_FLAG_TIME,
  recordValidityColumns,
  type RawPoints,
  type RgbDepth,
} from './lasDecodeShared';

// Re-export so external callers (analysis modules) keep their existing import path.
export { classificationMaskFor } from './lasDecodeShared';

/**
 * Decode an uncompressed `.las` file. With `stride > 1` the records are split
 * into buckets of `stride` and one record is read from each at a jittered
 * offset (see `strideSample.ts`) — `.las` records are fixed-length and
 * randomly addressable, so the rest are skipped entirely (a genuine
 * decode-time saving for clouds far over budget). The jitter is what keeps
 * the fast-load result from banding along the scan lines.
 */
function decodeLas(
  buffer: ArrayBuffer,
  header: LasHeader,
  origin: [number, number, number],
  stride: number,
  onProgress?: (u: ProgressUpdate) => void,
  pointSemantics?: boolean,
): RawPoints {
  const view = new DataView(buffer);
  const pointsOffset = header.offsetToPointData;
  const recordLength = header.pointDataRecordLength;
  const ctx = decodeContext(header, origin);

  // Clamp the count to what the file can actually hold. A header that claims
  // more points than the file contains would otherwise read past the buffer
  // and throw an opaque RangeError partway through the decode. The caller
  // records the shortfall as a truncation.
  const count = lasRecordsToRead(header, buffer.byteLength);
  // A header that declares points behind a body holding not one whole record
  // (an inflated record length, or an offset at the end of the file) has
  // nothing to clamp to: refuse it rather than report an empty cloud.
  if (header.pointCount > 0 && count === 0) {
    throw new LoadError(
      'malformed-file',
      `malformed LAS: the header declares ${header.pointCount} points of ${recordLength} bytes, ` +
        `but the body holds no complete record.`,
    );
  }

  const step = Math.max(1, Math.floor(stride));
  const total = Math.ceil(count / step);
  const out = allocRawPoints(total, ctx.gpsTimeOffset !== null, ctx.rgbOffset !== null, ctx.extended, {
    pointSemantics, hasNir: ctx.nirOffset !== null, extraBytes: ctx.extraWidth, validity: ctx.validity,
  });
  const reportEvery = Math.max(1, Math.floor(total / 20));
  const rand = step > 1 ? makePrng(STRIDE_SAMPLE_SEED) : undefined;
  for (let b = 0; b < total; b++) {
    const i = rand ? pickInBucket(b, step, count, rand) : b;
    decodeRecord(view, pointsOffset + i * recordLength, b, ctx, out);
    if (onProgress && (b + 1) % reportEvery === 0) onProgress(decodingUpdate(b + 1, total));
  }
  finalizeRawColors(out); // narrow staged 16-bit RGB once, per-file
  return out;
}

/**
 * Re-export `getLazPerf` for the EPT laszip tile decoder. The dynamic
 * import here means the EPT path also pulls the lazy WASM chunk — exactly
 * the same chunk the `.laz` open path uses, so the single-instantiation
 * memo inside `lazDecode.ts` is shared across both call sites.
 *
 * Existing call shape preserved: `import { getLazPerf } from '../loadLas'`.
 */
export async function getLazPerf(): Promise<
  Awaited<ReturnType<typeof import('./lazDecode').getLazPerf>>
> {
  const mod = await import('./lazDecode');
  return mod.getLazPerf();
}

/**
 * Format a LAS header creation date. The header stores a day-of-year and a
 * year; a plausible year is required, and a valid day refines it to a date.
 */
function formatCreationDate(year: number, day: number): string | undefined {
  if (year < 1990 || year > 2100) return undefined;
  if (day < 1 || day > 366) return String(year);
  const date = new Date(Date.UTC(year, 0, day));
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Build provenance metadata from a LAS header — the capture sensor, the
 * software that wrote the file, and the creation date — keeping only the
 * fields the header actually filled in.
 */
/** Bytes past the point format's own fields in each record. */
function extraWidth(header: LasHeader): number {
  return Math.max(0, header.pointDataRecordLength - (minimumRecordLength(header.pointFormat) ?? header.pointDataRecordLength));
}

function lasMetadata(header: LasHeader, rgbDepth: RgbDepth | null, extraBytes = 0, pointTime = false): CloudMetadata | undefined {
  const metadata: CloudMetadata = {};
  if (header.systemIdentifier) metadata.captureSensor = header.systemIdentifier;
  if (header.generatingSoftware) metadata.sourceSoftware = header.generatingSoftware;
  metadata.pointFormat = header.pointFormat;
  const spectral = lasSpectral(header.pointFormat, rgbDepth, extraBytes, pointTime, header.extraBytesRecord ?? null);
  if (spectral) metadata.spectral = spectral;
  if (header.classLookupUnreadable) metadata.spectral = { ...spectral, recordsNotRead: ['class-record'] };
  if (header.gpsTimeType !== null) metadata.gpsTimeType = header.gpsTimeType;
  if (header.syntheticReturnNumbers) metadata.syntheticReturnNumbers = true;
  metadata.sourceQuantisation = {
    scale: [header.scale[0], header.scale[1], header.scale[2]],
    offset: [header.offset[0], header.offset[1], header.offset[2]],
  };
  const captureDate = formatCreationDate(header.creationYear, header.creationDay);
  if (captureDate) metadata.captureDate = captureDate;
  // surface the CRS parsed from LASF_Projection VLRs so the
  // Scan Intelligence panel + scan-report card + measurement tool can show
  // the source datum and convert measurements from feet to metres when the
  // CRS declares a non-metric linear unit.
  if (header.crs) metadata.crs = header.crs;
  if (header.classLookup) metadata.classLookup = header.classLookup;
  if (header.statedSteps) metadata.sourceFloat32 = statedFloat32Step(header.statedSteps, header.crs, largestInBox(header.min, header.max));
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

/**
 * Load a `.las` or `.laz` point cloud into a `PointCloud`.
 *
 * Positions are decoded directly into local space about a floored-min
 * `origin`; `intensity` and `classification` are decoded straight from the
 * (raw) point records. The header is parsed once and threaded into the
 * decoder.
 *
 * @param buffer       Raw file bytes.
 * @param sourceFormat Either `'las'` or `'laz'`.
 * @param name         Display name (defaults to `"cloud.<format>"`).
 * @param stride       Decode every `stride`-th record (1 = every record).
 *                     Used by the fast-load path for huge clouds.
 * @param onProgress   Optional staged-progress callback for the decode loop.
 * @param pointSemantics Default off; see AllocRawPointsOptions.
 */
export async function loadLas(
  buffer: ArrayBuffer,
  sourceFormat: 'las' | 'laz',
  name = `cloud.${sourceFormat}`,
  stride = 1,
  onProgress?: (u: ProgressUpdate) => void,
  pointSemantics?: boolean,
): Promise<PointCloud> {
  const header = parseLasHeader(buffer);
  await attachEvlrCrs(header, buffer, bufferRangeReader(buffer), buffer.byteLength);
  let truncation: Truncation | undefined;
  let choice: LasOriginChoice;
  let fileValidity: FileValidity | undefined;
  let countWarning: string | undefined;
  const toCloud = (raw: RawPoints): PointCloud =>
    cloudFromRaw(raw, header, choice.origin, sourceFormat, name, stride, truncation, [choice.warning, countWarning], fileValidity);

  let raw: RawPoints;
  if (sourceFormat === 'laz') {
    // A compression record LASzip itself would reject is refused by name.
    assertReadableLaszipVlr(buffer, name);
    // Bound the declared count by the file's chunks before any decoder,
    // worker or output array is set up for it.
    const { assertLazPointCount, lazRecordsPastCount } = await import('./heavy/lazChunkTable');
    assertLazPointCount(buffer, header, 'LAZ');
    const past = await lazRecordsPastCount(header, buffer, new ArrayBufferRangeSource(buffer));
    if (past) ({ truncation, warning: countWarning } = past);
    // Origin from the floored header min, or from record 0 when the header
    // bounds do not enclose it — known before decoding, so records are
    // converted straight into local coordinates.
    const { lazRecord0 } = await import('./heavy/lazRecord0');
    choice = lasOriginFor(header, await lazRecord0(new ArrayBufferRangeSource(buffer), header, buffer));
    const origin = choice.origin;
    // Lazy chunk: pulls laz-perf + the embedded WASM only when a `.laz`
    // file is actually opened. Uncompressed `.las` files never download it.
    const { decodeLaz } = await import('./lazDecode');
    // The file's chunks can be fanned across a worker pool — byte-for-byte the
    // same points, produced in parallel. This holds at any stride: laz-perf
    // cannot skip records either way, so the pooled path decompresses exactly
    // what `decodeLaz` does and keeps the same stratified sample, only spread
    // over cores. It fails closed — `decodeLazPooled` returns null (engaging no
    // worker) for a small unflagged file, for a session that refused pooling,
    // and for any file its chunk table cannot describe — so `decodeLaz` stays
    // the fallback for all three.
    const pooled = await (
      await import('./heavy/worker/lazChunkWorkerClient')
    ).decodeLazPooled(buffer, header, origin, { stride, onProgress, pointSemantics });
    raw = pooled ?? (await decodeLaz(buffer, header, origin, stride, onProgress, pointSemantics));
    fileValidity = walkedValidity(raw);
  } else {
    const read = bufferRangeReader(buffer);
    await boundLasRecords(header, buffer.byteLength, read);
    await assertLasCountWritten(header, buffer.byteLength, read);
    choice = lasOriginFor(header, lasRecord0(buffer, header));
    raw = decodeLas(buffer, header, choice.origin, stride, onProgress, pointSemantics);
    const held = lasRecordsToRead(header, buffer.byteLength);
    if (held < header.pointCount) truncation = { read: held, declared: header.pointCount };
    const past = await recordsPastCount(header, buffer.byteLength, read);
    if (past) ({ truncation, warning: countWarning } = past);
    // A sample cannot show a validity field is a flag; the whole body is here, so read it.
    if (Math.floor(stride) > 1) fileValidity = fileValidityOf(buffer, header, held);
  }
  return toCloud(raw);
}

/**
 * Replace a LAS 1.4 header's VLR-only CRS with one that also reads the EVLRs,
 * where the file declares any. Files without EVLRs are left untouched. The
 * EVLRs sit after the point data, so they are fetched through `read` with
 * bounded range reads (see `resolveLasCrs`).
 */
export async function attachEvlrCrs(
  header: LasHeader,
  head: ArrayBuffer,
  read: ByteRangeReader,
  fileSize: number,
): Promise<void> {
  if (!(header.evlrCount && header.evlrOffset)) return;
  header.crs = await resolveLasCrs(
    head,
    header.headerSize ?? 0,
    header.vlrCount ?? 0,
    header,
    read,
    fileSize,
  );
}

/** Prefix read for the header peek; the public header is 375 bytes at most. */
const LAZ_HEAD_PEEK_BYTES = 64 * 1024;
/** Where the LAS public header records the offset to point data. */
const OFFSET_TO_POINT_DATA = 96;
/** Where the LAS public header records its own size and the VLR count. */
const OFFSET_HEADER_SIZE = 94;
const OFFSET_NUM_VLR = 100;
/** A VLR's header, and where in it the length of the record after it sits. */
const VLR_HEADER_BYTES = 54;
const VLR_RECORD_LENGTH_OFFSET = 20;

/** Whether the header's VLRs all end inside `head`. Each step moves at least a VLR header, so the walk is bounded by `head`. */
function vlrsFitIn(head: ArrayBuffer): boolean {
  const view = new DataView(head);
  let at = view.getUint16(OFFSET_HEADER_SIZE, true);
  const count = view.getUint32(OFFSET_NUM_VLR, true);
  for (let i = 0; i < count; i++) {
    if (at + VLR_HEADER_BYTES > head.byteLength) return false;
    at += VLR_HEADER_BYTES + view.getUint16(at + VLR_RECORD_LENGTH_OFFSET, true);
  }
  return at <= head.byteLength;
}

/**
 * The public header and its VLRs, read in bounded ranges. A peek covers most
 * files; past it the read goes up to the point data but never beyond
 * {@link MAX_RANGE_VLR_BLOCK_BYTES}, so a corrupt or hostile offset cannot
 * size an allocation, and padding after the last VLR is not read. VLRs that
 * themselves run past that budget are refused by name rather than dropped,
 * since the CRS or the compression record may be among them.
 */
export async function readLasHead(file: File, name: string): Promise<ArrayBuffer> {
  const head = await file.slice(0, LAZ_HEAD_PEEK_BYTES).arrayBuffer();
  if (head.byteLength < OFFSET_NUM_VLR + 4) return head;
  const toPoints = new DataView(head).getUint32(OFFSET_TO_POINT_DATA, true);
  if (toPoints <= head.byteLength || toPoints > file.size || vlrsFitIn(head)) return head;
  const block = await file.slice(0, Math.min(toPoints, MAX_RANGE_VLR_BLOCK_BYTES)).arrayBuffer();
  if (toPoints > block.byteLength && !vlrsFitIn(block)) {
    throw new LoadError(
      'malformed-file',
      `${name} declares header records (VLRs) that run past ${MAX_RANGE_VLR_BLOCK_BYTES / (1 << 20)} MiB before its points. `
        + 'Real files keep these to a few KiB; rewrite the file with LAStools or PDAL to repair its header.',
    );
  }
  return block;
}

/**
 * Load a `.laz` straight from its `File`, reading what each step needs.
 *
 * The header comes from a prefix read. When the pool engages, each chunk's
 * bytes are read as that chunk is decoded, so the compressed file is never
 * resident whole; when it does not (a small file, a session that refused
 * pooling, a file with no usable chunk table) the file is read whole here, in
 * the worker, and decoded as before. Same records, same order, same sample
 * as {@link loadLas} on the file's bytes.
 */
export async function loadLazFromFile(
  file: File,
  name = 'cloud.laz',
  stride = 1,
  onProgress?: (u: ProgressUpdate) => void,
  onPreviewChunk?: PreviewChunkSink,
  onStats?: (stats: LazLoadStats) => void,
  policy?: DecodePoolPolicy,
  previewBudget?: number,
  pointSemantics?: boolean,
  /** False when the plan read the file by ranges and left its bytes out of the memory estimate. */
  wholeFileAllowed = true,
): Promise<PointCloud> {
  // The VLRs sit between the public header and the point data.
  const head = await readLasHead(file, name);
  const header = parseLasHeader(head);
  assertReadableLaszipVlr(head, name);
  // EVLR bytes read for the CRS, recorded in the ledger below.
  const evlrReads: Array<[number, number]> = [];
  await attachEvlrCrs(header, head, async (offset, length) => {
    const bytes = await file.slice(offset, offset + length).arrayBuffer();
    evlrReads.push([offset, bytes.byteLength]);
    return bytes;
  }, file.size);

  const { decodeLazPooledFromSource } = await import('./heavy/worker/lazChunkWorkerClient');
  const { LocalFileRangeSource } = await import('./range/LocalFileRangeSource');
  const { createRangeLedger } = await import('./range/rangeLedger');
  // Every ranged read is counted so the load can say what it read and when.
  const inner = new LocalFileRangeSource(file);
  // The header prefix was read off the `File` directly, so it is recorded here
  // for the ledger to see: a later read of the same offsets is a re-read, and
  // the totals say so rather than hiding it.
  const ledger = createRangeLedger();
  ledger.record(0, head.byteLength);
  for (const [offset, length] of evlrReads) ledger.record(offset, length);
  const evlrBytes = evlrReads.reduce((sum, [, length]) => sum + length, 0);
  const stats = {
    fileName: file.name,
    fileBytes: file.size,
    declaredPointCount: header.pointCount,
    pointFormat: header.pointFormat,
    lazChunkCount: undefined as number | undefined,
    decodeStride: stride,
    previewBudget,
    metadataBytes: head.byteLength + evlrBytes,
    rangeRequests: 1 + evlrReads.length,
    requestedBytes: head.byteLength + evlrBytes,
    uniqueBytesRead: head.byteLength + evlrBytes,
    rereadBytes: 0,
    compressedBytesBeforePreview: undefined as number | undefined,
    compressedBytesRead: 0,
    poolWorkers: undefined as number | undefined,
    decodePath: 'whole-file' as LazLoadStats['decodePath'],
    poolFallbackReason: undefined as string | undefined,
  };
  const settleLedger = (): void => {
    const totals = ledger.totals();
    stats.rangeRequests = totals.requests;
    stats.requestedBytes = totals.requestedBytes;
    stats.uniqueBytesRead = totals.uniqueBytes;
    stats.rereadBytes = totals.requestedBytes - totals.uniqueBytes;
  };
  let planned = false;
  const counted: RangeSource = {
    id: () => inner.id(),
    kind: () => inner.kind(),
    size: () => inner.size(),
    readRange: async (offset, length, signal) => {
      const bytes = await inner.readRange(offset, length, signal);
      // The ledger holds the requested span; the byte counters hold what came
      // back, which is shorter when a read ran past the end of the file.
      ledger.record(offset, length);
      if (planned) stats.compressedBytesRead += bytes.byteLength;
      else stats.metadataBytes += bytes.byteLength;
      return bytes;
    },
  };
  // Origin from record 0 when the header bounds do not enclose it. Read
  // through the counted source so the ledger sees the bytes.
  const { lazRecord0 } = await import('./heavy/lazRecord0');
  const choice = lasOriginFor(header, await lazRecord0(counted, header, head));
  const origin = choice.origin;
  const { lazRecordsPastCount } = await import('./heavy/lazChunkTable');
  const past = await lazRecordsPastCount(header, head, counted);
  // Both decodes below read every record, so a sample carries the whole file's validity evidence.
  const toCloud = (raw: RawPoints): PointCloud =>
    cloudFromRaw(raw, header, origin, 'laz', name, stride, past?.truncation, [choice.warning, past?.warning], walkedValidity(raw));
  // Untrusted bounds cannot frame the preview either.
  const frame = choice.boundsTrusted ? previewFrame(header, origin) : undefined;
  let expectedPoints = header.pointCount;
  const pooled = await decodeLazPooledFromSource(counted, header, origin, {
    stride,
    onProgress,
    previewBudget,
    onPreviewChunk: onPreviewChunk && ((positions, outIndex) => {
      // What the file cost up to the first sample the page can draw.
      stats.compressedBytesBeforePreview ??= stats.compressedBytesRead;
      // Transport only: the sample's own buffer, in the frame the decoder wrote it.
      onPreviewChunk({ positions, outIndex, expectedPoints, frame });
    }),
    onPlanned: (info) => {
      planned = true;
      expectedPoints = info.expectedPoints;
      stats.lazChunkCount = info.chunkCount;
    },
    onPool: ({ workers }) => { stats.poolWorkers = workers; stats.decodePath = 'pooled'; },
    onFallback: (reason) => { stats.poolFallbackReason = reason; stats.decodePath = 'pool-fallback'; },
    onSkipped: (reason) => { stats.poolFallbackReason = reason; },
    policy,
    pointSemantics,
  });
  if (pooled) {
    settleLedger();
    onStats?.(stats);
    return toCloud(pooled);
  }

  // A ranged plan sized the load without the file's bytes, so reading it
  // whole here could need more memory than the plan allowed: refuse instead.
  if (!wholeFileAllowed) {
    const why = stats.poolFallbackReason ? ` (${stats.poolFallbackReason})` : '';
    throw new LoadError(
      'memory-constraint',
      `${name} was planned as a sample read in pieces, and its compressed chunks could not be decoded separately here${why}. `
        + 'Reading it whole would need more memory than that plan allowed.',
    );
  }
  // Past the whole-file cap the file cannot be read into one buffer: refuse
  // rather than try, since the parallel chunk decode was the only way to read it.
  if (exceedsWholeFileCap(file.size)) {
    const why = stats.poolFallbackReason ? ` (${stats.poolFallbackReason})` : '';
    throw new LoadError(
      'memory-constraint',
      `${name} is too large to read whole, and its compressed chunks could not be decoded separately here${why}.`,
    );
  }
  const { decodeLaz } = await import('./lazDecode');
  const buffer = await file.arrayBuffer();
  // The whole-file read covers the file once more, prefix included.
  ledger.record(0, buffer.byteLength);
  stats.compressedBytesRead += buffer.byteLength;
  settleLedger();
  onStats?.(stats);
  return toCloud(await decodeLaz(buffer, header, origin, stride, onProgress, pointSemantics));
}

/** Bytes of point records read per range when a `.las` is sampled by ranges. */
const LAS_RANGE_WINDOW_BYTES = 8 * 1024 * 1024;

/**
 * Sample an uncompressed `.las` straight from its `File` by bounded range reads.
 *
 * The same stratified stride as {@link decodeLas} (one record per bucket of
 * `stride`, at the seeded jitter of `strideSample.ts`), so the kept records do
 * not depend on how the file was read. Records are read a window at a time,
 * or one record at a time when buckets are wider than a window, so the file is
 * never held whole.
 */
export async function loadLasFromFile(
  file: File,
  name = 'cloud.las',
  stride = 1,
  onProgress?: (u: ProgressUpdate) => void,
  pointSemantics?: boolean,
): Promise<PointCloud> {
  const head = await readLasHead(file, name);
  const header = parseLasHeader(head);
  await attachEvlrCrs(header, head, async (offset, length) => file.slice(offset, offset + length).arrayBuffer(), file.size);

  const read = async (offset: number, length: number): Promise<ArrayBuffer> => file.slice(offset, offset + length).arrayBuffer();
  await boundLasRecords(header, file.size, read);
  await assertLasCountWritten(header, file.size, read);
  const recordLength = header.pointDataRecordLength;
  const pointsOffset = header.offsetToPointData;
  const count = lasRecordsToRead(header, file.size);
  if (header.pointCount > 0 && count === 0) {
    throw new LoadError(
      'malformed-file',
      `malformed LAS: the header declares ${header.pointCount} points of ${recordLength} bytes, ` +
        `but the body holds no complete record.`,
    );
  }
  const first = count > 0 ? await file.slice(pointsOffset, pointsOffset + recordLength).arrayBuffer() : new ArrayBuffer(0);
  const choice = lasOriginFor(header, lasRecord0(first, { ...header, offsetToPointData: 0 }));
  const ctx = decodeContext(header, choice.origin);

  const step = Math.max(1, Math.floor(stride));
  const total = Math.ceil(count / step);
  const out = allocRawPoints(total, ctx.gpsTimeOffset !== null, ctx.rgbOffset !== null, ctx.extended, {
    pointSemantics, hasNir: ctx.nirOffset !== null, extraBytes: ctx.extraWidth, validity: ctx.validity,
  });
  const windowRecords = Math.max(1, Math.floor(LAS_RANGE_WINDOW_BYTES / recordLength));
  // Buckets wider than a window would read a window to keep one record; read the record alone.
  const span = step > windowRecords ? 1 : windowRecords;
  const reportEvery = Math.max(1, Math.floor(total / 50));
  const rand = step > 1 ? makePrng(STRIDE_SAMPLE_SEED) : undefined;
  let windowStart = 0;
  let windowEnd = 0;
  let view = new DataView(new ArrayBuffer(0));
  for (let b = 0; b < total; b++) {
    const i = rand ? pickInBucket(b, step, count, rand) : b;
    if (i >= windowEnd) {
      windowStart = i;
      windowEnd = Math.min(count, i + span);
      const from = pointsOffset + windowStart * recordLength;
      view = new DataView(await file.slice(from, pointsOffset + windowEnd * recordLength).arrayBuffer());
    }
    decodeRecord(view, (i - windowStart) * recordLength, b, ctx, out);
    if (onProgress && (b + 1) % reportEvery === 0) onProgress(decodingUpdate(b + 1, total));
  }
  finalizeRawColors(out);
  const past = await recordsPastCount(header, file.size, read);
  const truncation = past?.truncation ?? (count < header.pointCount ? { read: count, declared: header.pointCount } : undefined);
  return cloudFromRaw(out, header, choice.origin, 'las', name, stride, truncation, [choice.warning, past?.warning]);
}

/** Which file a LAZ load read, what it read of it, and which decoder produced it. */
export interface LazLoadStats {
  /** The file's own name, so a measured row says what it was measured on. */
  readonly fileName: string;
  readonly fileBytes: number;
  readonly declaredPointCount: number;
  /** Point data record format id (PDRF) from the header. */
  readonly pointFormat: number;
  /** Chunks the chunk table described, absent when no chunked plan was made. */
  readonly lazChunkCount?: number;
  readonly decodeStride: number;
  readonly previewBudget?: number;
  readonly metadataBytes: number;
  readonly rangeRequests: number;
  /** Requested read lengths summed, re-reads counted each time. */
  readonly requestedBytes: number;
  /** Bytes of the file the requested spans cover, each counted once. */
  readonly uniqueBytesRead: number;
  /** `requestedBytes` minus `uniqueBytesRead`. */
  readonly rereadBytes: number;
  /** Compressed bytes counted when the first preview chunk was handed on. */
  readonly compressedBytesBeforePreview?: number;
  readonly compressedBytesRead: number;
  readonly poolWorkers?: number;
  readonly decodePath: 'pooled' | 'whole-file' | 'pool-fallback';
  readonly poolFallbackReason?: string;
}

/** The preview's frame: the header's declared extent, in the cloud's local frame. */
export type PreviewFrame = { readonly min: [number, number, number]; readonly max: [number, number, number] };

/**
 * One chunk's share of the decode's preview sample, for a preview that fills in
 * as the decode runs, with what the receiver needs to size and frame it: the
 * records the finished decode will hold, and the header's declared extent when
 * usable. The decoder has already thinned these positions to the page's preview
 * budget, so the receiver stores them as they arrive rather than sampling again.
 */
export interface PreviewChunk {
  readonly positions: Float32Array;
  /**
   * Where this chunk's first record lands in the decode's output. The positions
   * are already the chunk's share of one whole-file sample, so a receiver may
   * append them in arrival order; the index says which part of the cloud they
   * came from.
   */
  readonly outIndex: number;
  readonly expectedPoints: number;
  readonly frame?: PreviewFrame;
}

/** Receives each preview chunk as it is placed. */
export type PreviewChunkSink = (chunk: PreviewChunk) => void;

/**
 * The header's declared bounds shifted into the render-local frame, or
 * undefined when they cannot frame a view: a non-finite value, a min above
 * its max, or an extent that is flat on more than one axis. Declared bounds
 * frame the camera; they do not claim where points are inside them.
 */
export function previewFrame(header: LasHeader, origin: [number, number, number]): PreviewFrame | undefined {
  const min: [number, number, number] = [0, 0, 0];
  const max: [number, number, number] = [0, 0, 0];
  let flat = 0;
  for (let a = 0; a < 3; a++) {
    const lo = header.min[a] - origin[a];
    const hi = header.max[a] - origin[a];
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return undefined;
    if (hi - lo <= 0) flat++;
    min[a] = lo;
    max[a] = hi;
  }
  return flat > 1 ? undefined : { min, max };
}

/**
 * For a sampled load, the validity fields that hold a value other than a flag
 * in some record of the whole file. Null when the load could not read every
 * record's field.
 */
type FileValidity = { readonly notFlag: readonly string[] } | null;

/**
 * The validity fields of an uncompressed LAS held whole in `buffer` that hold
 * a value other than a flag in any of its first `count` records. One byte per
 * record is read for each declared field.
 */
function fileValidityOf(buffer: ArrayBuffer, header: LasHeader, count: number): FileValidity {
  const columns = recordValidityColumns(header.extraBytesRecord, header.pointFormat, header.pointDataRecordLength);
  const notFlag: string[] = [];
  if (!columns) return { notFlag };
  const bytes = new Uint8Array(buffer);
  const base = header.offsetToPointData;
  const len = header.pointDataRecordLength;
  const scan = (name: string, at: number | null | undefined, codes: Uint8Array | undefined): void => {
    if (at == null) return;
    for (let i = 0; i < count; i++) {
      if (flagOf(bytes[base + i * len + at], codes) === FLAG_NOT_A_FLAG) { notFlag.push(name); return; }
    }
  };
  scan(INTENSITY_VALID_FIELD, columns.intensity, columns.codes?.intensity);
  scan(RGB_VALID_FIELD, columns.rgb, columns.codes?.rgb);
  scan(GPS_TIME_VALID_FIELD, columns.time, columns.codes?.time);
  return { notFlag };
}

/**
 * The validity evidence a LAZ decode gathered from every record while keeping
 * a sample (laz-perf reads every record at any stride). Null when the decode
 * did not report it.
 */
function walkedValidity(raw: RawPoints): FileValidity {
  const bits = raw.recordsNotFlag;
  if (bits === undefined) return null;
  const notFlag: string[] = [];
  if ((bits & NOT_FLAG_INTENSITY) !== 0) notFlag.push(INTENSITY_VALID_FIELD);
  if ((bits & NOT_FLAG_RGB) !== 0) notFlag.push(RGB_VALID_FIELD);
  if ((bits & NOT_FLAG_TIME) !== 0) notFlag.push(GPS_TIME_VALID_FIELD);
  return { notFlag };
}

/** What the validity fields of a LAS load mean: the mask they record, and the fields not read as flags. */
interface ValidityMeaning {
  readonly mask: Uint8Array | undefined;
  readonly notFlag: readonly string[];
  readonly unconfirmed: readonly string[];
  /** The unconfirmed fields only because the load read a sample: a full decode reads them as flags. */
  readonly bySample: readonly string[];
}

/**
 * The missing-sample mask the `intensity_valid`, `rgb_valid` and
 * `gps_time_valid` Extra Bytes fields record: 0 marks the point's intensity,
 * colour or GPS time missing, 1 measured. The decode has already applied each
 * field's declared scale, offset and no-data value. A field holding any other
 * value is not one of these and is ignored, as is `rgb_valid` on records
 * without colour and `gps_time_valid` on records without GPS time. Undefined
 * when no point is marked.
 *
 * A LAS this viewer wrote may declare a field not a flag, or not settled, for
 * the source its points came from (`olvDeclaration.ts`). Such a field masks
 * nothing even where its kept values are only 0 and 1, and the meaning is
 * kept for the next export.
 *
 * `file` is given for a load that decoded only a sample of the records. A
 * field it names holds a value that is not a flag elsewhere in the file. When
 * it is null the rest of the file was not read, so a field the sample shows
 * only flags in is not settled: it masks nothing and is named unconfirmed.
 */
function validityOf(raw: RawPoints, declared: OlvDeclaration | undefined, file?: FileValidity): ValidityMeaning {
  const fields = [
    [INTENSITY_VALID_FIELD, raw.intensityValid, ATTR_INTENSITY_INVALID],
    [RGB_VALID_FIELD, raw.colors ? raw.rgbValid : null, ATTR_COLOUR_INVALID],
    [GPS_TIME_VALID_FIELD, raw.gpsTime ? raw.timeValid : null, ATTR_TIME_INVALID],
  ] as const;
  const notFlag: string[] = [];
  const unconfirmed: string[] = [];
  const bySample: string[] = [];
  const read: [Uint8Array | null | undefined, number][] = [];
  for (const [name, values, bit] of fields) {
    if (!values) continue;
    if (declared?.validityNotFlag?.includes(name) || values.includes(FLAG_NOT_A_FLAG) || file?.notFlag.includes(name)) notFlag.push(name);
    else if (declared?.validityUnconfirmed?.includes(name)) unconfirmed.push(name);
    else if (file === null) { unconfirmed.push(name); bySample.push(name); }
    else read.push([values, bit]);
  }
  return { mask: maskFromFlags(read), notFlag, unconfirmed, bySample };
}

/** Sanitise decoded records and wrap them as a cloud with the header's facts. */
function cloudFromRaw(
  raw: RawPoints,
  header: LasHeader,
  origin: [number, number, number],
  sourceFormat: 'las' | 'laz',
  name: string,
  stride: number,
  truncation?: Truncation,
  headerWarnings: readonly (string | undefined)[] = [],
  fileValidity?: FileValidity,
  crop = false,
): PointCloud {
  const decodedPointCount = raw.positions.length / 3;
  const declared = header.olvDeclaration;
  // A strided load holds a sample of the records. Its validity fields are read
  // as flags only where the whole file was checked; a full decode reads them
  // from its own records as before. A crop read every record, so the whole
  // file's evidence decides, as for the full load the crop is part of.
  const sampled = Math.floor(stride) > 1 && decodedPointCount < header.pointCount;
  const validity = validityOf(raw, declared, sampled || crop ? fileValidity ?? null : undefined);

  // A LAS coordinate is `int * scale + offset`, and the header guard already
  // refuses a non-finite scale or offset — but a finite, astronomically large
  // scale still multiplies a big record out past the double range to ±Infinity.
  // Records are decoded straight into local space about the header's origin, so
  // there is no origin here to protect: only the points and their attributes.
  // `decodedPointCount` stays what the decoder read, which is what the Health
  // Check compares against the header; the warning reports the exclusion.
  const clean = sanitizeLocalCloud(raw.positions, {
    colors: raw.colors ?? undefined,
    intensity: raw.intensity,
    classification: raw.classification,
    classificationFlags: raw.classificationFlags,
    returnNumber: raw.returnNumber,
    returnCount: raw.returnCount,
    scanAngle: raw.scanAngle ?? undefined,
    userData: raw.userData ?? undefined,
    scannerChannel: raw.scannerChannel ?? undefined,
    scanDirection: raw.scanDirection ?? undefined,
    edgeOfFlightLine: raw.edgeOfFlightLine ?? undefined,
    pointSourceId: raw.pointSourceId,
    gpsTime: raw.gpsTime ?? undefined,
    rgb16: raw.rgb16 ?? undefined,
    nir: raw.nir ?? undefined,
    attributeInvalid: validity.mask,
  });

  // Time an output without a GPS time field would drop, named as a loss.
  // An OpenLiDARViewer LAS may declare the field measured, where a valid 0 is a time.
  // So may a producer's own `gps_time_valid` flag, when the field is read as
  // one: a point it marks measured holds a time even where the stored value is 0.
  const timeFlagRead = !validity.notFlag.includes(GPS_TIME_VALID_FIELD) && !validity.unconfirmed.includes(GPS_TIME_VALID_FIELD);
  const pointTime = holdsPointTime(clean.attributes.gpsTime, clean.attributes.attributeInvalid, ATTR_TIME_INVALID, declared?.gpsTimeMeasured === true)
    || (timeFlagRead && flaggedMeasured(raw.gpsTime ?? undefined, raw.timeValid));
  const classOrigin = declared?.classOrigin;
  return new PointCloud({
    positions: clean.positions,
    colors: clean.attributes.colors,
    intensity: clean.attributes.intensity,
    classification: clean.attributes.classification,
    classificationFlags: clean.attributes.classificationFlags,
    returnNumber: clean.attributes.returnNumber,
    returnCount: clean.attributes.returnCount,
    scanAngle: clean.attributes.scanAngle,
    userData: clean.attributes.userData,
    scannerChannel: clean.attributes.scannerChannel,
    scanDirection: clean.attributes.scanDirection,
    edgeOfFlightLine: clean.attributes.edgeOfFlightLine,
    pointSourceId: clean.attributes.pointSourceId,
    gpsTime: clean.attributes.gpsTime,
    rgb16: clean.attributes.rgb16,
    nir: clean.attributes.nir,
    attributeInvalid: clean.attributes.attributeInvalid,
    // Kept only while every record survived, so byte runs stay with their points.
    ...(raw.extraBytes && clean.excludedCount === 0
      ? { extraBytes: raw.extraBytes, ...(header.extraBytesRecord ? { extraBytesRecord: header.extraBytesRecord } : {}) }
      : {}),
    origin,
    sourceFormat,
    name,
    // A crop holds the records it kept: no count of the file is missing from it.
    declaredPointCount: crop ? decodedPointCount : header.pointCount,
    decodedPointCount,
    // Record the DELIBERATE decode stride (the display-sample cap) so the
    // Health Check can tell a capped load from genuine decode loss.
    loadStride: Math.max(1, Math.floor(stride)),
    // Codes this viewer wrote as cleared, derived, edited or of unknown origin say so again.
    ...(classOrigin && clean.attributes.classification
      ? { classMark: classMarkOf(classOrigin) }
      : {}),
    metadata: withDeclaredHistory(truncated(
      [...headerWarnings, clean.warning].reduce<CloudMetadata | undefined>(
        (m, w) => withLoadWarning(m, w), withValidityMeaning(lasMetadata(header, raw.rgbDepth ?? null, extraWidth(header), pointTime), validity)),
      truncation,
    ), declared, clean.attributes.classification !== undefined),
  });
}

/**
 * The cloud a crop of a LAS or LAZ file builds from the records it kept, with
 * the same sanitising, metadata and declarations as a full load of the file.
 * `notFlag` names the validity fields that hold a value other than a flag in
 * any record of the whole file.
 */
export function lasCropCloud(
  raw: RawPoints, header: LasHeader, origin: [number, number, number], sourceFormat: 'las' | 'laz', name: string,
  notFlag: readonly string[],
): PointCloud {
  return cloudFromRaw(raw, header, origin, sourceFormat, name, 1, undefined, [], { notFlag }, true);
}

/** Metadata naming the validity fields not read as flags, so an export declares them again. */
function withValidityMeaning(metadata: CloudMetadata | undefined, v: ValidityMeaning): CloudMetadata | undefined {
  if (v.notFlag.length === 0 && v.unconfirmed.length === 0) return metadata;
  return {
    ...metadata,
    spectral: {
      ...metadata?.spectral,
      ...(v.unconfirmed.length > 0 ? { validityUnconfirmed: v.unconfirmed } : {}),
      ...(v.bySample.length > 0 ? { validityUnconfirmedBySample: v.bySample } : {}),
      ...(v.notFlag.length > 0 ? { validityNotFlag: v.notFlag } : {}),
    },
  };
}

/**
 * Metadata with what an OpenLiDARViewer LAS declares about its history: the
 * selection it holds and the source fields it renamed, kept so the next
 * export states them again, and the note for an earlier file whose class
 * origin is unknown.
 */
function withDeclaredHistory(metadata: CloudMetadata | undefined, d: OlvDeclaration | undefined, classes: boolean): CloudMetadata | undefined {
  let m = metadata;
  if (d?.classOriginNote && classes) m = withLoadWarning(m, d.classOriginNote);
  if (d?.intensityNormalised) m = { ...m, intensityNormalisation: { rescaled: true, scans: [] } };
  if (d?.selection) m = { ...m, inheritedSelection: d.selection };
  if (d?.validityRenamed) m = { ...m, spectral: { ...m?.spectral, validityRenamed: d.validityRenamed } };
  return m;
}

/** Metadata with the truncation and its warning, when the body fell short. */
function truncated(metadata: CloudMetadata | undefined, t: Truncation | undefined): CloudMetadata | undefined {
  return t ? { ...withLoadWarning(metadata, truncationText(t)), truncation: t } : metadata;
}
