/**
 * terrainRunnerContourOverlayStream.test.ts
 *
 * A terrain run on a streamed scan draws its contours in the 3D scene, as a
 * run on a loaded scan does. A stream's resident nodes are render-local and
 * drawn where they are, and the gather returns them unmoved, so the contour
 * model is already in the scene's frame: it is placed with no offset.
 *
 * What the contours cover is what was analysed. While only some nodes are
 * resident the layer carries the terrain result's own sentence for that, and
 * loses it when the whole stream was analysed. Nothing is drawn for a scan
 * that is no longer open.
 *
 * The run goes through the real runner; the drawn line buffer is read back
 * from the host the overlay attaches to.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type * as THREE from 'three/webgpu';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { PARTIAL_STREAM_REASON } from '../src/terrain/contour/terrainAssessment';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel, ContourLayerControls } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';

vi.mock('../src/ui/DerivedLayersList', () => ({
  createDerivedLayersList: () => ({ element: {} }),
}));

/** A tilted plane well away from the origin in x and y, as render-local nodes of a tile are. */
const X0 = 140;
const Y0 = -60;
function plane(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x <= 20; x += 1) {
    for (let y = 0; y <= 20; y += 1) pts.push(X0 + x, Y0 + y, 3 + 0.025 * x);
  }
  return Float32Array.from(pts);
}

function fakeCrs(): CrsService {
  return { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService;
}

interface Drawn {
  readonly added: THREE.Object3D[];
  readonly controls: Array<ContourLayerControls | null>;
}

async function run(opts: { residentOnly: boolean; streamId?: string | null; activeId?: string }): Promise<Drawn> {
  clearTerrainCoreCache();
  const added: THREE.Object3D[] = [];
  const controls: Array<ContourLayerControls | null> = [];
  const positions = plane();
  const panel = {
    isVisible: () => true, setBusy: () => {}, setStatus: () => {}, update: () => {}, setContourFrame: () => {},
    setDerivedLayersList: () => {}, syncContourVisible: () => {}, setContourLayerControls: (c: ContourLayerControls | null) => { controls.push(c); },
  } as unknown as AnalysePanel;
  const streamId = opts.streamId === undefined ? 'stream-1' : opts.streamId;
  const viewer = {
    gatherTerrainPositions: () => ({
      positions, classification: undefined, groundIsDerived: true, residentOnly: opts.residentOnly, sampled: false,
      totalPoints: positions.length / 3, sourceUpAxis: 'z', verticalAxisHint: 'z',
    }),
    // A streamed scan is not in the loaded-scan registry.
    clouds: () => [],
    getCloud: () => undefined,
    layerProjectOffset: () => null,
    streamingCloud: streamId ? { id: streamId, name: 'tile.copc.laz', renderOrigin: [500000, 4100000, 0], sourcePointCount: 441, dataBounds: () => ({ min: [X0, Y0, 3], max: [X0 + 20, Y0 + 20, 3.5] }) } : null,
    derivedLayerHost: () => ({ add: (o: THREE.Object3D) => { added.push(o); }, remove: () => {}, requestFrame: () => {} }),
  } as unknown as Viewer;
  const runner = createTerrainAnalysisRunner({
    getViewer: () => viewer, getAnalysePanel: () => panel, getActiveId: () => opts.activeId ?? 'stream-1', crsService: fakeCrs(),
  });
  await runner.run(0.1);
  return { added, controls };
}

describe('contours in 3D on a streamed scan', { timeout: 120_000 }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warnSpy.mockRestore());

  it('draws the contours where the resident nodes are, with no offset', async () => {
    const { added } = await run({ residentOnly: true });
    await vi.waitFor(() => expect(added.length).toBeGreaterThan(0), { timeout: 20_000 });
    const lines = added[0] as THREE.LineSegments;
    // The object sits at the scene origin: the model is already render-local.
    expect([lines.position.x, lines.position.y, lines.position.z]).toEqual([0, 0, 0]);
    const attr = lines.geometry.getAttribute('position');
    expect(attr.count).toBeGreaterThan(0);
    for (let i = 0; i < attr.count; i++) {
      expect(attr.getX(i)).toBeGreaterThanOrEqual(X0 - 0.5);
      expect(attr.getX(i)).toBeLessThanOrEqual(X0 + 20.5);
      expect(attr.getY(i)).toBeGreaterThanOrEqual(Y0 - 0.5);
      expect(attr.getY(i)).toBeLessThanOrEqual(Y0 + 20.5);
      // Height on Z, between the plane's lowest and highest point.
      expect(attr.getZ(i)).toBeGreaterThanOrEqual(3 - 0.01);
      expect(attr.getZ(i)).toBeLessThanOrEqual(3.5 + 0.01);
    }
    // A contour of the plane z = 3 + 0.025 (x - X0) runs along y at one x: its height gives its x.
    const x = attr.getX(0);
    expect(attr.getZ(0)).toBeCloseTo(3 + 0.025 * (x - X0), 1);
  });

  it('says on the layer that only the streamed-in part was analysed, in the terrain result\'s own words', async () => {
    const { added, controls } = await run({ residentOnly: true });
    await vi.waitFor(() => expect(added.length).toBeGreaterThan(0), { timeout: 20_000 });
    await vi.waitFor(() => expect(controls.some((c) => c !== null)).toBe(true));
    const shown = controls.filter((c) => c !== null).at(-1)!;
    expect(shown.partialStream).toBe(true);
    // The sentence the panel prints under "Contours in 3D" is the one the assessment gives.
    expect(PARTIAL_STREAM_REASON).toMatch(/only the streamed-in part of the scan has been analysed so far/);
  });

  it('carries no such note once every node was resident', async () => {
    const { added, controls } = await run({ residentOnly: false });
    await vi.waitFor(() => expect(added.length).toBeGreaterThan(0), { timeout: 20_000 });
    await vi.waitFor(() => expect(controls.some((c) => c !== null)).toBe(true));
    expect(controls.filter((c) => c !== null).at(-1)!.partialStream).toBeUndefined();
  });

  it('draws nothing when the stream that was analysed is no longer the open one', async () => {
    const { added, controls } = await run({ residentOnly: true, streamId: 'stream-2' });
    await new Promise((r) => setTimeout(r, 300));
    expect(added).toEqual([]);
    expect(controls.filter((c) => c !== null)).toEqual([]);
  });
});
