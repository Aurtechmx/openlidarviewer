/**
 * residentSnapshot.ts
 *
 * Assemble the decoded resident nodes of a streaming cloud into a single
 * in-memory {@link PointCloud} — the snapshot the Export / Convert panel writes
 * when a streaming (COPC / EPT) scan is open. Streaming point-cloud convert has
 * no full-resolution re-read (the source is remote / range-read), so the honest
 * export is exactly what is resident: the display-resolution points already
 * decoded and shown.
 *
 * Feasible with no GPU readback: `StreamingRenderer` keeps each resident node's
 * `DecodedChunk` CPU-side for recolouring, so this is a pure concatenation.
 * Positions stay in local (render-origin-shifted) space and `origin` records
 * the shift, exactly like a static cloud — `convertCloud` adds the origin back
 * to recover source coordinates.
 *
 * Pure — no DOM, no three.js, no GPU. Unit-testable in Node.
 */

import { inheritSource } from '../../model/sourceCredit';
import { markStreamedCloud } from '../../io/streamedClouds';
import type { DecodedChunk } from '../../io/copc/copcChunkDecode';
import { ValidityEvidence } from '../../io/lasExtraBytes';
import type { CopcHeaderInfo } from '../../io/copc/copcTypes';
import {
  ATTR_COLOUR_INVALID,
  ATTR_INTENSITY_INVALID,
  ATTR_TIME_INVALID,
  PointCloud,
  type CloudMetadata,
} from '../../model/PointCloud';
import { streamedSpectral } from '../../io/sourceSpectral';
import { streamedAcquisition } from '../../convert/acquisitionFields';
import type { CrsInfo } from '../../io/crs';
import { renderLocalPositions } from '../../model/pointFrames';
import type { SourceFormat } from '../../io/sniffFormat';
import type { StreamingSource } from './StreamingSource';

/** Non-geometry inputs the snapshot needs from the streaming source. */
export interface ResidentSnapshotOptions {
  /** The streaming source, whose address and credit the snapshot takes. */
  source?: object;
  /** The render-origin the chunk positions were recentred against. */
  origin: readonly [number, number, number];
  /** Display name (the scan / file name). */
  name: string;
  /** Source format for provenance — COPC and EPT both decode LAZ records. */
  sourceFormat: SourceFormat;
  /** Provenance metadata (CRS, sensor, …) when the source carries it. */
  metadata?: CloudMetadata;
  /**
   * The SOURCE file's declared total, when the streaming metadata carries it.
   * Rides `PointCloud.sourceDeclaredPointCount` so the exporters can state
   * resident-of-source; `declaredPointCount` stays the resident total so the
   * Health Check keeps reading the snapshot as internally consistent.
   */
  sourcePointCount?: number;
  /**
   * The source's validity evidence. When given, the snapshot (what an export
   * of a streamed scan writes) keeps a mask bit only for a field the evidence
   * has settled as a flag across the whole file, never on what the resident
   * nodes happen to hold.
   */
  validityEvidence?: ValidityEvidence;
}

/**
 * The metadata a snapshot carries: the CRS, what the display colours cannot
 * hold, the acquisition fields the source has, the step of 32-bit source
 * coordinates, an intensity the file declares normalised, and for a COPC source the GPS
 * time convention and synthetic-return declaration its LAS header makes.
 */
export function streamedMetadata(
  cloud: Parameters<typeof streamedSpectral>[0] & Pick<StreamingSource, 'sourceFloat32' | 'intensityNormalised' | 'intensityInSourceField'>,
  crs: CrsInfo | null,
): Pick<ResidentSnapshotOptions, 'metadata'> {
  const spectral = streamedSpectral(cloud);
  const header = cloud.kind === 'copc'
    ? (cloud.metadata as { readonly header?: Pick<CopcHeaderInfo, 'gpsTimeType' | 'syntheticReturnNumbers'> } | undefined)?.header
    : undefined;
  const metadata: CloudMetadata = {
    ...(crs ? { crs } : {}),
    ...(spectral ? { spectral } : {}),
    ...streamedAcquisition(cloud),
    ...(cloud.sourceFloat32 ? { sourceFloat32: cloud.sourceFloat32 } : {}),
    ...(cloud.intensityNormalised ? { intensityNormalisation: { rescaled: true, scans: [], ...(cloud.intensityInSourceField ? { inSourceField: true as const } : {}) } } : {}),
    ...(header?.gpsTimeType ? { gpsTimeType: header.gpsTimeType } : {}),
    ...(header?.syntheticReturnNumbers ? { syntheticReturnNumbers: true as const } : {}),
  };
  return Object.keys(metadata).length > 0 ? { metadata } : {};
}

/**
 * Concatenate the decoded resident chunks into one PointCloud, or return null
 * when nothing is resident yet.
 *
 * EVERY per-point channel — intensity, classification, classification flags,
 * returns, GPS time, RGB and point-source id — is emitted only when EVERY
 * chunk carries it, so a partially-attributed set never produces a
 * half-filled array the writers would misread. A chunk from a format that
 * carries none of a given channel (a `.pnts` tile, or an EPT tile whose
 * writer omitted the flags channel) would otherwise contribute zeros an
 * exported LAS would present as real classifications, flags and readings.
 * `PointCloud` already treats each of these as optional, so the writers omit
 * the field rather than write a fabricated one. A channel some chunks carry
 * and others do not is named on the snapshot (`streamedPartialChannels`), so
 * an export says it was left out.
 */
export function buildResidentSnapshot(
  chunks: readonly DecodedChunk[],
  opts: ResidentSnapshotOptions,
): PointCloud | null {
  let total = 0;
  for (const c of chunks) total += c.pointCount;
  if (total === 0) return null;

  const positions = new Float32Array(total * 3);

  /** Channels some loaded chunks carry and others do not, named for the export. */
  const partialChannels: string[] = [];
  /**
   * Whether every chunk carries this channel at full length. A channel only
   * some chunks carry is added to `partialChannels` under `label`.
   */
  const everyChunkHas = (
    pick: (c: DecodedChunk) => ArrayLike<number> | undefined,
    perPoint: number,
    label: string,
  ): boolean => {
    const has = (c: DecodedChunk): boolean => (pick(c)?.length ?? -1) >= c.pointCount * perPoint;
    if (chunks.every(has)) return true;
    if (chunks.some((c) => c.pointCount > 0 && has(c))) partialChannels.push(label);
    return false;
  };

  const intensity = everyChunkHas((c) => c.intensity, 1, 'intensity') ? new Uint16Array(total) : undefined;
  const classification = everyChunkHas((c) => c.classification, 1, 'classification')
    ? new Uint8Array(total)
    : undefined;
  const classificationFlags = everyChunkHas((c) => c.classificationFlags, 1, 'classification flags')
    ? new Uint8Array(total)
    : undefined;
  const returnNumber = everyChunkHas((c) => c.returnNumber, 1, 'return number')
    ? new Uint8Array(total)
    : undefined;
  const returnCount = everyChunkHas((c) => c.returnCount, 1, 'number of returns') ? new Uint8Array(total) : undefined;
  const scanAngle = everyChunkHas((c) => c.scanAngle, 1, 'scan angle') ? new Float32Array(total) : undefined;
  const userData = everyChunkHas((c) => c.userData, 1, 'user data') ? new Uint8Array(total) : undefined;
  const scannerChannel = everyChunkHas((c) => c.scannerChannel, 1, 'scanner channel')
    ? new Uint8Array(total)
    : undefined;
  const scanDirection = everyChunkHas((c) => c.scanDirection, 1, 'scan direction')
    ? new Uint8Array(total)
    : undefined;
  const edgeOfFlightLine = everyChunkHas((c) => c.edgeOfFlightLine, 1, 'edge of flight line')
    ? new Uint8Array(total)
    : undefined;
  const gpsTime = everyChunkHas((c) => c.gpsTime, 1, 'GPS time') ? new Float64Array(total) : undefined;
  const colors = everyChunkHas((c) => c.rgb, 3, 'colour') ? new Uint8Array(total * 3) : undefined;
  const pointSourceId = everyChunkHas((c) => c.pointSourceId, 1, 'point source ID')
    ? new Uint16Array(total)
    : undefined;
  // Surface normals, from a `.pnts` tileset. Same all-or-nothing rule: a
  // half-filled array would report a measured direction for points that state
  // none, and nothing downstream could tell which half was which.
  const normals = everyChunkHas((c) => c.normals, 3, 'normals') ? new Float32Array(total * 3) : undefined;
  // The missing-sample mask. A chunk without one has no point marked, so it
  // contributes zeros; a field that was not a flag in any resident node is
  // dropped for all of them, and a bit is kept only where the channel it
  // marks is in the snapshot.
  let notFlag = 0;
  let anyMask = false;
  for (const c of chunks) {
    notFlag |= c.validityNotFlag ?? 0;
    if (c.attributeInvalid && c.attributeInvalid.length >= c.pointCount) anyMask = true;
  }
  const held = (intensity ? ATTR_INTENSITY_INVALID : 0) | (colors ? ATTR_COLOUR_INVALID : 0) | (gpsTime ? ATTR_TIME_INVALID : 0);
  const maskKeep = ~notFlag & (opts.validityEvidence ? opts.validityEvidence.settled(held) : held);
  let attributeInvalid = anyMask && maskKeep !== 0 ? new Uint8Array(total) : undefined;
  let maskMarked = 0;

  let p = 0; // running point offset
  for (const c of chunks) {
    const n = c.pointCount;
    positions.set(renderLocalPositions(c).subarray(0, n * 3), p * 3);
    if (intensity && c.intensity) intensity.set(c.intensity.subarray(0, n), p);
    if (classification && c.classification) {
      classification.set(c.classification.subarray(0, n), p);
    }
    if (classificationFlags && c.classificationFlags) {
      classificationFlags.set(c.classificationFlags.subarray(0, n), p);
    }
    if (returnNumber && c.returnNumber) returnNumber.set(c.returnNumber.subarray(0, n), p);
    if (returnCount && c.returnCount) returnCount.set(c.returnCount.subarray(0, n), p);
    if (scanAngle && c.scanAngle) scanAngle.set(c.scanAngle.subarray(0, n), p);
    if (userData && c.userData) userData.set(c.userData.subarray(0, n), p);
    if (scannerChannel && c.scannerChannel) {
      scannerChannel.set(c.scannerChannel.subarray(0, n), p);
    }
    if (scanDirection && c.scanDirection) scanDirection.set(c.scanDirection.subarray(0, n), p);
    if (edgeOfFlightLine && c.edgeOfFlightLine) {
      edgeOfFlightLine.set(c.edgeOfFlightLine.subarray(0, n), p);
    }
    if (gpsTime && c.gpsTime) gpsTime.set(c.gpsTime.subarray(0, n), p);
    if (colors && c.rgb) colors.set(c.rgb.subarray(0, n * 3), p * 3);
    if (pointSourceId && c.pointSourceId) pointSourceId.set(c.pointSourceId.subarray(0, n), p);
    if (normals && c.normals) normals.set(c.normals.subarray(0, n * 3), p * 3);
    const m = c.attributeInvalid;
    if (attributeInvalid && m && m.length >= n) {
      for (let i = 0; i < n; i++) {
        const bits = m[i] & maskKeep;
        attributeInvalid[p + i] = bits;
        maskMarked |= bits;
      }
    }
    p += n;
  }

  if (maskMarked === 0) attributeInvalid = undefined;

  const snapshot = new PointCloud({
    positions,
    ...(intensity ? { intensity } : {}),
    ...(classification ? { classification } : {}),
    ...(classificationFlags ? { classificationFlags } : {}),
    ...(returnNumber ? { returnNumber } : {}),
    ...(returnCount ? { returnCount } : {}),
    ...(scanAngle ? { scanAngle } : {}),
    ...(userData ? { userData } : {}),
    ...(scannerChannel ? { scannerChannel } : {}),
    ...(scanDirection ? { scanDirection } : {}),
    ...(edgeOfFlightLine ? { edgeOfFlightLine } : {}),
    ...(gpsTime ? { gpsTime } : {}),
    ...(colors ? { colors } : {}),
    ...(pointSourceId ? { pointSourceId } : {}),
    ...(normals ? { normals } : {}),
    ...(attributeInvalid ? { attributeInvalid } : {}),
    origin: [opts.origin[0], opts.origin[1], opts.origin[2]],
    sourceFormat: opts.sourceFormat,
    name: opts.name,
    // A streaming snapshot is exactly what is resident — the decoded count IS
    // the declared count for this in-memory cloud, so the Health Check doesn't
    // read it as a lossy decode of a larger file.
    declaredPointCount: total,
    decodedPointCount: total,
    ...(opts.sourcePointCount !== undefined && opts.sourcePointCount > total
      ? { sourceDeclaredPointCount: opts.sourcePointCount }
      : {}),
    ...(opts.metadata ? { metadata: opts.metadata } : {}),
  });
  // Exports of this snapshot record that the source digest is not available,
  // and name the channels left out because not every loaded chunk carries them.
  markStreamedCloud(snapshot, partialChannels);
  return opts.source ? inheritSource(snapshot, opts.source) : snapshot;
}

/**
 * The snapshot option carrying a streamed cloud's validity ledger, when it has
 * one, so a display-sample export keeps only the mask bits the whole file has
 * settled as flags.
 */
export function snapshotValidity(cloud: object): { validityEvidence?: ValidityEvidence } {
  const evidence = (cloud as { validityEvidence?: unknown }).validityEvidence;
  return evidence instanceof ValidityEvidence ? { validityEvidence: evidence } : {};
}
