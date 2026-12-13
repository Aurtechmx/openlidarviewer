/**
 * demGeoTiffUnsignedNoData.test.ts - an unsigned band's NoData is a value the
 * band can hold, and the pixels and GDAL_NODATA carry the same number.
 *
 * A 3x2 grid with one missing cell, for every sample type, with the option
 * omitted and supplied.
 */
import { describe, it, expect } from 'vitest';
import { writeGeoTiff, type GeoTiffSampleType } from '../src/terrain/export/demGeoTiff';
import { NoDataCollisionError } from '../src/terrain/export/demNoData';

const COLS = 3;
const ROWS = 2;
const VALUES = [1, 2, 3, 4, 5, 6];
// Grid cell 4 (row 1, col 1) is missing. Row 1 is written first (north up).
const COVERAGE = [1, 1, 1, 1, 0, 1];
const MISSING_STRIP_INDEX = 1;

/** Tag id -> [type, count, value-or-offset field position]. */
function tags(bytes: Uint8Array): Map<number, { type: number; count: number; at: number }> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(dv.getUint16(0, true)).toBe(0x4949);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  const out = new Map<number, { type: number; count: number; at: number }>();
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    out.set(dv.getUint16(e, true), { type: dv.getUint16(e + 2, true), count: dv.getUint32(e + 4, true), at: e + 8 });
  }
  return out;
}

function read(bytes: Uint8Array, type: GeoTiffSampleType): { pixels: number[]; tag: string } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const t = tags(bytes);
  const nd = t.get(42113)!;
  const ndAt = nd.count <= 4 ? nd.at : dv.getUint32(nd.at, true);
  const tag = new TextDecoder().decode(bytes.subarray(ndAt, ndAt + nd.count - 1));
  const strip = t.get(273)!;
  const off = strip.type === 3 ? dv.getUint16(strip.at, true) : dv.getUint32(strip.at, true);
  const pixels: number[] = [];
  for (let i = 0; i < COLS * ROWS; i++) {
    if (type === 'uint8') pixels.push(bytes[off + i]);
    else if (type === 'uint32') pixels.push(dv.getUint32(off + i * 4, true));
    else pixels.push(dv.getFloat32(off + i * 4, true));
  }
  return { pixels, tag };
}

function write(type: GeoTiffSampleType, noData?: number, values: number[] = VALUES): Uint8Array {
  return writeGeoTiff({
    coverage: COVERAGE, cols: COLS, rows: ROWS, cellSize: 1, xllCorner: 0, yllCorner: 0,
    epsg: 32610, isGeographic: false, noData,
    bands: [{ values, type }],
  });
}

const DEFAULTS: ReadonlyArray<[GeoTiffSampleType, number]> = [
  ['uint8', 255],
  ['uint32', 4294967295],
  ['float32', -9999],
];

describe('GeoTIFF NoData for every sample type', () => {
  it.each(DEFAULTS)('%s with noData omitted writes %d to the pixel and the tag', (type, expected) => {
    const { pixels, tag } = read(write(type), type);
    expect(pixels[MISSING_STRIP_INDEX]).toBe(expected);
    expect(tag).toBe(String(expected));
    expect(pixels.filter((p) => p === expected)).toHaveLength(1);
  });

  it.each(['uint8', 'uint32', 'float32'] as const)('%s with noData supplied writes it to the pixel and the tag', (type) => {
    const { pixels, tag } = read(write(type, 200), type);
    expect(pixels[MISSING_STRIP_INDEX]).toBe(200);
    expect(tag).toBe('200');
  });

  it.each(['uint8', 'uint32'] as const)('%s refuses a sentinel the type cannot hold', (type) => {
    for (const bad of [-9999, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => write(type, bad), String(bad)).toThrow(RangeError);
    }
    expect(() => write(type, type === 'uint8' ? 256 : 4294967296)).toThrow(RangeError);
  });

  it.each(['uint8', 'uint32'] as const)('%s refuses a sentinel a covered cell equals', (type) => {
    expect(() => write(type, 3)).toThrow(NoDataCollisionError);
    const max = type === 'uint8' ? 255 : 4294967295;
    expect(() => write(type, undefined, [1, 2, 3, max, 5, 6])).toThrow(NoDataCollisionError);
    // The missing cell's own value does not count.
    expect(() => write(type, 5)).not.toThrow();
  });
});
