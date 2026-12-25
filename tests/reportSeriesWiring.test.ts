/**
 * reportSeriesWiring.test.ts: what a report series offers for the active scan,
 * the PDF it makes of a saved finding, and that it reads the scene without
 * changing it, also when it fails, is stopped or goes out of date.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ dialogs: [] as unknown[], downloads: [] as Array<{ name: string; blob: Blob }> }));
vi.mock('../src/ui/reportSeriesDialog', () => ({ openReportSeriesDialog: (d: unknown) => { h.dialogs.push(d); } }));
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob, name: string) => { h.downloads.push({ name, blob }); } }));
vi.mock('../src/lazyChunks', async (orig) => {
  const real = await import('../src/render/measure/mapSheetSeriesPdf');
  const { loadFont } = await import('./helpers/reportSeriesStates');
  return {
    ...(await orig<object>()),
    loadReportSeriesPdf: async () => ({ ...real, buildReportSeriesPdf: (i: never, o: object) => real.buildReportSeriesPdf(i, { ...o, loadFont }) }),
  };
});

import { spatialContextFrom } from '../src/geo/SpatialContext';
import { setExportLanguage } from '../src/i18n/exportLocale';
import type { StoredView } from '../src/app/appContext';
import type { Annotation } from '../src/render/annotate/types';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { defaultContourShapeStyle } from '../src/terrain/contour/contourShapeStyle';
import { holdZoneSummary, type HeldZoneSummary } from '../src/app/heldZoneSummary';
import { openReportSeries, plannedCameras, seriesBudget, viewCamera, ZONE_ITEM_ID, type ReportSeriesShell } from '../src/app/reportSeriesWiring';
import type { ReportSeriesDialogDeps, SeriesBuildHooks, SeriesChoices } from '../src/ui/reportSeriesDialog';
import { textsOf, picture, ZONE } from './helpers/reportSeriesStates';

const hill = Array.from({ length: 3600 }, (_, k) => {
  const x = (k % 60) / 2, y = Math.floor(k / 60) / 2;
  return { x, y, z: 5 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 120) };
});
const result = contoursFromCore(computeTerrainCore(hill, { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1 }), { intervalM: 1, shapeStyle: defaultContourShapeStyle });
const frame = { streaming: false, crsProjected: true, verticalUnitsKnown: true, verticalUnitToMetres: 1, verticalUnitLabel: 'm', precision: null };
const UTM = { kind: 'projected', name: 'WGS 84 / UTM zone 10N', epsg: 32610, linearUnit: 'metre', linearUnitToMetres: 1, linearUnitKnown: true, source: 'user', confidence: 'user-confirmed', isGeographic: false } as never;

const WGS84 = { kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: null, linearUnitKnown: false, source: 'user', confidence: 'user-confirmed', isGeographic: true } as never;
const BASIS = { coverage: 'full', analysedPointCount: 3600, declaredPointCount: 3600 };
const CAMERA = { position: [15, -40, 30], target: [15, 15, 2] } as const;
const note = (id: string, over: Partial<Annotation> = {}): Annotation => ({
  id, title: `Crack ${id}`, note: `Seen at ${id}.`, type: 'warning', createdAt: Date.UTC(2026, 9, 1), updatedAt: Date.UTC(2026, 9, 2),
  localPosition: { x: 12, y: 14, z: 3 }, worldPosition: { x: 500012, y: 4100014, z: 3 }, cameraState: { position: [...CAMERA.position], target: [...CAMERA.target] }, ...over,
} as Annotation);

/** Every reader the feature may use. Anything else it touches on the viewer fails the test. */
const READS = new Set(['clouds', 'getCloud', 'streamingCloud', 'layerProjectOffset', 'isCloudVisible', 'annotate', 'measure', 'renderFigure', 'onDrawnFrame']);

const MERCATOR = { ...(UTM as object), name: 'WGS 84 / Pseudo-Mercator', epsg: 3857 } as never;

function scene(over: { crs?: never; annotations?: Annotation[]; terrain?: boolean; views?: StoredView[]; terrainOf?: string; basis?: null; metres?: null } = {}) {
  const cloud = { name: 'bridge.laz', pointCount: 3600, declaredPointCount: 3600, sourceOrigin: [500000, 4100000, 0], sourceFormat: 'laz' };
  const annotations = over.annotations ?? [note('a1'), note('a2')];
  const drawn = new Set<() => void>();
  const renders: Array<Record<string, unknown>> = [];
  let active: string | null = 'v1';
  let current: unknown = over.terrain ? result : null;
  let render = async (o: Record<string, unknown>): Promise<unknown> => {
    renders.push(o);
    const { bytes, mark } = await picture(o.widthPx as number, o.heightPx as number);
    return { blob: new Blob([bytes as BlobPart]), widthPx: o.widthPx, heightPx: o.heightPx, mark };
  };
  const viewer = new Proxy({
    clouds: () => ['v1'], getCloud: (id: string) => (id === 'v1' ? cloud : undefined), streamingCloud: null, layerProjectOffset: () => [0, 0, 0], isCloudVisible: () => true,
    annotate: { getAnnotations: () => annotations }, measure: { getMeasurements: () => [], getSummaries: () => [] },
    renderFigure: (o: Record<string, unknown>) => render(o),
    onDrawnFrame: (fn: () => void) => { drawn.add(fn); return () => drawn.delete(fn); },
  }, {
    get(t, k) { if (typeof k === 'string' && !READS.has(k)) throw new Error(`The viewer's ${k} was used.`); return (t as Record<string | symbol, unknown>)[k]; },
    set(_t, k) { throw new Error(`The viewer's ${String(k)} was set.`); },
  });
  const env = {
    mapContext: () => ({ linearUnit: 'metre' as const, sceneUpAxis: 'z' as const, verticalUnitToMetres: 1, wkt: null }), basename: () => 'bridge', analysedBasis: over.basis === null ? null : BASIS, groundIsDerived: true,
    digests: async () => ({ sourceSha256: null, sourceSha256Note: 'not computed', analysisInputSha256: null }), refusal: () => null,
  };
  const toasts: string[] = [];
  const shell = {
    getViewer: () => viewer, activeId: () => active, crsService: { context: () => spatialContextFrom(over.crs ?? UTM), current: () => over.crs ?? UTM, crsRevision: () => 1 },
    identity: { recordFor: () => ({ layerId: 'L1', fingerprint: 'f1', displayName: 'bridge.laz' }), stableIdFor: () => 'L1' },
    savedViews: () => over.views ?? [], displayState: () => ({}), toast: (t: string) => { toasts.push(t); },
    panel: () => ({
      currentResultForProvenance: () => current, resultRef: () => null,
      mapSheetSource: () => (current ? { result, env, frame } : null),
      flowPulseInput: () => (current ? { layerId: over.terrainOf ?? 'v1', filename: 'other.laz', isGeographic: false, resolvedUnitToMetres: over.metres === undefined ? 1 : null, sceneUpAxis: 'z', worldOriginX: 500000, worldOriginY: 4100000, worldOriginZ: 0 } : null),
    }),
  } as unknown as ReportSeriesShell;
  return {
    shell, toasts, annotations, renders, cloud, drawn,
    frameDrawn: () => { for (const fn of [...drawn]) fn(); },
    closeScan: () => { active = null; }, dropTerrain: () => { current = null; },
    onRender: (fn: typeof render) => { const was = render; render = async (o) => { await fn(o); return was(o); }; },
    open: async (): Promise<ReportSeriesDialogDeps> => { await openReportSeries(shell); return h.dialogs.at(-1) as ReportSeriesDialogDeps; },
  };
}

const CHOICES: SeriesChoices = {
  title: 'Bridge visit', preparedBy: '', sheet: 'a4', orientation: 'landscape', style: 'light', background: 'tinted', policy: { kind: 'each' },
  notes: true, coordinates: false, dates: false, methodPage: false, items: [],
};
const hooks = (over: Partial<SeriesBuildHooks> = {}): SeriesBuildHooks => ({ signal: new AbortController().signal, onPlan: () => {}, onPage: () => {}, ...over });
const both = (display: string): SeriesChoices['items'] => [{ id: 'a1', display }, { id: 'a2', display }];
const heldZone = (over: Partial<HeldZoneSummary> = {}): HeldZoneSummary => ({
  name: 'North bank', payload: ZONE, analysedBasis: {} as never, ring: [[5, 5], [20, 5], [20, 20], [5, 20]], settings: { rule: 'centre', edgeTolerance: 0, cellSize: 1 }, result, layerId: 'v1', isStale: () => false, ...over,
});

beforeEach(() => { h.dialogs.length = 0; h.downloads.length = 0; vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] }); });
afterEach(() => { vi.unstubAllGlobals(); holdZoneSummary(heldZone({ isStale: () => true })); });

describe('what a report series offers', () => {
  it('needs an open scan and something to report', async () => {
    const none = scene({ annotations: [] });
    await none.open();
    expect(none.toasts).toEqual(['There is nothing to report yet. Add a finding with Annotate, or analyse a boundary for a zone summary.']);
    none.closeScan();
    await openReportSeries(none.shell);
    expect(none.toasts.at(-1)).toBe('Open a scan first. A report series describes the open scan.');
    expect(h.dialogs).toEqual([]);
  });

  it('offers only pictures without a terrain result, and says what a map needs', async () => {
    const d = await scene().open();
    expect(d.items.map((i) => i.displays.map((x) => x.value))).toEqual([['camera'], ['camera']]);
    expect(d.notes).toEqual(['Maps in plan need a current terrain result. Run Analyse on this scan first.']);
    expect(d.methodPage).toBe(d.notes[0]);
  });

  it('gives a finding with no view and no terrain its reason', async () => {
    const d = await scene({ annotations: [note('a1', { cameraState: undefined })] }).open();
    expect(d.items[0]!.unavailable).toBe('It has no recorded view, and there is no saved view. Maps in plan need a current terrain result. Run Analyse on this scan first.');
  });

  it('offers a map first with the terrain of this scan, and none with the terrain of another', async () => {
    const own = await scene({ terrain: true }).open();
    expect(own.items[0]!.displays.map((x) => x.value)).toEqual(['plan', 'camera']);
    expect(own.notes).toEqual([]);
    const other = await scene({ terrain: true, terrainOf: 'v9' }).open();
    expect(other.items[0]!.displays.map((x) => x.value)).toEqual(['camera']);
    expect(other.notes[0]).toContain('The terrain on the Analyse panel is of other.laz.');
  });

  it('offers no map on Web Mercator, whose scale would not be the ground scale', async () => {
    const d = await scene({ terrain: true, crs: MERCATOR }).open();
    expect(d.items[0]!.displays.map((x) => x.value)).toEqual(['camera']);
    expect(d.notes).toEqual(['Maps in plan need a coordinate system whose units are ground distances. Web Mercator units are not. Reproject the scan, for example to UTM.']);
  });

  it('offers the held zone summary only for the terrain on screen', async () => {
    holdZoneSummary(heldZone());
    expect((await scene({ terrain: true }).open()).items.at(-1)).toMatchObject({ id: ZONE_ITEM_ID, title: 'Zone: North bank', kind: 'zone' });
    expect((await scene()).toasts).toEqual([]);
    expect((await scene().open()).items.map((i) => i.kind)).toEqual(['finding', 'finding']);
    holdZoneSummary(heldZone({ result: { ...result } }));
    expect((await scene({ terrain: true }).open()).items.map((i) => i.kind)).toEqual(['finding', 'finding']);
  });

  it('copies the findings when it opens, so a later edit changes no page', async () => {
    const s = scene();
    const d = await s.open();
    s.annotations[0]!.title = 'Renamed later';
    const { ts } = await textsOf(() => d.build({ ...CHOICES, items: both('camera') }, hooks()));
    expect(ts.some((t) => t.text.includes('Crack a1'))).toBe(true);
    expect(ts.some((t) => t.text.includes('Renamed later'))).toBe(false);
  });
});

describe('the PDF of a report series', () => {
  it('lists the zone summary with the reason when its terrain cannot be drawn as a map', async () => {
    holdZoneSummary(heldZone());
    const zone = (await scene({ terrain: true, metres: null }).open()).items.at(-1);
    expect(zone).toMatchObject({ id: ZONE_ITEM_ID, displays: [], unavailable: "Maps in plan need known ground units. The scan's coordinate system does not give them." });
  });

  it('draws two findings and a zone as maps in the order chosen, and saves that file', async () => {
    holdZoneSummary(heldZone());
    const s = scene({ terrain: true });
    const d = await s.open();
    const plans: number[] = [];
    const { ts, result: made } = await textsOf(() => d.build(
      { ...CHOICES, items: [{ id: ZONE_ITEM_ID, display: 'plan' }, { id: 'a2', display: 'plan' }, { id: 'a1', display: 'camera' }] },
      hooks({ onPlan: (p) => plans.push(p.pages.length) }),
    ));
    if (made.state !== 'ready') throw new Error(JSON.stringify(made));
    expect(plans).toEqual([3]);
    expect(made.plan.items.map((i) => [i.title, i.denominator !== null])).toEqual([['Zone: North bank', true], ['Crack a2', true], ['Crack a1', false]]);
    expect(ts.map((t) => t.text)).toEqual(expect.arrayContaining(['1 / 3', '3 / 3', 'bridge.laz']));
    expect(d.save(made.bytes, 'Bridge visit')).toEqual({ name: 'Bridge-visit.pdf' });
    expect(new Uint8Array(await h.downloads[0]!.blob.arrayBuffer())).toEqual(made.bytes);
  });

  it('prints coordinates and dates only when they are asked for', async () => {
    const d = await scene().open();
    const plain = await textsOf(() => d.build({ ...CHOICES, items: both('camera') }, hooks()));
    expect(plain.ts.some((t) => /500,?012|2026-10-01/.test(t.text))).toBe(false);
    const full = await textsOf(() => d.build({ ...CHOICES, coordinates: true, dates: true, items: both('camera') }, hooks()));
    const text = full.ts.map((t) => t.text).join(' ');
    expect(text).toMatch(/500.?012\.00/);
    expect(text).toContain('2026-10-01');
  });

  it('keeps the statement that a finding was recorded on another file', async () => {
    const sourceRecord = { basis: 'differs', fileName: 'other-2019.laz', sha256: 'ab'.repeat(32), elevation: 33.528 } as const;
    const d = await scene({ terrain: true, annotations: [note('a1', { sourceRecord }), note('a2')] }).open();
    for (const display of ['camera', 'plan']) for (const notes of [true, false]) {
      const { ts } = await textsOf(() => d.build({ ...CHOICES, notes, items: both(display) }, hooks()));
      const pages = [...new Set(ts.map((t) => t.page))].map((p) => ts.filter((t) => t.page === p).map((t) => t.text).join(' ').replace(/\s+/g, ' '));
      expect(pages.map((p) => p.includes('Recorded on a file with different contents: “other-2019.laz”, SHA-256 abababababab.'))).toEqual([true, false]);
    }
  });

  it('prints the position on a scan in degrees to seven decimals', async () => {
    const s = scene({ annotations: [note('a1', { worldPosition: { x: -122.419416, y: 37.774929, z: 12.5 } })] });
    Object.assign(s.shell.crsService, { context: () => spatialContextFrom(WGS84), current: () => WGS84 });
    const d = await s.open();
    const { ts } = await textsOf(() => d.build({ ...CHOICES, coordinates: true, items: [{ id: 'a1', display: 'camera' }] }, hooks()));
    expect(ts.map((t) => t.text).join(' ').replaceAll('−', '-')).toContain('-122.4194160, 37.7749290, 12.50');
  });

  it.each([['es', 'Zona: North bank', 'Serie de informe'], ['pt', 'Zona: North bank', 'Série de relatório'], ['fr', 'Zone : North bank', 'Série de rapport'], ['de', 'Zone: North bank', 'Berichtsreihe']] as const)('words the zone heading and the default title in the export language (%s)', async (lang, zone, title) => {
    setExportLanguage(lang);
    try {
      holdZoneSummary(heldZone());
      const d = await scene({ terrain: true }).open();
      const { ts } = await textsOf(() => d.build({ ...CHOICES, title: 'Report series', items: [{ id: ZONE_ITEM_ID, display: 'plan' }] }, hooks()));
      const all = ts.map((t) => t.text);
      expect(all).toContain(zone);
      expect(all.some((t) => t.endsWith(` · ${title}`))).toBe(true);
      expect(all.join(' ')).not.toContain('Report series');
    } finally { setExportLanguage('en'); }
  });

  it('takes each picture from the recorded camera with a pose of its own, once', async () => {
    const s = scene();
    const d = await s.open();
    await d.build({ ...CHOICES, items: both('camera') }, hooks());
    await d.build({ ...CHOICES, title: 'Another title', items: both('camera') }, hooks());
    expect(s.renders).toHaveLength(2);
    expect(s.renders[0]).toMatchObject({ pose: CAMERA, mark: [12, 14, 3] });
  });

  it('refuses a map when what was read of the scan is not recorded', async () => {
    const d = await scene({ terrain: true, basis: null }).open();
    expect(await d.build({ ...CHOICES, items: both('plan') }, hooks())).toMatchObject({ state: 'refused', code: 'coverage.incomplete' });
  });

  it('refuses a saved view that is gone and makes no file', async () => {
    const d = await scene().open();
    expect(await d.build({ ...CHOICES, items: [{ id: 'a1', display: 'view:Gone' }] }, hooks())).toEqual({ state: 'refused', code: 'view.missing', detail: 'The saved view "Gone" is not in the session.' });
  });

  it('stops during page two and makes no file', async () => {
    const s = scene();
    const stop = new AbortController();
    s.onRender(async () => { if (s.renders.length === 1) stop.abort(); });
    const made = await (await s.open()).build({ ...CHOICES, items: both('camera') }, hooks({ signal: stop.signal }));
    expect(made).toMatchObject({ state: 'cancelled', code: 'series.cancelled' });
  });

  it('makes no file once the scan or the terrain is not the one it opened on, and writes none already made', async () => {
    const s = scene({ terrain: true });
    const d = await s.open();
    const ready = await d.build({ ...CHOICES, items: both('plan') }, hooks());
    if (ready.state !== 'ready') throw new Error(ready.detail);
    const changed = vi.fn();
    d.onScanChange(changed);
    s.frameDrawn();
    expect(changed).not.toHaveBeenCalled();
    s.dropTerrain();
    s.frameDrawn();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await d.build({ ...CHOICES, items: both('camera') }, hooks())).toMatchObject({ state: 'stale', code: 'source.changed' });
    expect(d.save(ready.bytes, 'x')).toEqual({ refused: expect.stringContaining('changed since this dialog was opened') });
    expect(h.downloads).toEqual([]);
  });

  it('says which page failed when a picture cannot be drawn', async () => {
    const s = scene();
    s.onRender(async () => { throw new Error('The graphics device was lost.'); });
    expect(await (await s.open()).build({ ...CHOICES, items: both('camera') }, hooks())).toMatchObject({ state: 'failed', code: 'page.failed', detail: expect.stringContaining('Crack a1') });
  });

  it('draws the pictures again when points arrive while they are made, and gives up while points keep arriving', async () => {
    const s = scene();
    s.onRender(async () => { if (s.renders.length === 0) s.cloud.pointCount = 3601; });
    const d = await s.open();
    const { ts, result: made } = await textsOf(() => d.build({ ...CHOICES, items: both('camera') }, hooks()));
    expect(made.state).toBe('ready');
    expect(ts.some((t) => t.text.includes('3,601'))).toBe(true);
    const busy = scene();
    busy.onRender(async () => { busy.cloud.pointCount++; });
    expect(await (await busy.open()).build({ ...CHOICES, items: both('camera') }, hooks())).toMatchObject({ state: 'failed', code: 'points.loading' });
  });
});

describe('the cameras of the pages', () => {
  const pose = { position: [1, 2, 3], target: [4, 5, 6] };
  const record = { layerId: 'L1', sourceFingerprint: 'f1', sourceName: 'bridge.laz', sourceOrigin: [499990, 4100000, 0], sourceToProject: [0, 0, 0], upAxis: 'z' };

  it('moves a saved view to where its scan is drawn, and drops one whose scan is closed', () => {
    const { shell } = scene();
    const v = shell.getViewer();
    expect(viewCamera({ pose, scan: undefined } as never, v, shell.identity)).toEqual(pose);
    expect(viewCamera({ pose, scan: record } as never, v, shell.identity)).toEqual({ position: [-9, 2, 3], target: [-6, 5, 6] });
    expect(viewCamera({ pose, scan: { ...record, layerId: 'gone' } } as never, v, shell.identity)).toBeNull();
  });

  it('uses the saved view chosen for a finding, else its own camera', () => {
    const findings = new Map([['a1', { note: note('a1') }], ['a2', { note: note('a2') }]]);
    const views = new Map([['North pier', { camera: pose, ownDisplay: true }]]);
    const cameras = plannedCameras({ findings, views } as never, [{ id: 'a1', display: 'view:North pier' }, { id: 'a2', display: 'camera' }], 'z') as Map<string, unknown>;
    expect(cameras.get('a1')).toEqual(pose);
    expect(cameras.get('a2')).toEqual({ position: [...CAMERA.position], target: [...CAMERA.target] });
    findings.set('a2', { note: note('a2', { cameraState: undefined }) });
    expect(plannedCameras({ findings, views } as never, [{ id: 'a2', display: 'camera' }], 'z')).toEqual({ problem: expect.stringContaining('"Crack a2"') });
  });

  it('allows less memory on a small device', () => {
    const mib = 1024 * 1024;
    expect([undefined, 8, 2, 0.5].map((g) => seriesBudget(g) / mib)).toEqual([512, 512, 256, 64]);
  });
});
