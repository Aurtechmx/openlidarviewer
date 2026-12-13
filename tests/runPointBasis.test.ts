/**
 * runPointBasis.test.ts: the Analyse Integrity row and the class-share basis
 * describe the points the run read. A run over two scans, or under a clip
 * box, states its own loaded total and its own shares, not the active scan's.
 * A run over the active scan alone reads as it did.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { runPointBasis, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildScanFitness, type FitnessInputs } from '../src/terrain/quality/scanFitness';
import { PointCloud } from '../src/model/PointCloud';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { LaunchFrameContext } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import type { ProductId, ScanFacts } from '../src/process/ProcessPlan';
import type { CrsInfo } from '../src/io/crs';

beforeAll(() => installAnalysePanelDom({ ns: true }));

const basis = (over: Partial<AnalysedBasis> = {}): AnalysedBasis => ({
  analysedPointCount: 300_000, declaredPointCount: null, coverage: 'full', loadStride: null, ...over,
});

describe('runPointBasis', () => {
  it('a run over the active scan alone, unclipped, keeps the active scan\'s figures', () => {
    expect(runPointBasis({ gatheredPointCount: 991_369, analysedBasis: basis() }, 991_369)).toBeNull();
  });

  it('a run over two scans states the gathered total and its own share basis', () => {
    expect(runPointBasis({ gatheredPointCount: 2_022_820, analysedBasis: basis() }, 991_369)).toEqual({
      loadedPointCount: 2_022_820, clip: null, sharePhrase: 'the 300,000 points this run analysed',
    });
  });

  it('a run that read another scan than the active one follows the run', () => {
    expect(runPointBasis({ gatheredPointCount: 991_369, analysedBasis: basis() }, 1_031_451)?.loadedPointCount).toBe(991_369);
  });

  it('a clipped run states the clip box\'s share, even over one scan', () => {
    const clip = { kept: 991_369, total: 2_022_820, mode: 'keep-inside' as const };
    expect(runPointBasis({ gatheredPointCount: 2_022_820, analysedBasis: basis({ clip }) }, 1_031_451)).toEqual({
      loadedPointCount: 2_022_820, clip, sharePhrase: 'the 300,000 points this run analysed',
    });
    const one = { kept: 500, total: 1000, mode: 'keep-outside' as const };
    expect(runPointBasis({ gatheredPointCount: 1000, analysedBasis: basis({ clip: one }) }, 1000)?.clip).toEqual(one);
  });

  it('no frame, a drawn area, or an unclipped run with no active count (a stream) changes nothing', () => {
    expect(runPointBasis(null, 1000)).toBeNull();
    expect(runPointBasis({ gatheredPointCount: 5000, analysedBasis: basis({ area: {} as AnalysedBasis['area'] }) }, 1000)).toBeNull();
    expect(runPointBasis({ gatheredPointCount: 5000, analysedBasis: basis() }, null)).toBeNull();
    expect(runPointBasis({ analysedBasis: basis() }, 1000)).toBeNull();
  });
});

describe('the Integrity row under a clip box', () => {
  const inputs = (gradedBasis: FitnessInputs['gradedBasis']): FitnessInputs => ({
    status: 'Good', score: 88, crsKnown: true, datumKnown: true, crsName: 'Grid', datumName: 'NAVD88', measuredFraction: 0.9,
    groundDensityPerM2: 12, verticalRmse: 0.07, notSurveyGrade: false, unit: 'm', unitToMetres: 1, unclassifiedFraction: 0.02,
    hasGroundClass: true, coverageMode: 'full', densityReferenceFloor: 'QL1', gradedBasis,
  });
  const integrity = (g: FitnessInputs['gradedBasis']) => buildScanFitness(inputs(g)).dimensions.find((d) => d.key === 'integrity')!;

  it('a strided clipped run names the kept points of the loaded total', () => {
    expect(integrity({ sampled: true, gradedPointCount: null, analysedGroundCount: 174_504, residentPointCount: 2_022_820, clipKeptPointCount: 991_369 }).summary)
      .toBe('Graded on a sample of the loaded cloud: 174,504 ground returns analysed (991,369 of 2,022,820 loaded points kept by the clip box).');
  });

  it('an unstrided clipped run does not say the full cloud', () => {
    const d = integrity({ sampled: false, gradedPointCount: null, residentPointCount: 2000, clipKeptPointCount: 600 });
    expect(d.summary).toBe('Graded on the 600 of 2,000 loaded points the clip box kept.');
  });

  it('without a clip the wording is unchanged', () => {
    expect(integrity({ sampled: true, gradedPointCount: null, analysedGroundCount: 10, residentPointCount: 20, clipKeptPointCount: null }).summary)
      .toBe('Graded on a sample of the loaded cloud: 10 ground returns analysed (20 points resident).');
    expect(integrity({ sampled: false, gradedPointCount: null, residentPointCount: 20 }).summary).toBe('Graded on the full cloud.');
  });
});

describe('the Analyse panel states the run\'s basis, not the active scan\'s', () => {
  /** The active scan: a display sample of a larger file, 60 % class 1. */
  function activeScan(): PointCloud {
    const n = 1000;
    const cls = new Uint8Array(n);
    for (let i = 0; i < n; i++) cls[i] = i < 600 ? 1 : 2;
    const positions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) positions[i * 3] = i;
    return new PointCloud({ positions, classification: cls, origin: [0, 0, 0], sourceFormat: 'las', name: 'active.las', declaredPointCount: 24_000, decodedPointCount: n, loadStride: 24 });
  }
  /** A strided run's result over a plane where every point is class 2. */
  function stridedResult() {
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
    return analyseContours(pts, { cellSizeM: 2, crs: 'EPSG:32610', classification: new Uint8Array(pts.length).fill(2), samplePointScale: 2 });
  }
  /** The same run as if SMRF had derived its ground. */
  function smrfResult() {
    const r = stridedResult();
    return { ...r, execution: { ...r.execution!, ground: { ...r.execution!.ground, source: 'smrf' as const } } };
  }
  async function panelWith(frame: Partial<LaunchFrameContext>, result = stridedResult(), active = activeScan()) {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({ getActiveScanId: () => 'a', getFeatureCloud: () => active });
    panel.update(result);
    panel.setContourFrame({ streaming: false, crsProjected: true, verticalUnitsKnown: true, precision: null, groundIsDerived: false, ...frame } as LaunchFrameContext);
    const root = panel.element as unknown as FakeEl;
    return (label: string): string =>
      root.findByClass('olv-fit-row').find((r) => r.textContent.includes(label))!.findByClass('olv-fit-sum')[0]!.textContent;
  }

  it('one scan, unclipped: the active scan\'s resident count and share basis, as before', async () => {
    const row = await panelWith({ gatheredPointCount: 1000, analysedBasis: basis({ analysedPointCount: 961 }) });
    expect(row('Integrity')).toContain('(1,000 points resident)');
    expect(row('Classification')).toContain('(of the loaded display sample)');
  });

  it('one truncated scan held whole: the share is of all the points read, not a display sample', async () => {
    // 1,000 records read of 1,500 declared, every one held, 60 % class 1. The
    // run analysed a sample of them, every one class 2.
    const truncated = new PointCloud({
      positions: activeScan().positions, classification: activeScan().classification, origin: [0, 0, 0], sourceFormat: 'las', name: 'cut.las',
      declaredPointCount: 1500, metadata: { truncation: { read: 1000, declared: 1500 } } as never,
    });
    const row = await panelWith({ gatheredPointCount: 1000, analysedBasis: basis({ analysedPointCount: 961, declaredPointCount: 1500, coverage: 'partial', readPointCount: 1000 }) }, stridedResult(), truncated);
    expect(row('Classification')).toContain('60% unclassified (of all 1,000 points read)');
    expect(row('Classification')).not.toContain('display sample');
  });

  it('two scans: the gathered total and the run\'s own share', async () => {
    const row = await panelWith({ gatheredPointCount: 2_022_820, analysedBasis: basis({ analysedPointCount: 961 }) });
    expect(row('Integrity')).toContain('(2,022,820 points resident)');
    expect(row('Integrity')).not.toContain('1,000 points');
    // Every analysed point is class 2: the run's share, not the active scan's 60 %.
    expect(row('Classification')).toBe('Classified ground present; 0% unclassified (of the 961 points this run analysed).');
  });

  it('a clip box: the kept points of the loaded total', async () => {
    const clip = { kept: 991_369, total: 2_022_820, mode: 'keep-inside' as const };
    const row = await panelWith({ gatheredPointCount: 2_022_820, analysedBasis: basis({ analysedPointCount: 961, clip }) });
    expect(row('Integrity')).toContain('(991,369 of 2,022,820 loaded points kept by the clip box)');
  });

  it('a run whose ground is not the producer\'s holds the Classification row for review', async () => {
    const row = await panelWith({ gatheredPointCount: 2_022_820, analysedBasis: basis({ analysedPointCount: 961 }), groundIsDerived: true });
    expect(row('Classification')).toBe('Classified ground present; 0% unclassified (of the 961 points this run analysed). Ground is not confirmed as the producer’s class 2 as delivered.');
  });

  it('an SMRF run names the filter in the Classification row', async () => {
    const row = await panelWith({ gatheredPointCount: 2_022_820, analysedBasis: basis({ analysedPointCount: 961 }), groundIsDerived: true }, smrfResult());
    expect(row('Classification')).toBe('Classified ground present; 0% unclassified (of the 961 points this run analysed). Ground for this run came from the SMRF filter, not the producer’s class 2.');
  });
});

describe('the Analyse panel hands on the run\'s ground verdict', () => {
  it('the home reads the run\'s capabilities while a result is shown, and nothing before', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({});
    const caps = { dtm: { readiness: 'review' as const, reasonCode: 'GROUND_DERIVED', reason: 'r' } };
    panel.setContourFrame({ streaming: false, crsProjected: true, verticalUnitsKnown: true, precision: null, capabilities: caps } as LaunchFrameContext);
    expect(panel.runCapabilities()).toBeUndefined();
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
    panel.update(analyseContours(pts, { cellSizeM: 2 }));
    expect(panel.runCapabilities()).toBe(caps);
  });

  it('a stale result hands on its verdicts marked stale, so the home caps the live scan at them, but not on another scan', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    let scan = 'a';
    let epoch = 0;
    let crs = 0;
    let clip = 'box-1';
    const panel = new AnalysePanel({
      getActiveScanId: () => scan, activeClassificationEpoch: () => epoch, crsRevision: () => crs, clipKey: () => clip,
    });
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
    const caps = { dtm: { readiness: 'ready' as const, reason: 'r' } };
    const run = () => {
      panel.update(analyseContours(pts, { cellSizeM: 2 }), { targetId: scan, crsRevision: crs, clipKey: clip });
      panel.setContourFrame({ streaming: false, crsProjected: true, verticalUnitsKnown: true, precision: null, capabilities: caps } as LaunchFrameContext);
    };
    run();
    expect(panel.runCapabilities()).toBe(caps);
    // A class edit (Clear classes, Auto-classify, a brush stroke).
    epoch += 1;
    expect(panel.runCapabilities()).toEqual({ ...caps, stale: true });
    run();
    expect(panel.runCapabilities()).toBe(caps);
    crs += 1;
    expect(panel.runCapabilities()).toEqual({ ...caps, stale: true });
    run();
    clip = 'box-2';
    expect(panel.runCapabilities()).toEqual({ ...caps, stale: true });
    run();
    // Another scan: the run's verdict describes scan a, so the home reads b's own.
    scan = 'b';
    expect(panel.runCapabilities()).toBeUndefined();
    scan = 'a';
    expect(panel.runCapabilities()).toBe(caps);
  });

  it('after a switch to another scan the home reads that scan\'s own verdict, not the old run\'s reason', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const { analysisRows } = await import('../src/process/analysisStatus');
    let scan = 'a';
    const panel = new AnalysePanel({ getActiveScanId: () => scan, activeClassificationEpoch: () => 0, crsRevision: () => 0, clipKey: () => '' });
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
    const reason = 'Ground is not confirmed as the producer’s class 2 as delivered, so the surface carries lower confidence than one built from producer ground.';
    const caps = { dtm: { readiness: 'review' as const, reason }, contours: { readiness: 'review' as const, reason } };
    panel.update(analyseContours(pts, { cellSizeM: 2 }), { targetId: scan, crsRevision: 0, clipKey: '' });
    panel.setContourFrame({ streaming: false, crsProjected: true, verticalUnitsKnown: true, precision: null, capabilities: caps } as LaunchFrameContext);
    // Scan b carries producer class 2 and reads Ready on its own facts.
    const metre = { source: 'epsg', linearUnit: 'metre', linearUnitToMetres: 1, verticalDatum: 'NAVD88' } as unknown as CrsInfo;
    const factsB = {
      kind: 'static', coverage: 'full', crs: metre, pointCount: 1_000_000,
      hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
      classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
    } as ScanFacts;
    // The home's input drops the run's products with its verdict once the run is foreign.
    const rows = () => analysisRows({
      facts: factsB, view: undefined, hasRange: false, hasFeatures: false,
      produced: panel.runIsForOtherScan() ? new Set<ProductId>() : new Set<ProductId>(['dtm', 'contours']),
      terrainRun: panel.runUsability(),
      runCapabilities: panel.runCapabilities(),
    });
    const terrain = () => rows().find((r) => r.id === 'terrain')!;
    // On scan a the run's own Preview tier caps the row with the run's verdict.
    const runVerdict = panel.runUsability()!.verdict;
    expect(panel.runIsForOtherScan()).toBe(false);
    expect(terrain().status).toBe('review');
    expect(terrain().reason).toBe(runVerdict);
    scan = 'b';
    // Scan a's tier and verdict no longer cap scan b, and no row claims a run on b.
    expect(panel.runIsForOtherScan()).toBe(true);
    expect(panel.runUsability()).toBeNull();
    expect(terrain().reason).not.toBe(reason);
    expect(terrain().reason).not.toBe(runVerdict);
    expect(terrain().reason).not.toBe('The latest run produced a DTM.');
    expect(terrain().status).toBe('ready');
    expect(rows().find((r) => r.id === 'flow-pulse')!.reason).toBe('No terrain run yet. Running the lab runs terrain first.');
    scan = 'a';
    expect(panel.runUsability()).not.toBeNull();
  });

  it('the terrain report is told whether the run\'s ground is the producer\'s', () => {
    // The report export passes the frame's answer; no frame reads as derived.
    expect(readFileSync('src/ui/AnalysePanel.ts', 'utf8')).toContain('groundIsDerived: this._contourFrame?.groundIsDerived !== false,');
  });
});
