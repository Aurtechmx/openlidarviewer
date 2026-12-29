/**
 * intensityExtraBytes.ts: the LAS 1.4 Extra Bytes fields that carry what the
 * 16-bit intensity field and the RGB fields cannot.
 *
 * - `source_intensity` (double): the measured intensity, when the 16-bit
 *   store changes a value (a negative, a value above 65535, a fraction). NaN
 *   where the sample is missing. Values of a source column that is itself
 *   named normalised go in `intensity_normalised` in the same way.
 * - `intensity_valid` (unsigned char): 1 where the intensity is a
 *   measurement, 0 where the source marks it missing. The intensity field
 *   holds 0 for a missing sample, and this field is what tells that 0 apart
 *   from a measured 0.
 * - `rgb_valid` (unsigned char): 1 where the colour is a measurement, 0 where
 *   the source marks it missing (the RGB fields hold 0 there).
 * - `gps_time_valid` (unsigned char): 1 where the GPS time is valid, 0 where
 *   the source marks it invalid (the GPS time field holds what the points
 *   hold there, 0 for an E57 time flagged invalid).
 *
 * The fields are appended after any Extra Bytes the points already carry. A
 * kept field that already has the name of a validity field added here, and is
 * not read as a flag (a quality code), keeps its bytes as stored under a new
 * name (`gps_time_valid_src`), so no two fields share a name and every reader
 * resolves the same field. Points that already carry one of the validity
 * fields as flags (a LAS this writer made, opened again) have that field
 * written in place instead, so the file declares each field once. A point whose stored flag already says
 * what the mask says keeps its stored byte, and a field is left as stored
 * when the points carry no mask. A changed flag is written in the field's own
 * scale and offset, or, when no stored byte can hold it, the field is written
 * again as plain 0 and 1 under a plain descriptor.
 *
 * Pure: no DOM, no I/O.
 */

import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID } from '../model/PointCloud';
import type { GlobalPoints } from './globalPoints';
import { FLAG_NO_DATA, GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, RGB_VALID_FIELD, flagOf, validityColumns, validityValues } from '../io/lasExtraBytes';

export { GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, RGB_VALID_FIELD };

const DESCRIPTOR = 192;
const DATA_TYPE_AT = 2;
const OPTIONS_AT = 3;
const NAME_AT = 4;
const DESCRIPTION_AT = 160;
const TYPE_UNDOCUMENTED = 0;
const TYPE_U8 = 1;
const TYPE_F64 = 10;

export const SOURCE_INTENSITY_FIELD = 'source_intensity';
export const NORMALISED_INTENSITY_FIELD = 'intensity_normalised';

interface Field {
  readonly name: string;
  readonly description: string;
  readonly dataType: number;
  readonly width: number;
  readonly write: (dv: DataView, at: number, i: number) => void;
}

function descriptor(dataType: number, options: number, name: string, description: string): Uint8Array {
  const d = new Uint8Array(DESCRIPTOR);
  d[DATA_TYPE_AT] = dataType;
  d[OPTIONS_AT] = options;
  for (let i = 0; i < Math.min(name.length, 32); i++) d[NAME_AT + i] = name.charCodeAt(i);
  for (let i = 0; i < Math.min(description.length, 32); i++) d[DESCRIPTION_AT + i] = description.charCodeAt(i);
  return d;
}

/** An existing validity field written from the mask. */
interface Rewrite {
  readonly at: number;
  readonly bit: number;
  readonly name: string;
  readonly codes: Uint8Array | undefined;
  /** The first stored byte that stands for flag 0 and for flag 1, or -1 where none does. */
  readonly byteFor: readonly [number, number];
  /** The field is written again as plain 0 and 1. */
  plain: boolean;
}

function rewriteOf(at: number, bit: number, name: string, codes: Uint8Array | undefined): Rewrite {
  const byteFor: [number, number] = [-1, -1];
  for (let raw = 255; raw >= 0; raw--) {
    const f = flagOf(raw, codes);
    if (f === 0 || f === 1) byteFor[f] = raw;
  }
  return { at, bit, name, codes, byteFor, plain: false };
}

const OPT_PLAIN_CLEAR = 1 | 2 | 4 | 8 | 16;
const SLOTS_AT = 40;
const SLOTS_END = 160;

function nameAt(record: Uint8Array, d: number): string {
  let name = '';
  for (let k = 0; k < 32 && record[d + NAME_AT + k] !== 0; k++) name += String.fromCharCode(record[d + NAME_AT + k]);
  return name;
}

/** The field names an Extra Bytes record declares, in order (unnamed bytes as ''). */
export function extraBytesNames(record: Uint8Array | null | undefined): string[] {
  const names: string[] = [];
  for (let d = 0; record && d + DESCRIPTOR <= record.length; d += DESCRIPTOR) names.push(nameAt(record, d));
  return names;
}

/** A kept field renamed because an added validity field takes its name. */
export interface RenamedField {
  /** The name the source gave the field. */
  readonly from: string;
  /** The name it is written under. */
  readonly to: string;
}

/** The description written for a renamed field (32 bytes at most). */
export const RENAMED_DESCRIPTION = 'source field renamed, not a flag';

/**
 * `record` with every descriptor named in `names` renamed to `<name>_src`
 * (`_src2` and so on when that name is taken), its bytes untouched.
 */
function renameKept(record: Uint8Array, names: ReadonlySet<string>, taken: Set<string>): { record: Uint8Array; renamed: RenamedField[] } {
  const out = record.slice();
  const renamed: RenamedField[] = [];
  for (let d = 0; d + DESCRIPTOR <= out.length; d += DESCRIPTOR) {
    const from = nameAt(out, d);
    if (!names.has(from)) continue;
    let to = `${from}_src`;
    for (let k = 2; taken.has(to); k++) to = `${from}_src${k}`;
    taken.add(to);
    out.fill(0, d + NAME_AT, d + NAME_AT + 32);
    for (let i = 0; i < to.length; i++) out[d + NAME_AT + i] = to.charCodeAt(i);
    out.fill(0, d + DESCRIPTION_AT, d + DESCRIPTION_AT + 32);
    for (let i = 0; i < RENAMED_DESCRIPTION.length; i++) out[d + DESCRIPTION_AT + i] = RENAMED_DESCRIPTION.charCodeAt(i);
    renamed.push({ from, to });
  }
  return { record: out, renamed };
}

/**
 * `record` with the first type 1 descriptor of each name in `names` made
 * plain: no no-data value, range, scale or offset, so its bytes are the flag.
 */
function plainDescriptors(record: Uint8Array, names: readonly string[]): Uint8Array {
  const out = record.slice();
  const left = new Set(names);
  for (let d = 0; d + DESCRIPTOR <= out.length && left.size > 0; d += DESCRIPTOR) {
    if (out[d + DATA_TYPE_AT] !== TYPE_U8) continue;
    const name = nameAt(out, d);
    if (!left.has(name)) continue;
    left.delete(name);
    out[d + OPTIONS_AT] &= ~OPT_PLAIN_CLEAR;
    out.fill(0, d + SLOTS_AT, d + SLOTS_END);
  }
  return out;
}

/** What {@link withIntensityExtraBytes} added, for the conversion record. */
export interface IntensityExtraBytes {
  readonly points: GlobalPoints;
  /** The field added for the values the 16-bit intensity does not hold: `source_intensity` or `intensity_normalised`. */
  readonly intensityField: string | null;
  /** Points whose intensity is missing; `intensity_valid` was added or rewritten when above 0. */
  readonly missing: number;
  /** Points whose colour is missing; `rgb_valid` was added or rewritten when above 0. */
  readonly colourMissing: number;
  /** Points whose GPS time is invalid; `gps_time_valid` was added or rewritten when above 0. */
  readonly timeMissing: number;
  /**
   * The validity fields whose first declaration in the written Extra Bytes,
   * the one a reader resolves, holds flags written from the mask: added, or
   * kept with a byte or its descriptor changed. A field not named here is
   * the points' own, as stored.
   */
  readonly fromMask: readonly string[];
  /** Kept fields renamed because an added validity field takes their name. */
  readonly renamed: readonly RenamedField[];
}

/**
 * `g` with the intensity and colour Extra Bytes fields it needs appended (or,
 * for a validity field it already carries, written in place), or `g` itself when the intensity and RGB fields hold every value exactly.
 * `normalised`: the kept intensity values are those of a column named normalised, not measurements.
 */
export function withIntensityExtraBytes(g: GlobalPoints, normalised = false): IntensityExtraBytes {
  const n = g.count;
  const mask = g.attributeInvalid;
  let missing = 0;
  let colourMissing = 0;
  let timeMissing = 0;
  if (mask) {
    for (let i = 0; i < n; i++) {
      if (g.intensity && (mask[i] & ATTR_INTENSITY_INVALID) !== 0) missing++;
      if (g.colors && (mask[i] & ATTR_COLOUR_INVALID) !== 0) colourMissing++;
      if (g.gpsTime && (mask[i] & ATTR_TIME_INVALID) !== 0) timeMissing++;
    }
  }
  const measured = g.intensity ? g.sourceIntensity : undefined;
  const old = g.extraBytes && n > 0 && g.extraBytes.length % n === 0 ? g.extraBytes : undefined;
  const oldWidth = old ? old.length / n : 0;
  // Validity fields the kept Extra Bytes already declare, read the way the
  // LAS reader reads them: by name, type, declared scale, offset and no-data
  // value, and flags of only 0 and 1.
  const columns = old && g.extraBytesRecord ? validityColumns(g.extraBytesRecord, oldWidth) : null;
  const present = (at: number | null | undefined, codes: Uint8Array | undefined): number | null =>
    at != null && old && validityValues(old, oldWidth, n, at, codes) ? at : null;
  const intensityAt = present(columns?.intensity, columns?.codes?.intensity);
  const rgbAt = present(columns?.rgb, columns?.codes?.rgb);
  const timeAt = present(columns?.time, columns?.codes?.time);
  const fields: Field[] = [];
  if (measured && measured.length >= n) {
    fields.push({
      name: normalised ? NORMALISED_INTENSITY_FIELD : SOURCE_INTENSITY_FIELD,
      description: normalised ? 'normalised values as read' : 'intensity as measured',
      dataType: TYPE_F64,
      width: 8,
      write: (dv, at, i) => dv.setFloat64(at, mask && (mask[i] & ATTR_INTENSITY_INVALID) !== 0 ? NaN : measured[i], true),
    });
  }
  if (missing > 0 && intensityAt === null) {
    fields.push({
      name: INTENSITY_VALID_FIELD,
      description: '1 measured, 0 missing',
      dataType: TYPE_U8,
      width: 1,
      write: (dv, at, i) => dv.setUint8(at, mask && (mask[i] & ATTR_INTENSITY_INVALID) !== 0 ? 0 : 1),
    });
  }
  if (colourMissing > 0 && rgbAt === null) {
    fields.push({
      name: RGB_VALID_FIELD,
      description: '1 measured, 0 missing',
      dataType: TYPE_U8,
      width: 1,
      write: (dv, at, i) => dv.setUint8(at, mask && (mask[i] & ATTR_COLOUR_INVALID) !== 0 ? 0 : 1),
    });
  }
  if (timeMissing > 0 && timeAt === null) {
    fields.push({
      name: GPS_TIME_VALID_FIELD,
      description: '1 valid, 0 invalid',
      dataType: TYPE_U8,
      width: 1,
      write: (dv, at, i) => dv.setUint8(at, mask && (mask[i] & ATTR_TIME_INVALID) !== 0 ? 0 : 1),
    });
  }
  // A field already present takes the current mask, so it never disagrees
  // with the points. Without a mask the stored bytes are kept as they are.
  // A field whose stored flag says missing at a point the mask leaves
  // measured was not read into the mask (a quality code that only looks like
  // a flag on these points, or a field not settled for the source), so its
  // bytes are kept as stored.
  const rewrite: Rewrite[] = [];
  const keep = mask && mask.length === n ? mask : undefined;
  const readInto = (at: number, bit: number, codes: Uint8Array | undefined): boolean => {
    for (let i = 0; i < n; i++) if ((keep![i] & bit) === 0 && flagOf(old![i * oldWidth + at], codes) === 0) return false;
    return true;
  };
  const rewriteIf = (at: number | null, held: unknown, bit: number, name: string, codes: Uint8Array | undefined): void => {
    if (at !== null && held && readInto(at, bit, codes)) rewrite.push(rewriteOf(at, bit, name, codes));
  };
  if (keep) {
    rewriteIf(intensityAt, g.intensity, ATTR_INTENSITY_INVALID, INTENSITY_VALID_FIELD, columns?.codes?.intensity);
    rewriteIf(rgbAt, g.colors, ATTR_COLOUR_INVALID, RGB_VALID_FIELD, columns?.codes?.rgb);
    rewriteIf(timeAt, g.gpsTime, ATTR_TIME_INVALID, GPS_TIME_VALID_FIELD, columns?.codes?.time);
  }
  if (fields.length === 0 && rewrite.length === 0) return { points: g, intensityField: null, missing: 0, colourMissing: 0, timeMissing: 0, fromMask: [], renamed: [] };
  // A field whose stored codes cannot hold a changed flag is written again as plain 0 and 1.
  for (const r of rewrite) {
    if (r.plain) continue;
    for (let i = 0; i < n; i++) {
      const want = (keep![i] & r.bit) !== 0 ? 0 : 1;
      const f = flagOf(old![i * oldWidth + r.at], r.codes);
      if (f !== want && !(f === FLAG_NO_DATA && want === 1) && r.byteFor[want] < 0) { r.plain = true; break; }
    }
  }
  const extraBytesRecord = rewrite.some((r) => r.plain) ? plainDescriptors(g.extraBytesRecord!, rewrite.filter((r) => r.plain).map((r) => r.name)) : g.extraBytesRecord;
  // Rewritten fields that changed a byte or their descriptor now hold the mask's flags.
  const changed = new Set(rewrite.filter((r) => r.plain).map((r) => r.name));
  const put = (out: Uint8Array, base: number, i: number): void => {
    for (const r of rewrite) {
      const want = (keep![i] & r.bit) !== 0 ? 0 : 1;
      if (r.plain) { out[base + r.at] = want; continue; }
      const f = flagOf(old![i * oldWidth + r.at], r.codes);
      if (f === want || (f === FLAG_NO_DATA && want === 1)) continue;
      out[base + r.at] = r.byteFor[want];
      changed.add(r.name);
    }
  };
  const validityNames: readonly string[] = [INTENSITY_VALID_FIELD, RGB_VALID_FIELD, GPS_TIME_VALID_FIELD];
  const fromMask = (): string[] => [...new Set([...fields.map((f) => f.name).filter((f) => validityNames.includes(f)), ...changed])];
  if (fields.length === 0) {
    const extraBytes = old!.slice();
    for (let i = 0; i < n; i++) put(extraBytes, i * oldWidth, i);
    return {
      points: { ...g, extraBytes, ...(extraBytesRecord ? { extraBytesRecord } : {}) },
      intensityField: null,
      missing,
      colourMissing,
      timeMissing,
      fromMask: fromMask(),
      renamed: [],
    };
  }
  // Bytes with no record are declared as undocumented, so the new fields'
  // descriptors still line up with their bytes.
  // A kept field with the name of an added validity field is not read as a
  // flag (else it would have been written in place), so it keeps its bytes
  // under a new name.
  const head: Uint8Array[] = [];
  let renamed: RenamedField[] = [];
  if (old && extraBytesRecord) {
    const added = new Set(fields.map((f) => f.name).filter((f) => validityNames.includes(f)));
    const taken = new Set([...extraBytesNames(extraBytesRecord), ...fields.map((f) => f.name)]);
    const r = renameKept(extraBytesRecord, added, taken);
    renamed = r.renamed;
    head.push(r.record);
  } else {
    for (let left = oldWidth; left > 0; left -= 255) {
      head.push(descriptor(TYPE_UNDOCUMENTED, Math.min(left, 255), '', ''));
    }
  }
  const width = oldWidth + fields.reduce((s, f) => s + f.width, 0);
  const extraBytes = new Uint8Array(n * width);
  const dv = new DataView(extraBytes.buffer);
  for (let i = 0; i < n; i++) {
    let at = i * width;
    if (old) extraBytes.set(old.subarray(i * oldWidth, (i + 1) * oldWidth), at);
    put(extraBytes, at, i);
    at += oldWidth;
    for (const f of fields) {
      f.write(dv, at, i);
      at += f.width;
    }
  }
  const described = (list: readonly Field[]): Uint8Array[] => list.map((f) => descriptor(f.dataType, 0, f.name, f.description));
  const parts = [...head, ...described(fields)];
  const record = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const part of parts) {
    record.set(part, p);
    p += part.length;
  }
  return {
    points: { ...g, extraBytes, extraBytesRecord: record },
    intensityField: fields.find((f) => f.name === SOURCE_INTENSITY_FIELD || f.name === NORMALISED_INTENSITY_FIELD)?.name ?? null,
    missing,
    colourMissing,
    timeMissing,
    fromMask: fromMask(),
    renamed,
  };
}
