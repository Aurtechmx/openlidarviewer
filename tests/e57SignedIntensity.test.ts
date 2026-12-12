/**
 * An E57 float intensity with no declared limits is called a unit range only
 * when every valid value lies in 0 to 1. A negative value makes it raw, and
 * the written LAS says which rule applied.
 */
import { describe, expect, it } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { convertCloud } from '../src/convert/convertCloud';
import type { PointCloud } from '../src/model/PointCloud';
import { buildE57, type E57FieldSpec, type E57ScanSpec } from './helpers/e57Writer';
import { readLas14 } from './helpers/las14Fields';

function scan(values: number[], opts: { limits?: [number, number]; invalid?: number[] } = {}): E57ScanSpec {
  const fields: E57FieldSpec[] = [
    { name: 'cartesianX', type: 'float', values: values.map((_, i) => i) },
    { name: 'cartesianY', type: 'float', values: values.map(() => 2) },
    { name: 'cartesianZ', type: 'float', values: values.map(() => 3) },
    { name: 'intensity', type: 'float', precision: 'double', values },
  ];
  if (opts.invalid) fields.push({ name: 'isIntensityInvalid', type: 'integer', minimum: 0, maximum: 1, values: opts.invalid });
  return { name: 's1', fields, ...(opts.limits ? { intensityLimits: opts.limits } : {}) };
}

const load = (s: E57ScanSpec): Promise<PointCloud> => loadE57(buildE57({ scans: [s] }), 'signed.e57');

/** The LAS 1.4 file: native intensities, source_intensity, and the whole file as text for the provenance. */
function written(pc: PointCloud): { intensity: number[]; measured: number[] | undefined; text: string } {
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const las = readLas14(file!.bytes);
  return {
    intensity: las.intensity,
    measured: las.fields.get('source_intensity')?.map(Number),
    text: new TextDecoder('latin1').decode(file!.bytes),
  };
}

const SIGNED = [-4, -0.25, 0.5, 1];

describe('E57 intensity range without declared limits', () => {
  it('negative values are raw, not a unit range', async () => {
    const pc = await load(scan(SIGNED));
    expect(pc.metadata?.intensityNormalisation?.scans[0]?.rule).toBe('raw');
    expect(pc.metadata?.intensityNormalisation?.rescaled).toBe(false);
    expect(Array.from(pc.sourceIntensity!)).toEqual(SIGNED);
    const las = written(pc);
    expect(las.measured).toEqual(SIGNED);
    // Clamped and rounded raw values, not v x 65535.
    expect(las.intensity.every((v) => v <= 1)).toBe(true);
    expect(las.text).not.toMatch(/unit range/);
    expect(las.text).toContain('the measured intensity of every point is kept in the Extra Bytes field source_intensity');
  });

  it('values from 0 to 1 are a unit range, scaled by 65535', async () => {
    const values = [0, 0.25, 0.5, 1];
    const pc = await load(scan(values));
    expect(pc.metadata?.intensityNormalisation?.scans[0]?.rule).toBe('observed-unit-range');
    const las = written(pc);
    expect(las.intensity).toEqual([0, 16384, 32768, 65535]);
    expect(las.text).toContain('observed unit range');
  });

  it('declared limits decide over the observed values', async () => {
    const pc = await load(scan(SIGNED, { limits: [-4, 1] }));
    expect(pc.metadata?.intensityNormalisation?.scans[0]).toMatchObject({ rule: 'declared-limits', minimum: -4, maximum: 1 });
    const las = written(pc);
    expect(las.intensity[0]).toBe(0);
    expect(las.intensity[3]).toBe(65535);
    expect(las.text).toContain('declared limits -4..1');
    expect(las.text).not.toMatch(/unit range/);
  });

  it('a value flagged invalid does not decide the range', async () => {
    const pc = await load(scan([0.25, 0.5, -7, 1], { invalid: [0, 0, 1, 0] }));
    expect(pc.metadata?.intensityNormalisation?.scans[0]?.rule).toBe('observed-unit-range');
    const las = written(pc);
    expect(las.intensity[0]).toBe(16384);
    expect(las.intensity[3]).toBe(65535);
    expect(las.text).toContain('observed unit range');
  });

  it('the same negative value not flagged makes the scan raw', async () => {
    const pc = await load(scan([0.25, 0.5, -7, 1]));
    expect(pc.metadata?.intensityNormalisation?.scans[0]?.rule).toBe('raw');
    expect(written(pc).text).not.toMatch(/unit range/);
  });
});
