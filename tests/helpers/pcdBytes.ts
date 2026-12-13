/**
 * pcdBytes.ts: in-memory PCD files with any scalar fields, in each of the
 * three body encodings, for the loader's precision and validity specs.
 */

export type PcdEncoding = 'ascii' | 'binary' | 'binary_compressed';
export const PCD_ENCODINGS: readonly PcdEncoding[] = ['ascii', 'binary', 'binary_compressed'];

export interface PcdField {
  readonly name: string;
  readonly type: 'F' | 'I' | 'U';
  readonly size: 1 | 2 | 4 | 8;
}

export interface PcdOptions {
  /** POINTS; defaults to the number of rows. */
  readonly points?: number;
  readonly width?: number;
  readonly height?: number;
  /** Line ending of the header lines before DATA; defaults to LF. */
  readonly headerEol?: string;
  /** Line ending of the DATA line itself; defaults to LF. */
  readonly dataEol?: string;
  /** Line ending of the ascii body rows; defaults to LF. */
  readonly bodyEol?: string;
}

/** A value (a bigint for an 8-byte integer beyond the exact double range), or `nan` for a missing one. */
export type PcdValue = number | bigint | 'nan';

function write(view: DataView, at: number, f: PcdField, v: PcdValue): void {
  if (f.size === 8 && f.type !== 'F') {
    const b = typeof v === 'bigint' ? v : BigInt(v as number);
    if (f.type === 'I') view.setBigInt64(at, b, true);
    else view.setBigUint64(at, b, true);
    return;
  }
  const x = v === 'nan' ? NaN : Number(v);
  switch (`${f.type}${f.size}`) {
    case 'F4': view.setFloat32(at, x, true); break;
    case 'F8': view.setFloat64(at, x, true); break;
    case 'I1': view.setInt8(at, x); break;
    case 'I2': view.setInt16(at, x, true); break;
    case 'I4': view.setInt32(at, x, true); break;
    case 'U1': view.setUint8(at, x); break;
    case 'U2': view.setUint16(at, x, true); break;
    case 'U4': view.setUint32(at, x, true); break;
    default: throw new Error(`no ${f.type}${f.size}`);
  }
}

/** LZF made of literal runs only: valid input for any LZF decoder. */
function lzfLiterals(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i += 32) {
    const run = bytes.subarray(i, Math.min(i + 32, bytes.length));
    out.push(run.length - 1, ...run);
  }
  return Uint8Array.from(out);
}

/** A PCD file with `fields`, one row of values per point. */
export function pcdBytes(
  fields: readonly PcdField[],
  rows: readonly (readonly PcdValue[])[],
  encoding: PcdEncoding,
  options: PcdOptions = {},
): ArrayBuffer {
  const points = options.points ?? rows.length;
  const header = [
    '# .PCD v0.7',
    'VERSION 0.7',
    `FIELDS ${fields.map((f) => f.name).join(' ')}`,
    `SIZE ${fields.map((f) => f.size).join(' ')}`,
    `TYPE ${fields.map((f) => f.type).join(' ')}`,
    `COUNT ${fields.map(() => 1).join(' ')}`,
    `WIDTH ${options.width ?? points}`,
    `HEIGHT ${options.height ?? 1}`,
    'VIEWPOINT 0 0 0 1 0 0 0',
    `POINTS ${points}`,
  ].map((l) => l + (options.headerEol ?? '\n')).join('') + `DATA ${encoding}${options.dataEol ?? '\n'}`;
  const head = new TextEncoder().encode(header);
  if (encoding === 'ascii') {
    const body = new TextEncoder().encode(rows.map((r) => r.map(String).join(' ') + (options.bodyEol ?? '\n')).join(''));
    const out = new Uint8Array(head.length + body.length);
    out.set(head);
    out.set(body, head.length);
    return out.buffer;
  }
  const rowSize = fields.reduce((s, f) => s + f.size, 0);
  const payload = new Uint8Array(rows.length * rowSize);
  const view = new DataView(payload.buffer);
  if (encoding === 'binary') {
    rows.forEach((r, i) => {
      let at = i * rowSize;
      fields.forEach((f, k) => { write(view, at, f, r[k]); at += f.size; });
    });
    const out = new Uint8Array(head.length + payload.length);
    out.set(head);
    out.set(payload, head.length);
    return out.buffer;
  }
  // binary_compressed: field-major, then one LZF chunk behind two u32 lengths.
  let base = 0;
  fields.forEach((f, k) => {
    rows.forEach((r, i) => write(view, base + i * f.size, f, r[k]));
    base += rows.length * f.size;
  });
  const packed = lzfLiterals(payload);
  const out = new Uint8Array(head.length + 8 + packed.length);
  out.set(head);
  const lengths = new DataView(out.buffer, head.length, 8);
  lengths.setUint32(0, packed.length, true);
  lengths.setUint32(4, payload.length, true);
  out.set(packed, head.length + 8);
  return out.buffer;
}

export const F4 = (name: string): PcdField => ({ name, type: 'F', size: 4 });
export const F8 = (name: string): PcdField => ({ name, type: 'F', size: 8 });
export const I4 = (name: string): PcdField => ({ name, type: 'I', size: 4 });
export const I8 = (name: string): PcdField => ({ name, type: 'I', size: 8 });
export const U8 = (name: string): PcdField => ({ name, type: 'U', size: 8 });
export const U4 = (name: string): PcdField => ({ name, type: 'U', size: 4 });
export const U1 = (name: string): PcdField => ({ name, type: 'U', size: 1 });
