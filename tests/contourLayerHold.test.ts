/**
 * contourLayerHold.test.ts
 *
 * The contour layer follows the terrain result it was drawn from: hidden in 3D
 * while that result is not current on the active scan (its clip or classes
 * changed, or another scan is active), whichever order the scan switch and the
 * clip change come in, and shown again as the user left it once the result is
 * current. The Results row uses the same test. While held, the controls and a
 * saved session carry the user's choice, and the controls say why the lines
 * are not drawn. With two analysed scans there is one contour layer, the one
 * drawn, so every control and row addresses it. A layer whose receipt is still
 * loading when its scan is edited or closed is not drawn.
 *
 * The runs go through the real runner; the panel's freshness and the Analyse
 * workspace's surface signal are modelled as the app computes them.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTerrainAnalysisRunner, CONTOUR_HELD_NOTE } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { announceTerrainSurfaces, resetResultSignalsForTest, restateLabRuns } from '../src/app/results/resultSignals';
import { contourSource, type ContourReader, type TerrainReader } from '../src/app/results/resultsIndex';
import { overlayRegistry } from '../src/app/overlayRegistry';
import type { ContourLayerControls } from '../src/ui/contourLayerCard';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { ScientificReceipt } from '../src/science/scientificReceipt';

/** Holds the receipt of a contour layer back while `on`. */
const receipts = vi.hoisted(() => ({ on: false, asked: false, resume: () => {}, last: null as ScientificReceipt | null }));
vi.mock('../src/lazyChunks', async (original) => ({
  ...(await original<typeof import('../src/lazyChunks')>()),
  loadDerivedLayerReceipt: async () => {
    if (receipts.on) await new Promise<void>((resolve) => { receipts.resume = resolve; receipts.asked = true; });
    const real = await import('../src/science/derivedLayerReceipt');
    return { ...real, buildDerivedLayerReceipt: (args: Parameters<typeof real.buildDerivedLayerReceipt>[0]) => (receipts.last = real.buildDerivedLayerReceipt(args)) };
  },
}));

vi.mock('../src/ui/DerivedLayersList', () => ({
  createDerivedLayersList: () => ({ element: {} }),
}));

/** A tilted plane: 100.00 m to 100.16 m, so a 0.05 m interval draws lines. */
function plane(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) pts.push(x, y, 100 + 0.008 * x);
  return Float32Array.from(pts);
}

async function analysed() {
  clearTerrainCoreCache();
  const positions = plane();
  // What the panel's freshness reads: the active scan, the scan the result ran
  // on, and the clip now against the clip the run read.
  const s = { edited: false, active: 'scan-a', analysed: 'scan-a', clipNow: 'off', clipRun: 'off', result: {} as object, open: ['scan-a', 'scan-b'] };
  const foreign = (): boolean => s.active !== s.analysed;
  const stale = (): boolean => !foreign() && (s.edited || s.clipNow !== s.clipRun);
  const controls: (ContourLayerControls | null)[] = [];
  const viewer = {
    gatherTerrainPositions: () => ({
      positions, classification: undefined, groundIsDerived: false, residentOnly: false,
      sampled: false, totalPoints: positions.length / 3, sourceUpAxis: 'z' as const,
    }),
    clouds: () => s.open,
    getCloud: (id: string) => (s.open.includes(id) ? { sourceFormat: 'las', sourceOrigin: [0, 0, 0], bounds: () => ({ min: [0, 0, 100], max: [20, 20, 100.16] }) } : undefined),
    layerProjectOffset: () => null,
    streamingCloud: null,
    derivedLayerHost: () => ({ add: () => {}, remove: () => {}, requestFrame: () => {} }),
  } as unknown as Viewer;
  const panel = {
    resultRef: () => ({ scanId: s.analysed, fresh: !foreign() && !stale(), result: s.result }),
    runIsForOtherScan: foreign,
    // As the panel: null when current, and null while another scan is active.
    runStaleReason: () => (stale() ? 'The clip box changed since this run.' : null),
    isVisible: () => true, setBusy: () => {}, setStatus: () => {}, update: () => {},
    setContourFrame: () => {}, setDerivedLayersList: () => {}, syncContourVisible: () => {},
    setContourLayerControls: (c: ContourLayerControls | null) => { controls.push(c); },
  } as unknown as AnalysePanel;
  const runner = createTerrainAnalysisRunner({
    getViewer: () => viewer,
    getAnalysePanel: () => panel,
    getActiveId: () => s.active,
    crsService: { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService,
  });
  const run = async (): Promise<void> => {
    const shown = controls.length;
    s.analysed = s.active;
    s.clipRun = s.clipNow;
    s.result = {};
    await runner.run(0.05);
    await vi.waitFor(() => expect(controls.length).toBeGreaterThan(shown), { timeout: 20_000 });
    restateLabRuns();
  };
  // The Analyse workspace's signal: the held grid, and the same grid while it is current.
  announceTerrainSurfaces(() => ({ held: s.result, current: foreign() || stale() ? null : s.result }));
  if (receipts.on) {
    await runner.run(0.05);
    await vi.waitFor(() => expect(receipts.asked).toBe(true), { timeout: 20_000 });
  } else await run();
  /** Change the state, then tell the readers, as the workspace does. */
  const step = (patch: Partial<typeof s>): void => { Object.assign(s, patch); restateLabRuns(); };
  const terrain: TerrainReader = { resultRef: panel.resultRef, subscribeResult: () => () => {} } as unknown as TerrainReader;
  const rows = () => contourSource(() => runner as unknown as ContourReader, () => ['scan-a', 'scan-b'], () => terrain).list();
  const entry = () => overlayRegistry.available().find((e) => e.id === 'contours');
  return { runner, controls, step, run, rows, entry, s };
}

describe('the contour layer while its terrain result is not current', { timeout: 120_000 }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    resetResultSignalsForTest();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { warnSpy.mockRestore(); Object.assign(receipts, { on: false, asked: false, last: null }); });

  it('is hidden while another scan is active, and the Contours row agrees', async () => {
    const { runner, step, rows } = await analysed();
    const layers = runner.getContourLayers()!;
    expect(layers.layerFor('scan-a')!.visible).toBe(true);
    step({ active: 'scan-b' });
    expect(layers.layerFor('scan-a')!.visible).toBe(false);
    expect(rows()).toMatchObject([{ id: 'contours:scan-a', status: 'stale' }]);
    step({ active: 'scan-a' });
    expect(layers.layerFor('scan-a')!.visible).toBe(true);
    expect(rows()).toMatchObject([{ id: 'contours:scan-a', status: 'ready' }]);
  });

  it('stays hidden when the clip changed while another scan was active', async () => {
    const { runner, step, rows } = await analysed();
    const layers = runner.getContourLayers()!;
    step({ active: 'scan-b' });
    step({ clipNow: 'on' });
    step({ active: 'scan-a' });
    expect(layers.layerFor('scan-a')!.visible).toBe(false);
    expect(rows()[0]!.status).toBe('stale');
    // Mirror order: the clip is put back while another scan is active.
    step({ active: 'scan-b' });
    step({ clipNow: 'off' });
    expect(layers.layerFor('scan-a')!.visible).toBe(false);
    step({ active: 'scan-a' });
    expect(layers.layerFor('scan-a')!.visible).toBe(true);
  });

  it('keeps the user choice in the controls and the saved session, and says why the lines are not drawn', async () => {
    const { runner, controls, step, entry } = await analysed();
    const layers = runner.getContourLayers()!;
    step({ clipNow: 'on' });
    expect(layers.layerFor('scan-a')!.visible).toBe(false);
    expect(entry()!.get()).toBe(true);
    expect(entry()!.note?.()).toBe(CONTOUR_HELD_NOTE);
    expect(overlayRegistry.snapshot().contours).toBe(true);
    const card = controls.at(-1)!;
    expect(card.heldNote?.()).toBe(CONTOUR_HELD_NOTE);
    // A press while held moves the switch to the new choice; the lines stay hidden.
    expect(card.onVisible(false)).toBe(false);
    expect(entry()!.get()).toBe(false);
    expect(overlayRegistry.snapshot().contours).toBe(false);
    expect(card.onVisible(true)).toBe(true);
    expect(layers.layerFor('scan-a')!.visible).toBe(false);
    // The Created layers box, likewise.
    entry()!.set(false);
    expect(entry()!.get()).toBe(false);
    expect(layers.layerFor('scan-a')!.visible).toBe(false);
    // Current again: the choice applies, and the note goes.
    step({ clipNow: 'off' });
    expect(layers.layerFor('scan-a')!.visible).toBe(false);
    expect(entry()!.note?.()).toBeNull();
    expect(card.heldNote?.()).toBeNull();
    entry()!.set(true);
    expect(layers.layerFor('scan-a')!.visible).toBe(true);
  });

  it('ends the layer, its controls and its Created layers box when the analysed scan is removed and another stays open', async () => {
    const { runner, controls, step, rows, entry } = await analysed();
    const layers = runner.getContourLayers()!;
    // The active scan is removed: the survivor becomes active.
    step({ open: ['scan-b'], active: 'scan-b' });
    expect(layers.layerFor('scan-a')).toBeUndefined();
    expect(controls.at(-1)).toBeNull();
    expect(entry()).toBeUndefined();
    expect(rows()).toEqual([]);
  });

  it('a held layer whose scan is removed while another is active is not offered, and goes on release', async () => {
    const { runner, controls, step, entry } = await analysed();
    const layers = runner.getContourLayers()!;
    step({ active: 'scan-b' });
    expect(entry()!.note?.()).toBe(CONTOUR_HELD_NOTE);
    // Removing a scan that is not active moves no terrain signal.
    step({ open: ['scan-b'] });
    expect(entry()).toBeUndefined();
    runner.releaseClosedScanLayers();
    expect(layers.layerFor('scan-a')).toBeUndefined();
    expect(controls.at(-1)).toBeNull();
  });

  it('removing the analysed scan while another is active ends the layer and redraws the Created layers box, in the shell order', async () => {
    const { runner, controls, step, rows, entry, s } = await analysed();
    const layers = runner.getContourLayers()!;
    step({ active: 'scan-b' });
    let redraws = 0;
    const off = overlayRegistry.onChange(() => { redraws++; });
    // As removeCloud: viewer.removeCloud, then scans.clearIf (a scan that is
    // not active: no signal), then the release.
    s.open = ['scan-b'];
    restateLabRuns();
    expect(layers.layerFor('scan-a')).toBeDefined();
    runner.releaseClosedScanLayers();
    off();
    expect(layers.layerFor('scan-a')).toBeUndefined();
    expect(controls.at(-1)).toBeNull();
    expect(entry()).toBeUndefined();
    expect(rows()).toEqual([]);
    expect(redraws).toBeGreaterThan(0);
  });

  it('removeCloud releases a closed scan\'s contour layer whenever scans stay open', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    const start = main.indexOf('function removeCloud(id: string): void {');
    expect(start).toBeGreaterThan(-1);
    const body = main.slice(start, main.indexOf('\n}\n', start));
    const removed = body.indexOf('viewer.removeCloud(id)');
    const active = body.indexOf('scans.clearIf(id)');
    const release = body.indexOf('terrainRunner.releaseClosedScanLayers()');
    expect(removed).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(active);
    expect(active).toBeGreaterThan(removed);
    // In the branch that keeps scans open, not the empty-state reset.
    expect(release).toBeGreaterThan(body.indexOf('else {'));
  });

  it('two analysed scans keep one contour layer, the drawn one, and every control addresses it', async () => {
    const { runner, controls, step, run, rows, entry } = await analysed();
    step({ active: 'scan-b' });
    await run();
    const layers = runner.getContourLayers()!;
    expect(layers.layerFor('scan-a')).toBeUndefined();
    expect(layers.layerFor('scan-b')!.visible).toBe(true);
    expect(rows().map((r) => r.id)).toEqual(['contours:scan-b']);
    entry()!.set(false);
    expect(layers.layerFor('scan-b')!.visible).toBe(false);
    expect(controls.at(-1)!.onVisible(true)).toBe(true);
    expect(layers.layerFor('scan-b')!.visible).toBe(true);
    expect(entry()!.get()).toBe(true);
  });

  it.each(['classes edited', 'every scan closed', 'the scan closed', 'no change'])('while its receipt loads: %s', async (event) => {
    receipts.on = true;
    const { runner, controls, s } = await analysed();
    if (event === 'classes edited') {
      runner.abortAndClearCache({ editedScan: 'scan-a', keepResult: false });
      s.edited = true;
    } else if (event === 'every scan closed') {
      s.open = [];
      runner.abortAndClearCache();
    } else if (event === 'the scan closed') {
      Object.assign(s, { open: ['scan-b'], active: 'scan-b' });
      runner.releaseClosedScanLayers();
    }
    receipts.resume();
    await vi.waitFor(() => expect(receipts.last).not.toBeNull(), { timeout: 10_000 });
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    const layer = runner.getContourLayers()?.layerFor('scan-a');
    if (event === 'no change') {
      expect(layer?.provenanceDigest).toBe(receipts.last!.digest);
      expect(layer?.evidenceExploratory).toBe(receipts.last!.evidenceGrade === 'exploratory');
    } else {
      expect(layer).toBeUndefined();
      expect(controls.at(-1) ?? null).toBeNull();
    }
  });
});
