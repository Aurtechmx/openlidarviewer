/**
 * sourceSpectral.ts: which source values the 8-bit display colours cannot
 * hold, recorded when a scan opens so an export can name what it would lose.
 *
 * Pure: no DOM, no I/O.
 */
import type { RgbDepth } from './lasDecodeShared';
import { minimumRecordLength } from '../lasSemantics';

export interface SourceSpectral {
  /** The source records carry near-infrared. */
  readonly nir?: true;
  /**
   * Stored RGB that 8-bit colours do not restore. `full`: 16-bit values.
   * `low-byte`: 8-bit values stored unscaled. `unknown`: a streamed source
   * whose stored values were not compared with the display colours.
   */
  readonly rgb?: 'full' | 'low-byte' | 'unknown';
  /** How a `full` RGB was stored when not as 16-bit integers, e.g. `12-bit` or `floating-point`. */
  readonly rgbStored?: string;
  /** The source records reference waveform packets. */
  readonly waveform?: true;
  /** Extra Bytes per source record (LASF_Spec record 4 fields). */
  readonly extraBytes?: number;
  /** What the Extra Bytes hold, named in a loss when they are not written: the meaning OLV gives them, or the field names a LAS Extra Bytes record declares. */
  readonly extraBytesFields?: readonly string[];
  /** Fields a LAS Extra Bytes record declares when none of them has a name, so `extraBytesFields` is absent. */
  readonly extraBytesBlankFields?: number;
  /** Of `extraBytes`, the bytes per record no named field of the Extra Bytes record covers. */
  readonly extraBytesUnnamed?: number;
  /**
   * Of `extraBytesFields`, the validity fields a LAS 1.4 export writes again
   * from the missing-sample flags when the points do not hold the stored
   * Extra Bytes (the display sample of a streamed scan): fields the whole
   * file has shown to be flags.
   */
  readonly extraBytesFromFlags?: readonly string[];
  /**
   * The points hold a per-point GPS time read from the source, which only LAS
   * writes: an E57 `timeStamp`, or LAS / LAZ / COPC records whose GPS time is
   * not all 0 or marked invalid.
   */
  readonly pointTime?: true;
  /** Some source colours carry alpha below fully opaque, which no export writes. */
  readonly alpha?: true;
  /** What the lost transparency is, when the source says more than "some alpha below 1" (glTF materials). */
  readonly alphaFacts?: SourceAlphaFacts;
  /** Measured intensity values the 16-bit intensity store does not hold. */
  readonly intensity?: SourceIntensityFacts;
  /** Points whose intensity the source marks missing. */
  readonly intensityMissing?: number;
  /** Points whose colour the source marks missing, which LAS 1.2 cannot mark. */
  readonly colourMissing?: number;
  /** Points whose GPS time the source marks invalid, which LAS 1.2 cannot mark. */
  readonly timeMissing?: number;
  /** Points whose `gps_time_valid` flag is no-data (time not known), which LAS 1.2 cannot mark. */
  readonly timeUnknown?: number;
  /** Measured channels the loaded cloud does not hold for any point, because some merged scans lack them. */
  readonly channelGaps?: readonly ChannelGap[];
  /** Per-point fields the source declares and the cloud does not keep, so no export writes them (PLY vertex properties). */
  readonly fieldsNotKept?: readonly string[];
  /**
   * Validity fields (`intensity_valid`, `rgb_valid`, `gps_time_valid`) of a
   * streamed source not yet confirmed as flags across the whole file, so an
   * export writes the values as stored and does not apply them as missing
   * samples (`io/lasExtraBytes.ts`, `ValidityEvidence`).
   */
  readonly validityUnconfirmed?: readonly string[];
  /**
   * The `validityUnconfirmed` fields that are unconfirmed only because a local
   * load decoded a sample of the records. A full-resolution decode of the
   * whole file reads them as flags.
   */
  readonly validityUnconfirmedBySample?: readonly string[];
  /**
   * Validity fields the whole source showed not to be flags (a value other
   * than 0 and 1 somewhere in it). Points kept from it may hold only 0 and 1,
   * so a LAS export declares these fields (`io/olvDeclaration.ts`) and a
   * reload does not read them as flags.
   */
  readonly validityNotFlag?: readonly string[];
  /**
   * Source fields that had a validity field's name but were not flags, kept
   * under another name by an earlier LAS export (`validity-renamed`), so the
   * next export declares them again.
   */
  readonly validityRenamed?: readonly { readonly from: string; readonly to: string }[];
  /** Header records of a LAS, LAZ or COPC source that could not be read, so what they state is not known. */
  readonly recordsNotRead?: readonly UnreadRecord[];
}

/**
 * The LAS header records {@link SourceSpectral.recordsNotRead} names. The
 * first three may exist past the header bytes that were read: the coordinate
 * system records, and LASF_Spec records 4 and 0. `class-record` is a
 * LASF_Spec record 0 that is there and is not the standard length.
 */
export type UnreadRecord = 'crs' | 'extra-bytes' | 'class-descriptions' | 'class-record';

/** One per-point field a source declares, and whether the loaded cloud keeps its values. */
export interface SourceField {
  readonly name: string;
  /** The declared type as the source spells it, or `list`. */
  readonly type: string;
  readonly kept: boolean;
}

/**
 * A channel left out of a merged cloud: `measured` points came from scans that
 * carry it, `without` points from scans that do not.
 */
export interface ChannelGap {
  readonly channel: 'return numbers' | 'normals';
  readonly measured: number;
  readonly without: number;
}

/**
 * The transparency a glTF material gives its vertices. Counts are vertices:
 * `translucent` see-through under BLEND, `masked` hidden by a MASK cutoff,
 * `textureNotRead` under BLEND or MASK with a base colour texture whose alpha
 * is not read. `vertexAlpha` and `materialOpacity` say where the alpha of a
 * counted vertex came from.
 */
export interface SourceAlphaFacts {
  readonly translucent?: number;
  readonly masked?: number;
  readonly textureNotRead?: number;
  readonly vertexAlpha?: true;
  readonly materialOpacity?: true;
}

/**
 * How the 16-bit intensity store differs from the measured values: points
 * clamped to 0 to 65535 and points rounded to a whole number, after `offset`
 * is added and `scale` applied (65535 for a 0 to 1 range, else 1).
 */
export interface SourceIntensityFacts {
  readonly rounded: number;
  readonly clamped: number;
  readonly scale: number;
  /**
   * Added to every measured value before scaling, so a signed range starts at
   * 0 (PTS). Absent when nothing was added.
   */
  readonly offset?: number;
  /**
   * The store is a per-scan normalisation onto 0 to 65535 (E57; see
   * `CloudMetadata.intensityNormalisation`), not one scale. Absent otherwise.
   */
  readonly normalised?: true;
}

const WAVEFORM_FORMATS: ReadonlySet<number> = new Set([4, 5, 9, 10]);

/**
 * The spectral facts of a LAS/LAZ file, or undefined when display colours hold
 * everything. `pointTime`: the decoded records carry a GPS time (see
 * {@link holdsPointTime}).
 */
export function lasSpectral(pointFormat: number, rgb: RgbDepth | null, extraBytes = 0, pointTime = false, extraBytesRecord: Uint8Array | null = null): SourceSpectral | undefined {
  const names = extraBytes > 0 ? extraBytesFieldNames(extraBytesRecord) : [];
  const blank = extraBytes > 0 && names.length === 0 ? Math.floor((extraBytesRecord?.length ?? 0) / 192) : 0;
  const out: SourceSpectral = {
    ...(extraBytes > 0 ? { extraBytes } : {}),
    ...(names.length > 0 ? { extraBytesFields: names } : {}),
    ...(blank > 0 ? { extraBytesBlankFields: blank } : {}),
    ...(pointTime ? { pointTime: true as const } : {}),
    ...(pointFormat === 8 || pointFormat === 10 ? { nir: true as const } : {}),
    ...(rgb === 'full' || rgb === 'low-byte' ? { rgb } : {}),
    ...(WAVEFORM_FORMATS.has(pointFormat) ? { waveform: true as const } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * The field names an Extra Bytes record (LASF_Spec record 4) declares, in
 * order: 192-byte descriptors with a 32-byte NUL-padded name at byte 4.
 * Printable ASCII only; an empty or unreadable name is left out.
 */
export function extraBytesFieldNames(record: Uint8Array | null | undefined): string[] {
  if (!record) return [];
  const names: string[] = [];
  for (let d = 0; d + 192 <= record.length; d += 192) {
    const name = descriptorName(record, d);
    if (name !== '') names.push(name);
  }
  return names;
}

/** The name of the descriptor at `d`, as {@link extraBytesFieldNames} lists it. */
function descriptorName(record: Uint8Array, d: number): string {
  return descriptorText(record, d + 4);
}

/** A 32-byte NUL-padded text field of a descriptor at byte `at`, as printable ASCII; any other byte reads as `?`. */
export function descriptorText(record: Uint8Array, at: number): string {
  let text = '';
  for (let k = 0; k < 32; k++) {
    const c = record[at + k];
    if (c === 0) break;
    text += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '?';
  }
  return text.trim();
}

/** Bytes of one value for Extra Bytes data types 1 to 10 (LAS 1.4 R15 Table 25). */
const TYPE_WIDTH = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8];

/**
 * The bytes of a `width`-byte Extra Bytes run that no named descriptor of
 * `record` covers: undescribed bytes past the declared fields, and fields
 * with an empty name. 0 when a reserved data type leaves the layout unknown.
 */
export function extraBytesUnnamedWidth(record: Uint8Array | null | undefined, width: number): number {
  const names = extraBytesFieldNames(record);
  if (!record || names.length === 0) return 0;
  let named = 0;
  let pos = 0;
  for (let d = 0; d + 192 <= record.length; d += 192) {
    const raw = record[d + 2];
    if (raw > 30) return 0;
    const type = raw === 0 ? 0 : ((raw - 1) % 10) + 1;
    const n = raw === 0 ? 0 : raw <= 10 ? 1 : raw <= 20 ? 2 : 3;
    const size = raw === 0 ? record[d + 3] : TYPE_WIDTH[type] * n;
    if (descriptorName(record, d) !== '') named += Math.max(0, Math.min(size, width - pos));
    pos += size;
  }
  return Math.max(0, width - named);
}

/**
 * True when some point holds a GPS time: finite, not 0, and not marked
 * invalid by `timeInvalidBit` in `mask`. A file whose time field is all 0 or
 * all marked invalid holds no time to lose. `declaredMeasured`: the file
 * itself declares the field measured (an OpenLiDARViewer LAS, see
 * `olvDeclaration.ts`), so a valid 0 is a time too.
 */
export function holdsPointTime(gpsTime: Float64Array | undefined, mask: Uint8Array | undefined, timeInvalidBit: number, declaredMeasured = false): boolean {
  if (!gpsTime) return false;
  for (let i = 0; i < gpsTime.length; i++) {
    const t = gpsTime[i];
    if ((t !== 0 || declaredMeasured) && Number.isFinite(t) && !(mask && (mask[i] & timeInvalidBit) !== 0)) return true;
  }
  return false;
}

/**
 * What a streamed source's own metadata says, read before any tile decodes.
 * For COPC the info record's GPS time range stands in for the records: a
 * finite range other than 0 to 0 means the points hold time.
 */
export function streamedSpectral(source: {
  readonly kind: string;
  readonly metadata?: unknown;
  /** The Extra Bytes record (LASF_Spec record 4) a COPC file declares. */
  readonly extraBytesRecord?: Uint8Array | null;
  unconfirmedValidityFields?(): readonly string[];
  settledValidityFields?(): readonly string[];
  readonly recordsNotRead?: readonly UnreadRecord[];
}): SourceSpectral | undefined {
  const base = streamedChannels(source);
  const unconfirmed = source.unconfirmedValidityFields?.() ?? [];
  // Only a declared field can be written again from the flags.
  const settled = (source.settledValidityFields?.() ?? []).filter((f) => base?.extraBytesFields?.includes(f));
  const out: SourceSpectral = {
    ...base,
    ...(unconfirmed.length > 0 ? { validityUnconfirmed: unconfirmed } : {}),
    ...(settled.length > 0 ? { extraBytesFromFlags: settled } : {}),
    ...(source.recordsNotRead?.length ? { recordsNotRead: source.recordsNotRead } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function streamedChannels(source: { readonly kind: string; readonly metadata?: unknown; readonly extraBytesRecord?: Uint8Array | null }): SourceSpectral | undefined {
  const meta = source.metadata as {
    readonly header?: { readonly pointDataRecordFormat?: number; readonly pointRecordLength?: number };
    readonly info?: { readonly gpsTimeRange?: readonly [number, number] };
    readonly schema?: ReadonlyArray<{ readonly name: string }>;
  } | undefined;
  let nir = false;
  let rgb = false;
  let time = false;
  let extraBytes = 0;
  if (source.kind === 'copc') {
    const format = meta?.header?.pointDataRecordFormat;
    nir = format === 8;
    rgb = format === 7 || format === 8;
    const range = meta?.info?.gpsTimeRange;
    time = range !== undefined && range.every(Number.isFinite) && (range[0] !== 0 || range[1] !== 0);
    // Bytes past the format's own fields are Extra Bytes, which the display
    // sample does not hold, so an export names them as a LAS load does.
    const core = format === undefined ? null : minimumRecordLength(format);
    const length = meta?.header?.pointRecordLength;
    if (core !== null && length !== undefined && length > core) extraBytes = length - core;
  } else if (source.kind === 'ept') {
    const has = (name: string): boolean => meta?.schema?.some((f) => f.name.toLowerCase() === name) === true;
    nir = has('infrared') || has('nir') || has('nearinfrared');
    rgb = has('red') && has('green') && has('blue');
  }
  const names = extraBytes > 0 ? extraBytesFieldNames(source.extraBytesRecord) : [];
  const unnamed = names.length > 0 ? extraBytesUnnamedWidth(source.extraBytesRecord, extraBytes) : 0;
  return nir || rgb || time || extraBytes > 0
    ? {
        ...(nir ? { nir: true as const } : {}),
        ...(rgb ? { rgb: 'unknown' as const } : {}),
        ...(time ? { pointTime: true as const } : {}),
        ...(extraBytes > 0 ? { extraBytes } : {}),
        ...(names.length > 0 ? { extraBytesFields: names } : {}),
        ...(unnamed > 0 ? { extraBytesUnnamed: unnamed } : {}),
      }
    : undefined;
}

/** True when every value is `byte * 257`, which 8-bit display colours restore exactly. */
export function rgb16IsExact(rgb16: Uint16Array): boolean {
  for (let i = 0; i < rgb16.length; i++) if (rgb16[i] >> 8 !== (rgb16[i] & 0xff)) return false;
  return true;
}
