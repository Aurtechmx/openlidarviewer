/**
 * combinedGroundProducer.test.ts: terrain combined from several scans calls
 * its ground the producer's only when every scan that gives ground (class 2)
 * holds the producer's classes as delivered. One tile edited by hand, of
 * unknown origin or derived beside an intact tile makes the ground derived,
 * and the Analyse panel then does not read it as provided by the file,
 * whichever tile is active.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { PointCloud } from '../src/model/PointCloud';
import { addGatherGround, gatherGroundIsDerived } from '../src/render/integrableClouds';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { LaunchFrameContext } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { Viewer } from '../src/render/Viewer';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { makeClipBox } from '../src/render/clip/clipBox';

beforeAll(() => installAnalysePanelDom({ ns: true }));

const tile = (codes: number[], mark?: { state: 'source' | 'derived' | 'cleared'; edited?: boolean; originUnknown?: boolean }): PointCloud => new PointCloud({
  positions: new Float32Array(codes.length * 3).map((_, i) => i),
  origin: [0, 0, 0],
  classification: Uint8Array.from(codes),
  sourceFormat: 'las',
  name: 'tile.las',
  ...(mark ? { classMark: { frame: 0, ...mark } } : {}),
});
const intact = (): PointCloud => tile([2, 2, 1, 6]);
const edited = (): PointCloud => { const t = tile([2, 2, 1, 6]); t.classHandEdits = true; return t; };

/** The gather's verdict over these tiles, in the order the gather walks them. */
function derived(...tiles: PointCloud[]): { groundIsDerived: boolean; nonProducerGround: boolean } {
  const ground = { producer: false, other: false };
  for (const t of tiles) addGatherGround(ground, t, t.classification);
  return { groundIsDerived: gatherGroundIsDerived(ground), nonProducerGround: ground.other };
}

describe('combined terrain ground from several scans', () => {
  it('two intact tiles give the producer ground', () => {
    expect(derived(intact(), intact())).toEqual({ groundIsDerived: false, nonProducerGround: false });
  });

  it('a hand-edited tile beside an intact one makes the ground derived, in either order', () => {
    expect(derived(edited(), intact())).toEqual({ groundIsDerived: true, nonProducerGround: true });
    expect(derived(intact(), edited())).toEqual({ groundIsDerived: true, nonProducerGround: true });
  });

  it('edits an earlier session recorded, unknown origin and derived codes do the same', () => {
    expect(derived(intact(), tile([2, 1], { state: 'source', edited: true })).groundIsDerived).toBe(true);
    expect(derived(intact(), tile([2, 1], { state: 'source', originUnknown: true })).groundIsDerived).toBe(true);
    expect(derived(intact(), tile([2, 1], { state: 'derived' })).groundIsDerived).toBe(true);
  });

  it('a tile with no class 2 neither gives nor blocks producer ground', () => {
    const noGround = tile([0, 0, 0]);
    noGround.classHandEdits = true;
    expect(derived(intact(), noGround).groundIsDerived).toBe(false);
    expect(derived(noGround).groundIsDerived).toBe(true);
  });

  it('the viewer gather reads every static source through these rules', () => {
    const viewer = readFileSync('src/render/Viewer.ts', 'utf8');
    const gather = readFileSync('src/render/terrainGather.ts', 'utf8');
    expect(viewer).toContain('classEpoch: (id) => this._classEpochs.current(id),');
    expect(gather).toContain('ground.push({ cloud, cls, id, epoch: scene.classEpoch(id) });');
    expect(gather).toContain('...gatherGroundFacts(ground, clipGround),');
    expect(readFileSync('src/app/terrainAnalysisRunner.ts', 'utf8')).toContain('...(gathered.nonProducerGround ? { nonProducerGround: true } : {}),');
  });
});

/**
 * Two tiles side by side: an intact one at x 0..3 and a hand-edited one at
 * x 100..103 whose class 2 points sit at y = 50 and whose other points sit at
 * y = 0, so a box can keep its other points and leave out its ground.
 */
function sideBySide() {
  const at = (x0: number, groundY: number) =>
    Float32Array.from([0, 1, 2, 3].flatMap((i) => [x0 + i, i < 2 ? groundY : 0, 0]));
  const a = new PointCloud({ positions: at(0, 0), origin: [0, 0, 0], classification: Uint8Array.from([2, 2, 1, 6]), sourceFormat: 'las', name: 'a.las' });
  const b = new PointCloud({ positions: at(100, 50), origin: [0, 0, 0], classification: Uint8Array.from([2, 2, 1, 6]), sourceFormat: 'las', name: 'b.las' });
  b.classHandEdits = true;
  return { a, b };
}

/** The shipped gather over a fake `this` holding both tiles and an optional clip. */
function gatherWith(box: { min: [number, number, number]; max: [number, number, number] } | null, maxPoints?: number) {
  const { a, b } = sideBySide();
  const entry = (cloud: PointCloud) => ({ cloud, mesh: { visible: true }, locked: false });
  const v = Object.assign(Object.create(Viewer.prototype) as object, {
    _clouds: new Map([['a', entry(a)], ['b', entry(b)]]),
    _clip: box ? { ...makeClipBox(box), enabled: true } : null,
    _streamingMayCombine: () => false,
    _streamingPickData: new Map(),
    _classEpochs: new ClassificationEpochs(),
    profileSeam: { fullyResident: () => true },
    _exportCrsResolver: null,
  }) as unknown as Viewer;
  const g = v.gatherTerrainPositions(maxPoints)!;
  return { groundIsDerived: g.groundIsDerived, nonProducerGround: g.nonProducerGround, gathered: g };
}

describe('combined ground under a clip box', () => {
  const pick = ({ groundIsDerived, nonProducerGround }: { groundIsDerived: boolean; nonProducerGround?: boolean }) => ({ groundIsDerived, nonProducerGround });

  it('a clip that leaves out the edited tile gives the producer ground', () => {
    expect(pick(gatherWith({ min: [-1, -1, -1], max: [5, 60, 1] }))).toEqual({ groundIsDerived: false, nonProducerGround: false });
  });

  it('a clip that keeps both tiles gives derived ground', () => {
    expect(pick(gatherWith({ min: [-1, -1, -1], max: [110, 60, 1] }))).toEqual({ groundIsDerived: true, nonProducerGround: true });
  });

  it('no clip gives derived ground', () => {
    expect(pick(gatherWith(null))).toEqual({ groundIsDerived: true, nonProducerGround: true });
  });

  it('a clip that keeps only the edited tile\'s other classes gives the producer ground', () => {
    const run = gatherWith({ min: [-1, -1, -1], max: [110, 1, 1] });
    expect(run.gathered.positions.length / 3).toBe(6);
    expect(pick(run)).toEqual({ groundIsDerived: false, nonProducerGround: false });
  });

  it('a stride that skips the edited tile\'s ground still counts it', () => {
    // Eight kept points, budget three: a stride of three samples none of the
    // edited tile's class 2 points, which the clip still keeps.
    const run = gatherWith({ min: [-1, -1, -1], max: [110, 60, 1] }, 3);
    expect(run.gathered.sampled).toBe(true);
    expect([...run.gathered.positions].filter((_, i) => i % 3 === 0)).toEqual([0, 3, 102]);
    expect(pick(run)).toEqual({ groundIsDerived: true, nonProducerGround: true });
  });

  it('the Analyse Classification row follows the clipped answer', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const active = sideBySide().a;
    const panel = new AnalysePanel({ getActiveScanId: () => 'a', getFeatureCloud: () => active });
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
    panel.update(analyseContours(pts, { cellSizeM: 2, crs: 'EPSG:32610', classification: new Uint8Array(pts.length).fill(2) }));
    const root = panel.element as unknown as FakeEl;
    const row = (): string =>
      root.findByClass('olv-fit-row').find((r) => r.textContent.includes('Classification'))!.findByClass('olv-fit-sum')[0]!.textContent;
    const frameOf = (g: { groundIsDerived: boolean; nonProducerGround?: boolean }) =>
      ({ streaming: false, crsProjected: true, groundIsDerived: g.groundIsDerived, ...(g.nonProducerGround ? { nonProducerGround: true } : {}) }) as unknown as LaunchFrameContext;
    panel.setContourFrame(frameOf(gatherWith({ min: [-1, -1, -1], max: [5, 60, 1] })));
    expect(row()).toMatch(/^Classified ground present/);
    panel.setContourFrame(frameOf(gatherWith({ min: [-1, -1, -1], max: [110, 60, 1] })));
    expect(row()).toBe('No ground classification: ground was derived, not provided.');
  });

  it('the run reports whose ground it used, and the row follows it over the active scan', async () => {
    expect(gatherWith({ min: [-1, -1, -1], max: [5, 60, 1] }).gathered.groundFromProducer).toBe(true);
    expect(gatherWith({ min: [-1, -1, -1], max: [110, 60, 1] }).gathered.groundFromProducer).toBe(false);
    expect(gatherWith({ min: [-1, -1, -1], max: [110, 1, 1] }).gathered.groundFromProducer).toBe(true); // only tile a's ground is kept
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const active = sideBySide().b; // the hand-edited tile is the active scan
    const panel = new AnalysePanel({ getActiveScanId: () => 'b', getFeatureCloud: () => active });
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
    panel.update(analyseContours(pts, { cellSizeM: 2, crs: 'EPSG:32610', classification: new Uint8Array(pts.length).fill(2) }));
    const root = panel.element as unknown as FakeEl;
    const row = (): string =>
      root.findByClass('olv-fit-row').find((r) => r.textContent.includes('Classification'))!.findByClass('olv-fit-sum')[0]!.textContent;
    const g = gatherWith({ min: [-1, -1, -1], max: [5, 60, 1] }).gathered;
    panel.setContourFrame({ streaming: false, crsProjected: true, groundIsDerived: g.groundIsDerived, groundFromProducer: g.groundFromProducer } as unknown as LaunchFrameContext);
    expect(row()).toMatch(/^Classified ground present/);
  });
});

describe('the Analyse panel on combined ground', () => {
  function plane(): TerrainPoint[] {
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 30; x += 1) for (let y = 0; y <= 30; y += 1) pts.push({ x, y, z: 0.1 * x });
    return pts;
  }
  const classificationRow = (root: FakeEl): string =>
    root.findByClass('olv-fit-row').find((r) => r.textContent.includes('Classification'))!.findByClass('olv-fit-sum')[0]!.textContent;

  it('does not call the ground provided when another scan in the run gave non-producer ground', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const active = intact();
    const panel = new AnalysePanel({ getActiveScanId: () => 'b', getFeatureCloud: () => active });
    const pts = plane();
    panel.update(analyseContours(pts, { cellSizeM: 2, crs: 'EPSG:32610', classification: new Uint8Array(pts.length).fill(2) }));
    const root = panel.element as unknown as FakeEl;
    // The active tile alone is intact, and nothing says otherwise yet.
    expect(classificationRow(root)).toMatch(/^Classified ground present/);
    const frame = { streaming: false, crsProjected: true, groundIsDerived: true } as unknown as LaunchFrameContext;
    panel.setContourFrame({ ...frame, nonProducerGround: true });
    expect(classificationRow(root)).toBe('No ground classification: ground was derived, not provided.');
    // A run whose other scans are intact reads as before.
    panel.setContourFrame({ ...frame, groundIsDerived: false });
    expect(classificationRow(root)).toMatch(/^Classified ground present/);
  });
});
