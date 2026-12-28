/**
 * measureDatumContext.test.ts
 *
 * `setContext` decides whether the profile surfaces print source elevations or
 * refuse and name their heights local. That is a PRESENTATION change to
 * already-placed measurements — exactly what `setUnitToMetres`,
 * `setVerticalUnitToMetres`, `setCrsKnown` and `setGeographicCrs` all emit for.
 * The panel repaints only on that emit, so a datum change that stays silent
 * reaches the screen only if some unrelated event happens to repaint first.
 *
 * Both directions matter and for different reasons. Refused → known is a stale
 * caveat: the model has a datum again while the panel still shows local
 * heights. Known → refused is the dangerous one: the panel keeps the previous
 * cloud's datum and the word "Elevation" over a scene that no longer has one —
 * the silent-wrong-elevation failure this whole gate exists to prevent.
 *
 * Runs in the node environment (the project keeps its unit tests DOM-free for
 * speed), so it drives the REAL MeasureController through a minimal recording
 * DOM stub — the same stub-the-slice approach the other panel tests use,
 * extended with the `createElementNS` surface the SVG overlay touches.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three/webgpu';
import { createAppContext } from '../src/app/appContext';
import { createLayerService } from '../src/app/LayerService';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { createProjectFrameService } from '../src/app/projectFrame';
import { resolvedFromCrsInfo, unknownCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { computeOrigin, recenter } from '../src/io/coordinateBridge';
import { setStreamRecord } from '../src/io/previewRecord';
import { PointCloud } from '../src/model/PointCloud';
import type { Measurement, VolumeRecord } from '../src/render/measure/types';
import type { Vec3 } from '../src/render/navMath';
import type { Viewer } from '../src/render/Viewer';
import type { Inspector } from '../src/ui/Inspector';

import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
});

const UP_Z: Vec3 = [0, 0, 1];
/** The user's streaming COPC: an octree-cube origin ~830 m up the Z axis. */
const ORIGIN_A: Vec3 = [514233, 2105887, 830];
/** A reference scan recentred somewhere else entirely. */
const ORIGIN_B: Vec3 = [514233, 2105887, 0];

/** The real controller behind a counting change listener. */
async function makeController(): Promise<{
  measure: { setContext: (c: { worldUp: Vec3; origin: Vec3 | null }) => void };
  emits: () => number;
}> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({
    onExit: () => {},
    getPickRay: () => null,
    getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  let count = 0;
  measure.setOnChange(() => {
    count++;
  });
  return { measure, emits: () => count };
}

describe('setContext announces a datum change', () => {
  it('emits when the scene loses its datum — the dangerous direction', async () => {
    // A second cloud with a conflicting origin arrives: the viewer resolves to
    // no datum and the panel must be told, or it keeps printing cloud A's
    // elevations for a scene that has none.
    const { measure, emits } = await makeController();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_A });
    const before = emits();
    measure.setContext({ worldUp: UP_Z, origin: null });
    expect(emits()).toBe(before + 1);
  });

  it('emits when the datum comes back — a refusal must not outlive its cause', async () => {
    const { measure, emits } = await makeController();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_A });
    measure.setContext({ worldUp: UP_Z, origin: null });
    const before = emits();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_A });
    expect(emits()).toBe(before + 1);
  });

  it('emits when the datum moves from one origin to another', async () => {
    const { measure, emits } = await makeController();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_A });
    const before = emits();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_B });
    expect(emits()).toBe(before + 1);
  });

  it('emits when the up axis changes', async () => {
    const { measure, emits } = await makeController();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_A });
    const before = emits();
    // Y-up reads a different component of the same origin, so the datum moves.
    measure.setContext({ worldUp: [0, 1, 0], origin: ORIGIN_A });
    expect(emits()).toBe(before + 1);
  });

  it('stays silent when nothing about the datum changed', async () => {
    // `_refreshMeasureDatum` runs on every change to the cloud set, including
    // ones that leave the frame alone — repainting the panel for those would be
    // churn, and the siblings all guard the same way.
    const { measure, emits } = await makeController();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_A });
    const before = emits();
    measure.setContext({ worldUp: UP_Z, origin: [...ORIGIN_A] as Vec3 });
    measure.setContext({ worldUp: [...UP_Z] as Vec3, origin: [...ORIGIN_A] as Vec3 });
    expect(emits()).toBe(before);
  });

  it('stays silent on a repeated refusal', async () => {
    const { measure, emits } = await makeController();
    measure.setContext({ worldUp: UP_Z, origin: null });
    const before = emits();
    measure.setContext({ worldUp: UP_Z, origin: null });
    expect(emits()).toBe(before);
  });

  it('only the up-axis component of the origin decides the datum', async () => {
    // The datum is a height. A cloud that shifts east but keeps its elevation
    // frame has not changed what an elevation means, so nothing repaints.
    const { measure, emits } = await makeController();
    measure.setContext({ worldUp: UP_Z, origin: ORIGIN_A });
    const before = emits();
    measure.setContext({ worldUp: UP_Z, origin: [ORIGIN_A[0] + 500, ORIGIN_A[1], ORIGIN_A[2]] });
    expect(emits()).toBe(before);
  });
});

// ── the origin of a scene with placed layers ────────────────────────────────

const UTM33 = {
  epsg: 32633, name: 'WGS 84 / UTM zone 33N', linearUnit: 'metre', linearUnitToMetres: 1,
  verticalUnitToMetres: 1, verticalDatum: 'EGM2008', isGeographic: false,
};
/** The same grid with no vertical datum declared: a layer in it is placed in x and y alone. */
const UTM33_NO_DATUM = { ...UTM33, verticalDatum: null };
const UTM31 = { ...UTM33, epsg: 32631, name: 'WGS 84 / UTM zone 31N' };

/** The corner the project frame sits on once tile A is open. */
const A_MIN: Vec3 = [500_000, 4_500_000, 100];
const B_MIN: Vec3 = [501_000, 4_500_000, 250];

interface Tile { readonly cloud: PointCloud; readonly file: readonly Vec3[] }

/** A LAS tile of three returns, recentred as the loader does, with the file coordinates it was read from. */
function tile(name: string, min: Vec3, crs: object = UTM33): Tile {
  const file = [[0.25, 0.5, 0.25], [40.25, 0.5, 12.75], [80.25, 0.5, 5.5]].map((d) => d.map((c, k) => min[k]! + c) as Vec3);
  const origin = computeOrigin([0, 1, 2].map((k) => Math.min(...file.map((p) => p[k]!))));
  const cloud = new PointCloud({
    positions: recenter(Float64Array.from(file.flat()), origin), origin, sourceFormat: 'las', name,
    metadata: { crs } as unknown as PointCloud['metadata'],
  });
  return { cloud, file };
}

/**
 * The viewer, layer service, project frame, unit frames and measure controller
 * of the app over real point clouds. What needs a GPU or a page is a stub, so
 * layers are added, placed, classified and removed by the shipped code, in the
 * order `app/openScan.ts` and `main.ts` call it.
 */
async function openScene() {
  const { Viewer: RealViewer } = await import('../src/render/Viewer');
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({
    onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  const viewer = Object.create(RealViewer.prototype) as Viewer;
  const none = (): void => {};
  const fields: Record<string, unknown> = {
    _measure: measure, _clouds: new Map(), _nextId: 1, _streaming: null, _upAuthority: null, layerUp: null, layerSourceId: null,
    _resetGpuErrorHistory: none, _notifyColorContextChanged: none, refreshProjectSharedElevation: none, projectSharedElevationRange: () => null,
    _meshForCloud: () => ({ mesh: { visible: true, position: new THREE.Vector3(), geometry: { dispose: none } }, material: { dispose: none }, colorAttr: {} }),
    _scene: { add: none, remove: none }, _organized: { register: none, forget: none }, _demand: { changed: none },
    _classHistory: new Map(), _classEpochs: { forget: none }, _selectionSnapshots: new Map(), _streamingHeartbeat: { stop: none },
    _worldUp: new THREE.Vector3(0, 0, 1), _nav: { setWorldUp: none, setBaseSpeed: none, setHasCloud: none },
    _camera: new THREE.PerspectiveCamera(50, 1, 0.1, 1000), _controls: { target: new THREE.Vector3(), update: none },
    _edlNear: { value: 0 }, _edlFar: { value: 0 }, _attnRef: { value: 0 },
  };
  for (const [k, value] of Object.entries(fields)) Object.defineProperty(viewer, k, { value, writable: true, configurable: true });

  const context = createAppContext();
  const crs = new CrsService({ get: () => undefined, set: none, clear: none });
  // By file, so a file that opens again takes its id back, as in the app.
  const stableIdFor = (id: string): string => `layer-${viewer.getCloud(id)?.name}`;
  let active: string | null = null;
  const units = bindMeasureUnitFrames(measure, {
    activeId: () => active, clouds: () => viewer.clouds(), cloud: (id) => viewer.getCloud(id), stableIdFor, crs,
    projectOffset: (id) => viewer.layerProjectOffset(id), streaming: () => viewer.streamingCloud,
  });
  const service = createLayerService({
    getViewer: () => viewer,
    getInspector: () => new Proxy({}, { get: () => none }) as Inspector,
    context, refreshCompass: none, projectFrame: createProjectFrameService(context),
    resolveCrs: (_name, detected) => resolvedFromCrsInfo(detected ?? undefined, 'las-vlr') ?? unknownCrs(),
  });
  const activate = (id: string): void => {
    active = id;
    const c = viewer.getCloud(id)!;
    crs.resolveForScan({ name: c.name, detected: c.metadata?.crs ?? undefined, source: 'las-vlr' });
    units.onCrsChange();
  };
  const layer = (id: string) => (viewer as unknown as { _clouds: Map<string, { mesh: { position: THREE.Vector3 } }> })._clouds.get(id)!;

  return {
    measure,
    open(t: Tile): string {
      const id = viewer.addCloud(t.cloud);
      activate(id);
      viewer.layerSourceId = (c) => stableIdFor(viewer.clouds().find((i) => viewer.getCloud(i) === c) ?? '');
      service.refreshCrsFlags();
      return id;
    },
    remove(id: string): void {
      viewer.removeCloud(id);
      const [survivor] = viewer.clouds();
      if (survivor) { if (active === id) activate(survivor); }
      else { active = null; crs.resolveForScan({ name: 'stream.las', detected: UTM33 as never, source: 'las-vlr' }); units.onCrsChange(); }
      service.refreshCrsFlags();
    },
    /** A LAS streamed from disk beside the layers, drawn from `renderOrigin`. Work on it names the record `stream`. */
    stream(renderOrigin: Vec3): void {
      const cloud = { renderOrigin, frame: { renderWorldUp: () => [0, 0, 1] }, localBounds: () => [0, 0, 0, 100, 100, 50], close: async () => {} };
      setStreamRecord(cloud, { layerId: 'stream', sourceFingerprint: 'stream', sourceName: 'stream.las', sourceOrigin: renderOrigin, sourceToProject: [0, 0, 0], upAxis: 'z' });
      Object.assign(viewer, { _streaming: { cloud, scheduler: { stop: none }, renderer: { dispose: none } } });
      (viewer as unknown as { _configureForStreaming(c: unknown): void })._configureForStreaming(cloud);
    },
    closeStream(): void { viewer.detachStreamingCloud(); service.refreshCrsFlags(); },
    /** Where return `i` of layer `id` is drawn, picked and sampled. */
    drawn(id: string, i: number): Vec3 {
      const at = layer(id).mesh.position;
      const p = viewer.getCloud(id)!.positions;
      return [p[i * 3]! + at.x, p[i * 3 + 1]! + at.y, p[i * 3 + 2]! + at.z];
    },
    /** The file coordinate the measure tools read for return `i` of layer `id`, or null with no scene origin. */
    read(id: string, i: number): Vec3 | null {
      const o = measure.sceneOrigin;
      return o && (this.drawn(id, i).map((c, k) => c + o[k]!) as Vec3);
    },
    /** Every return of layer `id`, as the measure tools read it. */
    readAll(id: string): (Vec3 | null)[] { return [0, 1, 2].map((i) => this.read(id, i)); },
    /** A profile and a volume on layer `id`, holding what the sampler and the volume tool store. */
    measureOn(id: string): Measurement[] {
      const at = [0, 1, 2].map((i) => this.drawn(id, i));
      const own = { pickLayers: [stableIdFor(id)], owner: { layerId: stableIdFor(id), frame: 'project' as const } };
      return [
        { id: `profile-${id}`, kind: 'profile', name: 'Profile', closed: false, points: [at[0]!, at[2]!], profileChart: at.map((p) => ({ distance: p[0] - at[0]![0], height: p[2], count: 4 })), ...own },
        { id: `volume-${id}`, kind: 'volume', name: 'Volume', closed: true, points: at, volume: { referenceZ: at[0]![2], fill: 30, cut: 10, net: 20, footprintArea: 100, pointsInPolygon: 400, densityNative: 4, confidence: 'medium' } as unknown as VolumeRecord, ...own },
      ] as Measurement[];
    },
  };
}

type Scene = Awaited<ReturnType<typeof openScene>>;

/** The chart elevations and the base level the panel shows for the profile and volume of {@link Scene.measureOn}. */
function shown(scene: Scene): { elevations: number[] | null; datumKnown: boolean | undefined; base: string | undefined; headline: string } {
  const [profile, volume] = scene.measure.getSummaries();
  return {
    elevations: profile!.profileChart?.map((s) => s.height) ?? null,
    datumKnown: profile!.profileDatumKnown,
    base: volume!.volumeBaseLevel,
    headline: profile!.value,
  };
}

const elevationsOf = (t: Tile): number[] => t.file.map((p) => p[2]);
const baseOf = (level: string): string => `Base level ${level} (median of the outline's vertex heights)`;

describe('the measure origin is where scene zero lies in the frame the layers are drawn in', () => {
  it('a scan alone reads its own file coordinates and elevations', async () => {
    const scene = await openScene();
    const b = tile('b.las', B_MIN);
    const id = scene.open(b);
    expect(scene.measure.sceneOrigin).toEqual(B_MIN);
    expect(scene.readAll(id)).toEqual(b.file);
    scene.measure.loadMeasurements(scene.measureOn(id));
    expect(shown(scene)).toMatchObject({ elevations: elevationsOf(b), datumKnown: true, base: baseOf('250.25 m') });
  });

  it('a placed scan reads its file coordinates after the scan the frame sits on is removed', async () => {
    const scene = await openScene();
    const b = tile('b.las', B_MIN);
    const aId = scene.open(tile('a.las', A_MIN));
    const bId = scene.open(b);
    scene.remove(aId);
    expect(scene.drawn(bId, 0)).toEqual([1000.25, 0.5, 150.25]);
    expect(scene.readAll(bId)).toEqual(b.file);
    expect(scene.measure.sceneOrigin).toEqual(A_MIN);
  });

  it('a profile chart and a volume base level on a placed scan read true elevations after the scan the frame sits on is removed', async () => {
    const scene = await openScene();
    const b = tile('b.las', B_MIN);
    const aId = scene.open(tile('a.las', A_MIN));
    const bId = scene.open(b);
    scene.measure.loadMeasurements(scene.measureOn(bId));
    scene.remove(aId);
    expect(shown(scene)).toMatchObject({ elevations: elevationsOf(b), datumKnown: true, base: baseOf('250.25 m') });
  });

  it('two scans placed in one frame on x, y and z share its datum, and removing one changes no elevation', async () => {
    const scene = await openScene();
    const [a, b] = [tile('a.las', A_MIN), tile('b.las', B_MIN)];
    const aId = scene.open(a);
    const bId = scene.open(b);
    expect(scene.readAll(aId)).toEqual(a.file);
    expect(scene.readAll(bId)).toEqual(b.file);
    scene.measure.loadMeasurements(scene.measureOn(bId));
    const both = shown(scene);
    expect(both).toMatchObject({ elevations: elevationsOf(b), datumKnown: true, base: baseOf('250.25 m') });
    scene.remove(aId);
    expect(shown(scene)).toEqual(both);
  });

  it('scans left in a frame share its datum after the scan that set it is removed', async () => {
    const scene = await openScene();
    const [b, c] = [tile('b.las', B_MIN), tile('c.las', [499_000, 4_501_000, 40])];
    const aId = scene.open(tile('a.las', A_MIN));
    const bId = scene.open(b);
    const cId = scene.open(c);
    scene.remove(aId);
    expect(scene.drawn(cId, 0)).toEqual([-999.75, 1000.5, -59.75]);
    expect(scene.readAll(bId)).toEqual(b.file);
    expect(scene.readAll(cId)).toEqual(c.file);
  });

  it.each([
    ['at different heights', B_MIN],
    ['at the same height', [B_MIN[0], B_MIN[1], A_MIN[2]] as Vec3],
  ])('scans that share x and y alone, %s, have no datum until one is left', async (_case, min) => {
    const scene = await openScene();
    const b = tile('b.las', min, UTM33_NO_DATUM);
    const aId = scene.open(tile('a.las', A_MIN, UTM33_NO_DATUM));
    const bId = scene.open(b);
    scene.measure.loadMeasurements(scene.measureOn(bId));
    expect(scene.drawn(bId, 0)).toEqual([1000.25, 0.5, 0.25]);
    expect(scene.measure.sceneOrigin).toBeNull();
    expect(shown(scene)).toMatchObject({ elevations: [0.25, 12.75, 5.5], datumKnown: false, base: baseOf('0.25 m, local') });
    // One scan left: the step the notice under a local chart names, and it gives true elevations.
    scene.remove(aId);
    expect(scene.readAll(bId)).toEqual(b.file);
    expect(shown(scene)).toMatchObject({ elevations: elevationsOf(b), datumKnown: true });
  });

  it('a scan of another grid beside a placed scan leaves no datum, wherever its own origin lies', async () => {
    for (const min of [[400_000, 4_600_000, 80], B_MIN, A_MIN] as Vec3[]) {
      const scene = await openScene();
      const [b, c] = [tile('b.las', B_MIN), tile('c.las', min, UTM31)];
      const aId = scene.open(tile('a.las', A_MIN));
      const bId = scene.open(b);
      const cId = scene.open(c);
      expect(scene.measure.sceneOrigin).toBeNull();
      scene.remove(aId);
      expect(scene.measure.sceneOrigin).toBeNull();
      scene.measure.loadMeasurements(scene.measureOn(bId));
      expect(shown(scene).datumKnown).toBe(false);
      scene.remove(cId);
      expect(scene.readAll(bId)).toEqual(b.file);
      expect(shown(scene)).toMatchObject({ elevations: elevationsOf(b), datumKnown: true });
    }
  });

  it('a stream is drawn from its own origin, so it leaves a placed scan no datum until it closes', async () => {
    const scene = await openScene();
    const b = tile('b.las', B_MIN);
    const aId = scene.open(tile('a.las', A_MIN));
    const bId = scene.open(b);
    scene.remove(aId);
    // The stream of the same tile: one file origin, two places in the scene.
    scene.stream(B_MIN);
    expect(scene.measure.sceneOrigin).toBeNull();
    scene.closeStream();
    expect(scene.readAll(bId)).toEqual(b.file);
  });

  it('a stream beside a scan read from the same origin shares its datum, and one from another origin does not', async () => {
    const scene = await openScene();
    const b = tile('b.las', B_MIN);
    const id = scene.open(b);
    scene.stream(B_MIN);
    expect(scene.readAll(id)).toEqual(b.file);
    scene.closeStream();
    scene.stream(A_MIN);
    expect(scene.measure.sceneOrigin).toBeNull();
    scene.closeStream();
    expect(scene.readAll(id)).toEqual(b.file);
  });
});

describe('the heights of work on a removed layer', () => {
  const NOT_OPEN = expect.stringMatching(/^not available: no up axis; owner layer not open/);
  /** The chart keeps the heights of its own scan as local ones, and no origin of an open scan makes elevations of them. */
  const LOCAL = { headline: NOT_OPEN, elevations: [0.25, 12.75, 5.5], datumKnown: false, base: undefined };

  it.each([
    ['of another grid', tile('c.las', [400_000, 4_600_000, 80], UTM31), UTM33],
    ['that shares x and y alone', tile('b.las', B_MIN, UTM33_NO_DATUM), UTM33_NO_DATUM],
    ['placed in the same frame', tile('b.las', B_MIN), UTM33],
  ])('are local when a scan %s stays open', async (_case, other, crs) => {
    const scene = await openScene();
    const aId = scene.open(tile('a.las', A_MIN, crs));
    scene.open(other);
    scene.measure.loadMeasurements(scene.measureOn(aId));
    scene.remove(aId);
    expect(shown(scene)).toMatchObject(LOCAL);
  });

  it('are local when only a stream stays open, also after Clear and Undo', async () => {
    const scene = await openScene();
    const aId = scene.open(tile('a.las', A_MIN));
    scene.stream(B_MIN);
    scene.measure.loadMeasurements(scene.measureOn(aId));
    scene.remove(aId);
    expect(scene.measure.sceneOrigin).toEqual(B_MIN);
    expect(shown(scene)).toMatchObject(LOCAL);
    let cleared: Parameters<typeof scene.measure.restoreMeasurement>[0][] = [];
    scene.measure.onClearAll = (removed) => { cleared = removed; };
    scene.measure.clear();
    expect(cleared.map((r) => scene.measure.restoreMeasurement(r))).toEqual([true, true]);
    expect(shown(scene)).toMatchObject(LOCAL);
  });

  it('are local for work on a stream that closed while a scan stays open', async () => {
    const scene = await openScene();
    const bId = scene.open(tile('b.las', B_MIN));
    scene.stream(A_MIN);
    const onStream = scene.measureOn(bId).map((m) => ({ ...m, pickLayers: ['stream'], owner: { layerId: 'stream', frame: 'source-local' as const } }));
    scene.measure.loadMeasurements(onStream);
    scene.closeStream();
    expect(scene.measure.sceneOrigin).toEqual(B_MIN);
    expect(shown(scene)).toMatchObject(LOCAL);
  });

  it('the removed file opens again: its work reads as it did before the removal', async () => {
    for (const other of [tile('b.las', B_MIN), tile('c.las', [400_000, 4_600_000, 80], UTM31)]) {
      const scene = await openScene();
      const a = tile('a.las', A_MIN);
      const aId = scene.open(a);
      scene.open(other);
      scene.measure.loadMeasurements(scene.measureOn(aId));
      const before = shown(scene);
      expect(before.elevations).not.toBeNull();
      scene.remove(aId);
      expect(shown(scene).headline).toEqual(NOT_OPEN);
      scene.open(a);
      expect(shown(scene)).toEqual(before);
    }
  });

  it('the rows are painted again when a scan that is not active is removed and the datum stays the same', async () => {
    const scene = await openScene();
    const aId = scene.open(tile('a.las', A_MIN));
    scene.open(tile('b.las', B_MIN));
    scene.measure.loadMeasurements(scene.measureOn(aId));
    let painted: string | null = null;
    scene.measure.setOnChange(() => { painted = shown(scene).headline; });
    scene.remove(aId);
    expect(painted).toEqual(NOT_OPEN);
  });
});
