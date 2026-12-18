/**
 * healthCheckWithheld.test.ts
 *
 * The health check's Duplicate Points and Stray Outliers rows leave points
 * with the LAS Withheld flag out and say how many they left out. Overlap
 * points are read. The rows about the decode itself (Invalid Coordinates,
 * Empty Cloud, Declared vs Decoded) read every record.
 */
import { describe, expect, it } from 'vitest';

import { healthCheck } from '../src/analysis/modules/healthCheck';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';
import { PointCloud } from '../src/model/PointCloud';

const W = encodeExtendedClassificationFlags({ withheld: true });
const O = encodeExtendedClassificationFlags({ overlap: true });

function cloud(positions: number[], flags?: number[]): PointCloud {
  return new PointCloud({
    positions: new Float32Array(positions),
    origin: [0, 0, 0],
    sourceFormat: 'las',
    name: 'withheld-health',
    ...(flags ? { classificationFlags: new Uint8Array(flags) } : {}),
  });
}

const row = (c: PointCloud, label: string) => {
  const r = healthCheck.run(c).rows.find((x) => x.label === label);
  if (!r) throw new Error(`no row ${label}`);
  return r;
};

/** A 5 x 5 grid at 1 m with a little height relief, so no axis is flat. */
function block(): number[] {
  const out: number[] = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) out.push(x, y, (x + 2 * y) % 3);
  return out;
}

describe('Duplicate Points leaves Withheld points out', () => {
  it('does not count a Withheld copy of a point as a duplicate', () => {
    const pos = [...block(), 0, 0, 0];
    const flags = [...new Array(25).fill(0), W];
    const r = row(cloud(pos, flags), 'Duplicate Points');
    expect(r.status).toBe('pass');
    expect(r.value).toBe('None (1 Withheld point left out)');
  });

  it('still counts a duplicate between two kept points, and states the count left out', () => {
    const pos = [...block(), 0, 0, 0, 1, 1, 1];
    const flags = [...new Array(25).fill(0), 0, W];
    const r = row(cloud(pos, flags), 'Duplicate Points');
    expect(r.status).toBe('warn');
    expect(r.value).toBe('1 duplicate(s) (1 Withheld point left out)');
  });

  it('reads an Overlap copy like any other point', () => {
    const pos = [...block(), 0, 0, 0];
    const flags = [...new Array(25).fill(0), O];
    const r = row(cloud(pos, flags), 'Duplicate Points');
    expect(r.value).toBe('1 duplicate(s)');
  });

  it('names a cloud whose every point is Withheld', () => {
    const r = row(cloud(block(), new Array(25).fill(W)), 'Duplicate Points');
    expect(r.status).toBe('info');
    expect(r.value).toBe('N/A (every point is Withheld: 25 left out)');
  });
});

describe('Stray Outliers leaves Withheld points out', () => {
  it('does not flag a Withheld stray', () => {
    const pos = [...block(), 500, 500, 90];
    const flags = [...new Array(25).fill(0), W];
    const r = row(cloud(pos, flags), 'Stray Outliers');
    expect(r.status).toBe('pass');
    expect(r.value).toBe('None (1 Withheld point left out)');
  });

  it('flags a kept stray and states the count left out', () => {
    const pos = [...block(), 500, 500, 90, -400, -400, 50];
    const flags = [...new Array(25).fill(0), 0, W];
    const r = row(cloud(pos, flags), 'Stray Outliers');
    expect(r.status).toBe('warn');
    expect(r.value).toMatch(/^1 outlier\(s\) beyond median ± 8·MAD/);
    expect(r.value).toContain('1 Withheld point left out');
  });

  it('reads as before on a cloud with no flags channel', () => {
    const pos = [...block(), 500, 500, 90];
    expect(row(cloud(pos), 'Stray Outliers').value).toBe(`1 outlier(s) beyond median ± 8·MAD`);
    expect(row(cloud(pos), 'Duplicate Points').value).toBe('None');
  });
});

describe('the decode rows read every record', () => {
  it('still reports an invalid coordinate on a Withheld point', () => {
    const pos = [...block(), Number.NaN, 0, 0];
    const flags = [...new Array(25).fill(0), W];
    const r = row(cloud(pos, flags), 'Invalid Coordinates');
    expect(r.status).toBe('fail');
  });
});
