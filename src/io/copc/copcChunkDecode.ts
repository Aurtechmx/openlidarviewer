/**
 * copcChunkDecode.ts
 *
 * The `ChunkDecoder` interface and the pure decoding of raw LAS PDRF 6/7/8
 * point records into local-space attribute arrays.
 *
 * `decodeRecords` is the half of COPC decoding that needs no WASM: given the
 * *already-decompressed* records (the worker produces these via laz-perf), it
 * extracts positions, colour, intensity, classification, returns and GPS time.
 * It applies the coordinate bridge — `scaled · scale + offset` then the
 * render-origin subtraction, all in float64, with a single float32 store — so
 * survey-scale coordinates keep their precision.
 *
 * Pure — no DOM, no three.js, no WASM. The laz-perf decompression step lives
 * in `worker/copcWorker.ts`; this module is fully unit-tested in Node.
 */

import type { AreaFilterCounts, AreaRecordFilter } from './copcAreaFilter';
import { assertFiniteNodeTransform, assertFinitePositions } from '../streamingFiniteGuard';
import {
  normalizeClassificationFlagsByte,
  RECORD_CLASSIFICATION_FLAGS_OFFSET,
  RECORD_USER_DATA_OFFSET,
  RECORD_SCAN_ANGLE_EXT,
  RECORD_POINT_SOURCE_ID_EXT,
  RECORD_GPS_TIME_EXT,
  rawPointsBytesPerPoint,
  scanAngleToDegrees,
  extractBitFlag,
  extractScannerChannel,
} from '../lasDecodeShared';
import { minimumRecordLength } from '../../lasSemantics';
import { FLAG_NOT_A_FLAG, flagOf, type ValidityColumns } from '../lasExtraBytes';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID } from '../../model/PointCloud';

/** Per-chunk decode parameters. */
export interface ChunkDecodeMetadata {
  /** LAS point data record format — 6, 7, or 8. */
  pointDataRecordFormat: number;
  /** LAS point record length, in bytes. */
  pointRecordLength: number;
  /** Number of points in this chunk. */
  pointCount: number;
  /** LAS scale factors. */
  scale: [number, number, number];
  /** LAS offsets. */
  offset: [number, number, number];
  /**
   * The node's compressed size as the hierarchy declares it. laz-perf decodes
   * from a pointer with no length, so a shorter chunk would be decoded from
   * whatever memory follows it; decompressChunk refuses that when this is set.
   */
  compressedBytes?: number;
  /** Render origin, subtracted in float64 before the float32 store. */
  renderOrigin: [number, number, number];
  /**
   * File-level RGB bit-depth decision. When set, every chunk narrows colour the
   * SAME way (8-bit-in-low-byte copied verbatim vs 16-bit high-byte) instead of
   * each chunk deciding from its own max — so a cloud can't show two nodes in
   * different colour depths. A streaming source sets it to false once any decoded
   * chunk shows a value above 255 (see {@link DecodedChunk.rgbEightBit}).
   */
  rgbEightBit?: boolean;
  /**
   * Decode scan angle, user data, scanner channel, scan direction and
   * edge-of-flight-line. Default off — see `lasDecodeShared.ts`'s
   * `AllocRawPointsOptions` doc for what `undefined` means on the resulting
   * chunk when this is left off vs turned on.
   */
  pointSemantics?: boolean;
  /** Keep only the records a drawn polygon selects (see `copcAreaFilter`). Display decodes never set it. */
  area?: AreaRecordFilter;
  /**
   * Also return the stored 16-bit RGB, the near-infrared (PDRF 8) and the
   * Extra Bytes as stored, for a file export. Display decodes never set it.
   */
  storedValues?: boolean;
  /**
   * Record offsets of the `intensity_valid`, `rgb_valid` and `gps_time_valid`
   * Extra Bytes fields the file declares (see `recordValidityColumns`). When
   * set, the chunk carries {@link DecodedChunk.attributeInvalid}.
   */
  validity?: ValidityColumns | null;
}

/**
 * A decoded node chunk — local-space attributes ready for the GPU.
 *
 * Only `pointCount` and `positions` are required. Every measured channel is
 * optional because the chunk shape serves more than the LAS family: a `.pnts`
 * tile carries none of intensity, classification, returns or GPS time, and
 * allocating zero-filled arrays for them would spend 13 bytes per point saying
 * something false. An ABSENT channel and a channel of zeros are different
 * claims — zero classification means "never classified" and zero intensity is
 * not a measured zero — so a reader must be able to tell them apart.
 *
 * A consumer that needs a channel checks for it. Colour modes are gated by the
 * source's `colorModes()`, so a mode is never offered for a channel the format
 * cannot fill; the derived products (resident snapshot, profile section, point
 * inspector) report absence rather than substituting a default.
 *
 * The LAS-family decoders — COPC, EPT and the out-of-core tile store — fill
 * most of these on every chunk and are unaffected by the optionality; only
 * `classificationFlags` genuinely varies by source (see its own doc).
 */
export interface DecodedChunk {
  /** Points actually decoded (≤ the requested count if the input was short). */
  pointCount: number;
  /** Local-space positions, length `3 · pointCount`. */
  positions: Float32Array;
  /** Per-point intensity — absent when the format carries none. */
  intensity?: Uint16Array;
  /** Per-point classification — absent when the format carries none. */
  classification?: Uint8Array;
  /**
   * Per-point classification flags (bit0 Synthetic, bit1 Key-point, bit2
   * Withheld, bit3 Overlap — the normalised nibble {@link
   * normalizeClassificationFlagsByte} produces), one byte per point. Absent
   * when the source genuinely carries no flags channel — never a zero array,
   * since zero means "none of the flags are set" and absence means "not
   * recorded."
   */
  classificationFlags?: Uint8Array;
  /**
   * Points whose classification flags the file states twice (a packed field
   * and separate per-flag fields) with different values. Their Withheld bit is
   * set so terrain leaves them out. Absent when no point disagrees.
   */
  classificationFlagConflicts?: number;
  /** Notes on attributes the decoder could not keep, for the user to see. */
  attributeNotes?: string[];
  /** Per-point return number — absent when the format carries none. */
  returnNumber?: Uint8Array;
  /** Per-point total returns — absent when the format carries none. */
  returnCount?: Uint8Array;
  /** Per-point scan angle, in degrees — absent when the format carries none. */
  scanAngle?: Float32Array;
  /** Per-point user data byte — absent when the format carries none. */
  userData?: Uint8Array;
  /**
   * Per-point scanner channel — COPC nodes are always an extended point
   * format (PDRF 6/7/8), so this is always present for a COPC chunk.
   */
  scannerChannel?: Uint8Array;
  /** Per-point scan direction flag (0/1) — absent when the format carries none. */
  scanDirection?: Uint8Array;
  /** Per-point edge-of-flight-line flag (0/1) — absent when the format carries none. */
  edgeOfFlightLine?: Uint8Array;
  /** Per-point GPS time — absent when the format carries none. */
  gpsTime?: Float64Array;
  /** Per-point point source id — produced by `decodeRecords`, absent on fakes. */
  pointSourceId?: Uint16Array;
  /** Per-point RGB (0-255), length `3 · pointCount` — only for PDRF 7/8. */
  rgb?: Uint8Array;
  /**
   * Per-point surface normals, interleaved xyz, length `3 · pointCount`.
   *
   * Absent for the whole LAS family: a PDRF 6/7/8 record reserves no field for
   * one. A `.pnts` tile can state them, through either a float32 `NORMAL` or an
   * oct-encoded `NORMAL_OCT16P` accessor, and that is the only source that
   * fills this today.
   *
   * A normal is a MEASUREMENT, so this is never synthesised, defaulted or
   * zero-filled. A zero triple is not "no normal": it is a degenerate direction,
   * and a consumer cannot tell the two apart once one has been written. Absence
   * is the only honest way to say the surface was never measured.
   */
  normals?: Float32Array;
  /**
   * The RGB bit-depth decision this chunk used (true = 8-bit-in-low-byte copied
   * verbatim, false = 16-bit high-byte). Undefined when the chunk carries no
   * RGB. A streaming source pins 16-bit (false) from it and feeds that back as
   * {@link ChunkDecodeMetadata.rgbEightBit} so all later chunks match.
   */
  rgbEightBit?: boolean;
  /** What the polygon test of a drawn-area read saw; present only when {@link ChunkDecodeMetadata.area} was set. */
  area?: AreaFilterCounts;
  /** Stored 16-bit RGB, interleaved; only with {@link ChunkDecodeMetadata.storedValues}. */
  rgb16?: Uint16Array;
  /** Stored near-infrared of a PDRF 8 record; only with {@link ChunkDecodeMetadata.storedValues}. */
  nir?: Uint16Array;
  /** The record bytes past the format's own fields, as stored; only with {@link ChunkDecodeMetadata.storedValues}. */
  extraBytes?: Uint8Array;
  /**
   * Per-point missing-sample bits (`ATTR_INTENSITY_INVALID`,
   * `ATTR_COLOUR_INVALID`, `ATTR_TIME_INVALID`) read from the validity Extra
   * Bytes, one byte per point. Absent when the file declares no validity field
   * or no point of this node is marked.
   */
  attributeInvalid?: Uint8Array;
  /**
   * The bits whose validity field held a value in this node that is not a
   * flag. Such a field is not a validity mask, so its bit is cleared here and
   * the resident snapshot clears it for every node.
   */
  validityNotFlag?: number;
}

/**
 * Decodes one node's bytes into local-space attributes.
 *
 * The metadata type is a parameter because the scheduler never inspects it: it
 * takes whatever the source returns and hands it to the decoder that source was
 * built with. A LAZ decoder keeps the default and is unchanged; a decoder for
 * another body, such as a `.pnts` tile, names its own metadata instead.
 */
export interface ChunkDecoder<TMeta = ChunkDecodeMetadata> {
  decode(chunk: ArrayBuffer, meta: TMeta, signal?: AbortSignal): Promise<DecodedChunk>;
  /**
   * Set aside the memory one decode needs, under the signal it will be called
   * with. False when there is no room until another decode ends. A decoder
   * without this method is limited by the count of concurrent decodes alone.
   */
  reserve?(signal: AbortSignal, meta: TMeta): boolean;
  /** The request behind `signal` is over, whether or not it was decoded. */
  release?(signal: AbortSignal): void;
  /** The user asked for the failed nodes again. */
  retryRequested?(): void;
}

/**
 * Peak decoded channel-array bytes per point for one PDRF 6/7/8 node, matching
 * exactly what {@link decodeRecords} allocates and holds LIVE at once. Derived
 * from {@link rawPointsBytesPerPoint} — the same per-format width formula the
 * static LAS/LAZ decoder and the byte-budget guards use — so this cannot drift
 * from what `decodeRecords` actually allocates for the same `pdrf` and
 * `pointSemantics`. PDRF 7 and 8's colour is charged at 9, not 3: the staged
 * Uint16 rgb16 (3 · 2 = 6) and the narrowed Uint8 rgb (3) are both RESIDENT
 * while the narrow loop runs. PDRF 8's NIR is not decoded, so it is not
 * charged. Returns {@link Number.POSITIVE_INFINITY} for a non-usable count so
 * a nonsense value reads as over-budget rather than as zero.
 */
export function copcDecodedChannelBytes(
  pdrf: number,
  pointCount: number,
  pointSemantics = false,
): number {
  if (!Number.isFinite(pointCount) || pointCount < 0) return Number.POSITIVE_INFINITY;
  return pointCount * rawPointsBytesPerPoint(pdrf, { pointSemantics });
}

/** RGB triple offset in PDRF 7 and 8. */
const RGB_OFFSET = 30;
/** Near-infrared offset in PDRF 8. */
const NIR_OFFSET = 36;

/**
 * Decode raw (decompressed) LAS PDRF 6/7/8 records into a {@link DecodedChunk}.
 *
 * If `raw` is shorter than `pointCount · pointRecordLength` — a truncated or
 * partial decode — the point count is clamped to what is actually present,
 * never read past the buffer.
 */
export function decodeRecords(
  raw: Uint8Array,
  meta: ChunkDecodeMetadata,
): DecodedChunk {
  const len = meta.pointRecordLength;
  const n = Math.max(0, Math.min(meta.pointCount, Math.floor(raw.byteLength / len)));
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  // Fail fast before decoding a whole node when its transform is outright
  // non-finite (a NaN/Inf scale, offset, or render origin from a bad header).
  // This is the cheap common case; it does NOT catch a transform that is finite
  // but so extreme that `int32 · scale + offset` overflows to Infinity, so the
  // finished positions are scanned once below as the backstop.
  assertFiniteNodeTransform(meta.scale, meta.offset, meta.renderOrigin);
  const [sx, sy, sz] = meta.scale;
  const [ox, oy, oz] = meta.offset;
  const [rx, ry, rz] = meta.renderOrigin;
  const hasRgb = meta.pointDataRecordFormat === 7 || meta.pointDataRecordFormat === 8;
  const pointSemantics = meta.pointSemantics ?? false;

  const positions = new Float32Array(n * 3);
  const intensity = new Uint16Array(n);
  const classification = new Uint8Array(n);
  // COPC is always an extended point format (PDRF 6/7/8), so the flags byte
  // is always unpacked as the extended layout — see
  // `RECORD_CLASSIFICATION_FLAGS_OFFSET` / `normalizeClassificationFlagsByte`.
  const classificationFlags = new Uint8Array(n);
  const returnNumber = new Uint8Array(n);
  const returnCount = new Uint8Array(n);
  // Scan angle / user data / scanner channel / scan direction /
  // edge-of-flight-line decode only when the caller opts in — see
  // `AllocRawPointsOptions` in lasDecodeShared.ts for what `undefined` on the
  // resulting chunk means in each state.
  const scanAngle = pointSemantics ? new Float32Array(n) : undefined;
  const userData = pointSemantics ? new Uint8Array(n) : undefined;
  // COPC is always an extended point format, so scanner channel is always
  // materialised when `pointSemantics` is on — unlike EPT laszip, which also
  // serves legacy PDRFs.
  const scannerChannel = pointSemantics ? new Uint8Array(n) : undefined;
  const scanDirection = pointSemantics ? new Uint8Array(n) : undefined;
  const edgeOfFlightLine = pointSemantics ? new Uint8Array(n) : undefined;
  const gpsTime = new Float64Array(n);
  const pointSourceId = new Uint16Array(n);
  const rgb16 = hasRgb ? new Uint16Array(n * 3) : undefined;
  let maxRgb = 0;
  const stored = meta.storedValues === true;
  const nir = stored && meta.pointDataRecordFormat === 8 ? new Uint16Array(n) : undefined;
  const core = minimumRecordLength(meta.pointDataRecordFormat) ?? len;
  const extraWidth = stored ? Math.max(0, len - core) : 0;
  const extraBytes = extraWidth > 0 ? new Uint8Array(n * extraWidth) : undefined;
  // Validity flags, read per field under its own scale, offset and no-data
  // value, as a LAS load reads them. A no-data flag does not mark the point.
  const v = meta.validity ?? null;
  const vi = v?.intensity ?? null;
  const vr = hasRgb ? v?.rgb ?? null : null;
  const vt = v?.time ?? null;
  const ci = v?.codes?.intensity, cr = v?.codes?.rgb, ct = v?.codes?.time;
  let attributeInvalid = vi !== null || vr !== null || vt !== null ? new Uint8Array(n) : undefined;
  let marked = 0;
  let notFlag = 0;

  for (let i = 0; i < n; i++) {
    const p = i * len;
    // Coordinate bridge: f64 scale/offset, f64 origin subtraction, f32 store.
    positions[i * 3] = view.getInt32(p, true) * sx + ox - rx;
    positions[i * 3 + 1] = view.getInt32(p + 4, true) * sy + oy - ry;
    positions[i * 3 + 2] = view.getInt32(p + 8, true) * sz + oz - rz;

    intensity[i] = view.getUint16(p + 12, true);
    const returnByte = view.getUint8(p + 14);
    returnNumber[i] = returnByte & 0x0f;
    returnCount[i] = (returnByte >> 4) & 0x0f;
    classification[i] = view.getUint8(p + 16);
    const flagByte = view.getUint8(p + RECORD_CLASSIFICATION_FLAGS_OFFSET);
    classificationFlags[i] = normalizeClassificationFlagsByte(flagByte, true);
    if (pointSemantics) {
      // Scan direction and edge-of-flight-line live in bits 6/7 of the same
      // extended flags byte the classification flags come from.
      scanDirection![i] = extractBitFlag(flagByte, 6);
      edgeOfFlightLine![i] = extractBitFlag(flagByte, 7);
      scannerChannel![i] = extractScannerChannel(flagByte);
      scanAngle![i] = scanAngleToDegrees(view.getInt16(p + RECORD_SCAN_ANGLE_EXT, true), true);
      userData![i] = view.getUint8(p + RECORD_USER_DATA_OFFSET);
    }
    pointSourceId[i] = view.getUint16(p + RECORD_POINT_SOURCE_ID_EXT, true);
    gpsTime[i] = view.getFloat64(p + RECORD_GPS_TIME_EXT, true);

    if (rgb16) {
      const r = view.getUint16(p + RGB_OFFSET, true);
      const g = view.getUint16(p + RGB_OFFSET + 2, true);
      const b = view.getUint16(p + RGB_OFFSET + 4, true);
      rgb16[i * 3] = r;
      rgb16[i * 3 + 1] = g;
      rgb16[i * 3 + 2] = b;
      if (r > maxRgb) maxRgb = r;
      if (g > maxRgb) maxRgb = g;
      if (b > maxRgb) maxRgb = b;
    }
    if (nir) nir[i] = view.getUint16(p + NIR_OFFSET, true);
    if (extraBytes) extraBytes.set(raw.subarray(p + core, p + core + extraWidth), i * extraWidth);
    if (attributeInvalid) {
      let bits = 0;
      if (vi !== null) {
        const f = flagOf(raw[p + vi], ci);
        if (f === 0) bits |= ATTR_INTENSITY_INVALID;
        else if (f === FLAG_NOT_A_FLAG) notFlag |= ATTR_INTENSITY_INVALID;
      }
      if (vr !== null) {
        const f = flagOf(raw[p + vr], cr);
        if (f === 0) bits |= ATTR_COLOUR_INVALID;
        else if (f === FLAG_NOT_A_FLAG) notFlag |= ATTR_COLOUR_INVALID;
      }
      if (vt !== null) {
        const f = flagOf(raw[p + vt], ct);
        if (f === 0) bits |= ATTR_TIME_INVALID;
        else if (f === FLAG_NOT_A_FLAG) notFlag |= ATTR_TIME_INVALID;
      }
      attributeInvalid[i] = bits;
      marked |= bits;
    }
  }
  // A field holding a value that is not a flag is not a validity mask: its bit
  // is dropped, as a LAS load ignores the whole field.
  if (attributeInvalid && (marked & notFlag) !== 0) {
    const keep = ~notFlag & 0xff;
    for (let i = 0; i < n; i++) attributeInvalid[i] &= keep;
    marked &= keep;
  }
  if (marked === 0) attributeInvalid = undefined;

  let rgb: Uint8Array | undefined;
  let rgbEightBit: boolean | undefined;
  if (rgb16) {
    rgb = new Uint8Array(n * 3);
    // LAS RGB is nominally 16-bit; some writers store 8-bit values in the low
    // byte. Prefer the file-level decision the source passed (so every node of a
    // cloud narrows identically); otherwise fall back to this chunk's own max —
    // ≤ 255 ⇒ 8-bit-in-low-byte (copied verbatim), else 16-bit (high byte).
    rgbEightBit = meta.rgbEightBit ?? (maxRgb <= 255);
    for (let i = 0; i < rgb16.length; i++) {
      rgb[i] = rgbEightBit ? rgb16[i] : rgb16[i] >> 8;
    }
  }

  // Backstop the up-front transform check: a finite-but-extreme scale/offset can
  // still overflow a coordinate to ±Infinity, so refuse the node if any did.
  assertFinitePositions(positions);

  return {
    pointCount: n,
    positions,
    intensity,
    classification,
    classificationFlags,
    returnNumber,
    returnCount,
    scanAngle,
    userData,
    scannerChannel,
    scanDirection,
    edgeOfFlightLine,
    gpsTime,
    pointSourceId,
    rgb,
    rgbEightBit,
    ...(stored && rgb16 ? { rgb16 } : {}),
    ...(nir ? { nir } : {}),
    ...(extraBytes ? { extraBytes } : {}),
    ...(attributeInvalid ? { attributeInvalid } : {}),
    ...(notFlag !== 0 ? { validityNotFlag: notFlag } : {}),
  };
}

/**
 * The decode metadata of one node, from the parsed LAS header. The streamed
 * display and a read of the file both build on it, so a node is decoded under
 * the same record layout, coordinate bridge and validity fields on either path.
 */
export function nodeDecodeMeta(
  header: Pick<ChunkDecodeMetadata, 'pointDataRecordFormat' | 'pointRecordLength' | 'scale' | 'offset'>,
  record: { readonly pointCount: number; readonly byteSize: number },
  renderOrigin: readonly [number, number, number],
  validity?: ValidityColumns | null,
): ChunkDecodeMetadata {
  return {
    pointDataRecordFormat: header.pointDataRecordFormat,
    pointRecordLength: header.pointRecordLength,
    pointCount: record.pointCount,
    compressedBytes: record.byteSize,
    scale: header.scale,
    offset: header.offset,
    renderOrigin: [renderOrigin[0], renderOrigin[1], renderOrigin[2]],
    // The node's missing-sample mask is read from these fields.
    ...(validity ? { validity } : {}),
  };
}

/**
 * Take the `notFlag` bits out of a chunk's missing-sample mask, in place: a
 * field that holds a value that is not a flag marks no sample as missing. The
 * mask is dropped when no bit is left. Returns the bits the mask still uses.
 */
export function withdrawValidityBits(chunk: DecodedChunk, notFlag: number): number {
  const mask = chunk.attributeInvalid;
  if (!mask) return 0;
  const keep = ~notFlag & 0xff;
  let bits = 0;
  for (let i = 0; i < mask.length; i++) bits |= (mask[i] &= keep);
  if (bits === 0) delete chunk.attributeInvalid;
  return bits;
}

/**
 * The bits whose validity field holds a value that is not a flag in any of
 * the `meta.pointCount` records of `raw`, read under each field's own scale,
 * offset and no-data value. 0 when the file declares no validity field. A
 * drawn-area or clip-box read runs this over the whole node before keeping
 * the records it selects, so the evidence does not depend on the selection.
 */
export function validityNotFlagOf(raw: Uint8Array, meta: ChunkDecodeMetadata): number {
  const v = meta.validity ?? null;
  if (!v) return 0;
  const len = meta.pointRecordLength;
  const n = Math.max(0, Math.min(meta.pointCount, Math.floor(raw.byteLength / len)));
  const hasRgb = meta.pointDataRecordFormat === 7 || meta.pointDataRecordFormat === 8;
  const fields: [number, Uint8Array | undefined, number][] = [];
  if (v.intensity !== null) fields.push([v.intensity, v.codes?.intensity, ATTR_INTENSITY_INVALID]);
  if (hasRgb && v.rgb !== null) fields.push([v.rgb, v.codes?.rgb, ATTR_COLOUR_INVALID]);
  if (v.time !== undefined) fields.push([v.time, v.codes?.time, ATTR_TIME_INVALID]);
  let notFlag = 0;
  for (const [at, codes, bit] of fields) {
    for (let i = 0; i < n; i++) {
      if (flagOf(raw[i * len + at], codes) === FLAG_NOT_A_FLAG) { notFlag |= bit; break; }
    }
  }
  return notFlag;
}

/**
 * The transferable buffers of a decoded chunk — for zero-copy `postMessage`.
 * Each attribute array is created fresh in {@link decodeRecords}, so its
 * backing buffer is always a real `ArrayBuffer`. Channels the chunk does not
 * carry contribute nothing.
 */
export function chunkTransferables(decoded: DecodedChunk): ArrayBuffer[] {
  const out: ArrayBuffer[] = [decoded.positions.buffer as ArrayBuffer];
  // Every measured channel is optional on the chunk, so each is transferred
  // only when the decoder produced it. Listing an absent one would post a
  // buffer that is not there.
  if (decoded.intensity) out.push(decoded.intensity.buffer as ArrayBuffer);
  if (decoded.classification) out.push(decoded.classification.buffer as ArrayBuffer);
  if (decoded.classificationFlags) out.push(decoded.classificationFlags.buffer as ArrayBuffer);
  if (decoded.returnNumber) out.push(decoded.returnNumber.buffer as ArrayBuffer);
  if (decoded.returnCount) out.push(decoded.returnCount.buffer as ArrayBuffer);
  if (decoded.scanAngle) out.push(decoded.scanAngle.buffer as ArrayBuffer);
  if (decoded.userData) out.push(decoded.userData.buffer as ArrayBuffer);
  if (decoded.scannerChannel) out.push(decoded.scannerChannel.buffer as ArrayBuffer);
  if (decoded.scanDirection) out.push(decoded.scanDirection.buffer as ArrayBuffer);
  if (decoded.edgeOfFlightLine) out.push(decoded.edgeOfFlightLine.buffer as ArrayBuffer);
  if (decoded.gpsTime) out.push(decoded.gpsTime.buffer as ArrayBuffer);
  if (decoded.pointSourceId) out.push(decoded.pointSourceId.buffer as ArrayBuffer);
  if (decoded.rgb) out.push(decoded.rgb.buffer as ArrayBuffer);
  if (decoded.normals) out.push(decoded.normals.buffer as ArrayBuffer);
  if (decoded.area) out.push(decoded.area.flags.buffer as ArrayBuffer);
  if (decoded.rgb16) out.push(decoded.rgb16.buffer as ArrayBuffer);
  if (decoded.nir) out.push(decoded.nir.buffer as ArrayBuffer);
  if (decoded.extraBytes) out.push(decoded.extraBytes.buffer as ArrayBuffer);
  if (decoded.attributeInvalid) out.push(decoded.attributeInvalid.buffer as ArrayBuffer);
  return out;
}

