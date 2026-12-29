/** A contour layer whose receipt is still loading when its scan is edited or closed. */
import { it, expect, vi, afterEach } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { resetResultSignalsForTest } from '../src/app/results/resultSignals';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import type { ScientificReceipt } from '../src/science/scientificReceipt';
const pause = vi.hoisted(() => ({
  entered: false, loaded: false, resume: () => {}, receipt: null as ScientificReceipt | null,
}));
vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<typeof import('../src/lazyChunks')>()),
  loadDerivedLayerReceipt: async () => {
    await new Promise<void>(resolve => { pause.resume = resolve; pause.entered = true; });
    const real = await import('../src/science/derivedLayerReceipt');
    pause.loaded = true;
    return { ...real, buildDerivedLayerReceipt: (args: Parameters<typeof real.buildDerivedLayerReceipt>[0]) => {
      const receipt = real.buildDerivedLayerReceipt(args);
      pause.receipt = receipt;
      return receipt;
    }};
  },
}));
afterEach(() => {
  vi.restoreAllMocks();
  resetResultSignalsForTest();
  pause.entered = false;
  pause.loaded = false;
  pause.receipt = null;
});
import type { ContourLayerControls } from '../src/ui/contourLayerCard';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';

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
    runStaleReason: () => s.edited ? 'The classification changed.' : (stale() ? 'The clip box changed since this run.' : null),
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
  await runner.run(0.05);
  await vi.waitFor(() => expect(pause.entered).toBe(true), { timeout: 15_000 });
  return { runner, s, controls };
}

it.each(['classes edited', 'every scan closed', 'the scan closed', 'no change'])('contours on their way to the scene: %s', async mode => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { runner, s, controls } = await analysed();
  if (mode === 'classes edited') {
    runner.abortAndClearCache({ editedScan: 'scan-a', keepResult: false });
    s.edited = true;
  }
  if (mode === 'every scan closed') {
    s.open = [];
    runner.abortAndClearCache();
  }
  if (mode === 'the scan closed') {
    s.open = ['scan-b'];
    s.active = 'scan-b';
    runner.releaseClosedScanLayers();
  }
  pause.resume();
  await vi.waitFor(() => expect(pause.loaded).toBe(true), { timeout: 10_000 });
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  const layer = runner.getContourLayers()?.layerFor('scan-a');
  if (mode === 'no change') {
    expect(layer?.provenanceDigest).toBe(pause.receipt?.digest);
    expect(layer?.evidenceExploratory).toBe(pause.receipt?.evidenceGrade === 'exploratory');
  } else {
    expect(layer).toBeUndefined();
    expect(controls.at(-1) ?? null).toBeNull();
  }
}, 45_000);
