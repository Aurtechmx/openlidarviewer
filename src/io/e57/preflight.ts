/**
 * preflight.ts
 *
 * What an E57 file declares about itself, read WITHOUT decoding a point.
 *
 * An E57 states its point total in its XML section: every `data3D` scan carries
 * a `recordCount` attribute and a prototype listing the per-point fields. The
 * 48-byte file header gives the XML section's offset and length, so the whole
 * declaration is reachable from two small reads — the head slice and a few KB
 * near the end of the file.
 *
 * That is what makes a budget plan possible for E57 at all. LAS/LAZ get one
 * from `planLoad` because their public header sits in the head slice; E57's
 * equivalent facts are simply somewhere else in the file, not absent. Reading
 * them here lets the loader decide between a full decode, a strided decode and
 * a refusal BEFORE the decode allocates anything, which is the same decision
 * LAS already makes.
 *
 * Pure and DOM-free, like the rest of `io/e57`.
 */

import { parseE57Header } from './header';
import type { E57Header } from './header';
import { depagePages } from './depage';
import { parseXml } from './xml';
import { readE57Document } from './schema';
import type { E57Field, E57Scan } from './schema';
import { e57TimeMode } from './pointTime';
import type { PointAttributes } from '../loadPlan';
import { E57_COLUMN_BYTES } from '../loadPlan';
import {
  e57StructuredBytesPerRecordForScan,
  e57StructuredGridBytes,
} from './structuredSink';

/**
 * The prototype fields `loadE57` actually reads. Every other declared field
 * (a structured scan's row/column index, or spherical coordinates on a scan
 * that also carries Cartesian ones) is skipped at decode, so it costs no
 * Float64 column and must not be counted in the memory estimate either. Shared
 * with `loadE57` so the estimate and the decode can never disagree about what
 * gets materialised.
 */
export const E57_CONSUMED_FIELDS: ReadonlySet<string> = new Set([
  'cartesianX',
  'cartesianY',
  'cartesianZ',
  'cartesianInvalidState',
  // Read so points whose colour or intensity the file flags invalid can be
  // counted and kept out of the intensity range (`loadE57`).
  'isColorInvalid',
  'isIntensityInvalid',
  'colorRed',
  'colorGreen',
  'colorBlue',
  'intensity',
  'classification',
  'normalX',
  'normalY',
  'normalZ',
  // The measured return of each pulse: `returnIndex` is zero-based, and
  // `returnCount` is the number of returns the pulse produced.
  'returnIndex',
  'returnCount',
  // Per-point time in seconds since the scan's acquisitionStart, and its flag.
  'timeStamp',
  'isTimeStampInvalid',
]);

/** The spherical coordinate fields a scan without Cartesian X/Y/Z is read from. */
export const E57_SPHERICAL_FIELDS: ReadonlySet<string> = new Set([
  'sphericalRange',
  'sphericalAzimuth',
  'sphericalElevation',
  'sphericalInvalidState',
]);

/** {@link E57_CONSUMED_FIELDS} plus the spherical fields, for a spherical-only scan. */
const E57_CONSUMED_FIELDS_SPHERICAL: ReadonlySet<string> = new Set([
  ...E57_CONSUMED_FIELDS,
  ...E57_SPHERICAL_FIELDS,
]);

/**
 * Which coordinates a scan's points are read from, by its prototype's bare
 * field names: Cartesian X/Y/Z when the scan declares all three, otherwise
 * spherical range/azimuth/elevation when it declares all three, otherwise none
 * (the scan contributes no points).
 */
export function e57CoordinateKind(names: ReadonlySet<string>): 'cartesian' | 'spherical' | null {
  if (names.has('cartesianX') && names.has('cartesianY') && names.has('cartesianZ')) return 'cartesian';
  if (names.has('sphericalRange') && names.has('sphericalAzimuth') && names.has('sphericalElevation')) {
    return 'spherical';
  }
  return null;
}

/**
 * A field's LOCAL name, after any extension `prefix:` — so `nor:normalX`
 * resolves to `normalX`.
 */
export function e57LocalFieldName(key: string): string {
  return key.slice(key.indexOf(':') + 1);
}

/** True when `loadE57` decodes a prototype field of this name, in any scan. */
export function e57FieldIsConsumed(name: string): boolean {
  return E57_CONSUMED_FIELDS.has(e57LocalFieldName(name));
}

/**
 * The fields `loadE57` decodes FOR ONE SCAN, by local name.
 *
 * A scan with Cartesian X/Y/Z yields {@link E57_CONSUMED_FIELDS}. A scan that
 * declares only spherical coordinates also decodes those, which is where its
 * points come from. The set is resolved per scan so that a scan whose
 * declarations earn it extra columns can be given them WITHOUT every ordinary
 * E57 paying for columns it never reads:
 * the cost that keeps `rowIndex`, `columnIndex` and `sphericalRange` out of the
 * global set in the first place. Widening the global set instead would expand a
 * full Float64 column per unread field on every file.
 *
 * Both the byte estimate below and the decode resolve their answer through this
 * one function, so a future scan-dependent set cannot make them disagree; the
 * estimate is what the fail-closed memory ceiling rests on.
 */
export function e57ConsumedFieldsForScan(scan: E57Scan): ReadonlySet<string> {
  const bare = new Set(scan.prototype.map((f) => f.name));
  return e57CoordinateKind(bare) === 'spherical' ? E57_CONSUMED_FIELDS_SPHERICAL : E57_CONSUMED_FIELDS;
}

/** {@link e57ConsumedFieldsForScan} as the predicate shape `parseE57` takes. */
export function e57FieldIsConsumedForScan(name: string, scan: E57Scan): boolean {
  return e57ConsumedFieldsForScan(scan).has(e57LocalFieldName(name));
}

/** What an E57 declares, before any point is decoded. */
export interface E57Preflight {
  /** Scans declared in the file. */
  scanCount: number;
  /** Scans carrying Cartesian or spherical coordinates, which are the ones that merge into points. */
  mergeableScanCount: number;
  /** Declared record total across the scans that merge. */
  recordCount: number;
  /** Declared record total across scans with no usable coordinates or a refused pose, which are skipped. */
  skippedRecordCount: number;
  /** Attributes the merged cloud will carry, decided exactly as `loadE57` decides them. */
  attributes: PointAttributes;
  /**
   * BYTES of decode column the parse materialises per merged record. The parse
   * expands one `Float64Array` per CONSUMED prototype field per scan, plus the
   * narrow integer columns an eligible structured scan earns, and holds every
   * scan's columns at once — so this is the largest per-record term in the E57
   * memory estimate. Fractional when scans declare different prototypes;
   * counted over all scans (a skipped scan's columns are still decoded) and
   * divided by the records that become points, so the estimate carries the
   * skipped scan's cost rather than losing it.
   *
   * A BYTE figure, not a column count. Per-scan eligibility and mixed-width
   * columns both break a scalar column count multiplied by a flat eight bytes:
   * one scan may keep two `Uint16` index columns while another keeps none, and
   * no average of columns can say that.
   */
  decodeBytesPerRecord: number;
  /**
   * Bytes the acquisition grids of the structured scans will allocate, summed
   * over the scans that earn one. Scales with grid cells rather than records,
   * so the plan spends it as a fixed cost that no stride reduces.
   */
  structuredGridBytes: number;
}

/** Which prototype fields a scan declares, by both bare and local name. */
function fieldNames(prototype: readonly E57Field[]): { bare: Set<string>; local: Set<string> } {
  const bare = new Set<string>();
  const local = new Set<string>();
  for (const f of prototype) {
    bare.add(f.name);
    local.add(e57LocalFieldName(f.name));
  }
  return { bare, local };
}

/**
 * Whether `loadE57` can need a float64 copy of the measured intensity of `scan`.
 * It never does for integers declared within 0 to 65535 with limits equal to
 * that range: each value gets its own 16-bit value. Narrower limits can clamp,
 * wider ones can merge values, and fractions can round.
 */
function mayKeepMeasuredIntensity(scan: E57Scan): boolean {
  const field = scan.prototype.find((f) => f.name === 'intensity');
  if (!field) return false;
  const { minimum, maximum } = field;
  if (field.type !== 'integer' || minimum === undefined || maximum === undefined ||
      !Number.isInteger(minimum) || !Number.isInteger(maximum) || minimum < 0 || maximum > 65535 || maximum < minimum) {
    return true;
  }
  const limits = scan.intensityLimits;
  return !!limits && (minimum !== limits.minimum || maximum !== limits.maximum);
}

/**
 * Summarise the declared scans into the facts a load plan needs.
 *
 * The attribute decisions mirror `loadE57` field for field: colour, intensity
 * and classification resolve by BARE prototype name, normals by LOCAL name
 * (they ride the `nor:` surface-normals extension). Colour, intensity and
 * classification count when ANY mergeable scan provides them, normals and
 * returns only when EVERY one does. The merged arrays span every point, those of
 * a scan without the channel too. A divergence here would size the estimate for
 * arrays the merge never allocates, or miss ones it does.
 */
export function summariseE57Scans(
  scans: readonly E57Scan[],
  fileBytes: number = Number.POSITIVE_INFINITY,
): E57Preflight {
  type Mergeable = { bare: Set<string>; local: Set<string>; scan: E57Scan };
  const mergeable: Mergeable[] = [];
  let recordCount = 0;
  let skippedRecordCount = 0;
  let columnBytes = 0;
  let structuredGridBytes = 0;
  for (const scan of scans) {
    const names = fieldNames(scan.prototype);
    const consumedHere = e57ConsumedFieldsForScan(scan);
    let consumed = 0;
    for (const field of scan.prototype) {
      if (consumedHere.has(e57LocalFieldName(field.name))) consumed++;
    }
    columnBytes +=
      scan.recordCount * (consumed * E57_COLUMN_BYTES + e57StructuredBytesPerRecordForScan(scan, fileBytes));
    structuredGridBytes += e57StructuredGridBytes(scan, fileBytes);
    // A scan whose pose is refused is skipped by the loader, exactly as one
    // without Cartesian or spherical coordinates is.
    if (!scan.poseRefused && e57CoordinateKind(names.bare) !== null) {
      mergeable.push({ ...names, scan });
      recordCount += scan.recordCount;
    } else {
      skippedRecordCount += scan.recordCount;
    }
  }

  const has = (n: Mergeable, ...fields: string[]): boolean => fields.every((field) => n.bare.has(field));
  const rgb = (n: Mergeable): boolean => has(n, 'colorRed', 'colorGreen', 'colorBlue');
  const hasColor = mergeable.some(rgb);
  const hasIntensity = mergeable.some((n) => has(n, 'intensity'));
  const time = e57TimeMode(mergeable.map((n) => ({ hasTime: has(n, 'timeStamp'), acquisitionStart: n.scan.acquisitionStart })));
  // One validity byte per point, shared by colour, intensity and time. A
  // channel that is not integer can hold NaN or infinity without a flag column.
  const mayBeNonFinite = (n: Mergeable, ...fields: string[]): boolean =>
    n.scan.prototype.some((f) => f.type !== 'integer' && fields.includes(f.name));
  const hasAttributeMask = time === 'gps' || time === 'mixed' || mergeable.some((n) =>
    (hasColor && (!rgb(n) || has(n, 'isColorInvalid') || mayBeNonFinite(n, 'colorRed', 'colorGreen', 'colorBlue'))) ||
    (hasIntensity && (!has(n, 'intensity') || has(n, 'isIntensityInvalid') || mayBeNonFinite(n, 'intensity'))));
  // Offsets keep the scan number of each point and are written to an 8-byte
  // field while they are still held; 'mixed' adds absolute GPS time.
  const offsets = time === 'mixed' || time === 'offset';
  const timeBytes = (time ? 8 : 0) + (offsets ? 2 + 8 : 0) + (time === 'mixed' ? 8 : 0);
  const hasReturns = mergeable.length > 0 && mergeable.every((n) => has(n, 'returnIndex', 'returnCount'));
  // Colour is also held at 16 bits when a declared range is wider than a byte.
  const wideColor = hasColor && mergeable.some(({ scan: { colorLimits: c } }) =>
    !!c && [c.red, c.green, c.blue].some((r) => r.maximum - r.minimum > 255));
  // One scan that needs the copy makes it as long as the whole merged cloud.
  const measuredBytes = mergeable.some((n) => mayKeepMeasuredIntensity(n.scan)) ? Float64Array.BYTES_PER_ELEMENT : 0;
  const otherBytes = timeBytes + (hasReturns ? 2 : 0) + (wideColor ? 6 : 0) + measuredBytes;
  const attributes: PointAttributes = {
    hasColor,
    hasIntensity,
    hasClassification: mergeable.some((n) => has(n, 'classification')),
    hasNormals:
      mergeable.length > 0 && mergeable.every((n) => ['normalX', 'normalY', 'normalZ'].every((axis) => n.local.has(axis))),
    ...(hasAttributeMask ? { hasAttributeMask: true } : {}),
    ...(otherBytes > 0 ? { e57OtherBytes: otherBytes } : {}),
  };

  return {
    scanCount: scans.length,
    mergeableScanCount: mergeable.length,
    recordCount,
    skippedRecordCount,
    attributes,
    decodeBytesPerRecord: recordCount > 0 ? columnBytes / recordCount : 0,
    structuredGridBytes,
  };
}

/** The page-aligned physical byte range that carries a file's XML section. */
export interface E57XmlPageRun {
  pageSize: number;
  /** First byte of the first page carrying XML. */
  physicalStart: number;
  /** One past the last byte of the last page carrying XML. */
  physicalEnd: number;
  /** File page index `physicalStart` sits on, for checksum error reporting. */
  firstPageIndex: number;
  /** Pages in the whole file, for checksum error reporting. */
  totalPageCount: number;
  /** Where the XML's first byte lands once the run is de-paged. */
  logicalOffset: number;
  /** Logical (checksum-excluded) XML length, from the header. */
  xmlLogicalLength: number;
}

/**
 * The page-aligned physical range a reader must fetch to recover the XML
 * section. E57 pages carry `pageSize - 4` logical bytes each, so the XML's
 * declared logical length spans `ceil((withinPage + length) / payload)` pages
 * from the page its offset lands on.
 */
export function e57XmlPageRun(header: E57Header): E57XmlPageRun {
  const { pageSize, xmlPhysicalOffset, xmlLogicalLength, filePhysicalLength } = header;
  const payload = pageSize - 4;
  const withinPage = xmlPhysicalOffset % pageSize;
  // Same ambiguity `physicalToLogical` refuses: an offset inside a page's CRC
  // trailer is not payload, and resolving it silently would read the next
  // page's first byte as though it were this one's last.
  if (withinPage >= payload) {
    throw new Error(
      `E57: physical offset ${xmlPhysicalOffset} points into a page checksum, not payload.`,
    );
  }
  const firstPageIndex = Math.floor(xmlPhysicalOffset / pageSize);
  const pagesNeeded = Math.ceil((withinPage + xmlLogicalLength) / payload);
  const physicalStart = firstPageIndex * pageSize;
  const physicalEnd = physicalStart + pagesNeeded * pageSize;
  if (!Number.isSafeInteger(physicalEnd) || physicalEnd > filePhysicalLength) {
    throw new Error('E57: the declared XML section extends past the file.');
  }
  return {
    pageSize,
    physicalStart,
    physicalEnd,
    firstPageIndex,
    totalPageCount: Math.ceil(filePhysicalLength / pageSize),
    logicalOffset: withinPage,
    xmlLogicalLength,
  };
}

/**
 * The XML page run, read from a HEAD SLICE of a file rather than the whole
 * file. `fileBytes` is the real file length, which the header's truncation
 * check needs and the slice cannot supply. For a caller holding a `File`: read
 * the head slice, call this, then fetch exactly `physicalStart`–`physicalEnd`
 * and hand those bytes to {@link preflightE57FromXmlPages}.
 */
export function e57XmlPageRunFromHead(head: ArrayBuffer, fileBytes: number): E57XmlPageRun {
  return e57XmlPageRun(parseE57Header(head, fileBytes));
}

/**
 * Read the declared facts from an already-fetched XML page run. `pages` must be
 * exactly the bytes `run.physicalStart`–`run.physicalEnd` names. `fileBytes` is
 * the real file length, which bounds a declared acquisition grid to what the
 * file can supply; omitted, a declared grid is believed in full, which
 * over-states the estimate rather than under-stating it. Every page in
 * the run has its CRC-32C verified before its bytes are read, so a corrupt XML
 * region is refused here rather than parsed into a plausible-looking plan.
 */
export function preflightE57FromXmlPages(
  pages: Uint8Array,
  run: E57XmlPageRun,
  fileBytes: number = Number.POSITIVE_INFINITY,
): E57Preflight {
  const logical = depagePages(pages, run.pageSize, run.firstPageIndex, run.totalPageCount);
  const end = run.logicalOffset + run.xmlLogicalLength;
  if (end > logical.length) {
    throw new Error('E57: the declared XML section extends past the file.');
  }
  const xml = new TextDecoder().decode(logical.subarray(run.logicalOffset, end));
  return summariseE57Scans(readE57Document(parseXml(xml)).scans, fileBytes);
}

/**
 * Read the declared facts from a whole-file buffer. Reads the header and the
 * XML pages only — the point sections are never touched, so the cost is the few
 * KB of XML rather than the file.
 */
export function preflightE57(buffer: ArrayBuffer): E57Preflight {
  const header = parseE57Header(buffer);
  const run = e57XmlPageRun(header);
  const pages = new Uint8Array(buffer, run.physicalStart, run.physicalEnd - run.physicalStart);
  return preflightE57FromXmlPages(pages, run, buffer.byteLength);
}
