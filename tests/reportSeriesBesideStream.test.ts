/**
 * A report series while a large LAS is streamed from disk beside a loaded scan.
 *
 * The series is about the active loaded scan. Its pages state that scan's own
 * coordinate system, height reference and units, and its maps in plan need a
 * terrain run that read the scan.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));
vi.mock('../src/ui/reportSeriesDialog', () => ({ openReportSeriesDialog: (d: unknown) => { dialogs.push(d); } }));
vi.mock('../src/lazyChunks', async (orig) => {
  const real = await import('../src/render/measure/mapSheetSeriesPdf');
  const { loadFont } = await import('./helpers/reportSeriesStates');
  return {
    ...(await orig<object>()),
    loadReportSeriesPdf: async () => ({ ...real, buildReportSeriesPdf: (i: never, o: object) => real.buildReportSeriesPdf(i, { ...o, loadFont }) }),
  };
});
import { openReportSeries, type ReportSeriesShell } from '../src/app/reportSeriesWiring';
import type { CrsInfo } from '../src/io/crs';
import type { Annotation } from '../src/render/annotate/types';
import type { ReportSeriesDialogDeps } from '../src/ui/reportSeriesDialog';
import { picture, textsOf } from './helpers/reportSeriesStates';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['US survey feet', COLORADO_FEET],
  ['another UTM zone', UTM31],
  ['WGS 84 degrees', { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true }],
  ['no coordinate system', undefined],
];
/** Said on a picture taken while another scan is on screen. */
const OTHER_SCANS = "Other open scans were on screen, so the picture can also show their points. ";

beforeAll(installPage);
beforeEach(() => { dialogs.length = 0; vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] }); });
afterEach(() => { vi.unstubAllGlobals(); });

/** a.las, with returns close enough for a map of its terrain, and one finding on it. */
function scan(crs: CrsInfo | undefined): { s: MixedScene; a: string } {
  const s = openMixedScene();
  const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], crs, { step: 0.25, n: 81 }));
  s.annotations.push({
    id: 'n1', title: 'Crack', note: '', type: 'warning', createdAt: 1, updatedAt: 1, localPosition: { x: 5, y: 5, z: 1 }, worldPosition: { x: 500_005, y: 4_500_005, z: 101 },
    cameraState: { position: [5, -20, 20], target: [5, 5, 1] }, owner: { layerId: s.stableIdFor(a), frame: 'project' },
  } as unknown as Annotation);
  return { s, a };
}

/** Run the terrain and open the series on the scene: what it offers, and the text of the page made with each display. */
async function series(s: MixedScene) {
  const { result, frame } = await s.analyse();
  const panel = result ? s.heldPanel(frame) : null;
  Object.defineProperty(s.viewer, 'onDrawnFrame', { value: () => () => {}, configurable: true });
  Object.defineProperty(s.viewer, 'renderFigure', {
    value: async ({ widthPx, heightPx }: { widthPx: number; heightPx: number }) => {
      const { bytes, mark } = await picture(widthPx, heightPx);
      return { blob: new Blob([bytes as BlobPart]), widthPx, heightPx, mark };
    }, configurable: true,
  });
  await openReportSeries({
    getViewer: () => s.viewer, crsService: s.exportDeps.frameSource!.crs, activeId: () => s.scans.activeId ?? s.viewer.streamingCloud?.id ?? null,
    identity: { recordFor: () => ({ layerId: 'layer-a.las', fingerprint: 'f', displayName: 'a.las' }), stableIdFor: s.stableIdFor },
    savedViews: () => [], displayState: () => ({}), panel: () => panel, toast: (m: string) => { throw new Error(m); },
  } as unknown as ReportSeriesShell);
  const dialog = dialogs.at(-1) as ReportSeriesDialogDeps, displays = dialog.items[0]!.displays.map((d) => d.value);
  const pages: Record<string, string> = {};
  for (const display of displays) {
    const { ts, result: made } = await textsOf(() => dialog.build({
      title: 'Visit', preparedBy: '', sheet: 'a4', orientation: 'landscape', style: 'light', background: 'tinted', policy: { kind: 'each' },
      notes: true, coordinates: true, dates: false, methodPage: false, items: [{ id: 'n1', display }],
    }, { signal: new AbortController().signal, onPlan: () => {}, onPage: () => {} }));
    if (made.state !== 'ready') throw new Error(JSON.stringify(made));
    pages[display] = ts.map((t) => t.text).join(' ').replace(OTHER_SCANS, '').replace(/\d{4}-\d\d-\d\d UTC/g, 'the day');
  }
  return { notes: dialog.notes, displays, pages };
}

describe('a report series on a loaded scan beside a stream', { timeout: 60_000 }, () => {
  it.each(STREAMS)('has the pages it has with the scan alone: the stream declares %s', async (_, crs) => {
    const { s } = scan(UTM33);
    s.stream(crs);
    const seen = await series(s);
    expect(seen).toEqual(await series(scan(UTM33).s));
    expect(seen.displays).toEqual(['plan', 'camera']);
    for (const page of Object.values(seen.pages)) expect(page).toMatch(/Scan a\.las CRS WGS 84 \/ UTM zone 33N Vertical EGM2008 Units m horizontal, m vertical/);
  });

  it('states no units for a scan that has no system', async () => {
    const { s } = scan(undefined);
    s.stream(COLORADO_FEET);
    const seen = await series(s);
    expect(seen).toEqual(await series(scan(undefined).s));
    expect(seen.displays).toEqual(['camera']);
  });

  it('has no map in plan after a run with the scan hidden: the run is refused, and the stream is not read', async () => {
    const p: number[] = [];
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) p.push(i / 2, j / 2, i / 8);
    const { s, a } = scan(UTM33);
    s.stream(COLORADO_FEET, undefined, { node: Float32Array.from(p) });
    const analyse = s.analyse;
    s.analyse = async (during) => { s.hide(a); try { return await analyse(during); } finally { s.show(a); } };
    const seen = await series(s);
    expect(seen.displays).toEqual(['camera']);
    expect(seen.notes).toEqual(['Maps in plan need a current terrain result. Run Analyse on this scan first.']);
    expect(seen.pages.camera).toContain('CRS WGS 84 / UTM zone 33N');
  });
});
