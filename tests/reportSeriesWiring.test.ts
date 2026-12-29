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
import { gridIdentity } from '../src/terrain/ground/gridIdentity';
import type { TerrainFinding } from '../src/terrain/inspection/findingRecord';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { defaultContourShapeStyle } from '../src/terrain/contour/contourShapeStyle';
import { seriesLayout } from '../src/render/measure/mapSheetSeriesPdf';
import { holdZoneSummary, type HeldZoneSummary } from '../src/app/heldZoneSummary';
import { openReportSeries, plannedCameras, seriesBudget, ZONE_ITEM_ID, type ReportSeriesShell } from '../src/app/reportSeriesWiring';
import { viewCamera } from '../src/app/sessionViewFrame';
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

function scene(over: { crs?: never; annotations?: Annotation[]; terrain?: boolean; grid?: typeof result; views?: StoredView[]; terrainOf?: string; basis?: null; metres?: null } = {}) {
  const cloud = { name: 'bridge.laz', pointCount: 3600, declaredPointCount: 3600, sourceOrigin: [500000, 4100000, 0], sourceFormat: 'laz' };
  const annotations = over.annotations ?? [note('a1'), note('a2')];
  const drawn = new Set<() => void>();
  const renders: Array<Record<string, unknown>> = [];
  let active: string | null = 'v1';
  const shown = over.grid ?? result;
  let current: unknown = over.terrain ? shown : null;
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
      mapSheetSource: () => (current ? { result: shown, env, frame } : null),
      flowPulseInput: () => (current ? { result: shown, layerId: over.terrainOf ?? 'v1', filename: 'other.laz', isGeographic: false, resolvedUnitToMetres: over.metres === undefined ? 1 : null, sceneUpAxis: 'z', worldOriginX: 500000, worldOriginY: 4100000, worldOriginZ: 0 } : null),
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

  describe('of a finding saved from a group of cells', () => {
    // A point shows 40 cells, 20 m here, and the whole grid is over 29 m wide.
    const fine = contoursFromCore(computeTerrainCore(hill, { cellSizeM: 0.5, crs: 'EPSG:32610', verticalUnitToMetres: 1 }), { intervalM: 1, shapeStyle: defaultContourShapeStyle });
    const { dtm } = fine;
    const own = gridIdentity(dtm, { x: 500000, y: 4100000, z: 0 }, { crs: dtm.crs ?? 'the scan\'s coordinate system', horizontalUnitToMetres: 1, verticalUnitToMetres: null });
    const group = (gridId: string, bounds: readonly [number, number, number, number] = [0, 0, dtm.cols - 1, dtm.rows - 1]): Annotation => {
      const cells = (bounds[2] - bounds[0] + 1) * (bounds[3] - bounds[1] + 1);
      return note('a1', {
        localPosition: { x: dtm.originH1 + 0.25, y: dtm.originH2 + 0.25, z: 0 },
        terrainFinding: { payload: { gridId, bounds, componentKey: 0, focusCell: [bounds[0], bounds[1]], reasonCode: 1, levelCounts: [0, cells, 0], measured: 0, interpolated: cells, maxResidual: null, zUnit: 'm', sensitivityIncluded: false } } as unknown as TerrainFinding,
      });
    };
    const pageOf = async (annotation: Annotation) => {
      const d = await scene({ terrain: true, grid: fine, annotations: [annotation, note('a2', { localPosition: { x: dtm.originH1 + 0.5, y: dtm.originH2 + 0.5, z: 0 } })] }).open();
      const { ts, result: made } = await textsOf(() => d.build({ ...CHOICES, items: both('plan') }, hooks()));
      if (made.state !== 'ready') throw new Error(made.detail);
      const pages = [...new Set(ts.map((t) => t.page))].map((p) => ts.filter((t) => t.page === p).map((t) => t.text).join(' ').replace(/\s+/g, ' '));
      return { page: pages[0]!, plain: pages[1]!, denominators: made.plan.items.map((i) => i.denominator!) };
    };

    it('fits the map to the whole group and prints its ground size', async () => {
      const { page, plain, denominators } = await pageOf(group(own));
      expect(page).toContain(`${(dtm.cols / 2).toFixed(2)} × ${(dtm.rows / 2).toFixed(2)} m`);
      const { inner } = seriesLayout('a4', 'landscape');
      const metres = (pt: number): number => (pt / 72) * 0.0254 * denominators[0]!;
      expect(metres(inner.w)).toBeGreaterThan(1.2 * (dtm.cols / 2));
      expect(metres(inner.h)).toBeGreaterThan(1.2 * (dtm.rows / 2));
      expect(denominators[0]).toBeGreaterThan(denominators[1]!);
      expect(page).toContain('Bounds of the group');
      expect(page).not.toContain('one cell of the group');
      expect(plain).not.toContain('group');
    });

    it('says that a group of another grid is not outlined, and still prints its figures', async () => {
      for (const other of [group('grid-other'), group(own, [0, 0, dtm.cols, dtm.rows - 1])]) {
        const { page, denominators } = await pageOf(other);
        expect(page).toContain('The group was saved on another terrain grid, so its bounds are not drawn. The mark was placed on one cell of the group');
        expect(page).toContain('from the south');
        expect(denominators[0]).toBe(denominators[1]);
      }
    });
  });

  it('marks UTC days, and prints the day of an observation as it was typed', async () => {
    const zone = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    try {
      expect(new Date().getTimezoneOffset()).toBe(-540);
      const issue = { severity: 'high', status: 'open', observedAt: new Date(2026, 8, 30).getTime() } as const;
      const d = await scene({ annotations: [note('a1', { type: 'issue', issue })] }).open();
      const { ts } = await textsOf(() => d.build({ ...CHOICES, dates: true, items: [{ id: 'a1', display: 'camera' }] }, hooks()));
      expect(ts.map((t) => t.text)).toEqual(expect.arrayContaining(['2026-10-01 UTC', '2026-10-02 UTC', '2026-09-30']));
    } finally {
      if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
  });

  it('leaves out the day of an observation that is not a valid date', async () => {
    const issue = { severity: 'high', status: 'open', observedAt: 1e20 } as const;
    const d = await scene({ annotations: [note('a1', { type: 'issue', issue })] }).open();
    const { ts, result: made } = await textsOf(() => d.build({ ...CHOICES, dates: true, items: [{ id: 'a1', display: 'camera' }] }, hooks()));
    expect(made.state).toBe('ready');
    const texts = ts.map((t) => t.text);
    expect(texts).toContain('2026-10-01 UTC');
    expect(texts.filter((x) => /NaN|Observed/.test(x))).toEqual([]);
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

  it.each([
    ['us-survey-foot', 1200 / 3937, undefined, 'US ft horizontal, US ft vertical (unit unverified)'],
    ['us-survey-foot', 1200 / 3937, 1200 / 3937, 'US ft horizontal, US ft vertical'],
    ['us-survey-foot', 1200 / 3937, 1, 'US ft horizontal, m vertical'],
    ['foot', 0.3048, 0.3048, 'ft horizontal, ft vertical'],
    ['foot', 0.3048, 1200 / 3937, 'ft horizontal, US ft vertical'],
    ['metre', 1, 1200 / 3937, 'm horizontal, US ft vertical'],
  ] as const)('names the unit of each axis of a scan in %s (%d m) with heights at %s', async (linearUnit, linearUnitToMetres, verticalUnitToMetres, line) => {
    const crs = { ...(UTM as object), linearUnit, linearUnitToMetres, verticalUnitToMetres } as never;
    const d = await scene({ crs }).open();
    const { ts } = await textsOf(() => d.build({ ...CHOICES, items: [{ id: 'a1', display: 'camera' }] }, hooks()));
    const page = ts.map((t) => t.text).join(' ').replace(/\s+/g, ' ');
    expect(page).toContain(`Units ${line}`);
    if (!line.includes('unverified')) expect(page).not.toContain('unit unverified');
  });

  it('prints the position on a scan in degrees to seven decimals', async () => {
    const s = scene({ annotations: [note('a1', { worldPosition: { x: -122.419416, y: 37.774929, z: 12.5 } })] });
    Object.assign(s.shell.crsService, { context: () => spatialContextFrom(WGS84), current: () => WGS84 });
    const d = await s.open();
    const { ts } = await textsOf(() => d.build({ ...CHOICES, coordinates: true, items: [{ id: 'a1', display: 'camera' }] }, hooks()));
    expect(ts.map((t) => t.text).join(' ').replaceAll('−', '-')).toContain('-122.4194160 · 37.7749290 · 12.50');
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
    const views = [{ name: 'North pier', camera: pose, ownDisplay: true }];
    const cameras = plannedCameras({ findings, views } as never, [{ id: 'a1', display: 'view:North pier' }, { id: 'a2', display: 'camera' }], 'z') as Map<string, unknown>;
    expect(cameras.get('a1')).toEqual(pose);
    expect(cameras.get('a2')).toEqual({ position: [...CAMERA.position], target: [...CAMERA.target] });
    findings.set('a2', { note: note('a2', { cameraState: undefined }) });
    expect(plannedCameras({ findings, views } as never, [{ id: 'a2', display: 'camera' }], 'z')).toEqual({ problem: expect.stringContaining('"Crack a2"') });
  });

  describe('of two views with one name', () => {
    const at = (x: number) => ({ position: [x, 0, 9], target: [x, 5, 0] });
    const stored = (name: string, x: number, over: object = {}): StoredView => ({ name, pose: at(x), scan: undefined, ...over }) as unknown as StoredView;
    const views = [stored('Pier', 1), stored('Deck', 2), stored('Pier', 3)];
    const options = (d: ReportSeriesDialogDeps) => d.items[0]!.displays.filter((x) => x.value !== 'camera');
    const drawnFrom = async (list: StoredView[], pick: (d: ReportSeriesDialogDeps) => string) => {
      const s = scene({ views: list });
      const d = await s.open();
      const made = await d.build({ ...CHOICES, items: [{ id: 'a1', display: pick(d) }] }, hooks());
      return { made, poses: s.renders.map((r) => r.pose) };
    };

    it('tells them apart in the list, and draws the page from the one chosen', async () => {
      const d = await scene({ views }).open();
      expect(options(d).map((x) => x.label)).toEqual(['Saved view: Pier (1 of 2 with this name)', 'Saved view: Deck', 'Saved view: Pier (2 of 2 with this name)']);
      expect(new Set(options(d).map((x) => x.value)).size).toBe(3);
      for (const [i, x] of [1, 2, 3].entries()) expect((await drawnFrom(views, (o) => options(o)[i]!.value)).poses).toEqual([at(x)]);
    });

    it('takes the last one for a choice that gives the name', async () => {
      expect((await drawnFrom(views, () => 'view:Pier')).poses).toEqual([at(3)]);
    });

    it('says on the page which of them stores another display', async () => {
      const shown = { state: {} };
      const pageText = async (list: StoredView[], i: number): Promise<string> => {
        const d = await scene({ views: list }).open();
        const { ts } = await textsOf(() => d.build({ ...CHOICES, items: [{ id: 'a1', display: options(d)[i]!.value }] }, hooks()));
        return ts.map((t) => t.text).join(' ').replace(/\s+/g, ' ');
      };
      const list = [stored('Pier', 1, shown), stored('Deck', 2, shown), stored('Pier', 3, shown)];
      expect(await pageText(list, 0)).toContain('not those stored in the saved view "Pier" (1 of 2 with this name).');
      expect(await pageText(list, 2)).toContain('not those stored in the saved view "Pier" (2 of 2 with this name).');
      expect(await pageText(list, 1), 'control: one of its name').toContain('not those stored in the saved view "Deck".');
      expect(await pageText(views, 0), 'control: no stored display').not.toContain('stored in the saved view');
    });

    it('offers the one whose scan is open, and refuses the name when the last one is on a closed scan', async () => {
      const list = [stored('Pier', 1), stored('Pier', 3, { scan: { ...record, layerId: 'gone', sourceFingerprint: 'other' } })];
      const first = await drawnFrom(list, (d) => { expect(options(d).map((x) => x.label)).toEqual(['Saved view: Pier (1 of 2 with this name)']); return options(d)[0]!.value; });
      expect(first.poses).toEqual([at(1)]);
      const named = await drawnFrom(list, () => 'view:Pier');
      expect(named.made).toEqual({ state: 'refused', code: 'view.missing', detail: 'The saved view "Pier" is not in the session.' });
      expect(named.poses).toEqual([]);
    });
  });

  it('allows less memory on a small device', () => {
    const mib = 1024 * 1024;
    expect([undefined, 8, 2, 0.5].map((g) => seriesBudget(g) / mib)).toEqual([512, 512, 256, 64]);
  });
});
