/**
 * terrainScanScopeOnDisplaySample.test.ts
 *
 * The Terrain page's "Scan scope" chip (primary row and All metrics) read
 * "full" on a display-sample load. The runner hands the panel its frame after
 * the result, and the metrics block was drawn only with the result, before the
 * frame said the load is a sample. The chip follows the frame either way round;
 * a full load whose analysis read a subsample stays "full".
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

function hill(): TerrainPoint[] {
  return Array.from({ length: 41 * 41 }, (_, i) => {
    const x = i % 41;
    const y = Math.floor(i / 41);
    return { x, y, z: 6 * Math.sin(x / 7) * Math.cos(y / 9) };
  });
}

/** A display sample: 2,271,607 loaded of 210,887,303 declared. */
const DISPLAY_SAMPLE: AnalysedBasis = {
  analysedPointCount: 300_000, declaredPointCount: 210_887_303, coverage: 'sampled', loadStride: null, residentPointCount: 2_271_607,
};
/** A full load whose terrain run analysed a subsample of it. */
const FULL_SUBSAMPLED: AnalysedBasis = {
  analysedPointCount: 300_000, declaredPointCount: 4_000_000, coverage: 'full', loadStride: null,
};

async function scopeChips(basis: AnalysedBasis, frameFirst: boolean): Promise<string[]> {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const panel = new AnalysePanel({});
  const result = analyseContours(hill(), { cellSizeM: 2, crs: 'EPSG:32610', horizontalUnitToMetres: 1, verticalUnitToMetres: 1 });
  const frame = { analysedBasis: basis } as never;
  if (frameFirst) panel.setContourFrame(frame);
  panel.update(result);
  if (!frameFirst) panel.setContourFrame(frame);
  const root = panel.element as unknown as FakeEl;
  return root.querySelectorAll('.olv-analyse-assess-metric')
    .filter((p) => p.textContent.includes('Scan scope'))
    .map((p) => p.textContent);
}

describe('Scan scope on the Terrain page', () => {
  it('reads display sample in the primary row, whichever arrives first', async () => {
    for (const first of [true, false]) {
      const chips = await scopeChips(DISPLAY_SAMPLE, first);
      // Shown once: All metrics does not repeat the primary row's chips.
      expect(chips).toHaveLength(1);
      for (const c of chips) expect(c).toContain('display sample');
    }
  });
  it('states both full file loading and the terrain subsample on the displayed chip, in either update order', async () => {
    for (const frameFirst of [true, false]) {
      const chips = await scopeChips(FULL_SUBSAMPLED, frameFirst);
      expect(chips).toHaveLength(1);
      for (const chip of chips) expect(chip).toContain('full load, analysis sample');
    }
  });
  it('stays full on a full load whose analysis read a subsample', async () => {
    const chips = await scopeChips(FULL_SUBSAMPLED, false);
    expect(chips).toHaveLength(1);
    for (const c of chips) expect(c).toContain('full');
  });
});

describe('a truncated file', () => {
  /** Every point read analysed: 120,000 of 180,000 declared. */
  const ALL_READ: AnalysedBasis = {
    analysedPointCount: 120_000, declaredPointCount: 180_000, coverage: 'partial', loadStride: null, readPointCount: 120_000,
  };
  /** Every point read held, and the run analysed a sample of them. */
  const SAMPLE_OF_READ: AnalysedBasis = {
    analysedPointCount: 300_000, declaredPointCount: 1_001_685, coverage: 'partial', loadStride: null,
    residentPointCount: 600_000, readPointCount: 600_000,
  };
  /** Read beside a complete scan: the run is partial, and analysed a sample of the points read. */
  const BESIDE: AnalysedBasis = {
    analysedPointCount: 265_430, declaredPointCount: 2_033_136, coverage: 'partial', loadStride: null,
    residentPointCount: 1_631_451, readPointCount: 1_631_451, scanCount: 2,
  };

  /** The Scan scope chip's value and its rating class. */
  async function scopeChip(basis: AnalysedBasis, frameFirst: boolean, sampledGrid = false): Promise<{ value: string; cls: string }[]> {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({});
    const result = analyseContours(hill(), { cellSizeM: 2, crs: 'EPSG:32610', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, sampled: sampledGrid });
    const frame = { analysedBasis: basis } as never;
    if (frameFirst) panel.setContourFrame(frame);
    panel.update(result);
    if (!frameFirst) panel.setContourFrame(frame);
    const root = panel.element as unknown as FakeEl;
    return root.querySelectorAll('.olv-analyse-assess-metric')
      .filter((p) => p.textContent.includes('Scan scope'))
      .map((p) => ({ value: p.findByClass('olv-analyse-assess-metric-value')[0]!.textContent, cls: p.className }));
  }

  it('names the truncated file, not full, when every point read was analysed', async () => {
    for (const first of [true, false]) {
      const chips = await scopeChip(ALL_READ, first);
      expect(chips).toHaveLength(1);
      expect(chips[0].value).toBe('truncated file');
      expect(chips[0].cls).not.toContain('is-good');
    }
  });

  it('names the truncated file and the analysis sample when the run analysed part of the points read', async () => {
    for (const basis of [SAMPLE_OF_READ, BESIDE]) {
      for (const first of [true, false]) {
        const chips = await scopeChip(basis, first);
        expect(chips).toHaveLength(1);
        expect(chips[0].value).toBe('truncated file, analysis sample');
      }
    }
  });

  it('keeps sampled for a truncated file reduced for display, whose grid reads sampled', async () => {
    const reduced: AnalysedBasis = { ...SAMPLE_OF_READ, residentPointCount: 973_400, readPointCount: 1_600_000, declaredPointCount: 2_000_000 };
    const chips = await scopeChip(reduced, false, true);
    expect(chips).toHaveLength(1);
    expect(chips[0].value).toBe('sampled');
  });
});

describe('a drawn area read from the source', () => {
  const AREA: AnalysedBasis = {
    analysedPointCount: 12_300, declaredPointCount: 4_000_000, coverage: 'sampled', loadStride: null,
    area: {
      name: 'Polygon 1', polygon: [[0, 0], [9, 0], [9, 9]], pointsInside: 12_345, pointsUsed: 12_300, withheldExcluded: 45,
      excludedClasses: [7], edgeTolerance: 0.0005, gridOrigin: [0, 0], cellSize: 0.25, nodesRequired: 1, nodesRead: 1,
      marginPoints: 700, marginCells: 40, marginDistance: 10, source: { name: 's.copc.laz', digest: null, pointCount: 99_000 }, bounds: [0, 0, 9, 9], pastSource: false, complete: true, problems: [],
    },
  };
  it('reads drawn area on the Scan scope chips, not display sample', async () => {
    for (const first of [true, false]) {
      const chips = await scopeChips(AREA, first);
      expect(chips).toHaveLength(1);
      for (const c of chips) {
        expect(c).toContain('drawn area');
        expect(c).not.toContain('sample');
      }
    }
  });
  it('names the drawn area in the DEM note, and a sample stays a sample', async () => {
    const note = async (basis: AnalysedBasis): Promise<string> => {
      const { AnalysePanel } = await import('../src/ui/AnalysePanel');
      const panel = new AnalysePanel({});
      panel.setContourFrame({ analysedBasis: basis } as never);
      panel.update(analyseContours(hill(), { cellSizeM: 2, crs: 'EPSG:32610', horizontalUnitToMetres: 1, verticalUnitToMetres: 1 }));
      return (panel as unknown as { _demNote: FakeEl })._demNote.textContent;
    };
    expect(await note(AREA)).toContain('Only the drawn area was analysed.');
    expect(await note(DISPLAY_SAMPLE)).toContain('Only a sample of the scan was analysed.');
    // The scope comes first and the readiness reason still follows it.
    expect(await note(AREA)).toContain('vertical datum unknown');
  });
});
