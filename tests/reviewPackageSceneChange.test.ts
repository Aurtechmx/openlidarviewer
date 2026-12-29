/**
 * reviewPackageSceneChange.test.ts: the scene changes while a review package is
 * being made.
 *
 * Making a package waits for modules, file hashes, the dialog, the report and
 * the picture. At each wait a scan can open, close or become active, and a
 * measurement can be edited. The dialog, the panel, the download, the PDF
 * engine and the image decoder are stand-ins: the PDF names the scan it
 * describes, and the picture names the scans on screen when it was taken.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewPackageChoices } from '../src/ui/reviewPackageDialog';
import type { ReviewPanelOptions } from '../src/ui/reviewPanel';

const dialog = vi.hoisted(() => ({ next: null as unknown, open: null as (() => void) | null }));
vi.mock('../src/ui/reviewPackageDialog', () => ({ openReviewPackageDialog: vi.fn(async () => { dialog.open?.(); return dialog.next; }) }));
/** A wait of the browser, at which an edit or a click can come in. */
const later = vi.hoisted(() => (): Promise<void> => new Promise((r) => { setTimeout(r); }));
/** The code that reads the figures comes over the network at its first use in a package. */
const chunk = vi.hoisted(() => ({ arrives: null as (() => void) | null }));
vi.mock('../src/lazyChunks', async (orig) => {
  const real = await orig<typeof import('../src/lazyChunks')>();
  return {
    ...real,
    loadMeasurementExportActions: async () => {
      if (chunk.arrives) {
        await later();
        chunk.arrives?.();
        chunk.arrives = null;
      }
      return real.loadMeasurementExportActions();
    },
  };
});
const panels = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: unknown) => { panels.push(opts); return { element: {}, setSource() {}, setRestore() {}, dispose() {} }; },
}));
const saved = vi.hoisted(() => [] as Blob[]);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob) => { saved.push(blob); } }));

import { createReviewPackage, type ReviewShell } from '../src/app/reviewPackageWiring';
import { generateReportPdf, type ReportExportDeps } from '../src/app/reportExport';
import type { MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import { sessionImportOrigins } from '../src/app/projectFrame';
import * as reportSerializers from '../src/export/measurementReport';
import { bindRemoteSource } from '../src/io/catalog/curatedLocations';
import { serializeSession } from '../src/io/session';
import { loadMeasurementExportActions } from '../src/lazyChunks';
import type { Measurement } from '../src/render/measure/types';
import { openReviewPackage } from '../src/review/openPackage';

const PICTURE = 'The picture of the current view is left out: a scan was opened, closed or made active while the package was being made.';
const REPORT = 'The scan report is left out: a scan was opened, closed or made active while the package was being made.';

let drawn = '';
beforeAll(() => {
  vi.stubGlobal('document', { body: { append: () => {} } });
  vi.stubGlobal('createImageBitmap', async (b: Blob) => { drawn = await b.text(); return { width: 3200, height: 1600, close: () => {} }; });
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { drawImage: () => {} }; }
    async convertToBlob() { return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), drawn], { type: 'image/jpeg' }); }
  });
});
afterAll(() => { vi.unstubAllGlobals(); });
beforeEach(() => { saved.length = 0; });

const scan = (name: string) => ({
  name, sourceFormat: 'las', pointCount: 100, sourceOrigin: [0, 0, 0], bounds: () => ({ min: [0, 0, 0], max: [40, 40, 1] }), metadata: {},
});

const SUPPORTED = { grade: 'green', caption: 'Supported: close to measured points', reasons: ['Both endpoints are close to returns.'], presentable: true };

const distance = (id: string, name: string, metres: number): Measurement => ({
  id, kind: 'distance', name, closed: false, points: [[0, 0, 0], [metres, 0, 0]], trust: SUPPORTED,
  pickLayers: ['L1'], owner: { layerId: 'L1', frame: 'source-local' },
} as unknown as Measurement);
const finding = (id: string, title: string, linkedMeasurementId: string) => ({
  id, title, type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'L1', owner: { layerId: 'L1', frame: 'source-local' }, linkedMeasurementId,
});

const FRAME = {
  unitToMetres: 1, verticalUnitToMetres: 1, verticalUnitKnown: true, verticalUnitInvalid: false, crsKnown: true, geographic: false, verticalRefused: false, projected: true,
};
const STABLE: Record<string, string> = { v1: 'L1', v2: 'L2', v2b: 'L2', v3: 'L3' };

/** The wait during which the scene changes, in the order of a package: the last three are the report module, the report and the picture. */
type Wait = 'chunk' | 'figures' | 'files' | 'dialog' | 'module' | 'report' | 'picture';
interface Scene {
  active: string | null;
  /** The coordinate system of the active scan. */
  crs: { epsg: number; name: string };
  readonly clouds: Map<string, ReturnType<typeof scan>>;
  readonly measurements: Measurement[];
  /** The units and refusals of the measure tool. */
  readonly tool: typeof FRAME & { unitSystem: 'metric' | 'imperial' };
}

/** Makes a package of pier.laz (active) and pier-june.laz, with `change` at one wait, and reads what is in it. */
async function make(o: { at?: Wait; duringReport?: (s: Scene) => void; duringPicture?: (s: Scene) => void; onSecond?: boolean; change?: (s: Scene) => void; over?: Partial<ReviewPackageChoices>; viewer?: object; terrain?: () => object | null; sourceIdentity?: ReviewShell['sourceIdentity'] } = {}) {
  const scene: Scene = { tool: { ...FRAME, unitSystem: 'metric' }, active: 'v1', crs: { epsg: 32633, name: 'WGS 84 / UTM zone 33N' }, clouds: new Map([['v1', scan('pier.laz')], ['v2', scan('pier-june.laz')]]), measurements: [distance('m1', 'Wall length', 12), distance('m2', 'Crack', 5)] };
  // The second measurement is on pier-june.laz.
  if (o.onSecond) Object.assign(scene.measurements[1]!, { pickLayers: ['L2'], owner: { layerId: 'L2', frame: 'source-local' } });
  const annotations = [finding('a1', 'Spall', 'm1'), finding('a2', 'Crack', 'm2')];
  const sessionJson = async (): Promise<string> => serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: structuredClone(scene.measurements), annotations,
  } as unknown as Parameters<typeof serializeSession>[0]);
  let reached = false;
  const reach = (wait: Wait): void => {
    if (wait !== o.at || reached) return;
    reached = true;
    o.change!(scene);
  };
  chunk.arrives = () => reach('chunk');
  dialog.open = () => reach('dialog');
  const taken: string[] = [];
  const viewer = {
    clouds: () => [...scene.clouds.keys()],
    getCloud: (id: string) => scene.clouds.get(id),
    streamingCloud: null,
    layerProjectOffset: () => null,
    annotate: { attachments: { get: () => undefined }, getAnnotations: () => annotations },
    measure: Object.assign(scene.tool, { getMeasurements: () => scene.measurements, worldUp: [0, 0, 1], geographicCrs: false, unitFrameOf: () => FRAME }),
    snapshot: async (options?: { onOverlays?: () => void }) => {
      reach('picture');
      options?.onOverlays?.();
      o.duringPicture?.(scene);
      taken.push([...scene.clouds.values()].map((c) => c.name).join(', '));
      return new Blob([taken.at(-1)!], { type: 'image/png' });
    },
    ...o.viewer,
  };
  const stableIdFor = (id: string): string | null => STABLE[id] ?? null;
  const reportPoints: number[] = [];
  const reportDeps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer,
    measurementOwnership: () => ({ layers: [...scene.clouds].map(([viewerId, c]) => ({ viewerId, stableId: STABLE[viewerId], name: c.name })), activeViewerId: scene.active }),
    scans: { get activeId() { return scene.active; }, activeCloud: () => scene.clouds.get(scene.active ?? '') ?? null },
    crsCurrent: () => null, classScopeStamp: () => '', baseName: (n: string) => n.replace(/\.[^.]+$/, ''), dropZone: { setError: () => {} }, debug: false,
    loadReportEngine: async () => ({
      DEFAULT_TEMPLATE_ID: 'technical-report', normalizeReportTemplateId: (id: string) => id, getReportTemplate: (id: string) => ({ label: id }),
      resolveExportDigests: async () => ({ source: null, crs: null }), composeReportInputs: (i: object) => i,
      generateReport: async (i: { subtitle: string; measurements: Measurement[] }) => { reportPoints.push(...i.measurements.map((m) => m.points[1]![0])); reach('report'); o.duringReport?.(scene); return { blob: new Blob([`%PDF-1.7 of ${i.subtitle}`]), failedSections: [] }; },
    }),
  } as unknown as ReportExportDeps;
  const figureDeps = {
    measure: viewer.measure, layers: { stableIdFor, view: viewer }, loadMeasurementReport: async () => { await later(); reach('figures'); return reportSerializers; },
  } as unknown as MeasurementExportActionDeps;
  const toasts: string[] = [];
  dialog.next = {
    title: 'East pier', project: {}, findings: [{ id: 'a1', choice: { kind: 'snapshot' } }, { id: 'a2', choice: { kind: 'snapshot' } }], includeReport: true, includeOverview: true, includeScans: false,
    includeOtherViews: false, includeComparison: false, includeImageLayer: false, acquired: { before: null, after: null }, ...o.over,
  } satisfies ReviewPackageChoices;
  // Both scans are listed when the file of the second is checked.
  const checked = { digest: async (id: string | null) => { await later(); if (id === 'L2') reach('files'); return { sha256: null, note: 'not computed' }; } } as unknown as ReviewShell['sourceIdentity'];
  panels.length = 0;
  await createReviewPackage({
    viewer: viewer as unknown as ReviewShell['viewer'], activeScanId: () => scene.active, stableIdFor, sessionJson, crsCurrent: () => scene.crs,
    // As the app does it: the report module loads, then the report captures its scan.
    report: async (deliver, onCapture) => { reach('module'); return generateReportPdf('technical-report', reportDeps, deliver, onCapture); },
    measurementFigure: async (id, refuse, m) => (m ?? await loadMeasurementExportActions()).measurementFigure(figureDeps, id, refuse),
    heldComparison: () => null, handleFile: async () => {}, importSession: async () => true, applyView: () => {}, savedViewFrom: () => 0,
    toast: (m) => { toasts.push(m); }, setBusy: () => {}, sourceIdentity: o.sourceIdentity ?? checked,
    ...(o.terrain ? { terrainResult: o.terrain as ReviewShell['terrainResult'] } : {}),
  });

  expect(reached || !o.at, `the package waits at ${o.at}`).toBe(true);
  expect(panels, toasts.join(' ')).toHaveLength(1);
  const panel = panels[0] as ReviewPanelOptions;
  panel.download!();
  const pkg = await openReviewPackage(saved.at(-1)!, 'East-pier.olvreview');
  const textOf = async (path: string | undefined): Promise<string | null> => {
    const r = path ? await pkg.readArtifact(path) : null;
    return r?.ok ? new TextDecoder().decode(r.bytes).replace(/^[^A-Za-z%{]+/, '') : null;
  };
  const session = JSON.parse((await textOf(pkg.manifest.artifacts.find((a) => a.path.endsWith('.olvsession'))?.path))!) as { measurements: { id: string; points: number[][] }[] };
  const lengthIn = (id: string): number | null => session.measurements.find((m) => m.id === id)?.points[1]![0] ?? null;
  return {
    reportPoints,
    report: await textOf(pkg.manifest.reports[0]),
    picture: await textOf(pkg.manifest.artifacts.find((a) => a.path === 'views/overview.jpg')?.path),
    taken,
    notes: panel.notes!.filter((n) => /scan report|picture|measured figure/.test(n)),
    toasts,
    figures: pkg.manifest.findings.map((f) => f.measurement?.value ?? null),
    inSession: annotations.map((a) => lengthIn(a.linkedMeasurementId)),
    sources: pkg.manifest.sources,
  };
}

type Change = readonly [string, (s: Scene) => void];
const OPENS: Change = ['a scan opens', (s) => { s.clouds.set('v3', scan('quarry.las')); }];
const CLOSES: Change = ['a scan that is not active is closed', (s) => { s.clouds.delete('v2'); }];
/** The changes after which a report is of another scan, or of none. */
const ACTIVE_CHANGES: readonly Change[] = [
  ['another open scan becomes active', (s) => { s.active = 'v2'; }],
  ['a scan opens and becomes active', (s) => { s.clouds.set('v3', scan('quarry.las')); s.active = 'v3'; }],
  ['the active scan is closed and the other becomes active', (s) => { s.clouds.delete('v1'); s.active = 'v2'; }],
  ['all scans are closed', (s) => { s.clouds.clear(); s.active = null; }],
];
const CHANGES: readonly Change[] = [OPENS, CLOSES, ...ACTIVE_CHANGES];

describe('the report and the picture of a review package', () => {
  const set = (m: Measurement, what: object): void => { Object.assign(m, what); };
  it('are of the scan that was active, when the scene stays as it was', async () => {
    expect(await make()).toMatchObject({ reportPoints: [12, 5], report: '%PDF-1.7 of pier.laz', picture: 'pier.laz, pier-june.laz', notes: [], toasts: [] });
  });

  it('are in the package beside a streamed scan, with the report on the active loaded scan', async () => {
    const viewer = { streamingCloud: { id: 'harbour', name: 'harbour.las', sourcePointCount: 100, crs: () => null } };
    expect(await make({ viewer })).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: 'pier.laz, pier-june.laz', notes: [], toasts: [] });
  });

  it.each(CHANGES)('leave the picture out when %s while the report is drawn, and keep the report', async (_what, change) => {
    const r = await make({ at: 'report', change });
    expect(r).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: null, notes: [PICTURE], toasts: [PICTURE] });
    // The picture is not taken at all.
    expect(r.taken).toEqual([]);
  });

  it.each(CHANGES)('leave the picture out when %s while it is taken', async (_what, change) => {
    expect(await make({ at: 'picture', change })).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: null, notes: [PICTURE], toasts: [PICTURE] });
    expect(await make({ at: 'picture', change, over: { includeReport: false } })).toMatchObject({ report: null, picture: null, notes: [PICTURE], toasts: [PICTURE] });
  });

  it.each(ACTIVE_CHANGES)('are both left out, with one message, when %s before the report captures its scan', async (_what, change) => {
    for (const at of ['dialog', 'module'] as const) {
      expect(await make({ at, change }), at).toMatchObject({ report: null, picture: null, taken: [], notes: [REPORT, PICTURE], toasts: [`${REPORT} ${PICTURE}`] });
      // Without a picture in the choices, only the report is named.
      expect(await make({ at, change, over: { includeOverview: false } }), at).toMatchObject({ report: null, picture: null, notes: [REPORT], toasts: [REPORT] });
    }
  });

  it('keep the report of the active scan and leave the picture out when an inactive scan is closed', async () => {
    for (const at of ['files', 'dialog', 'module'] as const) {
      const r = await make({ at, change: CLOSES[1] });
      expect(r, at).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: null, taken: [], notes: [PICTURE], toasts: [PICTURE] });
      // The package lists the scan that was closed.
      expect(r.sources.map((s) => s.name), at).toEqual(['pier.laz', 'pier-june.laz']);
      expect(await make({ at, change: CLOSES[1], over: { includeOverview: false } }), at).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: null, notes: [], toasts: [] });
    }
  });

  it('keep the report of the active scan when the measurement of a closed scan loses its grade', async () => {
    const change = (s: Scene): void => { CLOSES[1](s); set(s.measurements[1]!, { trust: undefined }); };
    for (const at of ['files', 'dialog', 'module', 'report'] as const) {
      expect(await make({ at, change, onSecond: true }), at).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: null, notes: [PICTURE], toasts: [PICTURE] });
    }
  });

  it('leaves out the report and the picture when a terrain analysis ends before them', async () => {
    let terrain: object | null = null;
    const r = await make({ terrain: () => terrain, at: 'dialog', change: () => { terrain = {}; } });
    expect(r).toMatchObject({ report: null, picture: null, taken: [] });
    expect(r.notes[0]).toBe('The scan report is left out: the terrain on screen changed while the package was being made.');
    const result = {};
    expect(await make({ terrain: () => result })).toMatchObject({ report: '%PDF-1.7 of pier.laz', notes: [] });
  });

  it('leaves out the report and the picture when the scan is classified before them', async () => {
    let edits = 0;
    const viewer = { classCodeChanges: (id: string) => id === 'v1' ? edits : 0 };
    const r = await make({ viewer, at: 'dialog', change: (s) => {
      Object.assign(s.clouds.get('v1')!, { classification: new Uint8Array(100).fill(1) });
      edits++;
    } });
    expect(r).toMatchObject({ report: null, picture: null, taken: [] });
    expect(r.notes.join(' ')).toContain('classification');
  });

  it('leaves out the picture alone when the other scan is classified during the report', async () => {
    let edits = 0;
    const viewer = { classCodeChanges: (id: string) => id === 'v2' ? edits : 0 };
    const r = await make({ viewer, at: 'report', change: (s) => {
      Object.assign(s.clouds.get('v2')!, { classification: new Uint8Array(100).fill(2) });
      edits++;
    } });
    expect(r).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: null, taken: [] });
    expect(r.notes.join(' ')).toContain('classification');
  });

  it('leaves out the report and picture if the active scan changes while files are checked', async () => {
    const r = await make({ at: 'files', change: (s) => { s.active = 'v2'; } });
    expect(r).toMatchObject({ report: null, picture: null, taken: [], notes: [REPORT, PICTURE] });
  });

  it('leaves out the report and picture if the active cloud is replaced under its layer id', async () => {
    const r = await make({ at: 'dialog', change: (s) => { s.clouds.set('v1', scan('pier.laz')); } });
    expect(r).toMatchObject({ report: null, picture: null, taken: [], notes: [REPORT, PICTURE] });
  });

  it('are kept when another scan is read again at another density', async () => {
    const r = await make({ at: 'dialog', change: (s) => { s.clouds.delete('v2'); s.clouds.set('v2b', scan('pier-june.laz')); } });
    expect(r).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: 'pier.laz, pier-june.laz', notes: [], toasts: [] });
  });

  const RECORDS: readonly Change[] = [
    ['work is graded again with the same grade and caption', (s) => { set(s.measurements[1]!, { trust: { ...SUPPORTED, reasons: ['Both endpoints snapped to returns.'] } }); }],
    ['the scan of the work is recorded', (s) => { set(s.measurements[1]!, { owner: { layerId: 'L1', frame: 'project-local' }, pickLayers: ['L1', 'L1'] }); }],
    ['a finished stream dates a profile again', (s) => { set(s.measurements[1]!, { profileProvenance: { capturedAt: '2026-12-29' }, profileChartResidentOnly: false }); }],
  ];
  it.each(RECORDS)('are kept when %s, since that is no edit and no figure', async (_what, change) => {
    for (const at of ['files', 'dialog', 'report', 'picture'] as const) {
      expect(await make({ at, change }), at).toMatchObject({ report: '%PDF-1.7 of pier.laz', picture: 'pier.laz, pier-june.laz', notes: [], toasts: [] });
    }
  });

  const FIGURES_CHANGED = ['scan report', 'picture of the current view'].map((w) => `The ${w} is left out: the coordinate system, or the units, figures or support grades of the measurements changed while the package was being made.`);
  it.each([
    ['the scan gets another coordinate system with the same units', (s) => { s.crs = { epsg: 32631, name: 'WGS 84 / UTM zone 31N' }; }],
    ['the scan gets another unit', (s) => { s.tool.unitToMetres = 0.3048; }],
    ['the scan gets a frame with no local vertical', (s) => { s.tool.verticalRefused = true; }],
    ['the scan gets a height unit that cannot be read', (s) => { s.tool.verticalUnitInvalid = true; }],
    ['the lengths are shown in feet', (s) => { s.tool.unitSystem = 'imperial'; }],
    ['a measurement gets another support grade', (s) => { set(s.measurements[1]!, { trust: { ...SUPPORTED, grade: 'yellow' } }); }],
    ['a measurement gets another support caption', (s) => { set(s.measurements[1]!, { trust: { ...SUPPORTED, caption: 'Caution: loosely supported or unverified scale' } }); }],
    ['a profile is read again with other heights', (s) => { set(s.measurements[1]!, { profileChart: [{ d: 0, z: 4 }] }); }],
    ['a volume is cut again', (s) => { set(s.measurements[1]!, { volume: { cut: 3, fill: 1 } }); }],
  ] satisfies readonly Change[])('are left out, with that reason, when %s', async (_what, change) => {
    for (const at of ['files', 'dialog', 'module'] as const) {
      expect(await make({ at, change }), at).toMatchObject({ report: null, picture: null, taken: [], figures: [12, 5], notes: FIGURES_CHANGED, toasts: [FIGURES_CHANGED.join(' ')] });
    }
  });

  it('are left out with the scan as the reason when a scan that opens moves the work', async () => {
    const r = await make({ at: 'dialog', change: (s) => { OPENS[1](s); s.measurements[0]!.points = [[5, 0, 0], [17, 0, 0]]; } });
    expect(r).toMatchObject({ report: null, picture: null, notes: [REPORT, PICTURE] });
  });

  it('are left out with the scan as the reason when a scan that closes takes its work along', async () => {
    const change = (s: Scene): void => { CLOSES[1](s); s.measurements.pop(); };
    for (const at of ['files', 'dialog', 'module', 'report'] as const) {
      expect(await make({ at, change }), at).toMatchObject({ report: null, picture: null, taken: [], figures: [12, 5], notes: [REPORT, PICTURE], toasts: [`${REPORT} ${PICTURE}`] });
    }
  });

  it('do not state 20 m for a measurement that the finding gives as 12 m', async () => {
    const r = await make({ at: 'files', change: (s) => { s.measurements[0]!.points[1] = [20, 0, 0]; } });
    expect(r.figures).toEqual([12, 5]);
    expect(r.inSession).toEqual([12, 5]);
    expect(r.report).toBeNull();
    expect(r.reportPoints).toEqual([]);
    expect(r.picture).toBeNull();
  });

  it('leaves out a picture taken during an edit that is undone before the picture is finished', async () => {
    const r = await make({
      at: 'picture',
      change: (s) => { s.measurements[0]!.points[1] = [20, 0, 0]; },
      duringPicture: (s) => { s.measurements[0]!.points[1] = [12, 0, 0]; },
    });
    expect(r.inSession).toEqual([12, 5]);
    expect(r.report).not.toBeNull();
    expect(r.picture).toBeNull();
    expect(r.notes.join(' ')).toContain('The picture of the current view is left out: measurements or annotations changed');
  });

  it('leaves out a report made of an edit that is undone before the PDF is finished', async () => {
    const r = await make({
      at: 'module',
      change: (s) => { s.measurements[0]!.points[1] = [20, 0, 0]; },
      duringReport: (s) => { s.measurements[0]!.points[1] = [12, 0, 0]; },
    });
    expect(r).toMatchObject({ inSession: [12, 5], figures: [12, 5], reportPoints: [20, 5], report: null });
    expect(r.notes.join(' ')).toContain('The scan report is left out: measurements or annotations changed');
  });

  it('fail the package when the report cannot be made of the scan that is open', async () => {
    await expect(make({ at: 'report', change: () => { throw new Error('no memory'); } })).rejects.toThrow('The review package could not be made: no memory');
  });
});

describe('what else a review package reads from the scene', () => {
  it.each([
    ['the first figure is worked out', 'figures'], ['the files are checked', 'files'], ['the dialog is open', 'dialog'], ['the report is drawn', 'report'],
  ] as ReadonlyArray<readonly [string, Wait]>)('states the figures of the measurements in the packaged session, when they are edited or deleted while %s', async (_what, at) => {
    for (const change of [(s: Scene) => { for (const m of s.measurements) m.points[1] = [20, 0, 0]; }, (s: Scene) => { s.measurements.length = 0; }]) {
      const r = await make({ at, change });
      expect(r).toMatchObject({ figures: [12, 5], inSession: [12, 5], picture: null, report: null });
      expect(r.notes).toEqual(['scan report', 'picture of the current view'].map((w) => `The ${w} is left out: measurements or annotations changed while the package was being made.`));
      expect(r.toasts).toEqual([r.notes.join(' ')]);
    }
  });

  it('reads the session after the code for the figures has loaded, so an edit made meanwhile is in both', async () => {
    expect(await make({ at: 'chunk', change: (s) => { s.measurements[0]!.points[1] = [20, 0, 0]; } })).toMatchObject({ figures: [20, 5], inSession: [20, 5], notes: [] });
    expect(await make({ at: 'chunk', change: (s) => { s.measurements.pop(); } })).toMatchObject({
      figures: [12, null], inSession: [12, null], notes: ['“Crack” has no measured figure: its measurement is not in the scene.'],
    });
  });

  it('gives a stream its own address when another stream replaces it while the other files are checked', async () => {
    const stream = (id: string) => {
      const s = { id, name: `${id}.json`, sourcePointCount: null, crs: () => null };
      bindRemoteSource(s, `https://tiles.example.org/${id}/tileset.json`);
      return s;
    };
    const [harbour, quarry] = [stream('harbour'), stream('quarry')];
    const viewer = { streamingCloud: harbour };
    const { sourceIdentity } = sessionImportOrigins({
      frame: () => null, activeId: () => 'v1', viewerIds: () => ['v1', 'v2'], stableIdFor: (v: string) => STABLE[v] ?? null, cloud: () => null, placement: () => null, fallback: () => [0, 0, 0],
      streaming: () => viewer.streamingCloud, progress: () => ({ operation: 0, setProgress: () => {}, setCancelHandler: () => {} }),
    } as unknown as Parameters<typeof sessionImportOrigins>[0]);
    const { sources } = await make({
      over: { includeReport: false, includeOverview: false },
      viewer: Object.defineProperty({}, 'streamingCloud', { enumerable: true, get: () => viewer.streamingCloud }),
      sourceIdentity: {
        ...sourceIdentity!,
        digest: (id) => { const d = sourceIdentity!.digest(id); if (id === 'L1') viewer.streamingCloud = quarry; return d; },
      },
    });
    expect(sources.find((s) => s.id === 'harbour')).toMatchObject({ name: 'harbour.json', remote: { address: 'https://tiles.example.org/harbour/tileset.json' } });
  });
});
