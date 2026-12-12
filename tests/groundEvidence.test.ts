/** Ground evidence counted by the terrain core and shown on the card. */
import { describe, expect, it } from 'vitest';
import { computeTerrainCore } from '../src/terrain/contour/analyseContours';
import { summariseDataset } from '../src/terrain/datasetIntelligence';
import { groundEvidenceText } from '../src/terrain/groundEvidence';

const metric = { cellSizeM: 1, verticalAxis: 'z' as const, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, crs: 'EPSG:26912', verticalDatum: 'NAVD88' };

/** 100 ground returns in one cell under 9,900 vegetation returns over 100 cells. */
function canopy() {
  const pts: number[] = [], codes: number[] = [];
  for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) {
    pts.push(0.1 + 0.001 * x, 0.1 + 0.001 * y, 10); codes.push(2);
    for (let k = 0; k < 99; k++) { pts.push(x + 0.2, y + 0.25, 20 + k / 100); codes.push(5); }
  }
  return { xyz: Float32Array.from(pts), codes };
}
/** Open ground, four returns a metre, with a few shrubs. */
function open(code = 2) {
  const pts: number[] = [], codes: number[] = [];
  for (let y = 0; y < 20; y += 0.5) for (let x = 0; x < 20; x += 0.5) { pts.push(x, y, Math.fround(x * 0.02)); codes.push(code); }
  for (let k = 0; k < 40; k++) { pts.push((k * 7) % 20, (k * 3) % 20, 1.5); codes.push(code === 2 ? 5 : code); }
  return { xyz: Float32Array.from(pts), codes };
}
const card = (core: ReturnType<typeof computeTerrainCore>, pointCount: number) =>
  summariseDataset({ pointCount, engineRan: true, groundEvidence: core.groundEvidence })!.groundVisibility;

describe('ground evidence', () => {
  it('a canopy over one measured cell is not excellent', () => {
    const { xyz, codes } = canopy();
    const core = computeTerrainCore(xyz, { ...metric, classification: Uint8Array.from(codes) });
    expect(core.quality.groundPointRatio).toBe(1);
    expect(core.groundEvidence).toEqual({ returns: 10_000, class2Returns: 100, unclassifiedReturns: 0, occupiedCells: 100, groundCells: 1, cellSize: 1, cellMetres: 1, sampled: false });
    expect(card(core, 10_000)).toMatchObject({ label: 'Poor', detail: 'Class 2: 100 of 10,000 returns (1%). Ground in 1 of 100 occupied 1 m cells (1%).' });
  });
  it('open ground keeps the stronger rating, classified or not', () => {
    for (const code of [2, 1]) {
      const { xyz, codes } = open(code);
      const core = computeTerrainCore(xyz, { ...metric, classification: Uint8Array.from(codes) });
      expect(card(core, codes.length).label).toBe('Excellent');
      expect(core.groundEvidence!.class2Returns === null).toBe(code === 1);
      expect(core.groundEvidence!.unclassifiedReturns).toBe(code === 1 ? codes.length : 0);
    }
  });
  it('discloses a sampled read and an unknown unit', () => {
    const { xyz, codes } = canopy();
    const core = computeTerrainCore(xyz, { ...metric, classification: Uint8Array.from(codes), sampled: true, horizontalScaleKnown: false });
    expect(card(core, 10_000).detail).toContain('Counted on a sample of the points.');
    expect(card(core, 10_000).detail).toContain('occupied 1 unit cells');
  });
  it('a drawn area counts its own returns', () => {
    const { xyz, codes } = open();
    const inside = Uint8Array.from(codes, (_, i) => (xyz[3 * i] < 10 && xyz[3 * i + 1] < 10 ? 1 : 0));
    const core = computeTerrainCore(xyz, {
      ...metric, classification: Uint8Array.from(codes), gridExtent: { minH1: 0, minH2: 0, maxH1: 10, maxH2: 10 },
      areaReport: { ring: Float64Array.of(0, 0, 10, 0, 10, 10, 0, 10), inside, marginCells: 40, edgeTolerance: 1e-6 },
    });
    expect(core.groundEvidence!.returns).toBe(inside.reduce((a, b) => a + b, 0));
    expect(core.groundEvidence!.occupiedCells).toBe(100);
  });
});

describe('groundEvidenceText with no classes read', () => {
  it('says the run read no classes rather than that the scan holds no class 2', () => {
    const text = groundEvidenceText({ returns: 100, class2Returns: null, unclassifiedReturns: null, occupiedCells: 10, groundCells: 8, cellSize: 1, cellMetres: 1, sampled: false });
    expect(text.startsWith('The run read no classes.')).toBe(true);
    expect(text).not.toContain('No class 2 returns');
  });
});
