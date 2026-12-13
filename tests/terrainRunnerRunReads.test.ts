/**
 * terrainRunnerRunReads.test.ts: the scans a terrain run read are recorded
 * from the moment the gather runs. Closing or hiding a scan while the surface
 * computes changes what is loaded when the result lands, but not what the run
 * read, so the export keeps that scan's name and its frame.
 *
 * Walks a small plane through the real pipeline on the main thread, as
 * terrainRunnerResultHook.test.ts does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { terrainExportAnchor, terrainRunReads } from '../src/app/projectFrame';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { scanFacts } from './helpers/terrainRunnerHarness';

function plane(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x <= 20; x += 1) for (let y = 0; y <= 20; y += 1) pts.push(x, y, 0.02 * x + 0.01 * y);
  return Float32Array.from(pts);
}

const bounds = () => ({ min: [0, 0, 0], max: [20, 20, 1] });
const west = { name: 'west.las', bounds, sourceOrigin: [0, 0, 0], pointCount: 441, declaredPointCount: 441, metadata: null };
const east = { name: 'east.las', bounds, sourceOrigin: [0, 0, 0], pointCount: 900, declaredPointCount: 900, metadata: null };

/**
 * West and east loaded, east active and hidden, so the gather reads west.
 * `afterGather` changes the loaded layers once the gather has run, as a user
 * closing or hiding a scan during the compute does.
 */
async function runWith(afterGather: (layers: Map<string, { cloud: typeof west; visible: boolean }>) => void) {
  const layers = new Map([['w', { cloud: west, visible: true }], ['e', { cloud: east, visible: false }]]);
  const viewer = {
    gatherTerrainPositions: () => {
      const g = { positions: plane(), classification: undefined, groundIsDerived: false, residentOnly: false, sampled: false, totalPoints: 441, sourceEpochs: { w: 0 } };
      queueMicrotask(() => afterGather(layers)); // once the gather has returned, before the result lands
      return g;
    },
    clouds: () => [...layers.keys()],
    getCloud: (id: string) => layers.get(id)?.cloud,
    gatherReads: (id: string) => layers.get(id)?.visible ?? false,
    // One origin only while every read layer is loaded and shown.
    terrainFrameIsSingleOrigin: (_a?: unknown, ids?: readonly string[]) => (ids ?? []).every((id) => layers.get(id)?.visible === true),
    layerProjectOffset: () => null,
    streamingCloud: null,
  } as unknown as Viewer;
  let landed: AnalyseContoursResult | null = null;
  const frames: { analysedBasis?: unknown }[] = [];
  await createTerrainAnalysisRunner({
    getViewer: () => viewer,
    getAnalysePanel: () => ({ isVisible: () => true, setBusy: () => {}, setStatus: () => {}, update: () => {}, setContourFrame: (f: { analysedBasis?: unknown }) => { frames.push(f); } }) as unknown as AnalysePanel,
    getActiveId: () => 'e',
    crsService: { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService,
    onResult: (r) => { landed = r; },
    getScanFacts: () => ({ ...scanFacts('full'), pointCount: 900 }),
  }).run();
  return { viewer, result: landed, frame: frames.at(-1) ?? null };
}

describe('terrain run reads are recorded when the gather runs', { timeout: 120_000 }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { clearTerrainCoreCache(); warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warnSpy.mockRestore());

  it('a read scan closed while the surface computes still names the export and keeps the anchor reason', async () => {
    const { viewer, result } = await runWith((layers) => layers.delete('w'));
    expect(result).not.toBeNull();
    expect(terrainRunReads(result)).toEqual({ ids: ['w'], names: ['west.las'], singleOrigin: true });
    expect(terrainExportAnchor(viewer as never, east, terrainRunReads(result))).toEqual({
      placed: false, sharedFrame: false, anchorNotAnalysed: true, anchorStep: 'reopen', analysedName: 'west.las',
    });
  });

  it('a read scan hidden while the surface computes is recorded as it was at the gather', async () => {
    const { result } = await runWith((layers) => { layers.get('w')!.visible = false; });
    expect(terrainRunReads(result)).toEqual({ ids: ['w'], names: ['west.las'], singleOrigin: true });
  });
  it('a read scan closed while the surface computes keeps the basis it had at the gather', async () => {
    const closed = await runWith((layers) => layers.delete('w'));
    clearTerrainCoreCache();
    const open = await runWith(() => {});
    expect(open.frame?.analysedBasis).toBeDefined();
    expect(closed.frame?.analysedBasis).toEqual(open.frame?.analysedBasis);
  });
});
