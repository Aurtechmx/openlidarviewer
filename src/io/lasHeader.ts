/**
 * Minimal parser for the ASPRS LAS public header block.
 *
 * Only the fields needed for bootstrapping a viewer are read: point count,
 * scale, offset, bounds and the version. Byte offsets follow the ASPRS LAS
 * 1.0–1.4 specification (the public header layout is stable across versions
 * for the fields we touch).
 */

import { isValidPdrf, recordLengthFitsFormat, minimumRecordLength } from '../lasSemantics';
import type { PointAttributes } from './loadPlan';
import { LoadError } from './loadErrors';
import { parseCrsFromVlrs } from './crs';
import { readExtraBytesRecord } from './lasExtraBytes';
import { readClassLookupRecord, type ClassLookupEntry } from './lasClassLookup';
import { readOlvDeclaration, readOlvProvenanceText, type OlvDeclaration } from './olvDeclaration';
import { statedSteps, type StatedStep } from './statedSourceStep';
import type { CrsInfo } from './crs';

/**
 * Read a little-endian uint64 as a Number, refusing values JavaScript cannot
 * hold exactly. Above 2^53−1 a `Number` silently loses low bits, so a point
 * count, byte offset or hierarchy size read that large would be quietly wrong —
 * a corruption no downstream check could recover. Guard BEFORE the conversion
 * and reject the file with a typed error instead.
 */
export function readSafeUint64(view: DataView, offset: number, what: string): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new LoadError('malformed-file', `${what} ${value} exceeds the safe integer range.`);
  }
  return Number(value);
}

/** Parsed subset of the LAS public header block. */
export interface LasHeader {
  pointCount: number;
  scale: [number, number, number];
  offset: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
  versionMinor: number;
  /** Point data record format id (0–10); the LAZ compression bit is masked off. */
  pointFormat: number;
  /** Byte offset from the file start to the first point record. */
  offsetToPointData: number;
  /** Length of one point record, in bytes. */
  pointDataRecordLength: number;
  /**
   * How the `gpsTime` field is to be read, from Global Encoding bit 0: set is
   * Adjusted Standard GPS Time, clear is GPS Week Time. `null` where the file
   * cannot say, which is any version before 1.2, since the field is reserved
   * there. The two are not interchangeable, so a value carried from one file to
   * another has to carry this with it.
   */
  gpsTimeType: 'adjusted-standard' | 'week' | null;
  /**
   * Global Encoding bit 3: the return numbers in the records were generated
   * rather than measured. Only LAS 1.3 and later define the bit, so it is
   * false for older versions.
   */
  syntheticReturnNumbers: boolean;
  /** System Identifier field — often the capture hardware. Trimmed; may be ''. */
  systemIdentifier: string;
  /** Generating Software field — the tool that wrote the file. Trimmed; may be ''. */
  generatingSoftware: string;
  /** File creation day-of-year (1–366), or 0 when the header leaves it unset. */
  creationDay: number;
  /** File creation year, or 0 when the header leaves it unset. */
  creationYear: number;
  /**
   * Coordinate Reference System parsed from the LAS variable-length records
   * (LASF_Projection user ID). `null` when:
   *   • the buffer didn't include the VLRs (header-only head-slice path), or
   *   • no LASF_Projection VLR is present (common for raw / unreferenced
   *     drone exports).
   * Research-grade users rely on this for unit detection (metres vs feet)
   * and CRS identification. Surfaced in the Scan Intelligence panel + the
   * scan-report card; the parser is in `src/io/crs.ts`.
   */
  crs: CrsInfo | null;
  /** Public header size, where the VLR block starts. */
  headerSize?: number;
  /** Number of VLRs declared in the header. */
  vlrCount?: number;
  /**
   * LAS 1.4 only: byte offset of the first EVLR and the EVLR count. EVLRs sit
   * after the point data, outside any head slice, so `crs` above never sees
   * them; `resolveLasCrs` in `crs.ts` reads them with bounded range reads.
   * Absent (or zero) for older versions and for a 1.4 file with no EVLRs.
   */
  evlrOffset?: number;
  evlrCount?: number;
  /** LAS 1.3 and later: byte offset of the waveform packets, when the header says this file holds them. */
  waveformOffset?: number;
  /** Where the point records end when something else follows them; see `boundLasRecords`. */
  recordsEnd?: number;
  /** The LASF_Spec record 4 (Extra Bytes) payload, when the head holds one. */
  extraBytesRecord?: Uint8Array;
  /** The LASF_Spec record 0 (Classification Lookup) entries, when the head holds one. */
  classLookup?: ClassLookupEntry[];
  /** Set when that record is there and is not the standard length, so it was not read. */
  classLookupUnreadable?: true;
  /** The declaration line of a LAS this viewer wrote (`olvDeclaration.ts`), when the head holds one. */
  olvDeclaration?: OlvDeclaration;
  /** What a LAS this viewer wrote states about the step of its source's coordinates (`statedSourceStep.ts`). */
  statedSteps?: readonly StatedStep[];
}

// --- ASPRS LAS public-header byte offsets (little-endian) ------------------
/** File signature, must equal the four ASCII chars 'LASF'. */
const OFFSET_SIGNATURE = 0;
/** Version minor — uint8. */
const OFFSET_VERSION_MINOR = 25;
/** Global Encoding bit field. Reserved before LAS 1.2, a bit field from 1.2. */
const OFFSET_GLOBAL_ENCODING = 6;
/** Global Encoding bit 0 — GPS Time Type. */
const GLOBAL_ENCODING_GPS_STANDARD = 0x1;
/** Global Encoding bit 1: the waveform packets are in this file. */
const GLOBAL_ENCODING_WAVEFORMS_INSIDE = 0x2;
/** First version minor whose Global Encoding field carries the GPS Time Type. */
const FIRST_GLOBAL_ENCODING_MINOR = 2;
/** Global Encoding bit 3: the return numbers were generated (LAS 1.3 and later). */
const GLOBAL_ENCODING_SYNTHETIC_RETURNS = 0x8;
/** First version minor whose Global Encoding field carries bit 3. */
const FIRST_SYNTHETIC_RETURNS_MINOR = 3;
/** Offset to the first point record — uint32. */
const OFFSET_TO_POINT_DATA = 96;
/** Point data record format id — uint8 (the high bit flags LAZ compression). */
const OFFSET_POINT_FORMAT = 104;
/** Point data record length — uint16. */
const OFFSET_POINT_RECORD_LENGTH = 105;
/** Legacy number of point records — uint32 (LAS < 1.4, also a fallback). */
const OFFSET_LEGACY_POINT_COUNT = 107;
/** Scale factor X/Y/Z — three consecutive float64. */
const OFFSET_SCALE = 131;
/** Offset X/Y/Z — three consecutive float64. */
const OFFSET_OFFSET = 155;
/** Bounds are stored MAX-then-MIN per axis, each a float64. */
const OFFSET_MAX_X = 179;
const OFFSET_MIN_X = 187;
const OFFSET_MAX_Y = 195;
const OFFSET_MIN_Y = 203;
const OFFSET_MAX_Z = 211;
const OFFSET_MIN_Z = 219;
/** LAS 1.4 — extended number of point records — uint64. */
const OFFSET_EXTENDED_POINT_COUNT = 247;
/** System Identifier — 32-byte ASCII field. */
const OFFSET_SYSTEM_IDENTIFIER = 26;
/** Generating Software — 32-byte ASCII field. */
const OFFSET_GENERATING_SOFTWARE = 58;
/** File creation day-of-year — uint16. */
const OFFSET_CREATION_DAY = 90;
/** File creation year — uint16. */
const OFFSET_CREATION_YEAR = 92;
/** Header size in bytes — uint16. VLRs begin at this offset. */
const OFFSET_HEADER_SIZE = 94;
/** Number of variable-length records — uint32. */
const OFFSET_NUM_VLR = 100;
/** LAS 1.4: start of the first EVLR (uint64) and the EVLR count (uint32). */
const OFFSET_WAVEFORM_PACKETS = 227;
const OFFSET_FIRST_EVLR = 235;
const OFFSET_EVLR_COUNT = 243;
/** Length of the System Identifier and Generating Software char fields. */
const CHAR_FIELD_LENGTH = 32;

const SIGNATURE = 'LASF';
const F64 = 8;
/** Version minor at which the uint64 extended point count appears. */
const LAS_1_4_MINOR = 4;
/** First version minor this build refuses rather than decoding as 1.4. */
const LAS_1_5_MINOR = 5;
/** Smallest buffer that can hold every public-header field this parser reads. */
const MIN_PUBLIC_HEADER_BYTES = 227;
/** LAS 1.4 additionally carries the uint64 point count at byte 247. */
const MIN_LAS_1_4_HEADER_BYTES = OFFSET_EXTENDED_POINT_COUNT + 8;

/**
 * Read a fixed-length ASCII field, stopping at the first NUL and trimming
 * surrounding whitespace. LAS pads these fields with NUL bytes or spaces.
 */
function readAscii(view: DataView, offset: number, length: number): string {
  let s = '';
  for (let i = 0; i < length; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.trim();
}

/** Parse the public header block of a LAS file, with its CRS from the VLRs. */
export function parseLasHeader(buffer: ArrayBuffer): LasHeader {
  const fields = parseLasHeaderFields(buffer);
  // CRS / linear-unit detection: walk the LASF_Projection VLRs starting at
  // the recorded header size. The buffer may be a head-slice that stopped
  // before the VLRs (header-only fast path); `parseCrsFromVlrs` handles
  // that by returning null, and we proceed with `crs = null`.
  const headerSize = fields.headerSize ?? 0;
  const vlrCount = fields.vlrCount ?? 0;
  const crs = (headerSize > 0 && vlrCount > 0)
    ? parseCrsFromVlrs(buffer, headerSize, vlrCount)
    : null;
  const extraBytesRecord = headerSize > 0 && vlrCount > 0 ? readExtraBytesRecord(buffer, headerSize, vlrCount) : null;
  const classLookup = headerSize > 0 && vlrCount > 0 ? readClassLookupRecord(buffer, headerSize, vlrCount) : null;
  const olvDeclaration = headerSize > 0 && vlrCount > 0 ? readOlvDeclaration(buffer, headerSize, vlrCount, fields.systemIdentifier) : null;
  const provenance = headerSize > 0 && vlrCount > 0 ? readOlvProvenanceText(buffer, headerSize, vlrCount, fields.systemIdentifier) : null;
  const stated = provenance ? statedSteps(provenance.split('\n')) : [];
  // `crs` keeps its place among the fields.
  return { ...fields, crs, ...(extraBytesRecord ? { extraBytesRecord } : {}), ...(classLookup?.entries ? { classLookup: classLookup.entries } : {}), ...(classLookup?.unreadable ? { classLookupUnreadable: true as const } : {}), ...(olvDeclaration ? { olvDeclaration } : {}), ...(stated.length > 0 ? { statedSteps: stated } : {}) };
}

/**
 * Every field of the public header block except the CRS, which is `null`.
 * For a reader that needs only the point layout: the CRS parse reads the EPSG
 * tables, and the EPT tile decoder (which runs in a worker) has no use for it.
 */
export function parseLasHeaderFields(buffer: ArrayBuffer): LasHeader {
  const view = new DataView(buffer);

  // A buffer too short to hold the header would otherwise throw an opaque
  // "Offset is outside the bounds of the DataView"; fail with a clear message
  // instead. This also protects the head-slice path, where a whole file
  // smaller than the header can legitimately reach this parser.
  if (buffer.byteLength < MIN_PUBLIC_HEADER_BYTES) {
    throw new Error('Not a valid LAS file: the file is too small to contain a header');
  }

  // Validate the file signature.
  let signature = '';
  for (let i = 0; i < 4; i++) {
    signature += String.fromCharCode(view.getUint8(OFFSET_SIGNATURE + i));
  }
  if (signature !== SIGNATURE) {
    throw new Error(`Not a LAS file: expected signature "${SIGNATURE}", got "${signature}"`);
  }

  const versionMinor = view.getUint8(OFFSET_VERSION_MINOR);

  // LAS 1.5 (R00, 2025) is recognised but refused rather than decoded through
  // the 1.4 path. LAS 1.5 redefines the header size (393 bytes), restricts the
  // valid point-record formats to 6–10 (0–5 become invalid), adds the GPS-time
  // extrema/offset fields and requires a WKT CRS (legacy GeoTIFF encoding is no
  // longer conformant). Reading such a file with the 1.4 rules would silently
  // misinterpret those fields, so fail closed with an accurate explanation
  // instead of producing a wrong-but-confident decode. This must precede the
  // 1.4 point-count branch below so a 1.5 file never reaches the 1.4 decode.
  if (versionMinor >= LAS_1_5_MINOR) {
    throw new Error(
      `LAS 1.${versionMinor} is not supported: this build recognises the ` +
        'version but will not decode it through the LAS 1.4 path, which would ' +
        'misread its header size, point-record formats and CRS. Convert the ' +
        'file to LAS 1.4 to open it here.',
    );
  }

  // Point count: LAS 1.4 carries a uint64; older versions a uint32.
  let pointCount = view.getUint32(OFFSET_LEGACY_POINT_COUNT, true);
  if (versionMinor >= LAS_1_4_MINOR) {
    if (buffer.byteLength < MIN_LAS_1_4_HEADER_BYTES) {
      throw new Error('Not a valid LAS 1.4 file: the header is truncated');
    }
    pointCount = readSafeUint64(view, OFFSET_EXTENDED_POINT_COUNT, 'LAS point count');
  }

  const scale: [number, number, number] = [
    view.getFloat64(OFFSET_SCALE, true),
    view.getFloat64(OFFSET_SCALE + F64, true),
    view.getFloat64(OFFSET_SCALE + 2 * F64, true),
  ];

  const offset: [number, number, number] = [
    view.getFloat64(OFFSET_OFFSET, true),
    view.getFloat64(OFFSET_OFFSET + F64, true),
    view.getFloat64(OFFSET_OFFSET + 2 * F64, true),
  ];

  const min: [number, number, number] = [
    view.getFloat64(OFFSET_MIN_X, true),
    view.getFloat64(OFFSET_MIN_Y, true),
    view.getFloat64(OFFSET_MIN_Z, true),
  ];

  const max: [number, number, number] = [
    view.getFloat64(OFFSET_MAX_X, true),
    view.getFloat64(OFFSET_MAX_Y, true),
    view.getFloat64(OFFSET_MAX_Z, true),
  ];

  // Every coordinate the viewer produces flows from these fields —
  // `local = (int * scale + offset) - origin`, with the origin floored from
  // `min`. A single non-finite value (or a non-positive scale — no LAS
  // writer emits one) from a truncated or corrupt header would quietly turn
  // the whole cloud into NaNs: the load "succeeds" into an empty scene, and
  // the NaN origin leaks into measurements and exports. Refuse the file here
  // instead, with the typed error the load pipeline maps to a clear message.
  if (scale.some((v) => !Number.isFinite(v) || v <= 0)) {
    throw new LoadError('malformed-file', 'LAS header scale factor is invalid.');
  }
  if (offset.some((v) => !Number.isFinite(v))) {
    throw new LoadError('malformed-file', 'LAS header offset is invalid.');
  }
  if (min.some((v) => !Number.isFinite(v)) || max.some((v) => !Number.isFinite(v))) {
    throw new LoadError('malformed-file', 'LAS header bounds are invalid.');
  }

  // Provenance fields — present in the header for every LAS version.
  const systemIdentifier = readAscii(view, OFFSET_SYSTEM_IDENTIFIER, CHAR_FIELD_LENGTH);
  const generatingSoftware = readAscii(view, OFFSET_GENERATING_SOFTWARE, CHAR_FIELD_LENGTH);
  const creationDay = view.getUint16(OFFSET_CREATION_DAY, true);
  const creationYear = view.getUint16(OFFSET_CREATION_YEAR, true);

  // Point-record layout — where the records begin, how long each is, and the
  // record format (the high bit, set by LAZ to flag compression, is masked).
  const pointFormat = view.getUint8(OFFSET_POINT_FORMAT) & 0x3f;
  const offsetToPointData = view.getUint32(OFFSET_TO_POINT_DATA, true);
  const pointDataRecordLength = view.getUint16(OFFSET_POINT_RECORD_LENGTH, true);
  // A record shorter than its format requires is not a record missing a field
  // at the end. Every field is addressed by a fixed offset from the record
  // start, so the classification, returns and point source id would be read
  // from inside the NEXT record and decode silently into plausible garbage.
  // Refuse the file instead, before a point is decoded.
  if (!isValidPdrf(pointFormat)) {
    throw new LoadError(
      'malformed-file',
      `LAS point data record format ${pointFormat} is not one the specification defines (0 to 10).`,
    );
  }
  if (!recordLengthFitsFormat(pointFormat, pointDataRecordLength)) {
    throw new LoadError(
      'malformed-file',
      `LAS point data record length ${pointDataRecordLength} is shorter than the ` +
        `${minimumRecordLength(pointFormat)} bytes point data record format ${pointFormat} requires.`,
    );
  }

  // Where the VLRs start and how many there are (the CRS walk in
  // `parseLasHeader` reads them).
  const headerSize = view.getUint16(OFFSET_HEADER_SIZE, true);
  const numVlr = view.getUint32(OFFSET_NUM_VLR, true);

  const globalEncoding = view.getUint16(OFFSET_GLOBAL_ENCODING, true);
  const gpsTimeType =
    versionMinor >= FIRST_GLOBAL_ENCODING_MINOR
      ? ((globalEncoding & GLOBAL_ENCODING_GPS_STANDARD) !== 0
          ? ('adjusted-standard' as const)
          : ('week' as const))
      : null;

  let evlrOffset = 0;
  let evlrCount = 0;
  if (versionMinor >= LAS_1_4_MINOR) {
    // A value past the safe-integer range cannot be a real offset; treat it
    // as "no EVLRs" rather than refusing a file whose points read fine.
    const rawOffset = view.getBigUint64(OFFSET_FIRST_EVLR, true);
    if (rawOffset <= BigInt(Number.MAX_SAFE_INTEGER)) {
      evlrOffset = Number(rawOffset);
      evlrCount = view.getUint32(OFFSET_EVLR_COUNT, true);
    }
  }

  // LAS 1.3 added the field and ends its header with it.
  let waveformOffset = 0;
  if (versionMinor >= 3 && headerSize >= OFFSET_FIRST_EVLR && (globalEncoding & GLOBAL_ENCODING_WAVEFORMS_INSIDE) !== 0
    && view.byteLength >= OFFSET_FIRST_EVLR) {
    const raw = view.getBigUint64(OFFSET_WAVEFORM_PACKETS, true);
    if (raw <= BigInt(Number.MAX_SAFE_INTEGER)) waveformOffset = Number(raw);
  }

  const syntheticReturnNumbers =
    versionMinor >= FIRST_SYNTHETIC_RETURNS_MINOR && (globalEncoding & GLOBAL_ENCODING_SYNTHETIC_RETURNS) !== 0;

  return {
    pointCount,
    gpsTimeType,
    syntheticReturnNumbers,
    headerSize,
    vlrCount: numVlr,
    evlrOffset,
    evlrCount,
    ...(waveformOffset > 0 ? { waveformOffset } : {}),
    scale,
    offset,
    min,
    max,
    crs: null,
    versionMinor,
    pointFormat,
    offsetToPointData,
    pointDataRecordLength,
    systemIdentifier,
    generatingSoftware,
    creationDay,
    creationYear,
  };
}

/**
 * The per-point attributes a decoded LAS/LAZ cloud carries in this viewer.
 *
 * The loader decodes position, intensity, classification, the inspection
 * extras (return number/count, point source ID, GPS time), and RGB where the
 * point format carries it. It sizes the load-memory estimate
 * (`estimateMemoryBytes`); `hasLasExtras` keeps that estimate honest about the
 * ~12 extra bytes per point the attributes add.
 *
 * Kept for callers that have no header to read. Anything holding a parsed
 * header should use `lasDecodedAttributes(pointFormat)` instead: this constant
 * declares no colour, and a colour-bearing file decodes one anyway, so the
 * estimate comes in low exactly where memory is tightest.
 */
export const LAS_DECODED_ATTRIBUTES: PointAttributes = {
  hasColor: false,
  hasIntensity: true,
  hasClassification: true,
  hasNormals: false,
  hasLasExtras: true,
};

/**
 * LAS point formats that carry RGB, per the ASPRS specification.
 *
 * 2, 3 and 5 are the LAS 1.2/1.3 colour formats; 7, 8 and 10 are their 1.4
 * counterparts. 8 and 10 also carry NIR, which the loader does not decode.
 */
const RGB_POINT_FORMATS: ReadonlySet<number> = new Set([2, 3, 5, 7, 8, 10]);

/** Whether a LAS point format carries RGB. */
export function pointFormatHasRgb(pointFormat: number): boolean {
  return RGB_POINT_FORMATS.has(pointFormat);
}

/**
 * What the loader will actually decode from this point format.
 *
 * The memory estimate drives admission, so declaring no colour for a file that
 * decodes colour understates the peak: three bytes per point in the cloud that
 * ships, and six more per point while the raw 16-bit channels are still
 * staged. On a large colour-bearing scan the planner admits a point budget the
 * device cannot hold, which is the outcome the estimate exists to prevent.
 */
export function lasDecodedAttributes(pointFormat: number): PointAttributes {
  return { ...LAS_DECODED_ATTRIBUTES, hasColor: pointFormatHasRgb(pointFormat) };
}

// ─────────────────────────────────────────────────────────────────────────────
// The laszip VLR, checked as LASzip checks it
// ─────────────────────────────────────────────────────────────────────────────
//
// LASzip validates a LAZ file's `laszip encoded` VLR before it decompresses
// anything (`check_compressor`, `check_coder` and `check_item` in LASzip's
// `src/laszip.cpp`). A VLR that fails one of those checks describes a stream no
// LAZ decoder can read, so the file is refused here with the field named,
// rather than handed to the decoder to fail on later with a generic message.
// Reads the head slice only.

const LASZIP_VLR_HEADER_BYTES = 54;

/** LASzip compressors 0 to 3: none, pointwise, pointwise chunked, layered chunked. */
const LASZIP_COMPRESSOR_COUNT = 4;
/** LASzip defines one coder, 0 (arithmetic). */
const LASZIP_CODER_COUNT = 1;

/** Item size and the versions LASzip accepts, by item type. */
const LASZIP_ITEMS: Record<number, { name: string; size: number | 'any'; versions: readonly number[] }> = {
  0: { name: 'BYTE', size: 'any', versions: [0, 1, 2] },
  6: { name: 'POINT10', size: 20, versions: [0, 1, 2] },
  7: { name: 'GPSTIME11', size: 8, versions: [0, 1, 2] },
  8: { name: 'RGB12', size: 6, versions: [0, 1, 2] },
  9: { name: 'WAVEPACKET13', size: 29, versions: [0, 1] },
  10: { name: 'POINT14', size: 30, versions: [0, 2, 3, 4] },
  11: { name: 'RGB14', size: 6, versions: [0, 2, 3, 4] },
  12: { name: 'RGBNIR14', size: 8, versions: [0, 2, 3, 4] },
  13: { name: 'WAVEPACKET14', size: 29, versions: [0, 3, 4] },
  14: { name: 'BYTE14', size: 'any', versions: [0, 2, 3, 4] },
};

/** Why the laszip VLR in `head` describes a stream LASzip would not read, or null. */
export function laszipVlrProblem(head: ArrayBuffer): string | null {
  if (head.byteLength < OFFSET_NUM_VLR + 4) return null;
  const view = new DataView(head);
  let cursor = view.getUint16(OFFSET_HEADER_SIZE, true);
  const vlrCount = view.getUint32(OFFSET_NUM_VLR, true);
  for (let i = 0; i < vlrCount && cursor + LASZIP_VLR_HEADER_BYTES <= head.byteLength; i++) {
    let userId = '';
    for (let k = 0; k < 16; k++) {
      const c = view.getUint8(cursor + 2 + k);
      if (c === 0) break;
      userId += String.fromCharCode(c);
    }
    const recordId = view.getUint16(cursor + 18, true);
    const length = view.getUint16(cursor + 20, true);
    const at = cursor + LASZIP_VLR_HEADER_BYTES;
    if (userId === 'laszip encoded' && recordId === 22204) {
      if (at + length > head.byteLength) return null;
      return laszipPayloadProblem(view, at, length);
    }
    cursor = at + length;
  }
  return null;
}

function laszipPayloadProblem(view: DataView, at: number, length: number): string | null {
  if (length < 34 || (length - 34) % 6 !== 0) {
    return `its LAZ compression record is ${length} bytes, which is not 34 bytes plus 6 per item`;
  }
  const compressor = view.getUint16(at, true);
  if (compressor >= LASZIP_COMPRESSOR_COUNT) {
    return `its LAZ compression record names compressor ${compressor}, and LASzip defines only compressors 0 to 3`;
  }
  const coder = view.getUint16(at + 2, true);
  if (coder >= LASZIP_CODER_COUNT) {
    return `its LAZ compression record names coder ${coder}, and LASzip defines only coder 0 (arithmetic)`;
  }
  const items = view.getUint16(at + 32, true);
  if (items === 0 || 34 + items * 6 > length) {
    return `its LAZ compression record lists ${items} items in ${length} bytes`;
  }
  for (let i = 0; i < items; i++) {
    const type = view.getUint16(at + 34 + i * 6, true);
    const size = view.getUint16(at + 36 + i * 6, true);
    const version = view.getUint16(at + 38 + i * 6, true);
    const item = LASZIP_ITEMS[type];
    if (!item) return `its LAZ compression record lists item type ${type}, which LASzip does not define`;
    if (item.size === 'any' ? size < 1 : size !== item.size) {
      return `its LAZ compression record gives the ${item.name} item ${size} bytes`;
    }
    if (!item.versions.includes(version)) {
      return `its LAZ compression record lists a ${item.name} item at version ${version}, which LASzip does not define`;
    }
  }
  return null;
}

/** Refuse a LAZ file whose compression record no LAZ decoder can follow. */
export function assertReadableLaszipVlr(head: ArrayBuffer, name: string): void {
  const problem = laszipVlrProblem(head);
  if (problem === null) return;
  const message = `${name} cannot be decompressed: ${problem}. The file is damaged or was not written by a LAZ encoder.`;
  throw new LoadError('malformed-file', message, message);
}
