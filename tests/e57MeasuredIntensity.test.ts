/**
 * An E57 intensity the 16-bit store does not hold exactly keeps its measured
 * values: ASC writes them, LAS 1.4 writes them in the source_intensity Extra
 * Bytes field, and LAS 1.2 is refused unless a reduced copy is allowed. Whole
 * numbers from 0 to 65535 stored raw keep no copy, as before.
 */
import { describe, expect, it } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN } from '../src/convert/spectralLoss';
import { intensityNormalisationLine, type PointCloud } from '../src/model/PointCloud';
import { toCsv } from '../src/io/exporters';
import { buildE57, type E57FieldSpec, type E57ScanSpec } from './helpers/e57Writer';
import { readLas14 } from './helpers/las14Fields';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

/** A scan of points at x = x0, x0 + 1, ... with `intensity` as its intensity field, or none. */
function scanOf(
  name: string,
  x0: number,
  count: number,
  intensity?: E57FieldSpec,
  intensityLimits?: readonly [number, number],
): E57ScanSpec {
  const xs = Array.from({ length: count }, (_, i) => x0 + i);
  return {
    name,
    fields: [
      { name: 'cartesianX', type: 'float', values: xs },
      { name: 'cartesianY', type: 'float', values: xs.map(() => 2) },
      { name: 'cartesianZ', type: 'float', values: xs.map(() => 3) },
      ...(intensity ? [intensity] : []),
    ],
    ...(intensityLimits ? { intensityLimits } : {}),
  };
}

const floats = (values: readonly number[], precision: 'single' | 'double' = 'double'): E57FieldSpec =>
  ({ name: 'intensity', type: 'float', precision, values });

async function load(scans: E57ScanSpec[]): Promise<PointCloud> {
  return loadE57(buildE57({ scans }), 'scan.e57');
}

const xOf = (pc: PointCloud, i: number): number => pc.origin[0] + pc.positions[i * 3];

function asc(pc: PointCloud): string {
  const { file, report } = convertCloud(pc, { format: 'asc' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return text(file!.bytes);
}

/** ASC intensity token by x. */
function ascByX(pc: PointCloud): Map<number, string> {
  const rows = asc(pc).trim().split('\n').filter((l) => !l.startsWith('#'));
  return new Map(rows.map((r) => { const t = r.split(' '); return [Number(t[0]), t[3]!] as const; }));
}

/** LAS 1.4 native intensity and source_intensity by x. */
function las14ByX(pc: PointCloud): { native: Map<number, number>; measured: Map<number, number> } {
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const las = readLas14(file!.bytes);
  const native = new Map<number, number>();
  const measured = new Map<number, number>();
  const field = las.fields.get('source_intensity');
  for (let i = 0; i < pc.pointCount; i++) {
    native.set(xOf(pc, i), las.intensity[i]!);
    if (field) measured.set(xOf(pc, i), Number(field[i]));
  }
  return { native, measured };
}

const token = (v: number): string => (Number.isFinite(v) ? String(v) : 'nan');

/** Every route writes `values` (by x = x0 + i) as measured; LAS 1.2 needs the opt-in and names `reason`. */
function expectMeasuredExports(pc: PointCloud, x0: number, values: readonly number[], reason: string): void {
  const byX = ascByX(pc);
  values.forEach((v, i) => expect(byX.get(x0 + i)).toBe(token(v)));
  const las = las14ByX(pc);
  values.forEach((v, i) => {
    if (Number.isFinite(v)) expect(las.measured.get(x0 + i)).toBe(v);
    else expect(Number.isNaN(las.measured.get(x0 + i))).toBe(true);
  });
  for (let i = 0; i < pc.pointCount; i++) expect(las.native.get(xOf(pc, i))).toBe(pc.intensity![i]);

  const refused = convertCloud(pc, { format: 'las' });
  expect(refused.file).toBeNull();
  const why = JSON.stringify(refused.report.log);
  expect(why).toContain(reason);
  expect(why).toContain(SPECTRAL_LOSS_OPT_IN);
  const { file, report } = convertCloud(pc, { format: 'las', allowSpectralLoss: true });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  expect(text(file!.bytes)).toContain(`Reduced copy of the source. ${reason}`);
}

describe('E57 raw intensity the 16-bit store changes', () => {
  it('fractional values: the store rounds, ASC and LAS 1.4 write the measured values', async () => {
    const values = [10, 10.25, 10.375, 12];
    const pc = await load([scanOf('raw', 100, 4, floats(values))]);
    expect(Array.from(pc.intensity!)).toEqual([10, 10, 10, 12]);
    expect(Array.from(pc.sourceIntensity!)).toEqual(values);
    expect(pc.metadata?.intensityNormalisation?.rescaled).toBe(false);
    expect(pc.metadata?.spectral?.intensity).toEqual({ rounded: 2, clamped: 0, scale: 1 });
    expect(pc.metadata?.loadWarnings?.join(' ')).toContain(
      'Some intensity values are not whole numbers from 0 to 65535 (2 rounded). The display uses the 16-bit values; ASC and LAS 1.4 exports write the measured values.',
    );
    expectMeasuredExports(pc, 100, values, 'Measured intensity is written as 16-bit integers (stored as raw values; 2 points rounded to whole numbers)');
  });

  it('negative values and values above 65535: the store clamps, the exports write the measured values', async () => {
    const values = [-12.25, -0.5, 65535.25, 70000.75];
    const pc = await load([scanOf('raw', 100, 4, floats(values))]);
    expect(Array.from(pc.intensity!)).toEqual([0, 0, 65535, 65535]);
    expect(Array.from(pc.sourceIntensity!)).toEqual(values);
    expect(pc.metadata?.spectral?.intensity).toEqual({ rounded: 0, clamped: 4, scale: 1 });
    expectMeasuredExports(pc, 100, values, 'Measured intensity is written as 16-bit integers (stored as raw values; 4 points clamped to 0 to 65535)');
  });

  it('whole-number floats from 0 to 65535 are stored exactly and keep no measured copy', async () => {
    const values = [10, 11, 12, 13];
    const pc = await load([scanOf('raw', 100, 4, floats(values))]);
    expect(Array.from(pc.intensity!)).toEqual(values);
    expect(pc.sourceIntensity).toBeUndefined();
    expect(pc.metadata?.spectral).toBeUndefined();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
    expect(intensityNormalisationLine(pc.metadata)).toBeNull();
    const byX = ascByX(pc);
    expect(values.map((_, i) => byX.get(100 + i))).toEqual(values.map(String));
    const las = las14ByX(pc);
    expect(las.measured.size).toBe(0);
    expect(convertCloud(pc, { format: 'las' }).report.ok).toBe(true);
  });
});

describe('E57 normalised intensity that merges distinct values', () => {
  const values = [0.25, 0.5, 0.5000009536743164, 0.75];

  it('declared limits: both values near 0.5 store as 32768, so the measured values are kept', async () => {
    const pc = await load([scanOf('limits', 100, 4, floats(values), [0, 1])]);
    expect(Array.from(pc.intensity!)).toEqual([16384, 32768, 32768, 49151]);
    expect(Array.from(pc.sourceIntensity!)).toEqual(values);
    expect(pc.metadata?.spectral?.intensity).toMatchObject({ clamped: 0, normalised: true });
    expect(pc.metadata?.loadWarnings?.join(' ')).toContain(
      'The 16-bit intensity store does not hold every measured value (the normalisation of scan "limits" gives distinct values the same 16-bit value).',
    );
    const line = intensityNormalisationLine(pc.metadata)!;
    expect(line).toContain('normalised to 0–65535 per scan for display');
    expect(line).toContain('measured values retained where the output format holds them');
    expect(line).toContain('"limits" declared limits 0..1');
    // The ASC column holds the measured values, so no line calls it normalised.
    expect(asc(pc)).toContain('# columns: x y z intensity\n');
    expect(asc(pc)).not.toContain('normalised');
    expectMeasuredExports(pc, 100, values, 'Measured intensity is written as 16-bit integers (normalised per scan; 4 points rounded to whole numbers)');
  });

  it('observed unit range: the same values with no limits keep the measured values', async () => {
    const pc = await load([scanOf('unit', 100, 4, floats(values))]);
    expect(pc.metadata?.intensityNormalisation?.scans[0]?.rule).toBe('observed-unit-range');
    expect(Array.from(pc.intensity!)).toEqual([16384, 32768, 32768, 49151]);
    expect(Array.from(pc.sourceIntensity!)).toEqual(values);
    // The CSV column holds the measured values, so it is not named normalised.
    const rows = toCsv(pc).trim().split('\n').filter((l) => !l.startsWith('#'));
    expect(rows[0]).toBe('x,y,z,intensity');
    expect(rows.slice(1).map((r) => Number(r.split(',')[3]))).toEqual(values);
    expectMeasuredExports(pc, 100, values, 'Measured intensity is written as 16-bit integers (normalised per scan; 4 points rounded to whole numbers)');
  });

  it('single-precision floats are kept as the shortest decimal of the stored float', async () => {
    const pc = await load([scanOf('unit', 100, 4, floats([0.1, 0.25, 0.5, 0.5000001], 'single'))]);
    expect(Array.from(pc.sourceIntensity!)).toEqual([0.1, 0.25, 0.5, 0.5000001]);
    const byX = ascByX(pc);
    expect([100, 101, 102, 103].map((x) => byX.get(x))).toEqual(['0.1', '0.25', '0.5', '0.5000001']);
  });

  it('distinct values the normalisation keeps apart keep no measured copy', async () => {
    const pc = await load([scanOf('limits', 100, 2, floats([0.25, 0.75]), [0, 1])]);
    expect(Array.from(pc.intensity!)).toEqual([16384, 49151]);
    expect(pc.sourceIntensity).toBeUndefined();
    expect(pc.metadata?.spectral).toBeUndefined();
    expect(intensityNormalisationLine(pc.metadata)).toContain('source values not retained');
    expect(convertCloud(pc, { format: 'las' }).report.ok).toBe(true);
  });

  it('an integer field normalised over its declared range keeps no measured copy', async () => {
    const pc = await load([
      scanOf('int', 100, 4, { name: 'intensity', type: 'integer', minimum: -2048, maximum: 2047, values: [-2048, -1000, 0, 2047] }),
    ]);
    expect(Array.from(pc.intensity!)).toEqual([0, 16772, 32776, 65535]);
    expect(pc.sourceIntensity).toBeUndefined();
    expect(pc.metadata?.spectral).toBeUndefined();
  });
});

describe('E57 stations with different intensity rules', () => {
  it('each station keeps its own measured values, and a station without intensity is missing', async () => {
    const pc = await load([
      scanOf('raw', 100, 2, floats([10.25, 11])),
      scanOf('limits', 200, 2, floats([25, 50]), [0, 100]),
      scanOf('none', 300, 2),
    ]);
    expect(Array.from(pc.intensity!)).toEqual([10, 11, 16384, 32768, 0, 0]);
    const src = Array.from(pc.sourceIntensity!);
    expect(src.slice(0, 4)).toEqual([10.25, 11, 25, 50]);
    expect(src.slice(4).every((v) => Number.isNaN(v))).toBe(true);
    expect(intensityNormalisationLine(pc.metadata)).toContain('"limits" declared limits 0..100');

    const byX = ascByX(pc);
    expect([100, 101, 200, 201, 300, 301].map((x) => byX.get(x))).toEqual(['10.25', '11', '25', '50', 'nan', 'nan']);
    const las = las14ByX(pc);
    expect([100, 101, 200, 201].map((x) => las.measured.get(x))).toEqual([10.25, 11, 25, 50]);
    expect(Number.isNaN(las.measured.get(300))).toBe(true);

    const refused = convertCloud(pc, { format: 'las' });
    expect(refused.file).toBeNull();
    expect(JSON.stringify(refused.report.log)).toContain('normalised per scan');
  });

  it('a raw station of whole numbers next to a limits station keeps no measured copy', async () => {
    const pc = await load([
      scanOf('raw', 100, 2, floats([10, 11])),
      scanOf('limits', 200, 2, floats([25, 50]), [0, 100]),
    ]);
    expect(Array.from(pc.intensity!)).toEqual([10, 11, 16384, 32768]);
    expect(pc.sourceIntensity).toBeUndefined();
  });
});
