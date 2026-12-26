/**
 * lasExtraBytes.ts: the LASF_Spec record 4 (Extra Bytes) payload of a LAS
 * header, kept as stored so a LAS 1.4 write can carry it unchanged.
 *
 * Pure: no DOM, no I/O.
 */

const VLR_HEADER = 54;
const USER_ID = 'LASF_Spec';
const EXTRA_BYTES_RECORD = 4;

/** The record 4 payload, or null when the head holds none or stops before it. */
export function readExtraBytesRecord(buffer: ArrayBuffer, headerSize: number, vlrCount: number): Uint8Array | null {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let p = headerSize;
  for (let v = 0; v < vlrCount && p + VLR_HEADER <= buffer.byteLength; v++) {
    const size = view.getUint16(p + 20, true);
    let user = '';
    for (let k = 0; k < 16 && bytes[p + 2 + k] !== 0; k++) user += String.fromCharCode(bytes[p + 2 + k]);
    if (user === USER_ID && view.getUint16(p + 18, true) === EXTRA_BYTES_RECORD) {
      return p + VLR_HEADER + size <= buffer.byteLength ? bytes.slice(p + VLR_HEADER, p + VLR_HEADER + size) : null;
    }
    p += VLR_HEADER + size;
  }
  return null;
}

const DESCRIPTOR = 192;
const OPT_NO_DATA = 1;
const OPT_MIN = 2;
const OPT_MAX = 4;
const MIN_AT = 64;
const MAX_AT = 88;
const NO_DATA_AT = 40;
/** Bytes of one value for data types 1 to 10 (LAS 1.4 R15 Table 25). */
export const TYPE_WIDTH: readonly number[] = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8];

type Kind = 'unsigned' | 'signed' | 'float';
/** Whether data type 1 to 10 is an unsigned integer, a signed integer or a float. */
export const kindOf = (t: number): Kind => (t === 9 || t === 10 ? 'float' : t % 2 === 1 ? 'unsigned' : 'signed');

/** One stored value of data type `t` (1 to 10) at byte `at`. */
export function readValue(dv: DataView, at: number, t: number): number | bigint {
  switch (t) {
    case 1: return dv.getUint8(at);
    case 2: return dv.getInt8(at);
    case 3: return dv.getUint16(at, true);
    case 4: return dv.getInt16(at, true);
    case 5: return dv.getUint32(at, true);
    case 6: return dv.getInt32(at, true);
    case 7: return dv.getBigUint64(at, true);
    case 8: return dv.getBigInt64(at, true);
    case 9: return dv.getFloat32(at, true);
    default: return dv.getFloat64(at, true);
  }
}

/** An `anytype` slot of the descriptor: uint64, int64 or double by the column's kind. */
export function readSlot(dv: DataView, at: number, kind: Kind): number | bigint {
  return kind === 'float' ? dv.getFloat64(at, true) : kind === 'unsigned' ? dv.getBigUint64(at, true) : dv.getBigInt64(at, true);
}

function writeSlot(dv: DataView, at: number, kind: Kind, v: number | bigint): void {
  if (kind === 'float') dv.setFloat64(at, Number(v), true);
  else if (kind === 'unsigned') dv.setBigUint64(at, BigInt(v), true);
  else dv.setBigInt64(at, BigInt(v), true);
}

/**
 * The Extra Bytes record for the records a writer is about to emit. A declared
 * minimum or maximum covers the raw values in that file (LAS 1.4 R15, Extra
 * Bytes VLR), so after a clip, a sample or any other subset each declared range
 * is computed again over `extra` (`count` records of `width` bytes). Values
 * equal to a declared no-data value, and NaN, are left out. A range with no
 * value left, or a record whose columns do not add up to `width`, has its
 * min/max bits cleared and the slots zeroed. Names, types, scales, offsets and
 * no-data values are kept, and `record` itself is not changed.
 */
export function extraBytesRecordForRecords(record: Uint8Array, extra: Uint8Array, width: number, count: number): Uint8Array {
  const out = record.slice();
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const columns = Math.floor(out.length / DESCRIPTOR);
  const layout: { at: number; type: number; n: number; size: number }[] = [];
  let pos = 0;
  for (let c = 0; c < columns; c++) {
    const d = c * DESCRIPTOR;
    const raw = out[d + 2];
    // Types 11 to 30 are the deprecated 2 and 3 element arrays of types 1 to 10.
    const type = raw === 0 ? 0 : ((raw - 1) % 10) + 1;
    const n = raw === 0 ? 0 : raw <= 10 ? 1 : raw <= 20 ? 2 : 3;
    const size = raw === 0 ? out[d + 3] : TYPE_WIDTH[type] * n;
    layout.push({ at: pos, type, n, size });
    pos += size;
  }
  const consistent = pos === width && extra.length >= width * count;
  const src = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  for (let c = 0; c < columns; c++) {
    const d = c * DESCRIPTOR;
    const opts = out[d + 3];
    const { at, type, n } = layout[c];
    if (type === 0 || (opts & (OPT_MIN | OPT_MAX)) === 0) continue;
    const kind = kindOf(type);
    const step = TYPE_WIDTH[type];
    for (let e = 0; e < n; e++) {
      let lo: number | bigint | null = null;
      let hi: number | bigint | null = null;
      if (consistent) {
        const noData = opts & OPT_NO_DATA ? readSlot(dv, d + NO_DATA_AT + e * 8, kind) : null;
        for (let i = 0; i < count; i++) {
          let v = readValue(src, i * width + at + e * step, type);
          if (kind !== 'float') v = BigInt(v);
          if (typeof v === 'number' && Number.isNaN(v)) continue;
          if (noData !== null && (kind === 'float' ? Number(v) === Number(noData) : v === noData)) continue;
          if (lo === null || v < lo) lo = v;
          if (hi === null || v > hi) hi = v;
        }
      }
      if (lo === null || hi === null) {
        out[d + 3] = opts & ~(OPT_MIN | OPT_MAX);
        for (let k = 0; k < 24; k++) { out[d + MIN_AT + k] = 0; out[d + MAX_AT + k] = 0; }
        break;
      }
      if (opts & OPT_MIN) writeSlot(dv, d + MIN_AT + e * 8, kind, lo);
      if (opts & OPT_MAX) writeSlot(dv, d + MAX_AT + e * 8, kind, hi);
    }
  }
  return out;
}

/** The Extra Bytes field holding 1 where a point's intensity is measured and 0 where it is missing. */
export const INTENSITY_VALID_FIELD = 'intensity_valid';
/** The Extra Bytes field holding 1 where a point's colour is measured and 0 where it is missing. */
export const RGB_VALID_FIELD = 'rgb_valid';
/** The Extra Bytes field holding 1 where a point's GPS time is valid and 0 where the source marks it invalid. */
export const GPS_TIME_VALID_FIELD = 'gps_time_valid';
const NAME_AT = 4;
const TYPE_U8 = 1;

/** A stored validity byte that stands for the declared no-data value: the flag is not known. */
export const FLAG_NO_DATA = 2;
/** A stored validity byte whose value is neither 0 nor 1: the field is not a validity mask. */
export const FLAG_NOT_A_FLAG = 255;
const OPT_SCALE = 8;
const OPT_OFFSET = 16;
const SCALE_AT = 112;
const OFFSET_AT = 136;

/** Per field, the flag each of the 256 stored bytes stands for: 0, 1, {@link FLAG_NO_DATA} or {@link FLAG_NOT_A_FLAG}. */
export interface ValidityCodes {
  readonly intensity?: Uint8Array;
  readonly rgb?: Uint8Array;
  readonly time?: Uint8Array;
}

/** Where the validity fields sit within the Extra Bytes run of each record, or null where absent. */
export interface ValidityColumns {
  readonly intensity: number | null;
  readonly rgb: number | null;
  /** Present only when the record declares {@link GPS_TIME_VALID_FIELD}. */
  readonly time?: number;
  /**
   * Present only when a field's descriptor declares a scale, an offset or a
   * no-data value. A field without an entry here stores its flag as the plain
   * byte 0 or 1.
   */
  readonly codes?: ValidityCodes;
}

/**
 * The flag each stored byte of the u8 column described at `d` stands for. The
 * physical value is `raw * scale + offset`, the scale and offset applying only
 * where the options byte says so (LAS 1.4 R15, Extra Bytes). A raw byte equal
 * to the declared no-data value is {@link FLAG_NO_DATA}. Null for a plain
 * column, which stores the flag as is.
 */
function flagCodes(record: Uint8Array, d: number): Uint8Array | null {
  const opts = record[d + 3];
  if ((opts & (OPT_NO_DATA | OPT_SCALE | OPT_OFFSET)) === 0) return null;
  const dv = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const scale = opts & OPT_SCALE ? dv.getFloat64(d + SCALE_AT, true) : 1;
  const offset = opts & OPT_OFFSET ? dv.getFloat64(d + OFFSET_AT, true) : 0;
  const noData = opts & OPT_NO_DATA ? dv.getBigUint64(d + NO_DATA_AT, true) : null;
  const out = new Uint8Array(256);
  for (let raw = 0; raw < 256; raw++) {
    if (noData !== null && BigInt(raw) === noData) { out[raw] = FLAG_NO_DATA; continue; }
    const v = raw * scale + offset;
    out[raw] = Math.abs(v) < 1e-9 ? 0 : Math.abs(v - 1) < 1e-9 ? 1 : FLAG_NOT_A_FLAG;
  }
  return out;
}

/**
 * The byte offsets, within each record's Extra Bytes run of `width` bytes, of
 * the {@link INTENSITY_VALID_FIELD}, {@link RGB_VALID_FIELD} and
 * {@link GPS_TIME_VALID_FIELD} fields that `record` declares. A field counts
 * only with that exact name and data type 1 (unsigned char); a field with
 * another name or type is left alone. A declared scale, offset or no-data
 * value is kept in {@link ValidityColumns.codes}. The first declaration of a
 * name wins. Null when none is declared, or when the declared columns run
 * past `width`.
 */
export function validityColumns(record: Uint8Array | null | undefined, width: number): ValidityColumns | null {
  if (!record || width <= 0) return null;
  const columns = Math.floor(record.length / DESCRIPTOR);
  let intensity: number | null = null;
  let rgb: number | null = null;
  let time: number | null = null;
  const codes: { intensity?: Uint8Array; rgb?: Uint8Array; time?: Uint8Array } = {};
  let pos = 0;
  for (let c = 0; c < columns; c++) {
    const d = c * DESCRIPTOR;
    const raw = record[d + 2];
    // A reserved type has no known width, so no later column can be placed.
    if (raw > 30) break;
    const type = raw === 0 ? 0 : ((raw - 1) % 10) + 1;
    const n = raw === 0 ? 0 : raw <= 10 ? 1 : raw <= 20 ? 2 : 3;
    const size = raw === 0 ? record[d + 3] : TYPE_WIDTH[type] * n;
    if (raw === TYPE_U8 && pos + 1 <= width) {
      let name = '';
      for (let k = 0; k < 32 && record[d + NAME_AT + k] !== 0; k++) name += String.fromCharCode(record[d + NAME_AT + k]);
      const key = name === INTENSITY_VALID_FIELD && intensity === null ? 'intensity'
        : name === RGB_VALID_FIELD && rgb === null ? 'rgb'
          : name === GPS_TIME_VALID_FIELD && time === null ? 'time' : null;
      if (key === 'intensity') intensity = pos;
      else if (key === 'rgb') rgb = pos;
      else if (key === 'time') time = pos;
      const table = key ? flagCodes(record, d) : null;
      if (key && table) codes[key] = table;
    }
    pos += size;
  }
  if (intensity === null && rgb === null && time === null) return null;
  const base = time === null ? { intensity, rgb } : { intensity, rgb, time };
  return Object.keys(codes).length > 0 ? { ...base, codes } : base;
}

/** The flag a stored byte stands for under `codes` (a plain byte when absent). */
export function flagOf(raw: number, codes: Uint8Array | null | undefined): number {
  return codes ? codes[raw] : raw <= 1 ? raw : FLAG_NOT_A_FLAG;
}

/**
 * True at each point whose `gps_time_valid` flag in `extra` (`count` runs of
 * equal width, declared by `record`) stands for the declared no-data value:
 * the producer does not know whether the time is valid. Null when the
 * Extra Bytes declare no such field.
 */
export function noDataTimeAt(
  extra: Uint8Array | null | undefined,
  record: Uint8Array | null | undefined,
  count: number,
): ((i: number) => boolean) | null {
  const width = extra && record && count > 0 && extra.length % count === 0 ? extra.length / count : 0;
  const columns = width > 0 ? validityColumns(record, width) : null;
  const at = columns?.time;
  if (at == null) return null;
  const codes = columns!.codes?.time;
  return (i) => flagOf(extra![i * width + at], codes) === FLAG_NO_DATA;
}

/**
 * Points with a GPS time whose `gps_time_valid` flag is no-data and that
 * `mask` does not already mark invalid by `timeBit`. A LAS 1.2 write drops
 * the flag, so a reader takes those times as valid. 0 when `notFlag` (the
 * source showed the field is not a flag).
 */
export function countNoDataTime(
  p: { readonly gpsTime?: unknown; readonly extraBytes?: Uint8Array; readonly extraBytesRecord?: Uint8Array; readonly attributeInvalid?: Uint8Array },
  count: number,
  timeBit: number,
  notFlag: boolean,
): number {
  if (!p.gpsTime || notFlag) return 0;
  const noData = noDataTimeAt(p.extraBytes, p.extraBytesRecord, count);
  if (!noData) return 0;
  const mask = p.attributeInvalid;
  let k = 0;
  for (let i = 0; i < count; i++) if (noData(i) && !(mask && (mask[i] & timeBit) !== 0)) k++;
  return k;
}

/**
 * The flag of a validity field, one byte per point, read from `extra`
 * (`count` runs of `width` bytes) at `at` and turned into 0, 1 or
 * {@link FLAG_NO_DATA} by `codes`; null when any value stands for something
 * other than those, so a field that only shares the name is not read as one.
 */
export function validityValues(extra: Uint8Array, width: number, count: number, at: number, codes?: Uint8Array | null): Uint8Array | null {
  if (extra.length < width * count) return null;
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const v = flagOf(extra[i * width + at], codes);
    if (v === FLAG_NOT_A_FLAG) return null;
    out[i] = v;
  }
  return out;
}

/**
 * The missing-sample mask a set of decoded flags records: a point whose flag
 * is 0 gets the field's bit. A field holding a value that is not a flag is
 * ignored, and a point whose flag is no-data is not marked. Undefined when no
 * point is marked.
 */
export function maskFromFlags(fields: readonly (readonly [ArrayLike<number> | null | undefined, number])[]): Uint8Array | undefined {
  let mask: Uint8Array | undefined;
  for (const [values, bit] of fields) {
    if (!values) continue;
    let zero = false;
    let bad = false;
    for (let i = 0; i < values.length; i++) {
      if (values[i] === 0) zero = true;
      else if (values[i] !== 1 && values[i] !== FLAG_NO_DATA) { bad = true; break; }
    }
    if (bad || !zero) continue;
    mask ??= new Uint8Array(values.length);
    for (let i = 0; i < values.length; i++) if (values[i] === 0) mask[i] |= bit;
  }
  return mask;
}

/**
 * Whether a decoded `gps_time_valid` flag field marks any point's time
 * measured (flag 1) where the point has a finite time. A point flagged 0 or
 * no-data does not count. A field holding any value that is not a flag is not
 * one, so it marks nothing. The LAS load and the streamed crop both decide a
 * measured zero time here.
 */
export function flaggedMeasured(gpsTime: Float64Array | undefined, timeValid: ArrayLike<number> | null | undefined): boolean {
  if (!gpsTime || !timeValid || timeValid.length !== gpsTime.length) return false;
  let measured = false;
  for (let i = 0; i < gpsTime.length; i++) {
    const v = timeValid[i];
    if (v !== 0 && v !== 1 && v !== FLAG_NO_DATA) return false;
    if (v === 1 && Number.isFinite(gpsTime[i])) measured = true;
  }
  return measured;
}

/** Which sample each validity field marks, by the caller's mask bit, and whether the points hold it. */
export interface ValidityBits {
  readonly intensity: number | null;
  readonly rgb: number | null;
  readonly time: number | null;
}

/**
 * The missing-sample mask the validity fields in `extra` (`count` runs of
 * `width` bytes, described by `record`) record, read the way a LAS load reads
 * them. `bits` gives the mask bit for each field, or null where the points do
 * not hold that sample. Undefined when no point is marked.
 */
export function maskFromExtraBytes(record: Uint8Array | null | undefined, extra: Uint8Array, width: number, count: number, bits: ValidityBits): Uint8Array | undefined {
  const columns = validityColumns(record, width);
  if (!columns) return undefined;
  const read = (at: number | null | undefined, codes: Uint8Array | undefined, bit: number | null): readonly [Uint8Array | null, number] =>
    [at != null && bit !== null ? validityValues(extra, width, count, at, codes) : null, bit ?? 0];
  return maskFromFlags([
    read(columns.intensity, columns.codes?.intensity, bits.intensity),
    read(columns.rgb, columns.codes?.rgb, bits.rgb),
    read(columns.time, columns.codes?.time, bits.time),
  ]);
}

/**
 * What a streamed source has shown about its validity fields so far, kept
 * for the life of the source so the answer does not change with the nodes
 * resident or the box read.
 *
 * Whether a field named like a validity flag is one can only be settled by
 * its values across the whole file: a field holding 0, 1 and 7 is a quality
 * code, and a selection that leaves out the 7s looks like a flag. So a field
 * counts as a flag for an export only once every record of the source has
 * been seen with no value that is not a flag. A field that shows such a value
 * in any node is not a flag from then on. Until either is known the field is
 * unsettled: the display may still mask by it, an export does not.
 *
 * The bits are the caller's mask bits, one per field.
 */
export class ValidityEvidence {
  private _notFlag = 0;
  private _seenPoints = 0;
  private readonly _seen = new Set<string>();

  private readonly _total: number;

  /** `total` is the source's record count. */
  constructor(total: number) {
    this._total = total;
  }

  /**
   * Record one node: its id, its record count and the bits whose field held
   * a value that is not a flag somewhere in it. Returns the bits newly found
   * not to be flags.
   */
  noteNode(id: string, pointCount: number, notFlag: number): number {
    if (!this._seen.has(id)) {
      this._seen.add(id);
      this._seenPoints += Math.max(0, pointCount);
    }
    const fresh = notFlag & ~this._notFlag;
    this._notFlag |= notFlag;
    return fresh;
  }

  /** Bits whose field held a value that is not a flag somewhere in the source. */
  get notFlag(): number {
    return this._notFlag;
  }

  /** Every record of the source has been seen. */
  get complete(): boolean {
    return this._total > 0 && this._seenPoints >= this._total;
  }

  /** Of `bits`, the fields known to be flags across the whole source: the bits an export may mask by. */
  settled(bits: number): number {
    return this.complete ? bits & ~this._notFlag : 0;
  }
}
