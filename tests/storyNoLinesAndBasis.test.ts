/**
 * storyNoLinesAndBasis.test.ts
 *
 * The Export review and the Dataset Story agree with the per-product status in
 * two cases. A run that drew no contour lines has only its DEM ready, so the
 * review does not call its terrain products export-ready and names the reason.
 * A run held at Preview by its analysed basis (a clip box, a drawn area, the
 * resident streaming set) names that basis as the Story's limiter, never
 * "None", with a next step that lifts it.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { basisStreamOf, buildExportHealth, buildScanStory, type ScanStoryInputs } from '../src/intelligence/scanStory';
import { exportHealthHeader } from '../src/ui/scanStoryViews';
import { basisHoldOf, RESIDENT_SET_REASON, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { installAnalysePanelDom } from './helpers/analysePanelDom';
import type { LaunchFrameContext } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

/** A clean, georeferenced, fully read Good scan whose run is Ready. */
const GOOD: ScanStoryInputs = {
  pointCount: 1_000_000,
  areaM2: 10_000,
  surfaceTier: 'Good',
  density: 'dense',
  groundVisibility: 'good',
  coverageMode: 'full',
  crsKnown: true,
  datumKnown: true,
  classification: 'source',
  terrainExportReadiness: 'Ready',
};

const NO_LINES = 'No contour lines were drawn, so there are none to export.';
const NO_LINES_PRODUCTS: ScanStoryInputs['products'] = [
  { label: 'DEM export', status: 'Ready' },
  { label: 'Contour generation', status: 'Blocked' },
  { label: 'Map sheet (PDF)', status: 'Blocked' },
];

const terrainRow = (inp: ScanStoryInputs) => buildExportHealth(inp).rows.find((r) => r.label === 'Terrain products');

describe('a run that drew no contour lines', () => {
  const inp: ScanStoryInputs = { ...GOOD, products: NO_LINES_PRODUCTS, noContourReason: NO_LINES };

  it('reads DEM only in the review and lists the reason', () => {
    const h = buildExportHealth(inp);
    expect(terrainRow(inp)).toEqual({ label: 'Terrain products', value: 'DEM only', tier: 'caution' });
    expect(h.items).toEqual([{ text: NO_LINES, wrong: false }]);
    expect(exportHealthHeader(h)).toEqual({ text: 'Review before hand-off · 1 item', tone: 'review' });
  });

  it('keeps the reason on a run held at Preview, and the Preview row', () => {
    const note = 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.';
    const held = { ...inp, terrainExportReadiness: 'Preview' as const, terrainBasisNote: note };
    expect(terrainRow(held)?.value).toBe('Preview only');
    expect(buildExportHealth(held).blockers).toEqual([note, NO_LINES]);
  });

  it('gives way to an out-of-date run and to a failed surface', () => {
    const stale = { ...inp, terrainStaleNote: 'The clip box changed after this run.' };
    expect(terrainRow(stale)?.value).toBe('Out of date');
    expect(buildExportHealth(stale).blockers).not.toContain(NO_LINES);
    const blocked = { ...inp, surfaceTier: 'Blocked' as const };
    expect(terrainRow(blocked)?.value).toBe('Blocked');
    expect(buildExportHealth(blocked).blockers).not.toContain(NO_LINES);
  });

  it('leaves a run that drew lines export-ready', () => {
    const h = buildExportHealth({ ...GOOD, products: [{ label: 'DEM export', status: 'Ready' }] });
    expect(h.verdict).toBe('ready');
    expect(h.rows.find((r) => r.label === 'Terrain products')?.value).toBe('Export-ready');
  });

  it('is stated by the panel for a low-relief run, and refused by its terrain lane', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({ getActiveScanId: () => 'a', getExportBasename: () => 'a' });
    // A 120 m square with 0.08 m of relief: a ready, georeferenced surface that draws no lines.
    const pts: number[] = [];
    for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) pts.push(x, y, 100 + (0.08 * x) / 119);
    const lot = contoursFromCore(computeTerrainCore(new Float32Array(pts), { classification: new Uint8Array(pts.length / 3).fill(2),
      cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
    }));
    expect(lot.model.features).toHaveLength(0);
    panel.update(lot, { targetId: 'a', crsRevision: 0, clipKey: '' });
    const facts = panel.storyFacts()!;
    expect(facts.surfaceTier).toBe('Good');
    expect(facts.exportReadiness).toBe('Ready');
    const refused = panel.exportProductStatus('contours');
    expect(refused.ready).toBe(false);
    expect(facts.noContourReason).toBe(lot.quality.noContourReason);
    const h = buildExportHealth({
      ...GOOD, surfaceTier: facts.surfaceTier, products: facts.products,
      terrainExportReadiness: facts.exportReadiness, noContourReason: facts.noContourReason,
    });
    expect(h.rows.find((r) => r.label === 'Terrain products')?.value).toBe('DEM only');
    expect(h.blockers).toEqual([facts.noContourReason]);
    expect(exportHealthHeader(h).text).not.toBe('Ready to export');
  });
});

describe('a run held at Preview by its analysed basis', () => {
  const SAMPLE = 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.';
  const AREA = 'Only the drawn area was analysed, so whole-dataset support is not claimed.';
  const held = (note: string, more: Partial<ScanStoryInputs> = {}): ScanStoryInputs =>
    ({ ...GOOD, terrainExportReadiness: 'Preview', terrainBasisNote: note, ...more });
  const GROUND = 'Validate against ground control before any survey-grade use.';
  const EXPORT_STEP = 'Export the area you need at full resolution, then open that file and run Analyse on it for a result on every point.';
  const TILE_STEP = 'Open a tile small enough to load whole, then run Analyse on it for a result on every point.';
  const WHOLE_STEP = 'Run Analyse on the whole scan, with no clip box, for a whole-dataset result.';

  // A fully loaded stream re-run whole, under a clip box, on a drawn area or
  // with a strided read: every re-run on the stream is still held, so the step
  // reads the area from the file. A whole-scan re-run never lifts it.
  it.each([
    ['the resident streaming set', RESIDENT_SET_REASON, 'sample'],
    ['a clip box on a stream', SAMPLE, 'clip'],
    ['a drawn area', AREA, 'area'],
    ['a strided read of a stream', SAMPLE, 'sample'],
  ] as const)('names %s as the limiter and asks for a full-resolution file', (_, note, hold) => {
    const s = buildScanStory(held(note, { terrainBasisHold: hold, terrainBasisStream: 'copc' }));
    expect(s.primaryLimiter).toBe(note);
    expect(s.primaryLimiter).not.toMatch(/^None/);
    expect(s.nextStep).toBe(EXPORT_STEP);
  });

  it('asks for a tile read whole on a stream with no full-resolution read', () => {
    expect(buildScanStory(held(RESIDENT_SET_REASON, { terrainBasisStream: 'other' })).nextStep).toBe(TILE_STEP);
    expect(buildScanStory(held(SAMPLE, { terrainBasisHold: 'clip', terrainBasisStream: 'other' })).nextStep).toBe(TILE_STEP);
    // The resident-set note is a stream's even when the kind is not passed.
    expect(buildScanStory(held(RESIDENT_SET_REASON)).nextStep).toBe(TILE_STEP);
  });

  it('asks a loaded scan for a run with no clip box, or the complete file', () => {
    const clip = buildScanStory(held(SAMPLE, { terrainBasisHold: 'clip' }));
    expect(clip.primaryLimiter).toBe(SAMPLE);
    expect(clip.nextStep).toBe(WHOLE_STEP);
    expect(buildScanStory(held(SAMPLE, { terrainBasisHold: 'truncated', coverageTruncated: true })).nextStep)
      .toBe('Open the complete file, then run Analyse on it for a whole-dataset result.');
    expect(buildScanStory(held(SAMPLE, { terrainBasisHold: 'sample' })).nextStep)
      .toBe('Run terrain on a smaller tile so every point is read.');
  });

  it('keeps None for a Ready run on the whole scan', () => {
    const s = buildScanStory(GOOD);
    expect(s.primaryLimiter).toBe('None: full quality within its capture limits');
    expect(s.nextStep).toBe(GROUND);
  });

  it('keeps a partial scope and a stale run ahead of the basis', () => {
    expect(buildScanStory({ ...held(SAMPLE), coverageMode: 'sampled' }).primaryLimiter).toMatch(/^Sampled analysis/);
    expect(buildScanStory({ ...held(SAMPLE), terrainStaleNote: 'Stale.' }).primaryLimiter).toBe('Stale.');
  });
});

describe('the basis facts the story reads', () => {
  const basis = (more: Partial<AnalysedBasis>): AnalysedBasis =>
    ({ analysedPointCount: 10, declaredPointCount: 10, coverage: 'resident-only', loadStride: null, ...more });

  it('names what part of the scan a basis read', () => {
    const area = { name: 'A' } as unknown as AnalysedBasis['area'];
    expect(basisHoldOf(basis({ area, clip: { kept: 1, total: 2, mode: 'keep-inside' } }))).toBe('area');
    expect(basisHoldOf(basis({ clip: { kept: 1, total: 2, mode: 'keep-inside' } }))).toBe('clip');
    expect(basisHoldOf(basis({ coverage: 'partial' }))).toBe('truncated');
    expect(basisHoldOf(basis({ residentPointCount: 20 }))).toBe('sample');
    expect(basisHoldOf(null)).toBeUndefined();
  });

  it('marks a streamed COPC with a full-resolution read, any other stream, and a loaded scan', () => {
    expect(basisStreamOf(null, { kind: 'copc' }, true)).toBe('copc');
    expect(basisStreamOf(null, { kind: 'copc' }, false)).toBe('other');
    expect(basisStreamOf(null, { kind: 'ept' }, true)).toBe('other');
    expect(basisStreamOf({}, { kind: 'copc' }, true)).toBeUndefined();
    expect(basisStreamOf(null, null, true)).toBeUndefined();
  });

  it('is passed by the panel for a clip-box run', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({ getActiveScanId: () => 'a', getExportBasename: () => 'a' });
    const pts: number[] = [];
    for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) pts.push(x, y, 100 + (8 * x) / 119 + Math.sin(y / 9));
    const lot = contoursFromCore(computeTerrainCore(new Float32Array(pts), { classification: new Uint8Array(pts.length / 3).fill(2),
      cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
    }));
    const clipped = basis({ coverage: 'full', analysedPointCount: pts.length / 3, declaredPointCount: pts.length / 3, clip: { kept: 5, total: 10, mode: 'keep-inside' } });
    panel.update(lot, { targetId: 'a', crsRevision: 0, clipKey: '' });
    panel.setContourFrame({ streaming: false, crsProjected: true, verticalUnitsKnown: true, precision: null, analysedBasis: clipped } as LaunchFrameContext);
    const facts = panel.storyFacts()!;
    expect(facts.exportReadiness).toBe('Preview');
    expect(facts.basisNote).toBe('Only a sample of the scan was analysed, so whole-dataset support is not claimed.');
    expect(facts.basisHold).toBe('clip');
    const s = buildScanStory({ ...GOOD, surfaceTier: facts.surfaceTier, terrainExportReadiness: facts.exportReadiness, terrainBasisNote: facts.basisNote, terrainBasisHold: facts.basisHold });
    expect(s.nextStep).toBe('Run Analyse on the whole scan, with no clip box, for a whole-dataset result.');
  });
});
