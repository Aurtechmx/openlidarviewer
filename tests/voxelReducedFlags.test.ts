/**
 * A voxel-reduced cloud keeps a flags channel: a consumer counts the Withheld
 * centroids it leaves out, and a LAS written from the reduced view carries
 * the Withheld bit on those centroids.
 */
import { describe, expect, it } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { downsampleToBudget } from '../src/process/voxelDownsample';
import { encodeExtendedClassificationFlags, decodeExtendedClassificationFlags } from '../src/lasSemantics';
import { alignedFlags } from '../src/science/withheldCounts';
import { cloudToGlobal } from '../src/convert/globalPoints';
import { writeLas } from '../src/convert/writeLas';
import { loadLas } from '../src/io/loadLas';

const WITHHELD = encodeExtendedClassificationFlags({ withheld: true });

/** 40,000 points on a 0.05 m grid, every tenth row Withheld. */
function grid(): PointCloud {
  const side = 200;
  const n = side * side;
  const positions = new Float32Array(n * 3);
  const classification = new Uint8Array(n).fill(2);
  const flags = new Uint8Array(n);
  for (let r = 0; r < side; r++) {
    for (let c = 0; c < side; c++) {
      const i = r * side + c;
      positions[i * 3] = c * 0.05;
      positions[i * 3 + 1] = r * 0.05;
      positions[i * 3 + 2] = 0.01 * c;
      if (r % 10 === 0) flags[i] = WITHHELD;
    }
  }
  return new PointCloud({
    positions, classification, classificationFlags: flags,
    origin: [0, 0, 0], sourceFormat: 'las', name: 'g.las',
  });
}

describe('a voxel-reduced cloud keeps its Withheld flags', () => {
  it('has a flags channel aligned with its points, with Withheld centroids marked', () => {
    const reduced = downsampleToBudget(grid(), 5_000);
    expect(reduced.pointReduction).toBe('voxel-centroids');
    expect(reduced.pointCount).toBeLessThanOrEqual(5_000);
    const flags = alignedFlags(reduced.classificationFlags, reduced.pointCount);
    expect(flags).toBeDefined();
    const withheld = Array.from(flags!).filter((f) => decodeExtendedClassificationFlags(f).withheld).length;
    expect(withheld).toBeGreaterThan(0);
    expect(withheld).toBeLessThan(reduced.pointCount);
  });

  it('writes the Withheld bit to a LAS from the reduced view', async () => {
    const reduced = downsampleToBudget(grid(), 5_000);
    const bytes = writeLas(cloudToGlobal(reduced));
    const back = await loadLas(bytes.slice().buffer as ArrayBuffer, 'las', 'r.las', 1, undefined, true);
    expect(back.pointCount).toBe(reduced.pointCount);
    const was = Array.from(reduced.classificationFlags!).map((f) => decodeExtendedClassificationFlags(f).withheld);
    const now = Array.from(back.classificationFlags!).map((f) => decodeExtendedClassificationFlags(f).withheld);
    expect(now).toEqual(was);
    expect(now.some(Boolean)).toBe(true);
  });
});
