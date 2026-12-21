/** tarBuild.ts: tar archives built in memory for the tar reader tests (ustar, pax and GNU headers). */

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

export interface TarTestEntry {
  name: string;
  data?: Uint8Array;
  /** Tar type flag; '0' by default. */
  type?: string;
  /** Size written in the header; the data length by default. */
  headerSize?: number;
  /** Raw 12-byte size field, for base-256 and malformed values. */
  sizeField?: Uint8Array;
  prefix?: string;
  gnu?: boolean;
  badChecksum?: boolean;
  /** pax records written in an `x` header before this entry; a byte value is written as is. */
  pax?: Record<string, string | Uint8Array>;
  /** GNU long name written in an `L` header before this entry. */
  longName?: string;
  /** GNU long link target written in a `K` header before this entry. */
  longLink?: string;
}

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

export function tarHeader(e: TarTestEntry, size: number): Uint8Array {
  const h = new Uint8Array(512);
  h.set(enc(e.name).subarray(0, 100), 0);
  h.set(enc(octal(0o644, 8)), 100);
  h.set(enc(octal(0, 8)), 108);
  h.set(enc(octal(0, 8)), 116);
  if (e.sizeField) h.set(e.sizeField, 124);
  else h.set(enc(octal(e.headerSize ?? size, 12)), 124);
  h.set(enc(octal(0, 12)), 136);
  h[156] = (e.type ?? '0').charCodeAt(0);
  if (e.gnu) h.set(enc('ustar  \0'), 257);
  else {
    h.set(enc('ustar\0'), 257);
    h.set(enc('00'), 263);
  }
  if (e.prefix) h.set(enc(e.prefix), 345);
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  if (e.badChecksum) sum += 1;
  h.set(enc(sum.toString(8).padStart(6, '0') + '\0 '), 148);
  return h;
}

export function tarPadded(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(data.length / 512) * 512);
  out.set(data);
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** pax records (`<length> <key>=<value>\n`); a byte value is written as is. */
export function paxRecords(records: Record<string, string | Uint8Array>): Uint8Array {
  const out: Uint8Array[] = [];
  for (const [k, v] of Object.entries(records)) {
    const body = concat([enc(` ${k}=`), typeof v === 'string' ? enc(v) : v, enc('\n')]);
    let len = body.length + 1;
    while (String(len).length + body.length !== len) len = String(len).length + body.length;
    out.push(enc(String(len)), body);
  }
  return concat(out);
}

/** A tar archive built in memory. `end: false` leaves out the two zero blocks. */
export function tarOf(entries: TarTestEntry[], opts: { end?: boolean } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const e of entries) {
    if (e.pax) {
      const recs = paxRecords(e.pax);
      parts.push(tarHeader({ name: 'PaxHeader', type: 'x', gnu: e.gnu }, recs.length), tarPadded(recs));
    }
    if (e.longLink !== undefined) {
      const target = enc(`${e.longLink}\0`);
      parts.push(tarHeader({ name: '././@LongLink', type: 'K', gnu: true }, target.length), tarPadded(target));
    }
    if (e.longName !== undefined) {
      const nameBytes = enc(`${e.longName}\0`);
      parts.push(tarHeader({ name: '././@LongLink', type: 'L', gnu: true }, nameBytes.length), tarPadded(nameBytes));
    }
    const data = e.data ?? new Uint8Array(0);
    parts.push(tarHeader(e, data.length), tarPadded(data));
  }
  if (opts.end !== false) parts.push(new Uint8Array(1024));
  return concat(parts);
}
