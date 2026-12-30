/**
 * workScene.ts: the scene of `sessionScenes.ts` over the real measurement and
 * annotation controllers, the real replace question, the recovery journal and
 * every kind of open, for tests that follow the work on a scan that leaves the
 * scene.
 *
 * Places are survey coordinates, and a point is picked on a scan as a click on
 * it does. A test file mocks `openLocalHeavyLas` as `sessionScenes.ts` says.
 */
import { vi } from 'vitest';
import { buildSyntheticCopc } from '../fixtures/copc/synthCopc';
import { FakeEl, installFakeDom } from './measurePanelDom';
import { add, app, NAME, savedAt, settled, sub, type App, type AppOptions, type Doc, type StaticLayer, type V3 } from './sessionScenes';
import { showClipPanel } from '../../src/app/clipMount';
import { requestReplace, type ReplaceRequest } from '../../src/app/discardGuard';
import { heldWorkRecovery } from '../../src/app/heldWorkRecoveryDeps';
import { itemsOnClosedScans, ownerIdsOf, ownershipViewOf, RETIRED_SCAN_OWNER, type OwnedItem } from '../../src/app/measurementOwnership';
import { bindMeasureUnitFrames } from '../../src/app/measureLayerUnits';
import { openScan, sceneIsWhole } from '../../src/app/openScan';
import { handleRemoteEpt, openStreamingCopc } from '../../src/app/openStreaming';
import { openRemoteTileset } from '../../src/app/openTilesetLayer';
import { heldSessionClip, heldSessionWork, pendingSessionWaits } from '../../src/app/pendingSessionRestore';
import { startRecovery } from '../../src/app/recovery/recoveryController';
import { LONGEST_WAIT_MS, type RecoveryEntry } from '../../src/app/recovery/recoveryJournal';
import { importSession as runImport } from '../../src/app/sessionIo';
import { openScanSummaries, serializeForRecovery } from '../../src/app/sessionSnapshot';
import { openStreamScan, summaryRecordOf } from '../../src/app/sessionViewFrame';
import { LocalFileRangeSource } from '../../src/io/range/LocalFileRangeSource';
import { streamRecordOf } from '../../src/io/previewRecord';
import * as sessionModule from '../../src/io/session';
import { recordBase, streamedBesideLayers } from '../../src/io/sessionFrame';
import { loadEpt } from '../../src/lazyChunks';
import type { ClipBox } from '../../src/render/clip/clipBox';
import type { Measurement, MeasurementKind } from '../../src/render/measure/types';
import { lassoPendingSave, type LassoPendingSave } from '../../src/ui/LassoVolumeTool';
import type { ConfirmChoice } from '../../src/ui/Modal';

/** The stream, or the viewer id of a loaded layer. */
export type On = 'stream' | (string & {});

/** The page globals the real controllers and the journal read. `fire` runs the listeners of an event. */
function installPage(): { fire(type: string): void } {
  const listeners = new Map<string, Array<() => void>>();
  const addEventListener = (type: string, fn: () => void): void => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); };
  installFakeDom({ ns: true, textarea: true, docListeners: true });
  const g = globalThis as unknown as Record<string, object>;
  Object.assign(g.document!, { body: new FakeEl('body'), querySelector: () => null, contains: () => true, activeElement: null, addEventListener, visibilityState: 'visible' });
  g.window = { innerWidth: 1280, innerHeight: 800, requestIdleCallback: () => 1, addEventListener, removeEventListener: () => {}, setTimeout, clearTimeout };
  return { fire: (type) => { for (const fn of listeners.get(type) ?? []) fn(); } };
}

export interface WorkSceneOptions extends AppOptions {
  /** The answer to every replace question: Replace when absent. */
  choice?: ConfirmChoice;
}

/** A file and a survey position, as the tests compare them. */
export const spot = (file: string, at: readonly number[]): string => `${file} ${at.map((c) => Number(c.toFixed(3))).join(' ')}`;
/** The same of a saved view, with the file its clip box is on and the lowest corner of the box. */
export const spotWithBox = (seen: string, file: string, corner: readonly number[]): string => `${seen}, box on ${spot(file, corner)}`;

/** The app with `statics` open, the first one active, over the real controllers. */
export async function workScene(statics: StaticLayer[] = [], opts: WorkSceneOptions = {}) {
  const page = installPage();
  const { AnnotationController } = await import('../../src/render/annotate/AnnotationController');
  const { streamedAnnotationGeoref } = await import('../../src/render/annotate/pickGeoref');
  const { MeasureController } = await import('../../src/render/measure/MeasureController');
  const { ClipPanel } = await import('../../src/ui/ClipPanel');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  measure.setCrsKnown(true);
  measure.setUnitToMetres(1);
  const annotate = new AnnotationController();
  await annotate.ensureEditor();
  /** The lasso result that waits for Save, kept and cleared as main.ts does. */
  let lassoWaits: LassoPendingSave | null = null;
  const clearLasso = (gone?: (r: LassoPendingSave) => boolean): boolean => {
    if (!lassoWaits || (gone && !gone(lassoWaits))) return false;
    lassoWaits = null;
    return true;
  };
  /** The Clip panel over the viewer, wired as main.ts wires it. */
  let viewer: App['viewer'] | null = null;
  const panel = new ClipPanel({ onApply: (c) => { viewer?.setClip(c); }, fitBounds: () => ({ min: [0, 0, 0], max: [290, 440, 5] }), keptCount: () => null });
  const revealClip = (): void => { showClipPanel(viewer as never, panel); };
  const clipPanel = {
    get box() { return panel.box; }, get placed() { return panel.placed; }, get turnedOff() { return panel.turnedOff; }, moveBy: (d: V3) => { panel.moveBy(d); },
    setVisible: (on: boolean) => { panel.setVisible(on); }, setState: (c: Parameters<typeof panel.setState>[0]) => { panel.setState(c); }, clear: () => { panel.clear(); },
    release: () => { panel.setVisible(false); revealClip(); },
  };
  const a = await app({ ...opts, statics, annotate, measure, clearLasso, clipPanel });
  viewer = a.viewer;
  if (statics.length > 0) revealClip();
  bindMeasureUnitFrames(measure, {
    activeId: () => a.active(), clouds: () => a.viewer.clouds(), cloud: (id) => a.clouds.get(id), stableIdFor: a.identity.stableIdFor, crs: a.crsService as never,
    projectOffset: (id) => a.viewer.layerProjectOffset(id), streaming: () => a.viewer.streamingCloud as never, realignUp: () => {},
  });

  /** The text of each question asked, and the sessions saved from one. */
  const asked: string[] = [];
  const saves: Doc[] = [];
  /** The loaded layers whose classes were edited, as the question reads them. */
  const edited: string[] = [];
  const answer = { choice: opts.choice ?? ('confirm' as ConfirmChoice) };
  const replaceGuard = (r: ReplaceRequest) => requestReplace(r, {
    work: () => ({ measurements: measure.getMeasurements().length, annotations: annotate.getAnnotations().length, views: a.bookmarks.count(), classEdits: edited.length > 0, classEditLayers: edited, results: 0, draft: annotate.hasUnsavedEdit, withoutScan: itemsOnClosedScans([...measure.getMeasurements(), ...annotate.getAnnotations()], ownershipViewOf(a.viewer as never, a.identity.stableIdFor, a.active())) }),
    // The saved file is taken to have arrived; that question is not part of `asked`.
    confirm: async (o) => { if (o.title === 'Is the session file saved?') return 'confirm'; asked.push(o.message); return answer.choice; },
    snapshot: async () => true,
    saveSession: async () => { saves.push(a.save(true)); return true; },
    notify: (m) => { a.toasts.push(m); },
  });
  // The steps of `retireSceneState` in main.ts that apply here, for a scene that closed or was replaced.
  const retireSceneState = (): void => { panel.setVisible(false); clearLasso(); };
  for (const d of [a.streaming, a.deps]) Object.assign(d, { replaceGuard, retireSceneState, revealAnalysePanel: revealClip });
  Object.assign(a.io, { confirmReplace: replaceGuard });
  Object.assign(a.streaming, { dropLasso: (any?: boolean) => clearLasso(any ? undefined : (r) => r.residentOnly) });

  const stream = (): { name: string; renderOrigin: V3 } | null => a.viewer.streamingCloud as never;
  /** The origin the scan is drawn from, in survey coordinates. */
  const originOf = (on: On): V3 => (on === 'stream' ? [...stream()!.renderOrigin] : [...a.io.layerOrigin!(a.identity.stableIdFor(on)!)!]) as V3;
  const cloudOf = (on: On): { name: string } => (on === 'stream' ? stream()! : a.clouds.get(on)!);
  const local = (on: On, at: V3): { x: number; y: number; z: number } => { const [x, y, z] = sub(at, originOf(on)); return { x, y, z }; };

  /** The file of each scan met on this page, by the id work names it with. */
  const files = new Map<string, string>([[RETIRED_SCAN_OWNER, 'a replaced scan']]);
  const learn = (): void => {
    for (const id of a.viewer.clouds()) { const own = a.identity.stableIdFor(id); if (own) files.set(own, a.clouds.get(id)!.name); }
    const r = streamRecordOf(stream());
    if (r) files.set(r.layerId, r.sourceName);
  };
  /** The files an item names, or `no scan`. */
  const named = (x: OwnedItem): string => [...new Set(ownerIdsOf(x))].map((id) => files.get(id) ?? id).join(' + ') || 'no scan';

  const card = annotate.editorElement as unknown as FakeEl;
  const inCard = (cls: string): FakeEl => card.querySelectorAll(cls)[0]!;
  /** Click a place on a scan with the annotation tool. */
  const pin = (on: On, at: V3): void => {
    learn();
    const l = local(on, at);
    annotate.beginDraft(l, 0, 0, undefined, on === 'stream' ? streamedAnnotationGeoref(l, stream()) : { worldPosition: { x: at[0], y: at[1], z: at[2] }, layerId: cloudOf(on).name, pickedCloud: cloudOf(on) });
  };
  const click = (on: On, at: V3): void => { learn(); measure.addPoint(sub(at, originOf(on)), cloudOf(on)); };
  /** The record id of a scan, as a list of one; empty for a scan with none. */
  const idsOf = (on: On): string[] => { const id = on === 'stream' ? openStreamScan(stream() as never)?.layerId : a.identity.recordFor(on)?.layerId; return id ? [id] : []; };
  const boxAt = (on: On, at: V3): ClipBox => { const min = sub(at, originOf(on)); return { box: { min, max: add(min, [10, 10, 10]) }, mode: 'keep-inside', enabled: true }; };
  const VOLUME = { cut: 120, fill: 4, net: 116, footprintArea: 1600, referenceZ: 2, pointsInPolygon: 640, densityNative: 10, confidence: 'medium' } as never;
  const ring = (on: On, at: V3): V3[] => [at, add(at, [40, 0, 0]), add(at, [40, 40, 0]), add(at, [0, 40, 0])].map((p) => sub(p, originOf(on)));

  return {
    a, measure, annotate, asked, saves, edited, answer, click, originOf, named, learn, fire: page.fire,
    /** Start a shape and click `points` on the scan. */
    begin(on: On, points: readonly V3[], kind: MeasurementKind = 'polyline'): void { measure.setActive(true); measure.setKind(kind); for (const p of points) click(on, p); },
    /** Measure a distance on a scan. Returns its id. */
    distance(on: On, at: V3, to: V3 = add(at, [5, 0, 0])): string {
      measure.setActive(true);
      measure.setKind('distance');
      click(on, at);
      click(on, to);
      const { id } = measure.getMeasurements().at(-1)!;
      measure.setActive(false);
      return id;
    },
    /** What Save of a lasso result does. With `streamed`, streamed points went into the figure. */
    lasso(on: On, at: V3, streamed = false): string {
      learn();
      return measure.addLassoVolumeMeasurement({ polygon: ring(on, at), volume: VOLUME, ...(streamed ? { residentOnly: true } : {}), stream: stream() })!;
    },
    /** Measure a lasso volume over points of each scan in `on`. The result waits for Save. */
    lassoResult(on: readonly On[], at: V3): void {
      learn();
      const out = {
        polygon3D: ring(on[0]!, at), selectedCount: 640, selectionByCloudId: new Map(on.filter((x) => x !== 'stream').map((id) => [id, [0, 1, 2]])),
        stockpileInputs: { options: { streamingContributed: on.includes('stream') } },
      };
      lassoWaits = lassoPendingSave(out, VOLUME);
    },
    /** Save the waiting lasso result, as the result toast and the command palette do. */
    saveLasso(): void {
      if (lassoWaits) measure.addLassoVolumeMeasurement({ polygon: lassoWaits.polygon, volume: lassoWaits.volume, residentOnly: lassoWaits.residentOnly, stream: stream() });
      lassoWaits = null;
    },
    /** Click the scan with the annotation tool, write a title and save. Returns the id of the note. */
    note(on: On, at: V3, title = 'Crack'): string {
      pin(on, at);
      inCard('.olv-anno-editor-title').value = title;
      inCard('.olv-anno-editor-save').click();
      return annotate.getAnnotations().at(-1)!.id;
    },
    /** A note as the terrain inspection adds it (`terrainInspectionWiring.ts`): it names the file and no scan. */
    finding(on: On, at: V3, title = 'Low confidence'): string {
      learn();
      return annotate.add({ title, note: '', type: 'note', localPosition: local(on, at), worldPosition: { x: at[0], y: at[1], z: at[2] }, layerId: cloudOf(on).name }).id;
    },
    /** Save a view whose camera went to a place on a scan, under `name`. With `box`, a clip box of 10 units has its lowest corner at that place on that scan. */
    view(on: On, at: V3, name: string, box?: readonly [On, V3]): void {
      learn();
      if (box) a.layerService.placeScene(() => { a.viewer.setClip(boxAt(...box)); }, idsOf(box[0]));
      const target = sub(at, originOf(on));
      a.layerService.placeCamera(() => { a.viewer.applyCameraPose({ target, position: add(target, [20, 30, 40]) }); }, idsOf(on));
      a.saveView();
      a.bookmarks.rename(a.bookmarks.count() - 1, name);
      if (box) a.viewer.setClip(null);
    },
    /** Set a clip box of 10 units with its lowest corner at a place on a scan, as drawing one there does. */
    clip(on: On, at: V3): void { a.layerService.placeScene(() => { panel.adoptBounds(boxAt(on, at)); }, idsOf(on)); },
    /** Turn the clip off, as the button of its panel does. */
    clipOff: (): void => { panel.clear(); },
    /** The clip box the user set: the file it is on, the survey position of its lowest corner, and whether it is off. Null when none is set. */
    clipBox(): string | null {
      const c = a.viewer.getClip() ?? panel.turnedOff;
      if (!c) return null;
      const [r] = a.layerService.sceneScans().clip ?? [];
      return `${r ? spot(r.sourceName, add(c.box.min, recordBase(r))) : spot('no open scan', c.box.min)}${c.enabled ? '' : ', off'}`;
    },
    /** The clip box of a session saved here, in the same form. */
    savedClip(doc = a.save(true)): string | null {
      if (!doc.clip) return null;
      const summary = summaryRecordOf(doc), r = doc.projectFrame?.layers.find((l) => l.layerId === doc.clipLayerId);
      const from = streamedBesideLayers(doc) ? doc.scanSummary?.streamOrigin ?? summary?.sourceOrigin ?? doc.origin : summary ? recordBase(summary) : doc.origin;
      return `${spot(r?.sourceName ?? doc.scanSummary?.fileName ?? 'the open scan', add(doc.clip.box.min, r ? recordBase(r) : from))}${doc.clip.enabled ? '' : ', off'}`;
    },
    /** The clip box that is held, in the same form. */
    heldClip(): string | null {
      const h = heldSessionClip();
      return h && `${spot(h.on.sourceName, add(h.clip.box.min, recordBase(h.on)))}${h.clip.enabled ? '' : ', off'}`;
    },
    /** Go to the listed view called `name`, as a click on it does. */
    goTo(name: string): void { a.restoreView(a.views().findIndex((v) => v.name === name)); },
    /** The survey position the camera looks at, on the scan `on`. */
    looksAt: (on: On): V3 => add(a.viewer.getCameraPose().target as V3, originOf(on)).map((c) => Number(c.toFixed(3))) as V3,
    /** Click the scan with the annotation tool, change the type and write a title, so the open card holds unsaved work. */
    card(on: On, at: V3, title = ''): void { pin(on, at); inCard('.olv-anno-chip-warning').click(); inCard('.olv-anno-editor-title').value = title; },
    /** The name of the scan. */
    nameOf: (on: On): string => cloudOf(on).name,
    cardOpen: (): boolean => !card.classList.contains('olv-hidden'),
    saveCard: (): void => { inCard('.olv-anno-editor-save').click(); },
    /** Each measurement and note in the scene, and the files it names. */
    work(): Record<string, string> {
      learn();
      return Object.fromEntries([...measure.getMeasurements().map((m) => [m.name, named(m)]), ...annotate.getAnnotations().map((n) => [n.title, named(n)])]);
    },
    /**
     * Each item of a session saved here, by its name or its id: the file it is written for, and the survey position of its first point.
     * A session with no layer records is of the one scan its summary names. A tileset declares no point count, so its session has no summary.
     */
    saved(doc = a.save(true), by: 'name' | 'id' = 'name'): Record<string, string> {
      const at = (x: { id: string; owner?: { layerId?: string } }): string => {
        const record = doc.projectFrame?.layers.find((l) => l.layerId === x.owner?.layerId);
        const file = record?.sourceName ?? (doc.projectFrame ? x.owner?.layerId : undefined) ?? doc.scanSummary?.fileName ?? 'the open scan';
        return spot(file, savedAt(doc, x.id)[0]!);
      };
      return Object.fromEntries([...doc.measurements.map((m) => [by === 'id' ? m.id : m.name, at(m)]), ...doc.annotations.map((n) => [by === 'id' ? n.id : n.title, at(n)])]);
    },
    /** Each view of a session saved here, by its name: the file it is written for, and the survey position its camera looks at. */
    savedViews(doc = a.save(true)): Record<string, string> {
      const summary = summaryRecordOf(doc);
      const from = streamedBesideLayers(doc) ? doc.scanSummary?.streamOrigin ?? summary?.sourceOrigin ?? doc.origin : summary ? recordBase(summary) : doc.origin;
      const on = (id: string | undefined, p: readonly number[]): [string, V3] => {
        const r = id ? doc.projectFrame?.layers.find((l) => l.layerId === id) : undefined;
        return [id ? r?.sourceName ?? 'no record' : doc.scanSummary?.fileName ?? 'the open scan', add(p, r ? recordBase(r) : from)];
      };
      return Object.fromEntries(doc.views.map((v) => {
        const seen = spot(...on(v.layerId, v.camera.target));
        return [v.name, v.clip ? spotWithBox(seen, ...on(v.clipLayerId ?? v.layerId, v.clip.box.min)) : seen];
      }));
    },
    /** Each item that is held, by its name or its id, and each view by its name: the files it waits for, and the survey position of its first point or of the place its camera looks at. */
    held(by: 'name' | 'id' = 'name'): Record<string, string> {
      const h = heldSessionWork();
      if (!h) return {};
      const recordOf = (id: string | undefined) => h.layers.find((l) => l.layerId === id);
      const at = (ids: readonly string[], frame: string | undefined, owner: string | undefined, p: readonly number[]): string => {
        const r = recordOf(owner);
        return spot(ids.map((id) => recordOf(id)?.sourceName ?? 'no record').join(' + '), r ? add(p, frame === 'project' ? recordBase(r) : r.sourceOrigin) : p);
      };
      return Object.fromEntries([
        ...h.measurements.map((m) => [by === 'id' ? m.id : m.name, at(ownerIdsOf(m), m.owner?.frame, m.owner?.layerId, m.points[0]!)]),
        ...h.annotations.map((n) => [by === 'id' ? n.id : n.title, at(ownerIdsOf(n), n.owner?.frame, n.owner?.layerId, [n.localPosition.x, n.localPosition.y, n.localPosition.z])]),
        ...(h.views ?? []).map(({ layerId, view }) => {
          const seen = at([layerId], undefined, layerId, view.camera.target), box = recordOf(view.clipLayerId ?? layerId);
          return [view.name, view.clip ? spotWithBox(seen, box?.sourceName ?? 'no record', add(view.clip.box.min, box?.sourceOrigin ?? [0, 0, 0])) : seen];
        }),
      ]);
    },
    /** Each listed view, by its name: the file it was made on, and the survey position its camera looks at. */
    views: (): Record<string, string> => Object.fromEntries(a.views().map((v) => {
      const seen = v.scan ? spot(v.scan.sourceName, add(v.pose.target, recordBase(v.scan))) : 'no scan', clip = v.state?.clip, on = v.clipScans ? v.clipScans[0] : v.scan;
      return [v.name, clip ? spotWithBox(seen, on?.sourceName ?? 'no scan', add(clip.box.min, on ? recordBase(on) : [0, 0, 0])) : seen];
    })),
    /** The measurement called `name`. */
    find: (name: string): Measurement | undefined => measure.getMeasurements().find((m) => m.name === name),
    /** Messages shown since the last call. The sentence on where a streamed scan is drawn is left out: `tests/heavyLasReplaceGuard.test.ts` checks it, and that it comes before the others. */
    said: (): string[] => a.toasts.splice(0).filter((m) => !m.includes(' is drawn from its own origin, ')),
  };
}
export type WorkScene = Awaited<ReturnType<typeof workScene>>;

export const COPC = 'survey.copc.laz';
const TILES = 'https://host.example/d/tileset.json';
const EPT = 'https://host.example/site/ept.json';
let copcBytes: ArrayBuffer | null = null;
/** A small COPC on the ground of `big.las`. */
const copcFile = (): File => new File([copcBytes ??= buildSyntheticCopc({
  center: [400512, 5200512, 100], halfsize: 512, headerMin: [400000, 5200000, 50], headerMax: [400900, 5200800, 90], offset: [400000, 5200000, 0],
  nodes: [{ key: [0, 0, 0, 0], pointCount: 5000 }, { key: [1, 0, 0, 0], pointCount: 7000 }],
}).buffer as ArrayBuffer], COPC);
const REMOTE: Record<string, string> = {
  'tileset.json': JSON.stringify({ asset: { version: '1.0' }, geometricError: 100, root: { boundingVolume: { box: [500100, 5200100, 60, 100, 0, 0, 0, 100, 0, 0, 0, 10] }, geometricError: 50, refine: 'ADD', content: { uri: 'r.pnts' } } }),
  'ept.json': JSON.stringify({
    version: '1.0.0', dataType: 'binary', hierarchyType: 'json', points: 100, span: 128, bounds: [500000, 5200000, 0, 500200, 5200200, 200], boundsConforming: [500000, 5200000, 50, 500200, 5200180, 90],
    schema: ['X', 'Y', 'Z'].map((name) => ({ name, type: 'signed', size: 4, scale: 0.01, offset: 0 })), srs: { authority: 'EPSG', horizontal: '32613', wkt: '' },
  }),
  '0-0-0-0.json': '{"0-0-0-0":100}',
};

/** The opens that replace the whole scene, wired as main.ts wires them. */
export function streamedOpens({ a }: WorkScene): Record<'copc' | 'ept' | 'tileset', () => Promise<void>> {
  const quiet = (names: readonly string[]): Record<string, () => void> => Object.fromEntries(names.map((n) => [n, () => {}]));
  let decoder: unknown = null;
  const d = a.streaming as unknown as Record<string, unknown>;
  for (const [k, names] of Object.entries({
    streamingPanel: ['setColorModes', 'setQuality', 'setSourceUrl', 'setPhase', 'setSummary', 'show', 'hide'], classLegendPanel: ['setClasses', 'hide', 'show'],
    exportPanel: ['setImageExportEnabled', 'setImageExportAvailability', 'setStreamingMode'], inspectorCards: ['refreshProvenanceFromStreaming', 'refreshDatasetIntelligenceFromStreamingCloud'],
    inspector: ['setReport', 'setStreamingMode', 'setDetail', 'setStreamingDetail'],
  })) d[k] = { ...quiet(names), ...(d[k] as object) };
  Object.assign(d, {
    ...quiet(['prewarmForUrl', 'setStreamingBenchmark', 'setCoarseStableFired', 'revealStreamingChrome']),
    getStreamingBenchmark: () => null, isPhone: () => false, benchmark: false, stage: { hideEmptyState: () => {} }, isLoading: () => false, setLoading: () => {},
    viewerReady: Promise.resolve(), loadEpt, loadCopcWorkerClient: async () => ({ CopcWorkerClient: class {} }), loadStreamingPointCloud: () => import('../../src/render/streaming/StreamingPointCloud'),
    loadStreamingColors: () => import('../../src/render/streaming/streamingColors'), getCopcDecoder: () => decoder, setCopcDecoder: (x: unknown) => { decoder = x; },
    dropZone: { setOpening: () => {}, setProgress: () => {}, setCancelHandler: () => {}, setError: (m: string) => { a.errors.push(m); } },
    closeStreaming: a.deps.closeStreaming,
    // main.ts takes each layer out of the viewer here, not by way of its row.
    clearOpenStaticLayers: () => { for (const id of a.viewer.clouds()) a.clouds.delete(id); a.deps.scans.setActive(null as never); },
  });
  Object.assign(a.viewer, { availableImageExportModes: () => new Map(), ready: Promise.resolve() });
  Object.assign(a.deps, { openLocalCopc: (f: File, signal: AbortSignal) => openStreamingCopc(new LocalFileRangeSource(f), f.name, signal, a.streaming) });
  const remote = async (open: () => Promise<unknown>): Promise<void> => {
    vi.stubGlobal('fetch', async (input: unknown) => {
      const body = REMOTE[new URL(String(input)).pathname.split('/').at(-1)!];
      return body ? new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }) : new Response(null, { status: 404 });
    });
    await open();
    await settled();
  };
  return {
    copc: async () => { await openScan(copcFile(), a.deps); await settled(); },
    ept: () => remote(() => handleRemoteEpt(EPT, undefined, a.streaming)),
    tileset: () => remote(() => openRemoteTileset(TILES, undefined, a.streaming)),
  };
}

/** The recovery journal over `disk`, started as main.ts starts it. Needs fake timers. */
export async function journalOf(s: WorkScene, disk: Map<string, string>) {
  const { a } = s;
  const ended = new AbortController();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => { if (!ended.signal.aborted) disk.set(k, v); }, removeItem: (k: string) => { if (!ended.signal.aborted) disk.delete(k); },
  });
  const { setLoading } = a.deps;
  let loading = false;
  const host = new FakeEl('div');
  const recovery = startRecovery({
    lifetime: { signal: ended.signal, register: () => () => {} } as never,
    isLoading: () => loading && !sceneIsWhole(),
    heldWork: heldWorkRecovery(a.io),
    restore: (json) => runImport(new File([json], 'recovery.olvsession'), { keepFlightPath: true }, a.io),
    openSources: () => Promise.resolve(openScanSummaries(a.viewer as never)),
    host: host as unknown as HTMLElement,
    serialize: async () => ((a.clouds.size > 0 || a.viewer.streamingCloud) && !pendingSessionWaits()
      ? serializeForRecovery(sessionModule, { ...a.saveDeps(true), captureViewState: a.capture, onWithheld: undefined })
      : null),
  });
  const shown = a.deps.revealAnalysePanel;
  const revealAnalysePanel = (name: string): void => { recovery.onSourceLoaded(); shown(name); };
  Object.assign(a.deps, { setLoading: (on: boolean) => { loading = on; setLoading(on); }, revealAnalysePanel });
  Object.assign(a.streaming, { revealAnalysePanel });
  Object.assign(a.io, { onRestored: () => { recovery.onWorkRestored(); } });
  await settled();
  return {
    /** An interaction, then the longest time its work waits to be stored. */
    async edit(): Promise<void> { s.fire('pointerup'); await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS + 100); },
    /** The items stored for each file, by id, and the saved views by name. An item or view that names no recorded scan is listed under the file of its entry. */
    stored: (): Record<string, string[]> => {
      const out = new Map<string, Set<string>>();
      for (const e of JSON.parse(disk.get('olv:recovery:journal') ?? '[]') as RecoveryEntry[]) {
        const doc = JSON.parse(e.json) as Pick<Doc, 'measurements' | 'annotations' | 'views' | 'projectFrame'>;
        const put = (name: string, on: string | undefined): void => {
          const file = doc.projectFrame?.layers.find((l) => l.layerId === on)?.sourceName ?? e.fileName;
          out.set(file, (out.get(file) ?? new Set()).add(name));
        };
        for (const x of [...doc.measurements, ...doc.annotations]) put(x.id, x.owner?.layerId);
        for (const v of doc.views) put(v.name, v.layerId);
      }
      return Object.fromEntries([...out].map(([file, names]) => [file, [...names].sort((a, b) => (a < b ? -1 : 1))]));
    },
    end: (): void => { ended.abort(); },
  };
}

export { NAME };
export type { App, V3 };
