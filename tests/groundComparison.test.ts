import { describe, expect, it } from 'vitest';
import {
  compareGroundMethods, comparisonFilterParams, geometryOnlyGround, type GroundComparisonRequest,
} from '../src/terrain/ground/groundMethodComparison';
import { COMPARISON_MARGIN_CELLS, COMPARISON_WINDOW_CELLS, comparisonCellMetres } from '../src/terrain/ground/groundComparisonGrid';
import { resolveGroundFilterParams } from '../src/terrain/contour/analyseContours';
import {
  CANDIDATE_NOTE, drawGroundComparison, formatGroundDifference, groundComparisonCsv, groundComparisonLegend, groundComparisonRows,
  groundComparisonText, groundReading, groundReadingAt, NO_GROUND, ONLY_OLV, ONLY_PUBLISHER, type GroundComparison,
} from '../src/render/measure/groundComparisonDisplay';
import {
  compareSectionGround, GROUND_COMPARE_REASONS, GroundCompareRefusal, groundCompareStale, groundCompareRefusal,
  type GroundCompareFacts, type GroundCompareReason,
} from '../src/app/profileGroundCompare';
import { beginReturnsSection, exportProfileReturns, finishReturnsSection, type ProfileReturnsPorts } from '../src/app/profileReturnsExport';
import { prepareWorkbenchSection, sectionOnDatum } from '../src/app/profileWorkbenchSection';
import { composeProfileSectionImage, type ProfileImageContext } from '../src/render/measure/profileSectionImage';
import { createProfileSectionSeam, type ProfileSeamLayer } from '../src/render/measure/profileSectionSeam';
import { bindSource } from '../src/model/sourceCredit';
import type { PointCloud } from '../src/model/PointCloud';
import { profileAxisUnit } from '../src/render/measure/profileAxes';

const METRES = profileAxisUnit(1);

const MINUS = '−';

/** A lattice of returns around a 20-long line, `height` at each place. */
function lattice(height: (x: number, y: number) => number, step = 0.25, half = 6): Float32Array {
  const out: number[] = [];
  for (let x = -half; x <= 20 + half; x += step) for (let y = -half; y <= half; y += step) out.push(x, y, height(x, y));
  return Float32Array.from(out);
}

const request = (xyz: Float32Array, label: (x: number, y: number, z: number) => boolean): GroundComparisonRequest => ({
  xyz,
  publisherGround: Uint8Array.from({ length: xyz.length / 3 }, (_, i) => (label(xyz[i * 3]!, xyz[i * 3 + 1]!, xyz[i * 3 + 2]!) ? 1 : 0)),
  lineLength: 20, cellSize: 0.5, horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
});

describe('compareGroundMethods', () => {
  // A 0.4 m bank: SMRF keeps it. A 5 m box: SMRF drops it.
  const bank = lattice((x) => (x > 8 && x < 12 ? 100.4 : 100));

  it('swapping only the labels changes the publisher trace and leaves the geometry-only mask identical', () => {
    const a = request(bank, () => true);
    const b = request(bank, (x) => x < 8);
    const points = Array.from({ length: bank.length / 3 }, (_, i) => ({ x: bank[i * 3]!, y: bank[i * 3 + 1]!, z: bank[i * 3 + 2]! }));
    const mask = geometryOnlyGround(points, comparisonFilterParams(a)).isGround;
    expect(geometryOnlyGround(points, comparisonFilterParams(b)).isGround).toEqual(mask);
    const ra = compareGroundMethods(a);
    const rb = compareGroundMethods(b);
    expect(rb.olv).toEqual(ra.olv);
    expect(rb.olvReturns).toBe(ra.olvReturns);
    expect(rb.publisher).not.toEqual(ra.publisher);
  });

  it('a flat control agrees everywhere', () => {
    const r = compareGroundMethods(request(lattice(() => 100), () => true));
    expect(r.chainage.length).toBeGreaterThan(30);
    for (let i = 0; i < r.chainage.length; i++) expect(groundReading(r.publisher[i]!, r.olv[i]!, 1)).toBe('0.00 m');
  });

  it('keeps a low bank in both traces', () => {
    const r = compareGroundMethods(request(bank, () => true));
    const i = r.chainage.findIndex((c) => c > 10);
    expect(r.publisher[i]).toBeCloseTo(100.4, 4);
    expect(r.olv[i]).toBeCloseTo(100.4, 4);
  });

  it('has no height where a method has no ground return, and differences nothing there', () => {
    const building = lattice((x) => (x > 8 && x < 12 ? 105 : 100));
    const r = compareGroundMethods(request(building, (x) => x < 14));
    const reading = (at: number): string => {
      const i = r.chainage.findIndex((c) => c > at);
      return groundReading(r.publisher[i]!, r.olv[i]!, 1);
    };
    expect(reading(4)).toBe('0.00 m');
    expect(reading(10)).toBe(ONLY_PUBLISHER); // SMRF drops the 5 m box the labels call ground
    expect(reading(17)).toBe(ONLY_OLV);
  });

  it('runs the pipeline settings, and its window matches theirs', () => {
    const { settings } = compareGroundMethods(request(lattice(() => 0), () => true));
    const pipeline = resolveGroundFilterParams({ cellSizeM: 0.5, horizontalUnitToMetres: 1, verticalUnitToMetres: 1 }, 'z');
    expect(settings).toEqual(pipeline);
    expect(COMPARISON_WINDOW_CELLS).toBe(pipeline.maxWindowCells);
  });

  it('the margin holds every return that can change the line', () => {
    let seed = 7;
    const rand = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const margin = COMPARISON_MARGIN_CELLS * 0.5;
    const step = 0.5;
    const pts: number[] = [];
    for (let x = -margin - 20; x <= 20 + margin + 20; x += step) {
      for (let y = -margin - 20; y <= margin + 20; y += step) pts.push(x, y, rand() * 6);
    }
    const all = Float32Array.from(pts);
    const cut: number[] = [];
    for (let i = 0; i < all.length; i += 3) {
      if (Math.abs(all[i + 1]!) <= margin && all[i]! >= -margin && all[i]! <= 20 + margin) cut.push(all[i]!, all[i + 1]!, all[i + 2]!);
    }
    const near = compareGroundMethods(request(Float32Array.from(cut), () => true));
    const wide = compareGroundMethods(request(all, () => true));
    expect(Array.from(near.chainage)).toEqual(Array.from(wide.chainage));
    expect(Array.from(near.olv)).toEqual(Array.from(wide.olv));
  });

  it('picks the cell from density alone', () => {
    expect(comparisonCellMetres(20)).toBe(0.5);
    expect(comparisonCellMetres(2)).toBe(2);
    expect(comparisonCellMetres(0)).toBe(5);
  });
});

const comparison = (publisher: number[], olv: number[], over: Partial<GroundComparison> = {}): GroundComparison => ({
  chainage: Float64Array.from(publisher, (_, i) => i + 0.5), firstEdge: 0, lineLength: publisher.length,
  publisher: Float64Array.from(publisher), olv: Float64Array.from(olv),
  verticalToMetres: 1, horizontalToMetres: 1, scanName: 'tile.laz', provider: null, cellSize: 1, aggregation: 'median',
  settings: { maxWindowCells: 8, slope: 0.2, elevationThresholdM: 0.5, maxElevationThresholdM: 2.5, floorPercentile: 5 },
  margin: 73, returns: 100, publisherReturns: 60, olvReturns: 70, withheldExcluded: 2, ...over,
});

describe('what it says', () => {
  it('reads the stated figures', () => {
    expect(groundReading(100, 100.25, 1)).toBe('+0.25 m');
    expect(groundReading(100.25, 100, 1)).toBe(`${MINUS}0.25 m`);
    expect(groundReading(100, 100, 1)).toBe('0.00 m');
    expect(groundReading(100, 99.999, 1)).toBe('0.00 m');
    expect(groundReading(100, NaN, 1)).toBe('Only publisher ground available');
    expect(groundReading(NaN, 100, 1)).toBe('Only OLV ground available');
    expect(groundReading(NaN, NaN, 1)).toBe('No ground in either method');
  });

  it('converts feet, and states an unverified unit', () => {
    expect(groundReading(100, 101, 0.3048)).toBe('+0.30 m');
    expect(groundReading(100, 100.25, null)).toBe('+0.25 (unit unverified)');
    expect(formatGroundDifference(0, false)).toBe('0.00 (unit unverified)');
    const unverified = comparison([1, 1], [1, 1.25], { verticalToMetres: null });
    expect(groundComparisonRows(unverified)[0]!.value).toBe('0.00 to +0.25 (unit unverified) at 2 of 2 stations');
    expect(groundComparisonText(unverified)).toContain('units unverified, so the filter read source units as metres');
    expect(groundComparisonCsv(comparison([1], [2], { verticalToMetres: null }))).toContain('publisher_height_unverified_units');
  });

  const c = comparison([100, 100, 100, NaN, NaN], [100.25, 99.75, NaN, 100, NaN]);

  it('lists the range, every span and where the difference is unavailable', () => {
    const rows = groundComparisonRows(c);
    expect(rows[0]).toEqual({ label: 'OLV minus publisher', value: `${MINUS}0.25 m to +0.25 m at 2 of 5 stations` });
    expect(rows.slice(1, 5).map((r) => r.value)).toEqual([`${MINUS}0.25 m to +0.25 m`, ONLY_PUBLISHER, ONLY_OLV, NO_GROUND]);
    expect(groundComparisonRows(comparison([1], [NaN]))[0]!.value).toMatch(/^unavailable/);
  });

  it('names both methods, the settings, the provider and the candidate note', () => {
    const text = groundComparisonText({ ...c, provider: 'Contains IGN data' });
    for (const part of [
      'class 2 returns as stored in tile.laz', 'SMRF without class labels', 'cell 1.00 m', 'maximum window 8 cells', 'slope 0.2',
      'base tolerance 0.50 m', 'tolerance limit 2.50 m', 'floor percentile 5', 'cut-surface opening', 'median of each cell, no interpolation',
      '2 Withheld left out', 'Provider: Contains IGN data', CANDIDATE_NOTE,
    ]) expect(text).toContain(part);
    expect(groundComparisonText(c)).toContain('Provider: not recorded for this file');
    expect(groundComparisonText({ ...c, withheldExcluded: null })).toContain('no flags');
  });

  it('gives the hover line, the CSV and the legend the same figures', () => {
    expect(groundReadingAt(c, 0.5)).toBe('OLV minus publisher +0.25 m');
    expect(groundReadingAt(c, 2.5)).toBe(ONLY_PUBLISHER);
    expect(groundReadingAt(c, 40)).toBeNull();
    const csv = groundComparisonCsv(c).trimEnd().split('\n').map((l) => l.split(','));
    expect(csv[1]).toEqual(['0.500000', '100.000000', '100.250000', '0.250000', '+0.25 m']);
    expect(csv[2]!.slice(3)).toEqual(['-0.250000', `${MINUS}0.25 m`]);
    expect(csv[3]!.slice(2)).toEqual(['', '', ONLY_PUBLISHER]);
    const legend = groundComparisonLegend(c, 120);
    expect(legend.caption).toBe(`OLV minus publisher: ${groundComparisonRows(c)[0]!.value}`);
    expect(legend.lines.join(' ')).toContain('SMRF without class labels');
    expect(Math.max(...legend.lines.map((l) => l.length))).toBeLessThanOrEqual(120);
  });

  it('states nothing outside the line, whose last cells may be partial', () => {
    // A 0.20 m line inside one 2 m cell.
    const short = comparison([100], [100.25], { chainage: Float64Array.of(0.1), firstEdge: -0.9, cellSize: 2, lineLength: 0.2 });
    expect(groundComparisonRows(short)[1]!.label).toBe('0.00 to 0.20 m');
    expect(groundReadingAt(short, 0.15)).toBe('OLV minus publisher +0.25 m');
    for (const off of [-0.01, 0.21, 0.9]) expect(groundReadingAt(short, off)).toBeNull();
    // The second cell runs past the end of a 3.2 m line.
    const uneven = comparison([1, 1], [1, 1.5], { chainage: Float64Array.of(1, 3), cellSize: 2, lineLength: 3.2 });
    expect(groundComparisonRows({ ...uneven, olv: Float64Array.of(1, NaN) }).slice(1, 3).map((r) => r.label)).toEqual(['0.0 to 2.0 m', '2.0 to 3.2 m']);
    expect(groundReadingAt(uneven, 3.2)).toBe('OLV minus publisher +0.50 m');
    expect(groundReadingAt(uneven, 3.3)).toBeNull();
  });

  it('keeps millimetres in the machine columns, converts feet, and rounds only the reading', () => {
    const line = (c: GroundComparison): string[] => groundComparisonCsv(c).split('\n')[1]!.split(',');
    expect(line(comparison([100.004], [100]))).toEqual(['0.500000', '100.004000', '100.000000', '-0.004000', '0.00 m']);
    const feet = comparison([100], [101], { verticalToMetres: 0.3048, horizontalToMetres: 0.3048 });
    expect(line(feet)).toEqual(['0.152400', '30.480000', '30.784800', '0.304800', '+0.30 m']);
    expect(groundComparisonCsv(feet)).toMatch(/^chainage_m,publisher_height_m,olv_height_m,olv_minus_publisher_m,reading\n/);
    expect(groundComparisonCsv(comparison([1], [1], { verticalToMetres: null, horizontalToMetres: null }))).toMatch(/^chainage_unverified_units,publisher_height_unverified_units/);
  });

  it('a cell longer than the line keeps its station on the line', () => {
    const r = compareGroundMethods({ ...request(lattice(() => 5), () => true), lineLength: 0.2, cellSize: 2 });
    expect(r.chainage.length).toBe(1);
    expect(r.chainage[0]).toBeGreaterThanOrEqual(0);
    expect(r.chainage[0]).toBeLessThanOrEqual(0.2);
    expect(r.firstEdge).toBeLessThanOrEqual(0.1);
    expect(r.firstEdge + 2).toBeGreaterThan(0.1);
  });

  it('breaks a line where its method has no ground', () => {
    const ops: string[] = [];
    const ctx = {
      fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, setTransform() {}, clearRect() {}, fillRect() { ops.push('F'); },
      beginPath() { ops.push('B'); }, moveTo() { ops.push('M'); }, lineTo() { ops.push('L'); }, stroke() { ops.push('S'); },
    };
    drawGroundComparison(ctx, comparison([1, 1, NaN, 1], [1, 1, 1, 1]), { centreChainage: 2, centreHeight: 1, pxPerChainage: 10, pxPerHeight: 10 }, { width: 40, height: 40, devicePixelRatio: 1 });
    // Publisher: a joined pair, then the lone cell's own width. OLV: one unbroken line.
    expect(ops.join('')).toBe('BMLMLSBMLLLSFFF');
  });
});

const cloudFacts = (over: Record<string, unknown> = {}): PointCloud =>
  ({ name: 'tile.laz', pointCount: 3, classification: Uint8Array.of(1, 2, 6), metadata: {}, ...over }) as unknown as PointCloud;

describe('refusals', () => {
  const ok: GroundCompareFacts = {
    sources: ['static'], owners: 1, cloud: cloudFacts(), classes: 'source', frameHeld: true, geographic: false, mercator: false, elevation: null, lineLength: 10,
  };
  const cases: [GroundCompareReason, Partial<GroundCompareFacts>][] = [
    ['empty', { sources: [] }],
    ['ept', { sources: ['resident'], stream: 'ept' }],
    ['tiles', { sources: ['resident', 'resident'], stream: 'tiles' }],
    ['mesh', { sources: ['resident'], stream: 'mesh' }],
    ['beside', { sources: ['resident'], stream: 'beside' }],
    ['closed', { sources: ['resident'] }],
    ['scans', { sources: ['static', 'resident'], stream: 'beside' }],
    ['ept', { sources: [], stream: 'ept' }],
    ['depth', { elevation: 'depth' }],
    ['depth', { elevation: 'depth', frameHeld: false }],
    ['noVertical', { elevation: 'noVertical' }],
    ['scans', { sources: ['static', 'static'] }],
    ['scans', { owners: 2 }],
    ['closed', { cloud: null }],
    ['sampled', { cloud: cloudFacts({ pointReduction: 'voxel-centroids' }) }],
    ['sampled', { cloud: cloudFacts({ loadStride: 2 }) }],
    ['sampled', { cloud: cloudFacts({ declaredPointCount: 30 }) }],
    ['partial', { cloud: cloudFacts({ metadata: { truncation: { read: 3, declared: 9 } } }) }],
    ['derived', { classes: 'derived' }],
    ['derived', { classes: 'edited' }],
    ['derived', { classes: 'cleared' }],
    ['derived', { classes: 'unknown' }],
    ['noGround', { classes: 'none' }],
    ['noGround', { cloud: cloudFacts({ classification: undefined }) }],
    ['noGround', { cloud: cloudFacts({ classification: Uint8Array.of(1, 5, 6) }) }],
    ['moved', { frameHeld: false }],
    ['degrees', { geographic: true }],
    ['mercator', { mercator: true }],
    ['mercator', { mercator: true, geographic: true }],
    ['line', { lineLength: 0 }],
  ];
  it('accepts a whole local scan with the publisher’s class 2', () => expect(groundCompareRefusal(ok)).toBeNull());
  it.each(cases)('%s', (reason, over) => {
    expect(groundCompareRefusal({ ...ok, ...over })).toBe(reason);
    expect(GROUND_COMPARE_REASONS[reason]).toMatch(/^Ground comparison unavailable: .+\.$/);
  });
});

const METRE_CRS = { kind: 'projected', name: 'EPSG', linearUnit: 'metre', linearUnitToMetres: 1 };
const DEPTH_CRS = { kind: 'projected', name: 'UTM 12N', epsg: 26912, linearUnit: 'metre', linearUnitToMetres: 1, verticalEpsg: 6357, verticalDatum: 'NAVD88 depth', verticalAxisDown: true };

/** One scan on a real seam, the section read as the dock reads it. */
function rig(crs: unknown = null) {
  const xyz = lattice((x) => (x > 8 && x < 12 ? 5 : 0), 0.4);
  const n = xyz.length / 3;
  const classification = Uint8Array.from({ length: n }, (_, i) => (xyz[i * 3]! > 14 ? 6 : 2));
  const classificationFlags = new Uint8Array(n);
  classificationFlags[n >> 1] = 4; // Withheld
  const layer = {
    id: 'layer-1', displayName: 'tile.laz', positions: xyz, bounds: null, channels: { classification, classificationFlags },
    mesh: { visible: true }, locked: false, compatibility: 'compatible', mounted: true, placement: null,
  };
  const seam = createProfileSectionSeam({
    layers: () => [layer as unknown as ProfileSeamLayer], residentNodes: () => [], streamingMayCombine: () => true,
    worldUp: () => [0, 0, 1], streamingCoverage: () => null,
  });
  const cloud = cloudFacts({ pointCount: n, classification, classificationFlags, classificationProvenance: 'source' });
  const state = {
    epoch: 0, vertical: 1, metres: 1, crs, refused: false, reads: 0, cloud: null as unknown, layer, corridor: 1,
  };
  const m = { id: 'p1', kind: 'profile', points: [[0, 0, 0], [20, 0, 0]] };
  const ports = {
    measure: () => ({
      getMeasurements: () => [m], getSummaries: () => [{ id: 'p1', name: 'Profile 1', kind: 'profile', profileChart: [{}, {}], profileDatumKnown: true, value: '20 m' }],
      unitFrameOf: () => ({ geographic: false, verticalUnitKnown: true, verticalUnitToMetres: state.vertical, verticalUnitInvalid: false, verticalRefused: state.refused, up: [0, 0, 1] }),
      profileCorridorOf: () => state.corridor, sceneOrigin: [500, 600, 100], elevationDatum: 100, unitSystem: 'metric',
    }),
    source: () => ({ crs: null, verticalDatum: null, scanName: 'tile' }),
    layers: () => ({ clouds: () => ['v1'], cloud: () => state.cloud ?? cloud, stableIdFor: () => 'layer-1' }),
    classificationEpoch: () => state.epoch,
    returnReaders: () => (kind: 'static' | 'resident', id: string) => {
      const read = seam.returnReaders()(kind, id);
      return typeof read === 'string' ? read : (i: number, out: Float64Array) => { state.reads++; return read(i, out); };
    },
    crs: () => state.crs,
    metresPerUnit: () => state.metres,
  } as unknown as ProfileReturnsPorts;
  const before = beginReturnsSection(ports, 'p1');
  const section = sectionOnDatum(seam.section({ a: [0, 0, 0], b: [20, 0, 0], corridorWidth: 1 })!, 100);
  const snapshot = finishReturnsSection(ports, 'p1', before, '2026-11-24T00:00:00.000Z');
  let seen: GroundComparisonRequest | null = null;
  const compare = (over: object = {}) => compareSectionGround(ports, {
    id: 'p1', section, snapshot, signal: new AbortController().signal,
    run: async (r) => { seen = r; return compareGroundMethods(r); },
    ...over,
  });
  return { ports, section, snapshot, state, classification, xyz, compare, seen: () => seen, m, cloud, seam, stale: () => groundCompareStale(ports, { id: 'p1', section, snapshot }) };
}

const CANVAS = { width: 0, height: 0, clientWidth: 0, clientHeight: 0, getContext: () => null };

describe('compareSectionGround', () => {
  it('compares on the section’s heights, leaves Withheld out of both, and never writes the labels or points', async () => {
    const r = rig();
    const labels = r.classification.slice();
    const positions = r.xyz.slice();
    const c = (await r.compare())!;
    expect(r.classification).toEqual(labels);
    expect(r.xyz).toEqual(positions);
    expect(c.withheldExcluded).toBe(1);
    expect(c.returns).toBe(r.xyz.length / 3 - 1);
    expect(r.seen()!.publisherGround.length).toBe(c.returns);
    const i = c.chainage.findIndex((x) => x > 4);
    expect(c.publisher[i]).toBeCloseTo(100, 4);
    expect(groundReadingAt(c, c.chainage[i]!)).toBe('OLV minus publisher 0.00 m');
    expect(groundReadingAt(c, 10)).toBe(ONLY_PUBLISHER);
    expect(groundReadingAt(c, 18)).toBe(ONLY_OLV);
  });

  it('refuses labels edited since the section was read', async () => {
    const r = rig();
    r.state.epoch = 1;
    await expect(r.compare()).rejects.toThrow(GROUND_COMPARE_REASONS.derived);
  });

  const changes: [string, (r: ReturnType<typeof rig>) => void, GroundCompareReason][] = [
    ['an edit', (r) => { r.state.epoch = 1; }, 'derived'],
    ['an edit and its undo', (r) => { r.state.epoch = 2; }, 'derived'],
    ['the vertical unit', (r) => { r.state.vertical = 0.3048; }, 'moved'],
    ['the horizontal unit', (r) => { r.state.metres = 0.3048; }, 'moved'],
    ['the line', (r) => { r.m.points = [[0, 0, 0], [21, 0, 0]]; }, 'moved'],
    ['the corridor', (r) => { r.state.corridor = 2; }, 'moved'],
    ['the source', (r) => { r.state.cloud = { ...r.cloud }; }, 'closed'],
    ['the placement', (r) => { r.state.layer.placement = { sourceToProject: [3, 0, 0] } as never; }, 'moved'],
    ['a depth axis', (r) => { r.state.refused = true; r.state.crs = DEPTH_CRS; }, 'depth'],
  ];
  it.each(changes)('drops the result when %s changes while the filter runs, and when it is shown', async (_, change, why) => {
    const r = rig();
    await expect(r.compare({ run: async (q: GroundComparisonRequest) => { change(r); return compareGroundMethods(q); } }))
      .rejects.toThrow(GROUND_COMPARE_REASONS[why]);
    const shown = rig();
    expect(await shown.compare()).not.toBeNull();
    expect(shown.stale()).toBeNull();
    change(shown);
    expect(shown.stale()).toBe(GROUND_COMPARE_REASONS[why]);
  });

  it.each([3857, 3395])('refuses a scan in EPSG:%i, whose lengths are not ground lengths', async (epsg) => {
    const r = rig({ ...METRE_CRS, epsg });
    await expect(r.compare()).rejects.toThrow(GROUND_COMPARE_REASONS.mercator);
  });

  it('does not write a comparison that changed while the files were made', async () => {
    const r = rig();
    const c = (await r.compare())!;
    const plot = prepareWorkbenchSection({ section: r.section, canvas: CANVAS, groundComparison: c, horizontalUnit: { axis: 'm', value: 'm', scale: 1 }, verticalUnit: { axis: 'm', value: 'm', scale: 1 } });
    const files: Blob[] = [];
    await expect(exportProfileReturns(r.ports, {
      id: 'p1', plot, snapshot: r.snapshot, groundComparison: c, groundStale: () => 'the ground comparison changed while the files were being made.',
      digestOf: async () => ({ sha256: 'ab'.repeat(32), note: null }), download: (b) => files.push(b),
    })).rejects.toThrow('Not exported: the ground comparison changed');
    expect(files).toEqual([]);
  });

  it('refuses a positive-down frame before it reads a return', async () => {
    const r = rig();
    r.state.crs = DEPTH_CRS;
    const before = finishReturnsSection(r.ports, 'p1', beginReturnsSection(r.ports, 'p1'), '');
    r.state.reads = 0;
    await expect(r.compare({ snapshot: before })).rejects.toThrow(/depth-positive-down/);
    expect(r.state.reads).toBe(0);
  });

  it('agrees with every return read one by one, and a repeat reads only the blocks near the line', async () => {
    const r = rig();
    r.state.reads = 0;
    const first = (await r.compare())!;
    const firstReads = r.state.reads;
    r.state.reads = 0;
    const again = (await r.compare())!;
    expect(again).toEqual(first);
    const n = r.xyz.length / 3;
    expect(firstReads).toBeLessThanOrEqual(n * 3 + 20);
    expect(r.state.reads).toBeLessThanOrEqual(firstReads - n);
    // What the gather must hold: every return in the margin box, in file order.
    const want: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i === n >> 1) continue;
      if (Math.abs(r.xyz[i * 3 + 1]!) <= first.margin && r.xyz[i * 3]! >= -first.margin && r.xyz[i * 3]! <= 20 + first.margin) want.push(r.xyz[i * 3]!);
    }
    expect(first.returns).toBe(want.length);
    expect(Array.from(r.seen()!.xyz.filter((_, k) => k % 3 === 0))).toEqual(want);
  });

  it('a scan placed elsewhere is not read through its old bounds', async () => {
    const r = rig();
    const before = (await r.compare())!;
    r.state.layer.placement = { sourceToProject: [0, 4, 1] } as never;
    const snap = finishReturnsSection(r.ports, 'p1', beginReturnsSection(r.ports, 'p1'), '');
    const section = sectionOnDatum(r.seam.section({ a: [0, 0, 0], b: [20, 0, 0], corridorWidth: 1 })!, 100);
    const after = (await r.compare({ section, snapshot: snap }))!;
    expect(after.publisher[0]! - before.publisher[0]!).toBeCloseTo(1, 4);
  });

  it('refuses more returns than it can hold, and stops when cancelled', async () => {
    const r = rig();
    await expect(r.compare({ maxReturns: 10 })).rejects.toBeInstanceOf(GroundCompareRefusal);
    const stop = new AbortController();
    stop.abort();
    await expect(r.compare({ signal: stop.signal })).resolves.toBeNull();
  });

  it('puts the same figures in the rows, the image and the returns ZIP, with the provider', async () => {
    const r = rig();
    bindSource([...r.snapshot.clouds.values()][0]!, null, [{ requiredCredit: 'Contains IGN LiDAR HD data', provider: 'IGN', survey: 'LiDAR HD', tile: null, period: null, source: 'https://example.test/t', terms: 'open', termsUrl: null }]);
    const c = (await r.compare())!;
    const plot = prepareWorkbenchSection({ section: r.section, canvas: CANVAS, groundComparison: c, horizontalUnit: METRES, verticalUnit: METRES });
    expect(plot.view.detail.slice(0, 3)).toEqual(groundComparisonRows(c).slice(0, 3));
    const ctx = new Proxy({}, { get: () => () => {}, set: () => true }) as unknown as ProfileImageContext;
    const size = { width: 1600, height: 900, devicePixelRatio: 1 };
    const bare = prepareWorkbenchSection({ section: r.section, canvas: CANVAS }).imageRequest({ ctx, setBackingSize: () => {} }, size, { name: 'P', generatedAt: null });
    const image = composeProfileSectionImage(plot.imageRequest({ ctx, setBackingSize: () => {} }, size, { name: 'P', generatedAt: null }));
    const text = image.texts.join(' ');
    expect(text).toContain(`OLV minus publisher: ${groundComparisonRows(c)[0]!.value}`);
    expect(text).toContain('Provider: Contains IGN LiDAR HD data');
    expect(text).toContain('SMRF without class labels');
    expect(text).toContain(CANDIDATE_NOTE);
    // The drawn strip is not counted as returns.
    expect(image.drawnCount).toBe(composeProfileSectionImage(bare).drawnCount);

    const files: Blob[] = [];
    await exportProfileReturns(r.ports, {
      id: 'p1', plot, snapshot: r.snapshot, groundComparison: c,
      digestOf: async () => ({ sha256: 'ab'.repeat(32), note: null }), download: (b) => files.push(b),
    });
    const zip = await files[0]!.text();
    expect(zip).toContain('-ground-comparison.csv');
    expect(zip).toContain(groundComparisonCsv(c));
    expect(zip).toContain(groundComparisonText(c));
  });
});

describe('the check that runs while a comparison is shown', () => {
  type Section = ReturnType<typeof rig>['section'];
  /** The section on its own copy of the slots, counting each slot read. */
  const counted = (s: Section, slot?: number) => {
    const slots = slot === undefined ? s.points.sourceSlot.slice() : s.points.sourceSlot.map(() => slot);
    const tally = { reads: 0 };
    const sourceSlot = new Proxy(slots, {
      get: (t, k) => { if (typeof k === 'string' && /^\d+$/.test(k)) tally.reads++; return Reflect.get(t, k); },
    });
    return { section: { ...s, points: { ...s.points, sourceSlot } } as Section, tally };
  };

  it('reads the section’s slots once across ticks, and again for a new section', () => {
    const r = rig();
    const stale = (section: Section) => groundCompareStale(r.ports, { id: 'p1', section, snapshot: r.snapshot });
    const a = counted(r.section);
    expect(stale(a.section)).toBeNull();
    expect(a.tally.reads).toBe(r.section.points.count);
    for (let tick = 0; tick < 5; tick++) expect(stale(a.section)).toBeNull();
    expect(a.tally.reads).toBe(r.section.points.count);
    // A new section is read again, and what it says counts.
    const b = counted(r.section);
    expect(stale(b.section)).toBeNull();
    expect(b.tally.reads).toBe(r.section.points.count);
    const elsewhere = counted(r.section, 99);
    expect(stale(elsewhere.section)).toBe(GROUND_COMPARE_REASONS.empty);
    expect(elsewhere.tally.reads).toBe(r.section.points.count);
    expect(stale(a.section)).toBeNull();
    expect(a.tally.reads).toBe(r.section.points.count);
  });

  it('still drops the comparison when the scan changes under a section it has read', () => {
    const r = rig();
    const a = counted(r.section);
    const stale = () => groundCompareStale(r.ports, { id: 'p1', section: a.section, snapshot: r.snapshot });
    expect(stale()).toBeNull();
    r.state.cloud = { ...r.cloud };
    expect(stale()).toBe(GROUND_COMPARE_REASONS.closed);
  });
});
