/**
 * withheldDensityScale.test.ts: Withheld points the gather leaves out are
 * read, not unread, so they never raise the density scale.
 *
 * The gather drops Withheld points after its stride test, so a read of every
 * point holds fewer positions than the total. The density scale is total
 * points over points read, Withheld included: exactly 1 for an unstrided read,
 * and the stride itself for a strided one.
 */
import { describe, expect, it } from 'vitest';
import { deriveCoreParams } from '../src/app/terrainAnalysisRunner';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { sampleStridedTerrain } from '../src/render/terrainStreamSample';
import { gatherReportSourceCount, gatherSampleScale, gatherSourceCount } from '../src/terrain/gatherUpAxis';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { CrsService } from '../src/geo/CrsService';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

const METRES = { kind: 'projected', name: 'UTM 10N', linearUnitToMetres: 1, verticalDatum: null };
const crs = {
  current: () => METRES,
  context: () => spatialContextFrom(METRES as unknown as ResolvedCrs),
} as unknown as CrsService;

/** A gently sloped plane, 0.5 m spacing, with every `withheldEvery`-th point flagged Withheld. */
function plane(cols: number, rows: number, withheldEvery: number): { pos: Float32Array; flags: Uint8Array } {
  const n = cols * rows;
  const pos = new Float32Array(n * 3);
  const flags = new Uint8Array(n);
  const w = encodeExtendedClassificationFlags({ withheld: true });
  for (let i = 0; i < n; i++) {
    const x = (i % cols) * 0.5;
    const y = Math.floor(i / cols) * 0.5;
    pos.set([x, y, 0.02 * x + 0.01 * y], i * 3);
    if (i % withheldEvery === 0) flags[i] = w;
  }
  return { pos, flags };
}

const STRIDE_WARNING = 'uniform-stride assumption';

describe('Withheld points and the density scale', () => {
  it('an unstrided read with Withheld points scales by exactly 1', () => {
    const p = deriveCoreParams(new Float32Array(960 * 3), undefined, crs, 1000, false, undefined, {
      withheldExcluded: true,
      withheldExcludedCount: 40,
    });
    expect(p.samplePointScale).toBe(1);
  });

  it('a strided read with Withheld points scales by the stride', () => {
    const p = deriveCoreParams(new Float32Array(480 * 3), undefined, crs, 2000, false, undefined, {
      withheldExcluded: true,
      withheldExcludedCount: 20,
    });
    expect(p.samplePointScale).toBe(4);
  });

  it('a full gather with 20% Withheld gives an unscaled density and no stride warning', () => {
    const { pos, flags } = plane(60, 60, 5);
    const total = pos.length / 3;
    const gathered = sampleStridedTerrain([{ pos, flags }], [], total, 1_000_000, false);
    if (!gathered) throw new Error('no sample');
    expect(gathered.withheldExcludedCount).toBe(total / 5);
    const params = deriveCoreParams(gathered.positions, undefined, crs, total, false, undefined, gathered);
    expect(params.samplePointScale).toBe(1);
    const r = analyseContours(gathered.positions, { ...params, cellSizeM: 2 });
    const counted = analyseContours(gathered.positions, { ...params, cellSizeM: 2, samplePointScale: 1 });
    expect(r.cellMetrics.meanDensity).toBe(counted.cellMetrics.meanDensity);
    expect(r.warnings.some((w) => w.includes(STRIDE_WARNING))).toBe(false);
    expect(r.surface.obstructionBasis).toMatchObject({ sampled: false, sourcePoints: total });
  });

  it('a strided gather with Withheld points names the whole scan as its source', () => {
    const r = analyseContours(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), {
      cellSizeM: 1,
      crs: 'EPSG:32610',
      withheldExcluded: true,
      withheldExcludedCount: 1,
      samplePointScale: 4,
    });
    expect(r.surface.obstructionBasis).toMatchObject({ sampled: true, pointsRead: 4, sourcePoints: 20 });
  });
});

describe('the gather scale rule', () => {
  it('scales by source points over points read, Withheld included, never under 1', () => {
    expect(gatherSampleScale(960, 1000, 40)).toBe(1);
    expect(gatherSampleScale(480, 2000, 20)).toBe(4);
    expect(gatherSampleScale(500, 400)).toBe(1);
    expect(gatherSampleScale(0, 1000)).toBe(1);
    expect(gatherSampleScale(10, undefined)).toBe(1);
    expect(gatherSampleScale(10, Number.NaN)).toBe(1);
  });

  it('stands for the clip kept count under a clip box', () => {
    expect(gatherSourceCount({ totalPoints: 50_000, clip: { kept: 10_000 } })).toBe(10_000);
    expect(gatherSourceCount({ totalPoints: 50_000 })).toBe(50_000);
    expect(gatherReportSourceCount(10_000, { totalPoints: 50_000, clip: { kept: 10_000 } })).toBe(10_000);
    expect(gatherReportSourceCount(48_000, { totalPoints: 60_000, withheldExcludedCount: 12_000 })).toBe(48_000);
    expect(gatherReportSourceCount(400, { totalPoints: 2000, withheldExcludedCount: 100 })).toBe(1600);
  });

  it('terrain reads the clip kept count through the same rule', () => {
    const p = deriveCoreParams(new Float32Array(400 * 3), undefined, crs, gatherSourceCount({ totalPoints: 50_000, clip: { kept: 500 } }), false, undefined, {
      withheldExcluded: true,
      withheldExcludedCount: 100,
    });
    expect(p.samplePointScale).toBe(1);
  });
});
