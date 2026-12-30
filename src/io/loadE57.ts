/**
 * loadE57.ts
 *
 * Adapts the from-scratch E57 parser (`io/e57/`) to a `PointCloud`. It merges
 * every scan in the file, applies each scan's pose, filters points flagged
 * invalid, and bridges global coordinates into the viewer's local space — the
 * same coordinate bridge the LAS loader uses, so an E57 behaves natively.
 *
 * Scope: the common real-world E57 files mainstream scanners produce —
 * Cartesian or spherical coordinates plus colour / intensity / classification /
 * normals / return numbers, and the root coordinate metadata as the cloud's
 * CRS. Multi-scan files merge into one cloud.
 */

import { parseE57 } from './e57/parseE57';
import type { E57ScanData } from './e57/parseE57';
import type { E57Metadata, E57Pose, E57Range, E57SourceMetadata } from './e57/schema';
import { preflightE57, e57FieldIsConsumedForScan, e57LocalFieldName, e57CoordinateKind } from './e57/preflight';
import { planE57Decode, e57TooLargeMessage, e57NoPlanMessage } from './loadPlan';
import type { E57DecodePlan } from './loadPlan';
import { formatByteSize } from './formatByteSize';
import { LoadError } from './loadErrors';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, PointCloud } from '../model/PointCloud';
import type { CloudMetadata, IntensityScanMapping, SourceFloat32Step } from '../model/PointCloud';
import { declaredCaptureFromSourceMetadata } from '../diagnostics/declaredCapture';
import { formatSpecificationCrs } from '../geo/CoordinateTypes';
import { crsFromEpsg, crsFromWkt } from './crs';
import type { CrsInfo } from './crs';
import { outputRecordFor, sanitizeAndRecenter } from './sanitizeCloud';
import { coarserFloat32Step, largestFloat32Steps, placedFloat32Step } from './sourceFloat32';
import { rgb16IsExact, type ChannelGap, type SourceIntensityFacts, type SourceSpectral } from './sourceSpectral';
import { shortestFloat32 } from './pcdIntensity';
import { remapFrames } from './organizedRangeRemap';
import { E57GridBuilder } from './e57/structuredFrames';
import { e57StructuredRequestsForScan } from './e57/structuredSink';
import { withLinkageUnavailable } from '../model/OrganizedRange';
import type { AcquisitionPose, OrganizedRangeFrame, OrganizedRangeSet } from '../model/OrganizedRange';
import { remapAcquisitionStations } from './acquisitionStationsRemap';
import type { AcquisitionStation, AcquisitionStationSet } from '../model/AcquisitionStations';
import { ADJUSTED_STANDARD_GPS_OFFSET, TIME_OFFSET_FIELD, e57TimeMode, gpsFromOffsets, timeOffsetExtraBytes } from './e57/pointTime';

/** Clamp a value into the 0–255 byte range. */
function clampByte(v: number): number {
  if (v < 0) return 0;
  if (v > 255) return 255;
  return Math.round(v);
}

/** Clamp a value into the 0–65535 uint16 range. */
function clampU16(v: number): number {
  if (v < 0) return 0;
  if (v > 65535) return 65535;
  return Math.round(v);
}

/** Scans named in a load warning before the rest are counted. */
const SCANS_NAMED = 5;

/** `"A", "B"` (and N more), for a load warning. */
function scanList(scans: readonly E57ScanData[]): string {
  const named = scans.slice(0, SCANS_NAMED).map((s) => `"${s.name}"`).join(', ');
  const more = scans.length - SCANS_NAMED;
  return more > 0 ? `${named} and ${more} more` : named;
}

/** The affine intensity map for one scan, and the rule that produced it. */
interface IntensityMap {
  scale: number;
  bias: number;
  rule: IntensityScanMapping['rule'];
  minimum?: number;
  maximum?: number;
}

/**
 * The affine map `v → v · scale + bias` that takes a scan's raw intensity to
 * the 0–65535 store.
 *
 * When the scan declares `intensityLimits`, ASTM E2807 makes them the range of
 * the channel, so it is normalised (v − min) / (max − min) · 65535: a signed
 * range such as −2048..2047 maps its minimum to 0 rather than clamping every
 * negative value to 0. A degenerate declaration (max ≤ min) carries no usable
 * range and falls through to the no-limits rule.
 *
 * With no usable `intensityLimits`, an Integer or ScaledInteger intensity
 * field is normalised over the range its prototype declares (its `minimum` and
 * `maximum`, through the field's scale and offset), the same fallback the
 * colour channels use. Without that, a signed field such as −2048..2047 would
 * clamp every negative value to 0.
 *
 * A Float field declares no range, so the observed minimum and maximum of
 * the valid, finite values decide: a unit-range channel (every value from 0
 * to 1) is scaled by 65535; any other range, a negative value included, is
 * taken as a raw value and only rounded and clamped to 0–65535. The measured
 * values are then kept in `sourceIntensity`.
 */
function intensityMapFor(scan: E57ScanData): IntensityMap {
  const col = scan.columns.intensity;
  if (!col) return { scale: 1, bias: 0, rule: 'raw' };
  const lim = scan.intensityLimits;
  if (lim && lim.maximum > lim.minimum) {
    const scale = 65535 / (lim.maximum - lim.minimum);
    return { scale, bias: -lim.minimum * scale, rule: 'declared-limits', minimum: lim.minimum, maximum: lim.maximum };
  }
  const field = scan.fields.find((f) => f.name === 'intensity');
  if (
    field &&
    (field.type === 'integer' || field.type === 'scaledInteger') &&
    field.minimum !== undefined &&
    field.maximum !== undefined
  ) {
    const fs = field.type === 'scaledInteger' ? (field.scale ?? 1) : 1;
    const fo = field.type === 'scaledInteger' ? (field.offset ?? 0) : 0;
    const a = field.minimum * fs + fo;
    const b = field.maximum * fs + fo;
    const minimum = Math.min(a, b);
    const maximum = Math.max(a, b);
    if (maximum > minimum) {
      const scale = 65535 / (maximum - minimum);
      return { scale, bias: -minimum * scale, rule: 'declared-limits', minimum, maximum };
    }
  }
  // A value the file flags invalid (`isIntensityInvalid` ≠ 0) is not a
  // measurement, and a non-finite value is not a number, so neither decides
  // the observed range. A unit range needs every value in 0 to 1: a negative
  // value makes the channel raw.
  const flagged = scan.columns.isIntensityInvalid;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < col.length; i++) {
    if (flagged && flagged[i] !== 0) continue;
    const v = col[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min >= 0 && max > 0 && max <= 1
    ? { scale: 65535, bias: 0, rule: 'observed-unit-range', maximum: max }
    : { scale: 1, bias: 0, rule: 'raw' };
}

/*
 * What the 16-bit intensity store changes. A raw scan (scale 1, bias 0) whose
 * values are whole numbers from 0 to 65535 is stored exactly. Any other raw
 * value is rounded or clamped, and a normalised scan can give distinct
 * measured values the same 16-bit value or clamp a value outside its range.
 * Then the measured values are kept beside the store in `sourceIntensity`, as
 * PCD, PTX and text point lists do (see pcdIntensity.ts).
 */

/** What one scan's 16-bit store does to its valid intensity values. */
interface E57IntensityScanLoss {
  /** True when the store does not give back every measured value. */
  readonly lossy: boolean;
  /** Distinct measured values share one 16-bit value (normalised scans). */
  readonly merged: boolean;
  /** Values outside the range the map takes to 0 to 65535. */
  readonly clamped: number;
  /** Values inside that range whose mapped value is not a whole number. */
  readonly rounded: number;
}

/** The scan's intensity map and the measured range it takes onto 0 to 65535. */
interface E57IntensityMapRange {
  readonly scale: number;
  readonly bias: number;
  /** Lowest value stored without clamping. */
  readonly low: number;
  /** Highest value stored without clamping. */
  readonly high: number;
}

/**
 * Check one scan's intensity against its store. Records with a non-zero
 * `invalidState` are not merged, and values with a non-zero `flagged` are not
 * measurements, so neither is checked. A non-finite value is not checked
 * either. Clamping is judged against `low` and `high` rather than the mapped
 * value, so a declared maximum that maps to 65535.00000000001 is not counted.
 */
function e57IntensityLoss(
  values: ArrayLike<number>,
  count: number,
  map: E57IntensityMapRange,
  invalidState?: ArrayLike<number>,
  flagged?: ArrayLike<number>,
): E57IntensityScanLoss {
  const identity = map.scale === 1 && map.bias === 0;
  // First measured value seen for each 16-bit value, for a normalised scan.
  const seen = identity ? undefined : new Float64Array(65536).fill(NaN);
  let merged = false;
  let clamped = 0;
  let rounded = 0;
  for (let i = 0; i < count; i++) {
    if (invalidState && invalidState[i] !== 0) continue;
    if (flagged && flagged[i] !== 0) continue;
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < map.low || v > map.high) {
      clamped++;
      continue;
    }
    const mapped = v * map.scale + map.bias;
    const stored = clampU16(mapped);
    if (stored !== mapped) rounded++;
    if (seen) {
      const first = seen[stored];
      if (Number.isNaN(first)) seen[stored] = v;
      else if (first !== v) merged = true;
    }
  }
  const lossy = clamped > 0 || merged || (identity && rounded > 0);
  return { lossy, merged, clamped, rounded };
}

/** Bits a colour range needs, or 8 without a range. */
function colorBits(range: E57Range | undefined): number {
  if (!range || !(range.maximum > range.minimum)) return 8;
  return Math.ceil(Math.log2(range.maximum - range.minimum + 1));
}

/** One colour channel's map to 0–65535, the LAS colour range, or null when it is not wider than a byte. */
function colorMap16(range: E57Range | undefined): { scale: number; bias: number } | null {
  if (!range || colorBits(range) <= 8) return null;
  const scale = 65535 / (range.maximum - range.minimum);
  return { scale, bias: -range.minimum * scale };
}

/** One colour channel's map to 0–255: (v − min) / (max − min) · 255, or identity without a range. */
function colorMapFor(range: E57Range | undefined): { scale: number; bias: number } {
  if (!range || !(range.maximum > range.minimum)) return { scale: 1, bias: 0 };
  const scale = 255 / (range.maximum - range.minimum);
  return { scale, bias: -range.minimum * scale };
}

/** Rotate a point by a quaternion `[w, x, y, z]`. */
function rotate(
  px: number,
  py: number,
  pz: number,
  q: [number, number, number, number],
): [number, number, number] {
  const [w, x, y, z] = q;
  // t = 2 · (q.xyz × p)
  const tx = 2 * (y * pz - z * py);
  const ty = 2 * (z * px - x * pz);
  const tz = 2 * (x * py - y * px);
  // p + w·t + (q.xyz × t)
  return [
    px + w * tx + (y * tz - z * ty),
    py + w * ty + (z * tx - x * tz),
    pz + w * tz + (x * ty - y * tx),
  ];
}

/**
 * The step of one scan's Cartesian fields declared as single-precision floats,
 * under the scan's pose. Records flagged invalid are not points and do not count.
 */
function cartesianFloat32Step(scan: E57ScanData, invalid: Float64Array | undefined): SourceFloat32Step | undefined {
  const single = (name: string): boolean => scan.fields.some((f) => f.name === name && f.type === 'float' && f.floatBytes === 4);
  const stored: [boolean, boolean, boolean] = [single('cartesianX'), single('cartesianY'), single('cartesianZ')];
  if (!stored.some(Boolean)) return undefined;
  const cols = [scan.columns.cartesianX, scan.columns.cartesianY, scan.columns.cartesianZ];
  const steps = largestFloat32Steps(scan.recordCount, (i, a) => (invalid && invalid[i] !== 0 ? NaN : cols[a][i]), stored);
  const q = scan.pose?.rotation ?? [1, 0, 0, 0];
  const t = scan.pose?.translation ?? [0, 0, 0];
  return placedFloat32Step(steps, [...rotate(1, 0, 0, q), 0, ...rotate(0, 1, 0, q), 0, ...rotate(0, 0, 1, q), 0, ...t, 1]);
}

/**
 * The declared pose (OB-INT-02) for one scan's station, as the file gives it.
 *
 * Only a scan that carries a `<pose>` element gets a station. E57 (ASTM E2807
 * §8.4.3.2) reads a missing pose as "the points are already in the file's
 * coordinate system": the identity transform is right for PLACING those
 * points, and the merge loop applies exactly that. It says nothing about
 * where the scanner stood, so a pose-less scan has no declared acquisition
 * station and no station is recorded for its records. An explicit pose at
 * the origin is still a declaration and keeps its station.
 */
function stationPoseForScan(pose: E57Pose): AcquisitionPose {
  const [w, x, y, z] = pose.rotation;
  return {
    worldTranslation: [pose.translation[0], pose.translation[1], pose.translation[2]],
    // E57 declares one pose and no second, scanner-frame position — there is
    // no `localPosition` here to be readable or malformed, matching the PCD
    // viewpoint's own `not-applicable` (loadPcd.ts).
    localPositionSource: 'not-applicable',
    rotation: { w, x, y, z },
    rotationSource: 'source-declared',
  };
}

/**
 * Which decoded coordinates a scan's points come from: its Cartesian X/Y/Z,
 * else its spherical range/azimuth/elevation, else none.
 */
function coordinatesOf(scan: E57ScanData): 'cartesian' | 'spherical' | null {
  return e57CoordinateKind(new Set(Object.keys(scan.columns)));
}

/** The invalid-state column that applies to a scan's coordinates, if any. */
function invalidStateOf(scan: E57ScanData): Float64Array | undefined {
  return coordinatesOf(scan) === 'spherical' ? scan.columns.sphericalInvalidState : scan.columns.cartesianInvalidState;
}

/**
 * Count a scan's valid points (those not flagged by the invalid-state column
 * of the coordinates they are read from). A scan with no usable coordinates
 * counts as ZERO: the merge loop skips it entirely, so counting its records
 * would size the merged arrays for points that are never written: phantom
 * zero-coordinate points parked at the local origin. The count and the merge
 * must agree on what merges.
 */
function countValid(scan: E57ScanData): number {
  if (coordinatesOf(scan) === null) return 0;
  const invalid = invalidStateOf(scan);
  if (!invalid) return scan.recordCount;
  let valid = 0;
  for (let i = 0; i < scan.recordCount; i++) if (invalid[i] === 0) valid++;
  return valid;
}

/** XML character references, which a text node may use for `"`, `&`, `<` and the rest. */
function decodeXmlText(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|quot|apos|lt|gt|amp);/g, (_m, ref: string) => {
    if (ref === 'quot') return '"';
    if (ref === 'apos') return "'";
    if (ref === 'lt') return '<';
    if (ref === 'gt') return '>';
    if (ref === 'amp') return '&';
    const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : _m;
  });
}

/**
 * The CRS a root `coordinateMetadata` declaration names.
 *
 * ASTM E2807 leaves the encoding to the writer; in practice it is WKT, or an
 * `EPSG:<code>` reference. WKT is resolved by the same reader the LAS WKT VLR
 * uses, so a recognised CRS carries its code, units and axes, and one that is
 * not recognised keeps its text verbatim with the horizontal CRS unresolved,
 * exactly as an unrecognised LAS WKT does. Nothing here assumes local metres
 * for a file that declared a CRS.
 */
function crsFromE57Declaration(text: string): CrsInfo {
  const decoded = decodeXmlText(text).trim();
  const code = /^EPSG\s*:\s*(\d+)$/i.exec(decoded);
  if (code) return crsFromEpsg(Number(code[1]));
  return crsFromWkt(decoded);
}

/** Build provenance metadata from the E57 file metadata. */
function e57Metadata(
  meta: E57Metadata,
  sourceMetadata: E57SourceMetadata | null,
  mergedScanCount: number,
  warnings: readonly string[],
): CloudMetadata | undefined {
  const out: CloudMetadata = {};
  // ASTM E2807 defines Cartesian coordinates in metres. A file that declares
  // no coordinate metadata is local coordinates in metres; one that declares
  // a CRS carries it as the file states it.
  const declared = sourceMetadata?.standard.find((f) => f.name === 'coordinateMetadata')?.value.trim() ?? '';
  out.crs = declared.length > 0 ? { ...crsFromE57Declaration(declared), e57Header: true } : formatSpecificationCrs('E57');
  if (meta.library) out.sourceSoftware = meta.library;
  if (mergedScanCount > 1) out.captureSensor = `${sourceMetadata?.standard.find((f) => (f.name === 'sensorModel' || f.name.endsWith(' sensorModel')) && f.value.trim().length > 0)?.value.trim() ?? 'sensor not declared'} (${mergedScanCount} merged scans)`;
  if (warnings.length > 0) out.loadWarnings = [...warnings];
  // Declared-only source metadata (standard + extension-namespace fields).
  // Carried as-declared; every surface that renders it must qualify it as
  // declared by the file, not verified.
  if (
    sourceMetadata &&
    (sourceMetadata.standard.length > 0 || sourceMetadata.extensions.length > 0)
  ) {
    out.sourceMetadata = sourceMetadata;
    // Precompute the declared-capture statement HERE (lazy loader chunk) so
    // the classifier wiring in the startup shell reads a plain field instead
    // of carrying the keyword scan.
    const declared = declaredCaptureFromSourceMetadata(sourceMetadata);
    if (declared) out.declaredCapture = declared;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Per-device tuning for the E57 decode plan. */
export interface LoadE57Options {
  /** True on phones — tightens the memory ceiling. */
  isMobile?: boolean;
  /** `navigator.deviceMemory` in GB, when the runtime reports it. */
  deviceMemoryGB?: number;
  /**
   * The decode plan the caller has already built from this file's declaration.
   * Supplied, it is used as given and nothing is re-planned: the stride applied
   * is the stride the caller's preload summary named.
   *
   * `loadFile` builds this on the main thread and posts it to the parse worker.
   * The plan is device-dependent (`memoryCeilingBytes` halves the ceiling on a
   * phone) and the mobile signal is a `matchMedia` query, which exists on
   * `Window` and not on a worker global scope. A worker that planned for itself
   * would therefore plan as a desktop for a phone user, applying a stride, or a
   * full decode, that the main thread had ruled out.
   */
  plan?: E57DecodePlan;
}

/**
 * Device signals for the decode plan, read from whatever runtime the loader
 * finds itself in.
 *
 * The touch-first mobile test is spelled out here rather than imported from the
 * UI layer, for the reason `io/workerPool/decodePoolSize.ts` gives for the same
 * duplication: `src/io` must not depend on `src/ui` for a decision this small.
 * Never throws. A DOM-free environment (a Node test, a worker global scope,
 * neither of which has `matchMedia`) reports no mobile signal and lands on the
 * desktop defaults. Those defaults are a LARGER ceiling than a phone's
 * (`memoryCeilingBytes` takes 0.6 of reported memory against mobile's 0.4, and
 * falls back to 1.5 GB against mobile's 600 MB), so this is not a safe place to
 * decide for a phone user. `LoadE57Options.plan` is how the main thread's
 * verdict reaches a worker.
 */
function readDeviceHints(): Required<Pick<LoadE57Options, 'isMobile'>> & LoadE57Options {
  let deviceMemoryGB: number | undefined;
  try {
    const mem = (globalThis as { navigator?: { deviceMemory?: number } }).navigator?.deviceMemory;
    deviceMemoryGB = typeof mem === 'number' && mem > 0 ? mem : undefined;
  } catch {
    /* no navigator — the fallback ceiling covers it */
  }
  let isMobile = false;
  try {
    const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
    if (typeof mm === 'function') {
      isMobile = mm.call(globalThis, '(pointer: coarse) and (hover: none)').matches;
    }
  } catch {
    /* matchMedia unavailable — treat as desktop, clamped anyway */
  }
  return { isMobile, deviceMemoryGB };
}

/**
 * Read the file's own declaration and plan the decode from it. The fallback for
 * a caller with no plan of its own: the batch converter's full-resolution
 * decode, and any direct `loadE57` call.
 *
 * FAILS CLOSED. A file that reaches here carries the E57 signature, so the
 * memory guard applies to it, and a declaration that will not parse leaves no
 * stride, no estimate and no ceiling to check against. The previous code caught
 * this and left `plan` undefined, which `plan?.stride ?? 1` then read as a full
 * decode: a preflight failure turned the guard off on exactly the files it
 * exists for. The same shape `isLinearUnitKnown()` fixed for CRS units.
 */
function planFromDeclaration(
  buffer: ArrayBuffer,
  name: string,
  options?: LoadE57Options,
): E57DecodePlan {
  const hints = { ...readDeviceHints(), ...options };
  try {
    const declared = preflightE57(buffer);
    return planE57Decode({
      sourceCount: declared.recordCount,
      fileBytes: buffer.byteLength,
      decodeBytesPerRecord: declared.decodeBytesPerRecord,
      structuredGridBytes: declared.structuredGridBytes,
      attributes: declared.attributes,
      isMobile: hints.isMobile ?? false,
      deviceMemoryGB: hints.deviceMemoryGB,
    });
  } catch (err) {
    throw new LoadError(
      'malformed-file',
      e57NoPlanMessage(name, err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Load an `.e57` file into a `PointCloud`. Every scan is merged; invalid
 * points are dropped; positions are recentred about a floored-min origin.
 *
 * Before any of that, the file's own XML declaration is read (a few KB, no
 * point decode) and turned into a decode plan: read every record, read one
 * record per bucket at the smallest stride that fits memory, or refuse. A
 * strided load is a SAMPLE, and it says so — `loadStride` and the declared
 * source count travel with the cloud, so the Health Check, the export scope
 * note and the density disclosures all describe what was actually read.
 */
export function loadE57(
  buffer: ArrayBuffer,
  name = 'cloud.e57',
  options?: LoadE57Options,
): Promise<PointCloud> {
  return new Promise((resolve) => resolve(loadE57Sync(buffer, name, options)));
}

function loadE57Sync(
  buffer: ArrayBuffer,
  name: string,
  options?: LoadE57Options,
): PointCloud {
  // A field's LOCAL name, after any extension `prefix:` (so `nor:normalX` →
  // `normalX`). Used both to resolve namespaced normals and to decide which
  // columns are worth decoding at all.
  const localName = e57LocalFieldName;

  // How this file will be decoded, before a point is read. This is the whole
  // reason E57 can have a budget plan at all: LAS/LAZ expose a point count in
  // their public header, and E57 exposes the same facts in its XML section,
  // which the preflight reaches with two small reads.
  //
  // A caller that already read that declaration passes its plan in, and it is
  // used as given. `loadFile` does exactly that, so the decode applies the
  // stride its preload summary named. Everything else plans here.
  const plan = options?.plan ?? planFromDeclaration(buffer, name, options);
  // Refuse BEFORE decoding. Starting a read already known not to fit is how the
  // tab died: nothing in the app can close a scan that killed the process it
  // was loading in, so the user just loses the session.
  if (!plan.fits) {
    throw new LoadError('memory-constraint', e57TooLargeMessage(name, plan));
  }
  const stride = plan.stride;

  // Decode only the columns this loader consumes. Anything else a file declares
  // (a structured scan's rowIndex / columnIndex, or spherical coordinates on a
  // scan that also carries Cartesian ones) would otherwise be expanded into a
  // full Float64 column and then immediately dropped: hundreds of MB of allocation and
  // per-value conversion on a tens-of-millions-of-points scan. The predicate
  // resolves per scan, and the preflight resolves its column count through the
  // same function, so the plan's count and the decode's cannot disagree.
  //
  // The structured columns ride a SEPARATE sink (`structuredFor`), decoded
  // beside the Float64 point columns and never through them: the point decode
  // is the cross-checked ingest path, and an acquisition index has different
  // requirements — an integer width chosen from the declared bounds, and a
  // decoded value outside those bounds treated as a contradiction rather than
  // as a number to clamp.
  const parsed = parseE57(buffer, {
    keepField: e57FieldIsConsumedForScan,
    stride,
    structuredFor: (scan) => e57StructuredRequestsForScan(scan),
  });

  // Partition the scans FIRST: a scan with no complete coordinate triple
  // contributes no points, so it must contribute nothing to the
  // counts or the attribute decisions either. Merging its record count while
  // skipping its points left `total − written` phantom points frozen at the
  // local origin (the pre-v0.5.4 behaviour) — silent data corruption. The
  // skipped scan is named in a load warning so the user knows the merged
  // cloud is a subset of the file. A scan whose pose the schema refused is
  // skipped and named the same way, and parser-level anomalies (a normalised
  // pose quaternion) ride the same channel.
  //
  // A scan with spherical coordinates and no Cartesian ones merges: each
  // record is converted to Cartesian in its own scan frame and then placed by
  // the scan's pose, as a Cartesian record is.
  //
  // Every skipped scan's declared records stay in `skippedDeclared`, so the
  // cloud's declared count is the whole file's and never reads as complete
  // when a scan was left out.
  const warnings: string[] = [...parsed.warnings];
  const scans: E57ScanData[] = [];
  const unplaced: E57ScanData[] = [];
  let skippedDeclared = 0;
  for (const scan of parsed.scans) {
    if (coordinatesOf(scan) === null) {
      skippedDeclared += scan.declaredRecordCount;
      warnings.push(
        `Scan "${scan.name}" carries neither Cartesian X/Y/Z nor spherical range, ` +
          `azimuth and elevation: skipped ${scan.declaredRecordCount.toLocaleString('en-US')} ` +
          `point record(s).`,
      );
    } else if (scan.poseRefused) {
      skippedDeclared += scan.declaredRecordCount;
      // No rotation is substituted for one the file wrote but that cannot be
      // used: any substitute would place the scan wrongly.
      unplaced.push(scan);
      warnings.push(
        `Scan "${scan.name}" skipped: its ${scan.poseRefused}, so it cannot be placed. ` +
          `${scan.declaredRecordCount.toLocaleString('en-US')} point record(s) not loaded.`,
      );
    } else {
      scans.push(scan);
    }
  }
  if (scans.length === 0 && unplaced.length > 0) {
    throw new LoadError(
      'malformed-file',
      `E57: no scan could be placed. ${unplaced
        .map((s) => `Scan "${s.name}": ${s.poseRefused}.`)
        .join(' ')}`,
    );
  }

  // Which channels the MERGED scans carry: a skipped scan must not veto colour
  // or intensity the merged scans carry.
  // Surface normals ride the E57 `nor:` surface-normals extension, so the
  // decoded column is keyed `nor:normalX` — not the bare `normalX` the core
  // Cartesian/colour fields use. Resolve by LOCAL name (via `localName` above)
  // so real scanner files that carry normals aren't decoded and then silently
  // dropped, which also left the Viewer's normal-shading mode dark for exactly
  // the files that provide the data it needs.
  const normalKey = (cols: E57ScanData['columns'], axis: 'X' | 'Y' | 'Z'): string | undefined => {
    const bare = `normal${axis}`;
    if (cols[bare]) return bare;
    return Object.keys(cols).find((k) => localName(k) === bare);
  };
  const carries: Record<'colour' | 'intensity' | 'classification' | 'normals' | 'return number', (s: E57ScanData) => boolean> = {
    colour: (s) => !!(s.columns.colorRed && s.columns.colorGreen && s.columns.colorBlue),
    intensity: (s) => s.columns.intensity !== undefined,
    classification: (s) => s.columns.classification !== undefined,
    normals: (s) => !!(normalKey(s.columns, 'X') && normalKey(s.columns, 'Y') && normalKey(s.columns, 'Z')),
    'return number': (s) => !!(s.columns.returnIndex && s.columns.returnCount),
  };
  // A channel some merged scans carry and others lack:
  //   - colour and intensity are kept for the scans that carry them, and the
  //     other scans' points are marked missing in `attributeInvalid`, as a
  //     value the scanner flags invalid is;
  //   - classification is kept, and the other scans' points are class 0,
  //     "never classified", which is what they are;
  //   - normals and return numbers have no missing marker, so they are left
  //     out of the whole cloud, and the loss is recorded in the cloud's source
  //     facts (`spectral.channelGaps`), so every export names it and asks for a
  //     reduced copy.
  const hasColor = scans.some(carries.colour);
  const hasIntensity = scans.some(carries.intensity);
  const hasClassification = scans.some(carries.classification);
  const hasNormals = scans.every(carries.normals);
  const hasReturns = scans.every(carries['return number']);
  const partial = (channel: keyof typeof carries): E57ScanData[] => {
    const lacking = scans.filter((s) => !carries[channel](s));
    return lacking.length < scans.length ? lacking : [];
  };
  const lacks = (lacking: readonly E57ScanData[]): string =>
    `${lacking.length === 1 ? 'scan' : 'scans'} ${scanList(lacking)} ${lacking.length === 1 ? 'does' : 'do'} not carry it`;
  const colourGap = partial('colour');
  const intensityGap = partial('intensity');
  const droppedGaps = (['return number', 'normals'] as const).map((channel) => ({ channel, lacking: partial(channel) }));
  for (const [channel, lacking] of [['colour', colourGap], ['intensity', intensityGap]] as const) {
    if (lacking.length > 0) {
      warnings.push(
        `The ${channel} channel is kept for the scans that carry it; ${lacks(lacking)}, so those points are ` +
          `marked as having no ${channel}: not shown, left out of statistics, and exported as empty or nan ` +
          `(LAS 1.4 marks them in an Extra Bytes field; a format that cannot mark them needs a reduced copy).`,
      );
    }
  }
  const classificationGap = partial('classification');
  if (classificationGap.length > 0) {
    warnings.push(
      `The classification channel is kept for the scans that carry it; ${lacks(classificationGap)}, ` +
        `so those points are class 0 (never classified).`,
    );
  }
  for (const { channel, lacking } of droppedGaps) {
    if (lacking.length > 0) {
      warnings.push(
        `The ${channel} channel is left out of the merged cloud: ${lacks(lacking)}, and the cloud cannot ` +
          `hold it for some points only. Every export is a reduced copy that names the loss.`,
      );
    }
  }

  // Per-point time (`timeStamp`, seconds since the scan's acquisitionStart),
  // decided per scan: absolute GPS time for a scan that declares its start,
  // the offsets as they are for one that does not (see pointTime.ts). Scan
  // acquisition dates alone are metadata and change nothing here.
  const timeMode = e57TimeMode(
    scans.map((s) => ({ hasTime: s.columns.timeStamp !== undefined, acquisitionStart: s.declaration?.acquisitionStart })),
  );
  if (timeMode) {
    const untimed = scans.filter((s) => s.columns.timeStamp === undefined);
    const noStart = scans.filter((s) => s.columns.timeStamp !== undefined && s.declaration?.acquisitionStart == null);
    const noStartText = `${noStart.length === 1 ? 'scan' : 'scans'} ${scanList(noStart)} ${noStart.length === 1 ? 'declares' : 'declare'} no acquisitionStart`;
    const stationIds = `Each point's point source ID is the number of its scan in the merged cloud, counted from 1.`;
    if (timeMode === 'offset') {
      warnings.push(
        `Point time is kept as seconds since each scan's start, not as GPS time: ${noStartText}. ` +
          `LAS 1.4 writes the offsets in the Extra Bytes field ${TIME_OFFSET_FIELD}; other outputs need a reduced copy. ${stationIds}`,
      );
    } else if (timeMode === 'mixed') {
      warnings.push(
        `Point time is GPS time only for the scans that declare their start: ${noStartText}, so the GPS time of their points ` +
          `is 0 and marked invalid. The Extra Bytes field ${TIME_OFFSET_FIELD} keeps every point's seconds since its own scan's start. ` +
          `LAS 1.4 writes both; other outputs need a reduced copy. ${stationIds}`,
      );
    }
    if (untimed.length > 0) {
      warnings.push(
        `The point time channel is kept for the scans that carry it; ${lacks(untimed)}, so those points are ` +
          (timeMode === 'gps'
            ? 'marked as having no time (GPS time 0; LAS 1.4 marks them in an Extra Bytes field, LAS 1.2 needs a reduced copy).'
            : timeMode === 'mixed'
              ? `marked as having no time (GPS time 0 marked invalid, ${TIME_OFFSET_FIELD} NaN).`
              : `written with ${TIME_OFFSET_FIELD} NaN.`),
      );
    }
  }

  let total = 0;
  for (const scan of scans) total += countValid(scan);
  if (total === 0) throw new LoadError('malformed-file', 'E57: the file contains no valid points.', undefined, { userFacing: true });

  const global = new Float64Array(total * 3);
  const colors = hasColor ? new Uint8Array(total * 3) : undefined;
  // Colour ranges wider than a byte are also kept at 16 bits; up to 16 bits that is exact.
  const wideBits = hasColor
    ? Math.max(...scans.map((s) => Math.max(colorBits(s.colorLimits?.red), colorBits(s.colorLimits?.green), colorBits(s.colorLimits?.blue))))
    : 8;
  const rgb16 = wideBits > 8 ? new Uint16Array(total * 3) : undefined;
  const intensity = hasIntensity ? new Uint16Array(total) : undefined;
  // Each scan's map onto the 16-bit store, and what that store changes. When
  // it changes any measured value (a raw value rounded or clamped, distinct
  // values merged by a normalisation, a value outside a normalised range), the
  // measured values of every scan are kept in `sourceIntensity`, NaN where a
  // point has none, so ASC and LAS 1.4 write them and LAS 1.2 needs a reduced
  // copy. Whole numbers from 0 to 65535 stored raw keep no copy.
  const intensityMaps = new Map<E57ScanData, IntensityMap>();
  const intensityLosses = new Map<E57ScanData, E57IntensityScanLoss>();
  if (intensity) {
    for (const scan of scans) {
      const values = scan.columns.intensity;
      if (!values) continue;
      const map = intensityMapFor(scan);
      intensityMaps.set(scan, map);
      const range =
        map.rule === 'raw'
          ? { low: 0, high: 65535 }
          : { low: map.minimum ?? 0, high: map.maximum ?? 65535 };
      intensityLosses.set(
        scan,
        e57IntensityLoss(values, scan.recordCount, { scale: map.scale, bias: map.bias, ...range }, invalidStateOf(scan), scan.columns.isIntensityInvalid),
      );
    }
  }
  const keepMeasured = [...intensityLosses.values()].some((l) => l.lossy);
  const sourceIntensity = keepMeasured ? new Float64Array(total).fill(NaN) : undefined;
  let intensityFacts: SourceIntensityFacts | undefined;
  if (keepMeasured) {
    let rounded = 0;
    let clamped = 0;
    let rawRounded = 0;
    let rawClamped = 0;
    const mergedScans: E57ScanData[] = [];
    let normalisedClamped = 0;
    for (const [scan, loss] of intensityLosses) {
      rounded += loss.rounded;
      clamped += loss.clamped;
      if (intensityMaps.get(scan)?.rule === 'raw') {
        rawRounded += loss.rounded;
        rawClamped += loss.clamped;
      } else {
        if (loss.merged) mergedScans.push(scan);
        normalisedClamped += loss.clamped;
      }
    }
    const normalised = [...intensityMaps.values()].some((m) => m.rule !== 'raw');
    intensityFacts = { rounded, clamped, scale: 1, ...(normalised ? { normalised: true as const } : {}) };
    const n = (k: number): string => k.toLocaleString('en-US');
    const rawParts = [
      rawClamped > 0 ? `${n(rawClamped)} clamped to 0 to 65535` : '',
      rawRounded > 0 ? `${n(rawRounded)} rounded` : '',
    ];
    const normalisedParts = [
      mergedScans.length > 0
        ? `the normalisation of ${mergedScans.length === 1 ? 'scan' : 'scans'} ${scanList(mergedScans)} gives distinct values the same 16-bit value`
        : '',
      normalisedClamped > 0 ? `${n(normalisedClamped)} outside a normalised range clamped to 0 or 65535` : '',
    ];
    const parts = [...rawParts, ...normalisedParts].filter(Boolean).join('; ');
    const lead = normalisedParts.some(Boolean)
      ? 'The 16-bit intensity store does not hold every measured value'
      : 'Some intensity values are not whole numbers from 0 to 65535';
    warnings.push(`${lead} (${parts}). The display uses the 16-bit values; ASC and LAS 1.4 exports write the measured values.`);
  }
  // Classes and returns have no code for a missing value, so one value that is
  // not a class or a return leaves the channel out, and the loss is recorded.
  const fieldsNotKept: string[] = [];
  let classification = hasClassification ? new Uint8Array(total) : undefined;
  const normals = hasNormals ? new Float32Array(total * 3) : undefined;
  // Measured returns, in the LAS convention: E57 `returnIndex` counts from 0,
  // a LAS return number from 1; `returnCount` is the LAS number of returns.
  let returnNumber = hasReturns ? new Uint8Array(total) : undefined;
  let returnCount = hasReturns ? new Uint8Array(total) : undefined;
  // Per-point validity bits for the colour / intensity this cloud keeps, built
  // here for flag columns, or at the first value that is NaN or infinite, and
  // dropped again below if no point needed it.
  const wantsMask =
    timeMode === 'gps' ||
    colourGap.length > 0 ||
    intensityGap.length > 0 ||
    scans.some(
      (s) => (colors !== undefined && s.columns.isColorInvalid) || (intensity !== undefined && s.columns.isIntensityInvalid),
    );
  let attributeInvalid = wantsMask ? new Uint8Array(total) : undefined;
  let anyInvalid = false;
  // Adjusted standard GPS time ('gps') or seconds since the scan start
  // ('mixed', 'offset'), float64 throughout. Carried through sanitation in the
  // `gpsTime` slot, which compacts any per-point float64 column. With offsets,
  // each point's 1-based scan number rides the point source ID slot.
  const timeColumn = timeMode ? new Float64Array(total) : undefined;
  const scanNumber = timeMode === 'mixed' || timeMode === 'offset' ? new Uint16Array(total) : undefined;

  // One grid per SCAN. E57 topology is per scan, and this loader emits one
  // merged cloud with no scan boundary in it, so a single merged grid would
  // raster two setups' views of different directions into one picture.
  const builders = new Map<E57ScanData, E57GridBuilder>();
  for (const scan of scans) {
    if (!scan.declaration) continue;
    const builder = E57GridBuilder.forScan(
      scan.declaration,
      scan.structured,
      buffer.byteLength,
      stride > 1,
    );
    if (builder) builders.set(scan, builder);
  }

  let w = 0; // running point index across all merged scans
  // One station per merged scan that declares a pose, structured or
  // unstructured alike (OB-INT-02 populates both; the unstructured path is
  // exactly where pose and membership are otherwise discarded after being
  // applied, once per scan).
  // Pre-sanitation ranges: `w` only ever increments here, so a scan's
  // survivors are already contiguous before sanitation runs (O0 §2.1).
  const preStations: AcquisitionStation[] = [];
  // scans[k]'s record range, posed or not (stations cover posed scans only).
  const scanRanges: { start: number; end: number }[] = [];
  const unposedScanNames: string[] = [];
  let sourceFloat32: SourceFloat32Step | undefined;
  const intensityMappings: IntensityScanMapping[] = [];
  let intensityRescaled = false;
  let scanOrdinal = 0;
  for (const scan of scans) {
    scanOrdinal++;
    const scanStart = w;
    const grid = builders.get(scan);
    const col = scan.columns;
    // The partition above guarantees one complete coordinate triple on every
    // merged scan: Cartesian X/Y/Z, or spherical range/azimuth/elevation.
    const spherical = coordinatesOf(scan) === 'spherical';
    const cx = col.cartesianX;
    const cy = col.cartesianY;
    const cz = col.cartesianZ;
    const sr = col.sphericalRange;
    const sa = col.sphericalAzimuth;
    const se = col.sphericalElevation;
    const invalid = invalidStateOf(scan);
    const rIndex = returnNumber ? col.returnIndex : undefined;
    const rCount = returnCount ? col.returnCount : undefined;
    const pose: E57Pose | null = scan.pose;
    const cR = colorMapFor(scan.colorLimits?.red);
    const cG = colorMapFor(scan.colorLimits?.green);
    const cB = colorMapFor(scan.colorLimits?.blue);
    const wide = [scan.colorLimits?.red, scan.colorLimits?.green, scan.colorLimits?.blue].map(colorMap16);
    // A scan without a channel the merged cloud keeps marks each of its points missing.
    const noColour = colors !== undefined && !carries.colour(scan);
    const noIntensity = intensity !== undefined && !carries.intensity(scan);
    const gapBits = (noColour ? ATTR_COLOUR_INVALID : 0) | (noIntensity ? ATTR_INTENSITY_INVALID : 0);
    if (gapBits !== 0) anyInvalid = true;
    const iMap: IntensityMap = intensityMaps.get(scan) ?? { scale: 1, bias: 0, rule: 'raw' };
    // A 4-byte float is kept as the shortest decimal that reads back as the same float.
    const singleFloat = scan.fields.some((f) => f.name === 'intensity' && f.type === 'float' && f.floatBytes === 4);
    if (intensity && !noIntensity) {
      const { rule, minimum, maximum } = iMap;
      intensityMappings.push({
        scan: scan.name,
        rule,
        ...(minimum !== undefined ? { minimum } : {}),
        ...(maximum !== undefined ? { maximum } : {}),
      });
      if (iMap.scale !== 1 || iMap.bias !== 0) intensityRescaled = true;
    }
    // Per-point attribute flags. A flagged point keeps its geometry; its
    // colour / intensity is recorded in `attributeInvalid` so it is never
    // displayed, summarised or exported as a measurement.
    const colourFlags = colors ? col.isColorInvalid : undefined;
    const intensityFlags = intensity ? col.isIntensityInvalid : undefined;
    let colourFlagged = 0;
    let intensityFlagged = 0;
    const timeStamps = timeColumn ? col.timeStamp : undefined;
    const timeFlags = timeStamps ? col.isTimeStampInvalid : undefined;
    // Each scan counts from its own start. GPS seconds minus 1e9 first, so
    // the large base is subtracted exactly before the offset is added.
    const timeBase = timeMode === 'gps' && timeStamps ? scan.declaration!.acquisitionStart! - ADJUSTED_STANDARD_GPS_OFFSET : 0;
    let timeFlagged = 0;
    // Resolve the (possibly namespaced) normal columns once per scan, not per
    // point. `hasNormals` guarantees all three keys resolve on every merged scan.
    const nX = normals ? col[normalKey(col, 'X')!] : undefined;
    const nY = normals ? col[normalKey(col, 'Y')!] : undefined;
    const nZ = normals ? col[normalKey(col, 'Z')!] : undefined;

    if (!spherical) sourceFloat32 = coarserFloat32Step(sourceFloat32, cartesianFloat32Step(scan, invalid));

    for (let i = 0; i < scan.recordCount; i++) {
      // The invalid-state drop happens HERE, before sanitation, and it removes
      // 58 % of the records of one real fixture. The grid is told about it as it
      // happens, so a cell's record index is the index the merged cloud will
      // hold rather than a position in the file that nothing preserves.
      if (invalid && invalid[i] !== 0) {
        grid?.place(i, null, invalid[i]);
        continue;
      }
      grid?.place(i, w);
      if (gapBits !== 0 && attributeInvalid) attributeInvalid[w] |= gapBits;
      // NaN and infinity would be stored as 0 or 65535.
      if ((colourFlags && colourFlags[i] !== 0) || (colors && col.colorRed && col.colorGreen && col.colorBlue &&
          (!Number.isFinite(col.colorRed[i]) || !Number.isFinite(col.colorGreen[i]) || !Number.isFinite(col.colorBlue[i])))) {
        colourFlagged++;
        (attributeInvalid ??= new Uint8Array(total))[w] |= ATTR_COLOUR_INVALID;
      }
      if ((intensityFlags && intensityFlags[i] !== 0) || (intensity && col.intensity && !Number.isFinite(col.intensity[i]))) {
        intensityFlagged++;
        (attributeInvalid ??= new Uint8Array(total))[w] |= ATTR_INTENSITY_INVALID;
      }
      if (scanNumber) scanNumber[w] = scanOrdinal;
      if (timeColumn) {
        const t = timeStamps ? timeStamps[i] : NaN;
        if (timeStamps && !(timeFlags && timeFlags[i] !== 0) && Number.isFinite(t)) {
          timeColumn[w] = timeBase + t;
        } else {
          if (timeStamps) timeFlagged++;
          if (timeMode === 'gps') {
            timeColumn[w] = 0;
            if (attributeInvalid) attributeInvalid[w] |= ATTR_TIME_INVALID;
            anyInvalid = true;
          } else {
            timeColumn[w] = NaN;
          }
        }
      }

      let px: number;
      let py: number;
      let pz: number;
      if (spherical) {
        // ASTM E2807: azimuth is measured from +X toward +Y in the XY plane,
        // elevation from the XY plane toward +Z, both in radians.
        const range = sr[i];
        const azimuth = sa[i];
        const elevation = se[i];
        const horizontal = range * Math.cos(elevation);
        px = horizontal * Math.cos(azimuth);
        py = horizontal * Math.sin(azimuth);
        pz = range * Math.sin(elevation);
      } else {
        px = cx[i];
        py = cy[i];
        pz = cz[i];
      }
      if (pose) {
        const r = rotate(px, py, pz, pose.rotation);
        px = r[0] + pose.translation[0];
        py = r[1] + pose.translation[1];
        pz = r[2] + pose.translation[2];
      }
      global[w * 3] = px;
      global[w * 3 + 1] = py;
      global[w * 3 + 2] = pz;

      if (colors && col.colorRed && col.colorGreen && col.colorBlue) {
        colors[w * 3] = clampByte(col.colorRed[i] * cR.scale + cR.bias);
        colors[w * 3 + 1] = clampByte(col.colorGreen[i] * cG.scale + cG.bias);
        colors[w * 3 + 2] = clampByte(col.colorBlue[i] * cB.scale + cB.bias);
        if (rgb16) {
          const v = [col.colorRed[i], col.colorGreen[i], col.colorBlue[i]];
          for (let c = 0; c < 3; c++) {
            const m = wide[c];
            rgb16[w * 3 + c] = m ? clampU16(Math.round(v[c] * m.scale + m.bias)) : colors[w * 3 + c] * 257;
          }
        }
      }
      if (intensity && col.intensity) {
        intensity[w] = clampU16(col.intensity[i] * iMap.scale + iMap.bias);
        if (sourceIntensity && !(intensityFlags && intensityFlags[i] !== 0)) {
          const v = col.intensity[i];
          sourceIntensity[w] = Number.isFinite(v) ? (singleFloat ? shortestFloat32(v) : v) : NaN;
        }
      }
      if (classification && col.classification) {
        const code = col.classification[i];
        if (Number.isInteger(code) && code >= 0 && code <= 255) classification[w] = code;
        else {
          classification = undefined;
          fieldsNotKept.push('classification');
          warnings.push(`Scan "${scan.name}" has the classification ${code} at record ${i + 1}, and a class code is a whole number from 0 to 255. The classification channel is left out of the cloud. Every export is a reduced copy that names the loss.`);
        }
      }
      if (returnNumber && returnCount && rIndex && rCount) {
        const index = rIndex[i];
        const count = rCount[i];
        if (Number.isInteger(index) && Number.isInteger(count) && index >= 0 && index < count && count <= 255) {
          returnNumber[w] = index + 1;
          returnCount[w] = count;
        } else {
          returnNumber = returnCount = undefined;
          fieldsNotKept.push('returnIndex', 'returnCount');
          warnings.push(`Scan "${scan.name}" has returnIndex ${index} with returnCount ${count} at record ${i + 1}. A return index is a whole number from 0 to one below the count, and a count is 1 to 255. The return number channel is left out of the cloud. Every export is a reduced copy that names the loss.`);
        }
      }
      if (normals && nX && nY && nZ) {
        let nx = nX[i];
        let ny = nY[i];
        let nz = nZ[i];
        // Normals are DIRECTIONS: they transform by the pose ROTATION only,
        // never the translation. Copying them verbatim (the pre-v0.5.4
        // behaviour) left every rotated scan's normals pointing where the
        // scanner saw them, not where the merged geometry now faces —
        // silently wrong lighting/orientation for any posed multi-scan file.
        if (pose) {
          const r = rotate(nx, ny, nz, pose.rotation);
          nx = r[0];
          ny = r[1];
          nz = r[2];
        }
        normals[w * 3] = nx;
        normals[w * 3 + 1] = ny;
        normals[w * 3 + 2] = nz;
      }
      w++;
    }
    if (colourFlagged > 0 || intensityFlagged > 0) {
      anyInvalid = true;
      const parts = [
        ...(colourFlagged > 0 ? [`${colourFlagged.toLocaleString('en-US')} point(s) with invalid colour`] : []),
        ...(intensityFlagged > 0 ? [`${intensityFlagged.toLocaleString('en-US')} point(s) with invalid intensity`] : []),
      ];
      warnings.push(
        `Scan "${scan.name}" has ${parts.join(' and ')}. Their positions are kept; ` +
          `the invalid values are masked: not shown, left out of statistics, and exported as empty or nan ` +
          `(or the attribute is omitted where the format has no null).`,
      );
    }
    if (timeFlagged > 0) {
      warnings.push(
        `Scan "${scan.name}" flags ${timeFlagged.toLocaleString('en-US')} point(s) with invalid time. Their positions are kept; ` +
          (timeMode === 'gps'
            ? 'their GPS time is written as 0 and marked invalid (LAS 1.4 marks it in an Extra Bytes field, LAS 1.2 needs a reduced copy).'
            : timeMode === 'mixed' && scan.declaration?.acquisitionStart != null
              ? `their GPS time is written as 0 and marked invalid, and their ${TIME_OFFSET_FIELD} as NaN.`
              : `their ${TIME_OFFSET_FIELD} is written as NaN.`),
      );
    }
    // A scan without a pose element has no declared scanner position, so it
    // gets no station: its records stay in the cloud but outside every
    // station range, and station-based analysis builds no rays from them.
    scanRanges.push({ start: scanStart, end: w });
    if (pose) {
      preStations.push({
        id: `scan-${scanOrdinal}`,
        source: 'e57-scan',
        pose: stationPoseForScan(pose),
        recordRange: { start: scanStart, end: w },
        originStatus: 'DECLARED',
      });
    } else {
      unposedScanNames.push(scan.name);
    }
  }
  if (unposedScanNames.length > 0 && preStations.length > 0) {
    warnings.push(
      `${unposedScanNames.map((n) => `Scan "${n}"`).join(', ')} ` +
        `${unposedScanNames.length === 1 ? 'has' : 'have'} no pose, so the scanner position is unknown. ` +
        `The points are placed in the file's coordinates and left out of station-based analysis.`,
    );
  }

  // Defence in depth: the merge must write EXACTLY the count it declared.
  // A drift means countValid and the merge loop disagree about what merges,
  // and the unwritten tail would ship as zero-coordinate phantom points at
  // the origin — the corruption class this whole partition exists to prevent.
  if (w !== total) {
    throw new Error(
      `E57: merged ${w} points but counted ${total}: internal merge/count mismatch.`,
    );
  }

  // A grid whose records contradict the file's own indexBounds is not built.
  // The points are kept: the coordinates are still coordinates, and it is the
  // topology that the declaration failed to describe.
  const frames: OrganizedRangeFrame[] = [];
  for (const [scan, grid] of builders) {
    if (grid.contradiction !== null) {
      warnings.push(
        `Scan "${scan.name}" declares an acquisition grid its own records ` +
          `contradict (${grid.contradiction}), so no acquisition grid is recorded ` +
          `for it. The points are unaffected.`,
      );
      continue;
    }
    frames.push(grid.frame(`scan-${frames.length + 1}`));
  }

  // Drop points the file marked valid but wrote non-finite — a truncated or
  // corrupt CompressedVector reaches here as a NaN — then recentre the
  // survivors about their floored-min origin. The exclusion joins the same
  // warning list the skipped-scan and normalised-pose notes already use.
  const clean = sanitizeAndRecenter(
    global,
    { colors, rgb16, intensity, sourceIntensity, classification, normals, returnNumber, returnCount, gpsTime: timeColumn, pointSourceId: scanNumber, ...(anyInvalid ? { attributeInvalid } : {}) },
    // Asked for whenever a grid OR the station sidecar depends on the answer.
    // `preStations` holds one station per merged scan that declares a pose,
    // so a file with no pose anywhere needs no witness for it.
    { witness: frames.length > 0 || preStations.length > 0 },
  );
  if (clean.warning) warnings.push(clean.warning);

  // A strided load is a SAMPLE of the scan, and this project does not let a
  // sample pass as the whole. Three things carry that:
  //
  //   - `loadStride` and a `declaredPointCount` that stays the FILE's declared
  //     total, which is what the Health Check's declared-vs-decoded row and the
  //     exporters' SUBSET scope line both read;
  //   - the load warning below, which states the sampling in words on every
  //     surface that renders `loadWarnings`;
  //   - nothing else. In particular no count is scaled back up to pretend the
  //     missing records were read.
  //
  // At stride 1 every one of these is the no-op it was before: the declared and
  // decoded counts stay equal and no warning is added.
  if (stride > 1) {
    warnings.push(
      `Read as a sample: one record per ${stride} (stride ${stride}). ` +
        `${total.toLocaleString('en-US')} of ${plan.sourceCount.toLocaleString('en-US')} ` +
        `declared point records. Reading every record needs about ` +
        `${formatByteSize(plan.fullDecodeEstimateBytes)}, above the ` +
        `${formatByteSize(plan.ceilingBytes)} budget for this device. Point counts, ` +
        `densities and anything derived from them describe this sample, not the whole ` +
        `scan. Convert to COPC or EPT (PDAL or untwine) to work with all of it.`,
    );
  }

  // Sanitation compacts survivors, so a drop shifts every record index after
  // the first casualty — the second of the two shifts a cell has to survive.
  const remapped =
    frames.length === 0 || clean.excludedCount === 0 || !clean.witness || clean.witness.sourceCount !== total
      ? null
      : remapFrames(frames, clean.witness);
  const built: OrganizedRangeSet | undefined =
    frames.length === 0
      ? undefined
      : {
          kind: 'organized-range',
          frames: remapped ?? frames,
          organization: frames.length > 1 ? 'multi-grid' : 'organized-grid',
        };
  const organizedRange =
    built === undefined || clean.excludedCount === 0 || remapped !== null
      ? built
      : withLinkageUnavailable(built, 'source-record-identity-unavailable');

  // Stations map through the same compaction. No partial/unavailable degrade
  // exists for a station the way it does for the grid — a station's whole
  // content is its record range, so a witness that cannot answer for it drops
  // the sidecar outright rather than reporting a guessed range.
  const acquisitionStations: AcquisitionStationSet | undefined =
    preStations.length === 0 || !clean.witness || clean.witness.sourceCount !== total
      ? undefined
      : (remapAcquisitionStations(
          { kind: 'acquisition-stations', stations: preStations },
          clean.witness,
        ) ?? undefined);

  // Kept only when the 8-bit colours cannot restore it; past 16 bits even it is a reduction.
  const wideRgb = clean.attributes.rgb16 && !rgb16IsExact(clean.attributes.rgb16) ? clean.attributes.rgb16 : undefined;
  const keptRgb16 = wideBits <= 16 ? wideRgb : undefined;
  // Points of the scans that carry a channel left out of the whole cloud,
  // counted after sanitation; scanRanges[k] holds scans[k]'s record range.
  const survivors = (start: number, end: number): number => {
    const witness = clean.witness;
    if (!witness || witness.sourceCount !== total) return end - start;
    let n = 0;
    for (let i = start; i < end; i++) if (outputRecordFor(witness, i) >= 0) n++;
    return n;
  };
  const channelGaps: ChannelGap[] = [];
  for (const { channel, lacking } of droppedGaps) {
    if (lacking.length === 0) continue;
    let measured = 0;
    let without = 0;
    scans.forEach((scan, k) => {
      const range = scanRanges[k];
      if (!range) return;
      const n = survivors(range.start, range.end);
      if (lacking.includes(scan)) without += n;
      else measured += n;
    });
    if (measured > 0) channelGaps.push({ channel: channel === 'return number' ? 'return numbers' : 'normals', measured, without });
  }
  const measuredFacts = intensityFacts && clean.attributes.sourceIntensity ? intensityFacts : undefined;
  // 'mixed' holds offsets until here: the absolute time of the scans with a
  // start is made from them, and the other points are marked invalid.
  const heldTime = clean.attributes.gpsTime;
  const scanOf = clean.attributes.pointSourceId;
  let attributeMask = clean.attributes.attributeInvalid;
  let gpsTime = timeMode === 'gps' ? heldTime : undefined;
  if (timeMode === 'mixed' && heldTime && scanOf) {
    attributeMask ??= new Uint8Array(heldTime.length);
    const starts = scans.map((s) => (s.columns.timeStamp !== undefined ? (s.declaration?.acquisitionStart ?? null) : null));
    gpsTime = gpsFromOffsets(heldTime, scanOf, starts, attributeMask, ATTR_TIME_INVALID);
  }
  const offsetBytes = (timeMode === 'offset' || timeMode === 'mixed') && heldTime ? timeOffsetExtraBytes(heldTime) : undefined;
  const offsetMeaning = timeMode === 'mixed'
    ? `${TIME_OFFSET_FIELD} (point time in seconds since each scan's start, the only time of the points whose scan declares no start)`
    : `${TIME_OFFSET_FIELD} (point time in seconds since the scan start)`;
  const spectral: SourceSpectral | undefined =
    wideRgb || channelGaps.length > 0 || fieldsNotKept.length > 0 || measuredFacts || gpsTime || offsetBytes
      ? {
          ...(wideRgb ? { rgb: 'full' as const, ...(wideBits > 16 ? { rgbStored: `${wideBits}-bit` } : {}) } : {}),
          ...(channelGaps.length > 0 ? { channelGaps } : {}),
          ...(fieldsNotKept.length > 0 ? { fieldsNotKept } : {}),
          ...(measuredFacts ? { intensity: measuredFacts } : {}),
          ...(gpsTime ? { pointTime: true as const } : {}),
          ...(offsetBytes ? { extraBytes: 8, extraBytesFields: [offsetMeaning] } : {}),
        }
      : undefined;

  return new PointCloud({
    positions: clean.positions,
    organizedRange,
    acquisitionStations,
    colors: clean.attributes.colors,
    ...(keptRgb16 ? { rgb16: keptRgb16 } : {}),
    intensity: clean.attributes.intensity,
    sourceIntensity: clean.attributes.sourceIntensity,
    classification: clean.attributes.classification,
    normals: clean.attributes.normals,
    ...(clean.attributes.returnNumber && clean.attributes.returnCount
      ? { returnNumber: clean.attributes.returnNumber, returnCount: clean.attributes.returnCount }
      : {}),
    attributeInvalid: attributeMask,
    ...(gpsTime ? { gpsTime } : {}),
    ...(scanOf && offsetBytes ? { pointSourceId: scanOf } : {}),
    ...(offsetBytes ?? {}),
    origin: clean.origin,
    sourceFormat: 'e57',
    name,
    // The points that survived sanitation: a point dropped as non-finite is not
    // a point of the file the cloud falls short of. A skipped scan's records
    // ARE points of the file, so they stay in the declared total and the cloud
    // reads as a part of the file rather than all of it.
    declaredPointCount: (stride > 1 ? plan.sourceCount : total - clean.excludedCount) + skippedDeclared,
    decodedPointCount: total - clean.excludedCount,
    loadStride: stride,
    metadata: {
      ...e57Metadata(parsed.metadata, parsed.sourceMetadata, scans.length, warnings),
      ...(clean.attributes.intensity
        ? { intensityNormalisation: { rescaled: intensityRescaled, scans: intensityMappings } }
        : {}),
      e57FullDecodeEstimateBytes: plan.fullDecodeEstimateBytes,
      ...(gpsTime ? { gpsTimeType: 'adjusted-standard' as const } : {}),
      ...(spectral ? { spectral } : {}),
      ...(sourceFloat32 ? { sourceFloat32 } : {}),
    },
  });
}
