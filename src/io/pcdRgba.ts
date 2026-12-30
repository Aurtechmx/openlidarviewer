/**
 * pcdRgba.ts: colour from a PCD `rgba` field.
 *
 * PCL's PointXYZRGBA stores colour as one packed 32-bit value per point:
 * alpha in the top byte, then red, green and blue, written little-endian as
 * the bytes b, g, r, a. three.js's PCDLoader reads only a field named `rgb`,
 * so a cloud saved with `rgba` lost its colour. This reads the field at its
 * declared type and size and returns the same r, g, b bytes an `rgb` field
 * gives. The viewer has no alpha channel, so alpha is counted, not kept: the
 * caller says so on load and every export names it as not written.
 *
 * Pure: no DOM, no I/O.
 */
import { readPcdColumns, type PcdBodyLayout } from './pcdColumns';

export interface PcdRgba {
  /** r, g, b per record; absent when the field is not used as colour. */
  readonly colors?: Uint8Array;
  /** 1 for a record whose value is not a packed colour (an ascii `nan`, say). */
  readonly invalid?: Uint8Array;
  /** Records with a packed colour whose alpha is below 255. */
  readonly translucent: number;
  /** Why the field is not used as colour, when it is not. */
  readonly warning?: string;
}

const NOT_USED = 'so it is not used as colour.';

/**
 * Colour from the `rgba` field, or `null` when the file has none. `count` is
 * the number of records the loader decoded; a read that reaches another count
 * is not used.
 */
export function readPcdRgba(buffer: ArrayBuffer, layout: PcdBodyLayout, count: number): PcdRgba | null {
  const fi = layout.fields.indexOf('rgba');
  if (fi < 0) return null;
  const type = layout.types[fi];
  const size = layout.sizes[fi];
  const n = layout.counts[fi];
  if (n !== 1 || size !== 4 || !(type === 'U' || type === 'I' || type === 'F')) {
    return {
      translucent: 0,
      warning: `The PCD rgba field is stored as TYPE ${type} SIZE ${size} COUNT ${n}, not as one packed 32-bit colour per point, ${NOT_USED}`,
    };
  }
  if (type === 'F' && layout.data === 'ascii') {
    return {
      translucent: 0,
      warning: `The PCD rgba field is written as decimal floating-point text, which cannot hold every packed colour exactly, ${NOT_USED}`,
    };
  }
  // A binary F field holds the packed bits like a U field does; reading it as
  // U takes the bits as stored, where a float read would lose a NaN pattern.
  const asBits: PcdBodyLayout = type === 'F'
    ? { ...layout, types: layout.types.map((t, i) => (i === fi ? 'U' : t)) }
    : layout;
  const column = readPcdColumns(buffer, asBits, [fi])?.[0];
  if (!column || column.length !== count) {
    return { translucent: 0, warning: `The PCD rgba field could not be read point for point, ${NOT_USED}` };
  }
  const colors = new Uint8Array(count * 3);
  let invalid: Uint8Array | undefined;
  let translucent = 0;
  for (let i = 0; i < count; i++) {
    const v = column[i];
    if (!isPackedColour(v, asBits.types[fi], size)) {
      invalid ??= new Uint8Array(count);
      invalid[i] = 1;
      continue;
    }
    const u = v >>> 0;
    colors[i * 3] = (u >>> 16) & 0xff;
    colors[i * 3 + 1] = (u >>> 8) & 0xff;
    colors[i * 3 + 2] = u & 0xff;
    if (u >>> 24 !== 0xff) translucent++;
  }
  return { colors, invalid, translucent };
}

/**
 * True when `v`, read from a packed colour field of this PCD TYPE and SIZE, can
 * be the 32 bits of a colour. Any finite 32-bit float is a bit pattern, so
 * text beyond that range is none; a field of another size is not judged.
 */
export function isPackedColour(v: number, type: string, size: number): boolean {
  if (type === 'F' || size !== 4) return Number.isFinite(size === 4 ? Math.fround(v) : v);
  return Number.isInteger(v) && (type === 'I' ? v >= -0x80000000 && v <= 0x7fffffff : v >= 0 && v <= 0xffffffff);
}

/** The load warning for points whose alpha is below 255. */
export function pcdAlphaWarning(translucent: number, total: number): string {
  return `${translucent} of ${total} points in the PCD rgba field are not fully opaque. ` +
    'Their RGB is kept; their transparency is not, and exports do not write it.';
}
