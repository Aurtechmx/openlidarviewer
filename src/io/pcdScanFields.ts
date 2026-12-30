/**
 * pcdScanFields.ts: scanner fields of a PCD file (ring, time, reflectivity and
 * the like), kept as LAS Extra Bytes through filtering and LAS 1.4 export. No
 * clock, time unit or scale is assigned to them. A field that cannot be kept
 * whole is named when the file opens and at export.
 */
import { pcdAsciiNumber, type PcdBodyLayout, type PcdRawColumn } from './pcdColumns';
import type { PcdLabelChannel } from './pcdLabels';
import type { SourceField } from './sourceSpectral';

const SCAN_FIELDS = new Set([
  'ring', 'channel', 'line', 'scan_id', 'point_id', 'beam_id', 'tag', 'return_type',
  'time', 't', 'timestamp', 'timestamp_ns', 'time_offset', 'offset_time', 'relative_time',
  'reflectivity', 'reflectance', 'confidence', 'ambient', 'range', 'curvature',
]);

// LAS Extra Bytes scalar data types in descriptor order. Binary PCD payloads
// already have the right byte order. Retain ASCII decimals as doubles.
const TYPES = ['', 'U1', 'I1', 'U2', 'I2', 'U4', 'I4', 'U8', 'I8', 'F4', 'F8'];
const DESCRIPTOR = 192;
// The most these optional columns may take. Import holds a second copy for a moment.
const MAX_COLUMN_BYTES = 128 * 1024 * 1024;

export interface PcdScanColumn extends PcdRawColumn {
  readonly name: string;
  readonly dataType: number;
  written: number;
}

/** Decimal integers, including nanosecond times outside the safe Number range. */
function writeToken(view: DataView, at: number, type: string, width: number, token: string): boolean {
  if (type === 'F') {
    const value = pcdAsciiNumber(token);
    if (!Number.isFinite(value) && !/^[+-]?(nan|infinity)$/i.test(token)) return false;
    if (Number.isNaN(value) && !/^[+-]?nan$/i.test(token)) return false;
    view.setFloat64(at, value, true);
    return true;
  }
  if (token.length > 32 || !/^[+-]?\d+$/.test(token)) return false;
  const signed = type === 'I';
  if (width === 8) {
    const value = BigInt(token);
    if ((signed ? BigInt.asIntN(64, value) : BigInt.asUintN(64, value)) !== value) return false;
    view.setBigUint64(at, value, true);
    return true;
  }
  const value = Number(token);
  const bound = 2 ** (8 * width - (signed ? 1 : 0));
  if (value < (signed ? -bound : 0) || value >= bound) return false;
  if (width === 1) view.setUint8(at, value);
  else if (width === 2) view.setUint16(at, value, true);
  else view.setUint32(at, value, true);
  return true;
}

/** The columns to keep, sized from the decoded record count: an ascii header can declare a wrong one. */
export function pcdScanColumns(layout: PcdBodyLayout, rows: number): PcdScanColumn[] {
  const columns: PcdScanColumn[] = [];
  let space = MAX_COLUMN_BYTES;
  layout.fields.forEach((name, index) => {
    if (!SCAN_FIELDS.has(name) || layout.counts[index] !== 1) return;
    if (layout.fields.indexOf(name) !== layout.fields.lastIndexOf(name)) return;
    const type = layout.types[index];
    const size = layout.sizes[index];
    if (TYPES.indexOf(type + size) <= 0) return;
    const width = layout.data === 'ascii' && type === 'F' ? 8 : size;
    if (rows * width > space) return;
    space -= rows * width;
    const bytes = new Uint8Array(rows * width);
    const view = new DataView(bytes.buffer);
    columns.push({
      index, name, width, rows, bytes, dataType: TYPES.indexOf(type + width),
      written: layout.data === 'ascii' ? 0 : rows,
      ascii(row, token) {
        if (writeToken(view, row * width, type, width, token)) this.written++;
      },
    });
  });
  return columns;
}

/** Preserve the existing label descriptor and its position at the start of each record. */
export function pcdExtraFields(columns: readonly PcdScanColumn[], label: PcdLabelChannel | undefined, rows: number) {
  const kept = columns.filter((c) => c.written === rows);
  const names = label?.extraBytes ? ['label'] : [];
  const prefix = label?.width ?? 0;
  if (kept.length === 0) return { names, width: prefix, bytes: label?.extraBytes, record: label?.extraBytesRecord };
  const width = kept.reduce((sum, field) => sum + field.width, prefix);
  const record = new Uint8Array((names.length + kept.length) * DESCRIPTOR);
  if (label?.extraBytesRecord) record.set(label.extraBytesRecord);
  const single = !prefix && kept.length === 1;
  const bytes = single ? kept[0].bytes : new Uint8Array(rows * width);
  const copy = (src: Uint8Array, offset: number, size: number): void => {
    for (let i = 0; i < rows; i++) {
      for (let k = 0; k < size; k++) bytes[i * width + offset + k] = src[i * size + k];
    }
  };
  if (label?.extraBytes) copy(label.extraBytes, 0, prefix);
  let offset = prefix;
  for (const field of kept) {
    const start = names.length * DESCRIPTOR;
    record[start + 2] = field.dataType;
    record.set(new TextEncoder().encode(field.name), start + 4);
    record.set(new TextEncoder().encode('PCD ' + field.name), start + 160);
    names.push(field.name);
    if (!single) copy(field.bytes, offset, field.width);
    offset += field.width;
  }
  return { names, width, bytes, record };
}

/** Padding is structural. A vector read only in part does not count as kept. */
export function pcdFieldInventory(layout: PcdBodyLayout, held: ReadonlySet<string>) {
  const fields: SourceField[] = [];
  const notKept: string[] = [];
  layout.fields.forEach((name, i) => {
    if (name === '_' || !name) return;
    const count = layout.counts[i];
    const type = layout.types[i] + String(layout.sizes[i]) + (count === 1 ? '' : '[' + count + ']');
    const kept = count === 1 && held.has(name);
    fields.push({ name, type, kept });
    if (!kept) notKept.push(name);
  });
  return { fields, notKept };
}
