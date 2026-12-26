/**
 * lasScalarFields.ts: the single-value Extra Bytes fields of one point record
 * (LASF_Spec record 4, LAS 1.4 R15), as text for the point inspector.
 *
 * Data types 1 to 10 hold one value and are listed. Type 0 (undocumented
 * bytes) and types 11 to 30 (2 and 3 values) are counted and skipped with
 * their widths, so later fields stay in place. A type above 30 has no known
 * width, so nothing after it can be placed.
 *
 * Pure: no DOM, no I/O.
 */
import { GPS_TIME_VALID_FIELD, INTENSITY_VALID_FIELD, RGB_VALID_FIELD, TYPE_WIDTH, kindOf, readSlot, readValue } from './lasExtraBytes';
import { descriptorText } from './sourceSpectral';

const DESCRIPTOR = 192;
const OPT_NO_DATA = 1;
const OPT_SCALE = 8;
const OPT_OFFSET = 16;
const NAME_AT = 4;
const NO_DATA_AT = 40;
const SCALE_AT = 112;
const OFFSET_AT = 136;
const DESCRIPTION_AT = 160;
const VALIDITY_NAMES: readonly string[] = [INTENSITY_VALID_FIELD, RGB_VALID_FIELD, GPS_TIME_VALID_FIELD];

/** What every listed field says about itself, whatever the record holds. */
interface FieldText {
  /** The declared name, with its position when the name is blank or repeated. */
  readonly label: string;
  /** The descriptor's own description, plain ASCII of at most 32 characters, or null when it has none. */
  readonly description: string | null;
  /** One of the fields that say whether the intensity, colour or GPS time of the point is measured. */
  readonly validity: boolean;
}

interface ScalarColumn extends FieldText {
  /** Byte offset within the record's Extra Bytes. */
  readonly at: number;
  readonly type: number;
  readonly noData: number | bigint | null;
  readonly scale: number;
  readonly offset: number;
}

/** Where the listed fields sit, and what is not listed. */
export interface ScalarFieldLayout {
  readonly fields: readonly ScalarColumn[];
  /** Fields that are not one value of a known type. */
  readonly skipped: number;
  /** Position (from 1) of the first field with a reserved type, or null. */
  readonly reservedAt: number | null;
}

/** One field of the picked point. */
export interface PointField extends FieldText {
  /** The value, or why there is none. */
  readonly value: string;
}

/** The fields read for a picked point, or the reason none are shown. */
export type PointFieldsAnswer =
  | { readonly fields: readonly PointField[]; readonly skipped: number; readonly reservedAt: number | null }
  | { readonly reason: string };

/** A read of one point's stored fields, made when the point is picked. */
export interface PointFieldsRequest {
  /** Whether the scan the point was picked on is still open. */
  held(): boolean;
  read(signal: AbortSignal): Promise<PointFieldsAnswer>;
}

/** The fields `record` describes in the `width` Extra Bytes of each point record, or why they cannot be placed. */
export function scalarFieldLayout(record: Uint8Array | null | undefined, width: number): ScalarFieldLayout | { readonly problem: string } {
  if (!record || record.length === 0) return { problem: 'Not read: the file has no description of its extra bytes.' };
  if (record.length % DESCRIPTOR !== 0) return { problem: 'Not read: the description of the extra bytes is damaged.' };
  const dv = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const count = record.length / DESCRIPTOR;
  const names = Array.from({ length: count }, (_, c) => descriptorText(record, c * DESCRIPTOR + NAME_AT));
  const fields: ScalarColumn[] = [];
  let at = 0;
  let skipped = 0;
  let reservedAt: number | null = null;
  for (let c = 0; c < count; c++) {
    const d = c * DESCRIPTOR;
    const type = record[d + 2];
    if (type > 30) { reservedAt = c + 1; break; }
    const values = type === 0 ? 0 : Math.ceil(type / 10);
    const size = type === 0 ? record[d + 3] : TYPE_WIDTH[((type - 1) % 10) + 1] * values;
    if (at + size > width) return { problem: 'Not read: the described extra bytes do not fit in the point record.' };
    if (values === 1) {
      const options = record[d + 3];
      const name = names[c];
      fields.push({
        at, type,
        label: name === '' ? `Field ${c + 1} (no name)` : names.indexOf(name) !== names.lastIndexOf(name) ? `${name} (field ${c + 1})` : name,
        description: descriptorText(record, d + DESCRIPTION_AT) || null,
        validity: type === 1 && VALIDITY_NAMES.includes(name),
        noData: options & OPT_NO_DATA ? readSlot(dv, d + NO_DATA_AT, kindOf(type)) : null,
        scale: options & OPT_SCALE ? dv.getFloat64(d + SCALE_AT, true) : 1,
        offset: options & OPT_OFFSET ? dv.getFloat64(d + OFFSET_AT, true) : 0,
      });
    } else skipped++;
    at += size;
  }
  return { fields, skipped, reservedAt };
}

/** The value of every listed field in one record's Extra Bytes. */
export function decodeScalarFields(layout: ScalarFieldLayout, extra: Uint8Array): PointField[] {
  const dv = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  return layout.fields.map((f) => ({ label: f.label, description: f.description, validity: f.validity, value: valueText(readValue(dv, f.at, f.type), f) }));
}

/** The raw value is compared with the no-data value before the scale and offset are applied. */
function valueText(raw: number | bigint, f: ScalarColumn): string {
  if (f.noData !== null && isNoData(raw, f.noData, f.type)) return 'no data';
  if (typeof raw === 'number' && !Number.isFinite(raw)) return `no value (stored as ${raw})`;
  const stored = typeof raw === 'number' && f.type === 9 ? float32Text(raw) : String(raw);
  if (!Number.isFinite(f.scale) || !Number.isFinite(f.offset) || f.scale === 0) return `no value (stored ${stored}, scale or offset not usable)`;
  if (f.scale === 1 && f.offset === 0) return stored;
  if (!Number.isFinite(Number(raw) * f.scale + f.offset)) return `no value (stored ${stored}, scaled value out of range)`;
  return scaledText(stored, f.scale, f.offset);
}

function isNoData(raw: number | bigint, noData: number | bigint, type: number): boolean {
  if (typeof noData === 'bigint') return BigInt(raw) === noData;
  // A 32-bit float field holds the declared double rounded to 32 bits.
  return Object.is(raw, noData) || raw === noData || (type === 9 && raw === Math.fround(noData));
}

/** The shortest decimal that reads back as the same 32-bit float. */
function float32Text(v: number): string {
  for (let digits = 1; digits < 9; digits++) {
    const n = Number(v.toPrecision(digits));
    if (Math.fround(n) === v) return String(n);
  }
  return String(Number(v.toPrecision(9)));
}

/** A decimal number as `digits` times ten to the power `-places`. */
interface Decimal { readonly digits: bigint; readonly places: number }

function decimalOf(text: string): Decimal {
  const [mantissa, exponent] = text.toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const places = fraction.length - Number(exponent ?? 0);
  const digits = BigInt(whole + fraction);
  return places >= 0 ? { digits, places } : { digits: digits * 10n ** BigInt(-places), places: 0 };
}

/** Longest decimal shown. */
const MAX_DECIMAL_CHARS = 32;

/** `stored * scale + offset` in decimal, so a scale of 0.01 adds no binary rounding and 64-bit integers keep every digit. */
function scaledText(stored: string, scale: number, offset: number): string {
  const v = decimalOf(stored);
  const s = decimalOf(String(scale));
  const o = decimalOf(String(offset));
  const places = Math.max(v.places + s.places, o.places);
  const sum = v.digits * s.digits * 10n ** BigInt(places - v.places - s.places) + o.digits * 10n ** BigInt(places - o.places);
  const abs = (sum < 0n ? -sum : sum).toString().padStart(places + 1, '0');
  const fraction = abs.slice(abs.length - places).replace(/0+$/, '');
  const whole = `${sum < 0n ? '-' : ''}${abs.slice(0, abs.length - places)}`;
  const text = fraction === '' ? whole : `${whole}.${fraction}`;
  if (text.length <= MAX_DECIMAL_CHARS) return text;
  // A double holds 15 digits: a longer whole part is kept and its fraction is cut.
  return whole.length > 15 && whole.length < MAX_DECIMAL_CHARS - 1 ? text.slice(0, MAX_DECIMAL_CHARS) : String(Number(text));
}
