/**
 * A text point list whose intensity is not whole numbers from 0 to 65535
 * keeps the measured values when it is reopened. A cloud is written as ASC,
 * the ASC is read back with the text loader, and the reopened cloud is
 * written as ASC and LAS 1.4 again; every file is compared by x.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { pcdIntensityStore } from '../src/io/pcdIntensity';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN } from '../src/convert/spectralLoss';
import { ATTR_INTENSITY_INVALID, PointCloud } from '../src/model/PointCloud';
import { readLas14 } from './helpers/las14Fields';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

function buf(u: Uint8Array | string): ArrayBuffer {
  const b = typeof u === 'string' ? new TextEncoder().encode(u) : u;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Four points at x = 10..13 carrying `values` (NaN for missing) as measured intensity. */
function source(values: readonly number[]): PointCloud {
  const store = pcdIntensityStore(Float64Array.from(values), 'ascii', 0);
  const n = values.length;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) positions.set([i, 2, 3], i * 3);
  const attributeInvalid = store.invalid
    ? Uint8Array.from(store.invalid, (v) => (v ? ATTR_INTENSITY_INVALID : 0))
    : undefined;
  return new PointCloud({
    positions,
    intensity: store.intensity,
    ...(store.sourceIntensity ? { sourceIntensity: store.sourceIntensity } : {}),
    ...(attributeInvalid ? { attributeInvalid } : {}),
    origin: [10, 0, 0],
    sourceFormat: 'pcd',
    name: 'scan.pcd',
    ...(store.facts ? { metadata: { spectral: { intensity: store.facts } } } : {}),
  });
}

function asc(pc: PointCloud): Uint8Array {
  const { file, report } = convertCloud(pc, { format: 'asc' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return file!.bytes;
}

/** ASC intensity token by x. */
function ascByX(bytes: Uint8Array): Map<number, string> {
  const rows = text(bytes).trim().split('\n').filter((l) => !l.startsWith('#'));
  return new Map(rows.map((r) => { const t = r.split(' '); return [Number(t[0]), t[3]!] as const; }));
}

const xOf = (pc: PointCloud, i: number): number => pc.origin[0] + pc.positions[i * 3];

/** LAS 1.4 native intensity and Extra Bytes fields by x. */
function las14ByX(pc: PointCloud): { native: Map<number, number>; field: (name: string) => Map<number, number> } {
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const las = readLas14(file!.bytes);
  const native = new Map<number, number>();
  for (let i = 0; i < pc.pointCount; i++) native.set(xOf(pc, i), las.intensity[i]!);
  return {
    native,
    field: (name) => {
      const out = new Map<number, number>();
      const v = las.fields.get(name);
      if (v) for (let i = 0; i < pc.pointCount; i++) out.set(xOf(pc, i), Number(v[i]));
      return out;
    },
  };
}

/** The measured values the second exports must carry, as ASC tokens. */
const token = (v: number): string => (Number.isFinite(v) ? String(v) : 'nan');

const CASES: Record<string, readonly number[]> = {
  'one fraction among representable integers': [0, 100, 65535, 101.5],
  'signed values': [-100, 0, 100, 400],
  'values above 65535': [0, 70000, 100000, 65535],
  'four fractions between 10 and 11': [10.125, 10.25, 10.5, 10.75],
};

describe('reopened ASC intensity beyond the 16-bit store', () => {
  for (const [label, values] of Object.entries(CASES)) {
    it(`${label}: the second ASC and LAS 1.4 keep every measured value`, async () => {
      const xs = values.map((_, i) => 10 + i);
      const first = asc(source(values));
      const firstByX = ascByX(first);
      for (let i = 0; i < xs.length; i++) expect(firstByX.get(xs[i]!)).toBe(token(values[i]!));

      const reopened = await loadXyz(buf(first), 'scan.asc');
      expect(reopened.intensity).toBeDefined();
      expect(Array.from(reopened.sourceIntensity!)).toEqual([...values]);
      expect(reopened.metadata?.spectral?.intensity).toBeDefined();
      expect(reopened.metadata?.spectral?.intensity?.offset).toBeUndefined();
      expect(reopened.metadata?.loadWarnings?.join(' ')).toMatch(/ASC and LAS 1\.4 exports write the measured values/);

      const second = ascByX(asc(reopened));
      for (let i = 0; i < xs.length; i++) expect(second.get(xs[i]!)).toBe(token(values[i]!));

      const las = las14ByX(reopened);
      const measured = las.field('source_intensity');
      for (let i = 0; i < xs.length; i++) {
        expect(measured.get(xs[i]!)).toBe(values[i]);
        expect(las.native.get(xs[i]!)).toBe(reopened.intensity![i]);
      }
    });
  }

  it('the display store rounds and clamps without shifting', async () => {
    const reopened = await loadXyz(buf(asc(source([-100, 0, 100.4, 70000]))), 'scan.asc');
    expect(Array.from(reopened.intensity!)).toEqual([0, 0, 100, 65535]);
    expect(reopened.metadata?.spectral?.intensity).toEqual({ rounded: 1, clamped: 2, scale: 1 });
  });

  it('LAS 1.2 is refused, then written with the opt-in and the loss recorded', async () => {
    const reopened = await loadXyz(buf(asc(source([0, 100, 65535, 101.5]))), 'scan.asc');
    const refused = convertCloud(reopened, { format: 'las' });
    expect(refused.file).toBeNull();
    const why = JSON.stringify(refused.report.log);
    expect(why).toContain('Measured intensity is written as 16-bit integers (stored as raw values; 1 point rounded to whole numbers)');
    expect(why).toContain(SPECTRAL_LOSS_OPT_IN);

    const { file, report } = convertCloud(reopened, { format: 'las', allowSpectralLoss: true });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    expect(text(file!.bytes)).toContain('Reduced copy of the source. Measured intensity is written as 16-bit integers (stored as raw values; 1 point rounded to whole numbers)');
  });
});

describe('reopened ASC intensity the 16-bit store holds', () => {
  it('four in-range integers: no measured copy, every route writes them', async () => {
    const values = [0, 17, 4096, 65535];
    const reopened = await loadXyz(buf(asc(source(values))), 'scan.asc');
    expect(Array.from(reopened.intensity!)).toEqual(values);
    expect(reopened.sourceIntensity).toBeUndefined();
    expect(reopened.metadata?.spectral).toBeUndefined();
    expect(reopened.metadata?.loadWarnings).toBeUndefined();
    const second = ascByX(asc(reopened));
    expect(values.map((_, i) => second.get(10 + i))).toEqual(values.map(String));
    const las = las14ByX(reopened);
    expect(las.field('source_intensity').size).toBe(0);
    expect(values.map((_, i) => las.native.get(10 + i))).toEqual(values);
    expect(convertCloud(reopened, { format: 'las' }).report.ok).toBe(true);
  });

  it('0, 100, 65535, nan: the zero and the missing marker survive', async () => {
    const reopened = await loadXyz(buf(asc(source([0, 100, 65535, NaN]))), 'scan.asc');
    expect(reopened.sourceIntensity).toBeUndefined();
    expect(Array.from(reopened.intensity!.subarray(0, 3))).toEqual([0, 100, 65535]);
    expect(reopened.attributeInvalid![3]! & ATTR_INTENSITY_INVALID).toBe(ATTR_INTENSITY_INVALID);
    const second = ascByX(asc(reopened));
    expect([10, 11, 12, 13].map((x) => second.get(x))).toEqual(['0', '100', '65535', 'nan']);
    const las = las14ByX(reopened);
    expect([10, 11, 12].map((x) => las.native.get(x))).toEqual([0, 100, 65535]);
    expect([10, 11, 12, 13].map((x) => las.field('intensity_valid').get(x))).toEqual([1, 1, 1, 0]);
  });

  it('a fraction with a missing value keeps both', async () => {
    const reopened = await loadXyz(buf('x y z intensity\n10 2 3 0\n11 2 3 101.5\n12 2 3 nan\n13 2 3 65535\n'), 'scan.txt');
    expect(reopened.sourceIntensity![1]).toBe(101.5);
    expect(Number.isNaN(reopened.sourceIntensity![2])).toBe(true);
    expect(reopened.attributeInvalid![2]! & ATTR_INTENSITY_INVALID).toBe(ATTR_INTENSITY_INVALID);
    const second = ascByX(asc(reopened));
    expect([10, 11, 12, 13].map((x) => second.get(x))).toEqual(['0', '101.5', 'nan', '65535']);
    const las = las14ByX(reopened);
    expect([10, 11, 13].map((x) => las.field('source_intensity').get(x))).toEqual([0, 101.5, 65535]);
    expect([10, 11, 12, 13].map((x) => las.field('intensity_valid').get(x))).toEqual([1, 1, 0, 1]);
  });
});
