/**
 * A PCD that stores colour in the packed unsigned `rgba` field keeps its RGB
 * the way an `rgb` field does, and an export says when the source alpha is
 * not kept.
 */
import { describe, expect, it } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { convertCloud } from '../src/convert/convertCloud';
import { toXyz } from '../src/io/exporters';
import { ATTR_COLOUR_INVALID, type PointCloud } from '../src/model/PointCloud';
import { F4, I4, PCD_ENCODINGS, U4, pcdBytes, type PcdEncoding, type PcdField, type PcdValue } from './helpers/pcdBytes';

const RGB = [
  [32, 96, 192],
  [255, 1, 2],
  [3, 4, 5],
];
const XYZ = [
  [1, 2, 3],
  [4, 5, 6],
  [7, 8, 9],
];

const packed = (alpha: number, [r, g, b]: number[]): number => ((alpha << 24) | (r << 16) | (g << 8) | b) >>> 0;

function colourFile(name: 'rgb' | 'rgba', alpha: number, encoding: PcdEncoding, field: PcdField = U4(name)): ArrayBuffer {
  const rows = XYZ.map((p, i): PcdValue[] => {
    const v = packed(alpha, RGB[i]);
    // An I4 field holds the same 32 bits as a signed value.
    return [...p, field.type === 'I' ? v | 0 : v];
  });
  return pcdBytes([F4('x'), F4('y'), F4('z'), field], rows, encoding);
}

function coloursOf(pc: PointCloud): number[][] {
  return [0, 1, 2].map((i) => Array.from(pc.colors!.subarray(i * 3, i * 3 + 3)));
}

/** Data rows of an XYZ export, split into numbers. */
function xyzRows(pc: PointCloud, allowSpectralLoss = false): number[][] {
  const { file, report } = convertCloud(pc, { format: 'xyz', allowSpectralLoss });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return new TextDecoder().decode(file!.bytes).trim().split('\n')
    .filter((l) => !l.startsWith('#')).map((l) => l.split(' ').map(Number));
}

/** Point format and per-point RGB of a LAS 1.2 export. */
function lasRgb(pc: PointCloud, allowSpectralLoss = false): { format: number; rgb: number[][]; log: string } {
  const { file, report } = convertCloud(pc, { format: 'las', allowSpectralLoss });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const b = file!.bytes;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const offset = v.getUint32(96, true);
  const format = v.getUint8(104);
  const length = v.getUint16(105, true);
  const count = v.getUint32(107, true);
  const at = format === 2 ? 20 : format === 3 ? 28 : -1;
  const rgb: number[][] = [];
  if (at >= 0) {
    for (let i = 0; i < count; i++) {
      const p = offset + i * length + at;
      rgb.push([v.getUint16(p, true), v.getUint16(p + 2, true), v.getUint16(p + 4, true)]);
    }
  }
  return { format, rgb, log: JSON.stringify(report.log) };
}

describe('an opaque rgba field gives the same colour as an rgb field', () => {
  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}`, async () => {
      const control = await loadPcd(colourFile('rgb', 0, encoding), 'rgb.pcd');
      const rgba = await loadPcd(colourFile('rgba', 255, encoding), 'rgba.pcd');
      expect(coloursOf(control)).toEqual(RGB);
      expect(coloursOf(rgba)).toEqual(RGB);
      expect(rgba.metadata?.spectral).toBeUndefined();
      expect(rgba.metadata?.loadWarnings ?? []).toEqual([]);
      expect(xyzRows(rgba)).toEqual(xyzRows(control));
      expect(xyzRows(rgba).map((r) => r.slice(3))).toEqual(RGB);
      const a = lasRgb(rgba);
      const c = lasRgb(control);
      expect(a.format).toBe(2);
      expect(a.rgb).toEqual(c.rgb);
      expect(a.rgb).toEqual(RGB.map((p) => p.map((x) => x * 257)));
      expect(a.rgb[0]).toEqual([8224, 24672, 49344]);
    });
  }
});

describe('an rgba field with alpha below 255 keeps RGB and says alpha is not kept', () => {
  for (const encoding of PCD_ENCODINGS) {
    for (const alpha of [128, 0]) {
      it(`${encoding}, alpha ${alpha}`, async () => {
        const pc = await loadPcd(colourFile('rgba', alpha, encoding), 'rgba.pcd');
        expect(coloursOf(pc)).toEqual(RGB);
        expect(pc.metadata?.spectral?.alpha).toBe(true);
        expect(pc.metadata?.loadWarnings?.join(' ')).toContain('transparency');
        // Unticked, a copy that loses a stored value is refused, as for NIR.
        const refused = convertCloud(pc, { format: 'las' });
        expect(refused.report.ok).toBe(false);
        expect(JSON.stringify(refused.report.log)).toContain('Transparency (alpha) is not written');
        // Ticked, RGB is written and the loss is named.
        const las = lasRgb(pc, true);
        expect(las.format).toBe(2);
        expect(las.rgb).toEqual(RGB.map((p) => p.map((x) => x * 257)));
        expect(las.log).toContain('Transparency (alpha) is not written');
        expect(xyzRows(pc, true).map((r) => r.slice(3))).toEqual(RGB);
        expect(toXyz(pc)).toContain('# reduced copy of the source: transparency (alpha) is not written');
      });
    }
  }
});

describe('other rgba layouts', () => {
  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}: a signed 32-bit rgba field holds the same bits`, async () => {
      const pc = await loadPcd(colourFile('rgba', 255, encoding, I4('rgba')), 'i4.pcd');
      expect(coloursOf(pc)).toEqual(RGB);
    });
  }

  for (const encoding of ['binary', 'binary_compressed'] as const) {
    it(`${encoding}: a float-typed rgba field is read as its packed bytes`, async () => {
      // Write the packed bits, then mark the field F: the bytes are the colour.
      const u = new Uint8Array(colourFile('rgba', 255, encoding));
      const text = new TextDecoder('latin1').decode(u);
      const at = text.indexOf('TYPE F F F U');
      u.set(new TextEncoder().encode('TYPE F F F F'), at);
      const pc = await loadPcd(u.buffer, 'f4.pcd');
      expect(coloursOf(pc)).toEqual(RGB);
    });
  }

  it('ascii: a float-typed rgba field is not used as colour, and the warning says why', async () => {
    const rows = XYZ.map((p, i): PcdValue[] => [...p, packed(0, RGB[i])]);
    const pc = await loadPcd(pcdBytes([F4('x'), F4('y'), F4('z'), F4('rgba')], rows, 'ascii'), 'af.pcd');
    expect(pc.colors).toBeUndefined();
    expect(pc.pointCount).toBe(3);
    expect(pc.metadata?.loadWarnings?.join(' ')).toContain('rgba');
  });

  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}: an rgba field of another width is not used as colour, and the warning says why`, async () => {
      const rows = XYZ.map((p): PcdValue[] => [...p, 7]);
      const pc = await loadPcd(pcdBytes([F4('x'), F4('y'), F4('z'), { name: 'rgba', type: 'U', size: 2 }], rows, encoding), 'u2.pcd');
      expect(pc.colors).toBeUndefined();
      expect(pc.metadata?.loadWarnings?.join(' ')).toContain('rgba');
    });
  }

  it('ascii: a missing rgba value flags that point colour as invalid, not black', async () => {
    const rows = XYZ.map((p, i): PcdValue[] => [...p, i === 1 ? 'nan' : packed(255, RGB[i])]);
    const pc = await loadPcd(pcdBytes([F4('x'), F4('y'), F4('z'), U4('rgba')], rows, 'ascii'), 'nan.pcd');
    expect(coloursOf(pc)[0]).toEqual(RGB[0]);
    expect(coloursOf(pc)[2]).toEqual(RGB[2]);
    expect(pc.attributeInvalid?.[1]! & ATTR_COLOUR_INVALID).toBe(ATTR_COLOUR_INVALID);
    expect((pc.attributeInvalid?.[0] ?? 0) & ATTR_COLOUR_INVALID).toBe(0);
  });

  it('an rgb field next to rgba stays the colour source', async () => {
    const rows = XYZ.map((p, i): PcdValue[] => [...p, packed(0, RGB[i]), packed(255, [9, 9, 9])]);
    const pc = await loadPcd(pcdBytes([F4('x'), F4('y'), F4('z'), U4('rgb'), U4('rgba')], rows, 'binary'), 'both.pcd');
    expect(coloursOf(pc)).toEqual(RGB);
  });
});
