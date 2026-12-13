/**
 * A drawn area beside a wide gap in the returns: its ground, heights and
 * coverage are those of a run over the whole scan once the margin covers the
 * filter and the void fill, and not with the 40-cell margin it had before.
 */
import { describe, expect, it } from 'vitest';
import { computeTerrainCore, type TerrainCoreParams } from '../src/terrain/contour/analyseContours';
import { AREA_MARGIN_CELLS } from '../src/terrain/ground/areaReport';
import { areaReportOf } from '../src/app/areaReceiptReplay';
import { ringSelects } from '../src/model/planRing';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';

/** A 40-cell margin, for comparison with the current one. */
const OLD_MARGIN_CELLS = 40;
const RING: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40]];
const RING_FLAT = Float64Array.from(RING.flat());
const TOL = 1e-6;
const LO = -150, HI = 190;

/**
 * One return at each cell centre of rolling ground, but none in a 66 by 18 cell
 * gap (a pond, or ground hidden under a roof) that runs from inside the area's
 * west edge to 60 cells past it.
 */
function scan(): Float32Array {
  const xyz: number[] = [];
  for (let y = LO; y < HI; y++) for (let x = LO; x < HI; x++) {
    if (x >= -60 && x < 6 && y >= 12 && y < 30) continue;
    const px = x + 0.5, py = y + 0.5;
    xyz.push(px, py, 0.03 * px + 0.02 * py + 0.5 * Math.sin(px / 9) * Math.cos(py / 11));
  }
  return Float32Array.from(xyz);
}

const base: TerrainCoreParams = {
  cellSizeM: 1, verticalAxis: 'z', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, crs: 'EPSG:32613', verticalDatum: 'NAVD88',
};

/** The area run: the points the reader keeps for this margin, flagged inside or margin as it flags them. */
function areaRun(all: Float32Array, marginCells: number) {
  const keep: number[] = [];
  const inside: number[] = [];
  for (let i = 0; i < all.length; i += 3) {
    const x = all[i]!, y = all[i + 1]!;
    const within = ringSelects(RING_FLAT, x, y, TOL);
    if (!within && !ringSelects(RING_FLAT, x, y, marginCells)) continue;
    keep.push(x, y, all[i + 2]!);
    inside.push(within ? 1 : 0);
  }
  return computeTerrainCore(Float32Array.from(keep), {
    ...base,
    gridExtent: { minH1: 0, minH2: 0, maxH1: 40, maxH2: 40 },
    areaReport: areaReportOf(RING, [0, 0], TOL, Uint8Array.from(inside), marginCells),
  });
}

describe('an area beside a gap that reaches past the old margin', () => {
  const all = scan();
  const wide = computeTerrainCore(all, { ...base, gridExtent: { minH1: LO, minH2: LO, maxH1: HI - 0.5, maxH2: HI - 0.5 } });
  const wideCols = HI - LO;

  /** Cells of the area where the area run and the whole-scan run disagree. */
  function differing(core: ReturnType<typeof computeTerrainCore>): number {
    const d = core.dtm;
    expect(d.cols).toBe(41);
    expect(d.originH1).toBe(0);
    let n = 0;
    let reported = 0;
    for (let r = 0; r < d.rows; r++) for (let c = 0; c < d.cols; c++) {
      const i = r * d.cols + c;
      if (d.selection?.[i] !== 1) continue;
      reported++;
      const j = (r - LO) * wideCols + (c - LO);
      const same = Object.is(d.z[i], wide.dtm.z[j]) && d.coverage[i] === wide.dtm.coverage[j] && d.counts[i] === wide.dtm.counts[j];
      if (!same) n++;
    }
    expect(reported).toBe(41 * 41);
    return n;
  }

  it('the whole-scan run fills the gap', () => {
    const j = (20 - LO) * wideCols + (2 - LO);
    expect(wide.dtm.coverage[j]).toBe(1);
    expect(Number.isFinite(wide.dtm.z[j])).toBe(true);
  });

  it('the old margin leaves the gap open to the grid edge, so cells in the area differ', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
    const old = areaRun(all, OLD_MARGIN_CELLS);
    expect(differing(old)).toBeGreaterThan(0);
  });

  it('the margin sized from the reach gives every reported cell the whole-scan ground count, height and coverage', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
    const now = areaRun(all, AREA_MARGIN_CELLS);
    expect(differing(now)).toBe(0);
  });
});
