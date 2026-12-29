/**
 * The terrain inspection as the app runs it: the real worker job, panel, scene
 * buffers and measuring rules, over a stand-in page and viewer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => ({ dialogs: [] as Array<{ title: string; message: string; confirmLabel?: string }>, answer: false }));
vi.mock('../src/ui/Modal', async (original) => ({ ...(await original<object>()), openConfirm: async (o: { title: string; message: string }) => { asked.dialogs.push(o); return asked.answer; } }));

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { flaggedTerrain } from './helpers/inspectedTerrain';
import { closeTerrainInspection, openTerrainInspection, type InspectedPanel, type InspectedTerrain, type TerrainInspectionShell } from '../src/app/terrainInspectionWiring';
import { overlayRegistry } from '../src/app/overlayRegistry';
import { showSidePanel } from '../src/app/sidePanelRoom';
import { withoutSceneMarks } from '../src/app/packagePictureHold';
import { createAnnotation, type Annotation, type NewAnnotation } from '../src/render/annotate/types';
import { inspectionFrame } from '../src/render/terrainInspectionGeometry';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { serializeSession, type InspectionSession } from '../src/io/session';
import type { WorkOwnership } from '../src/model/workOwnership';
import { assembleReviewPackage } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { recordDtmRebuild } from '../src/terrain/ground/cellConfidence';
import { cellAt } from '../src/terrain/inspection/section';
import { runInspectionJob, type InspectionRequest } from '../src/terrain/inspection/inspectTerrain';

class JobWorker {
  static all: JobWorker[] = [];
  /** Hold answers until `answer` is called. */
  static held = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  terminated = false;
  private message: InspectionRequest | null = null;
  constructor() { JobWorker.all.push(this); }
  postMessage(message: InspectionRequest, moved: ArrayBuffer[]): void {
    this.message = structuredClone(message, { transfer: moved });
    if (!JobWorker.held) queueMicrotask(() => this.answer());
  }
  answer(): void { this.onmessage?.({ data: runInspectionJob(this.message!) }); }
  terminate(): void { this.terminated = true; }
}

type Box = FakeEl & { checked: boolean; value: string };
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };

let body: FakeEl;
let opener: FakeEl;
beforeEach(() => {
  installLiveFakeDom();
  body = new FakeEl('body');
  opener = new FakeEl('button');
  body.append(opener);
  const doc = document as unknown as Record<string, unknown>;
  doc.body = body;
  doc.activeElement = opener;
  doc.createElement = (tag: string) => Object.assign(new FakeEl(tag), /^(input|select|textarea)$/.test(tag) ? { value: '', checked: false } : {});
  Object.defineProperty(FakeEl.prototype, 'isConnected', { configurable: true, get(this: FakeEl) { return this === body || !!this.parent && (this.parent as unknown as { isConnected: boolean }).isConnected; } });
  const proto = FakeEl.prototype as unknown as Record<string, unknown>;
  proto.focus = function (this: FakeEl) { this.focused = true; doc.activeElement = this; };
  proto.contains = function (this: FakeEl, e: FakeEl) { return this.find((x) => x === e) !== undefined; };
  proto.getClientRects = function (this: FakeEl) { for (let e: FakeEl | null = this; e; e = e.parent) { if (e.hidden) return []; if (e === body) return [{}]; } return []; };
  asked.dialogs = [];
  asked.answer = false;
  (FakeEl.prototype as unknown as { getContext: () => unknown }).getContext = () => ({ putImageData: () => {} });
  (FakeEl.prototype as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ left: 0, top: 0, width: 140, height: 100 });
  vi.stubGlobal('ImageData', class {});
  vi.stubGlobal('Worker', JobWorker);
  JobWorker.all = [];
  JobWorker.held = false;
});
afterEach(() => { closeTerrainInspection(); vi.unstubAllGlobals(); });

function app(over: Partial<InspectedTerrain> = {}, result: AnalyseContoursResult = flaggedTerrain()) {
  const objects: unknown[] = [];
  const overlayHost = { add: (o: unknown) => { objects.push(o); }, remove: (o: unknown) => { objects.splice(objects.indexOf(o), 1); }, requestFrame: () => {} };
  const listeners = new Set<() => void>();
  const state = { held: result as AnalyseContoursResult | null, fresh: true, sources: ['cloud_1'] as readonly string[] | null };
  const terrain = (): InspectedTerrain | null => state.held && state.fresh ? {
    result: state.held, isGeographic: false, worldOriginX: 500_000, worldOriginY: 4_000_000, worldOriginZ: 200, crsName: 'EPSG:32616', linearUnit: 'metre',
    resolvedUnitToMetres: 1, verticalUnitToMetres: 1, layerId: 'cloud_1', filename: 'hill.laz', sceneUpAxis: 'z', overlayHost: overlayHost as never, ...over,
  } : null;
  const panel: InspectedPanel = {
    flowPulseInput: terrain,
    inspectionRefusal: () => (terrain() ? null : 'Run a terrain analysis first.'),
    currentAnalysedBasis: () => ({ analysedPointCount: 900, declaredPointCount: 5000, coverage: 'resident-only', loadStride: null }),
    currentResultForProvenance: () => (state.fresh ? state.held : null),
    currentResult: () => state.held,
    resultRef: () => (state.held ? { sources: state.sources } : null),
    subscribeResult: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  const notes: Annotation[] = [];
  const noteListeners = new Set<() => void>();
  const noteChange = (next: readonly Annotation[]) => { notes.splice(0, notes.length, ...next); for (const fn of [...noteListeners]) fn(); };
  const profiles: Array<{ id: string; name: string; kind: string; points: number[][]; profileChart?: Array<{ distance: number; height: number; count: number }> }> = [];
  const chart = { stations: [3, 0, 4] as readonly number[] | null };
  const drawnOn: unknown[] = [];
  let draft: number[][] = [];
  const measure = {
    active: false, draftPointCount: 0, kind: 'distance', snapMode: 'point',
    setActive(on: boolean) { measure.active = on; },
    setKind(k: string) { measure.kind = k; },
    setSnapMode(s: string) { measure.snapMode = s; },
    addPoint(p: number[], layer?: unknown) {
      if (!measure.active || measure.snapMode !== 'off' || measure.kind !== 'profile') throw new Error('not ready to draw');
      draft.push(p); drawnOn.push(layer);
      if (draft.length < 2) return;
      profiles.push({ id: `m${profiles.length}`, name: `Profile ${profiles.length + 1}`, kind: 'profile', points: draft, ...(chart.stations ? { profileChart: chart.stations.map((count, k) => ({ distance: k, height: count ? 1 : NaN, count })) } : {}) });
      draft = [];
    },
    getMeasurements: () => profiles,
    getSummaries: () => profiles.map((x) => ({ id: x.id })),
    removeMeasurement(id: string) { profiles.splice(profiles.findIndex((x) => x.id === id), 1); },
  };
  const frames: Array<readonly [readonly number[], readonly number[]]> = [];
  const toasts: string[] = [];
  const shell = {
    panel: async () => panel,
    viewer: {
      frameExtent: (a: readonly number[], b: readonly number[]) => frames.push([a, b]),
      getCameraState: () => ({ position: [0, 0, 9], target: [0, 0, 0] }),
      getCloud: () => ({}), streamingCloud: null, measure,
      annotate: { pickedOwner: (on: unknown) => on, add: (n: NewAnnotation, owner?: WorkOwnership) => { const a: Annotation = { ...createAnnotation(n), ...(owner ? { owner } : {}) }; noteChange([...notes, a]); return a; }, getAnnotations: () => notes, subscribe: (fn: () => void) => { noteListeners.add(fn); return () => { noteListeners.delete(fn); }; } },
    },
    toast: (m: string) => toasts.push(m),
    openClipBox: vi.fn(),
  } as unknown as TerrainInspectionShell;
  const aside = () => body.children.filter((c) => c.tagName === 'aside');
  const ui = {
    get root(): FakeEl { return aside().at(-1)!; },
    button: (text: string): FakeEl => ui.root.find((e) => e.tagName === 'button' && e.ownText === text)!,
    rows: (): FakeEl[] => ui.root.findAll((e) => e.hasClass('olv-inspection-row')),
    status: (): string => ui.root.find((e) => e.attrs.role === 'status')!.ownText,
    field: (label: string): Box => ui.root.find((e) => e.hasClass('olv-inspection-field') && e.children[0]!.ownText === label)!.children[1] as Box,
    text: (title: string): FakeEl => ui.root.find((e) => e.tagName === 'section' && e.children[0]?.ownText === title)!,
    /** The control in use, or 'lost' when it cannot hold the focus. */
    inUse: (): string => {
      const e = (document as unknown as { activeElement: FakeEl }).activeElement;
      const at = e as unknown as { getClientRects(): unknown[] };
      return e.disabled || at.getClientRects().length === 0 ? 'lost' : e.ownText || e.attrs['aria-label'] || e.tagName;
    },
    heading: (tag: string): string[] => ui.root.findAll((e) => e.tagName === tag).map((e) => e.ownText),
  };
  return {
    shell, state, panel, objects, notes, noteChange, noteListeners, profiles, drawnOn, measure, chart, frames, toasts, ui, listeners, aside, result,
    change: (next: AnalyseContoursResult | null) => { state.held = next; for (const fn of [...listeners]) fn(); },
    open: async () => { await openTerrainInspection(shell); await settle(); },
  };
}

describe('opening an inspection', () => {
  it('refuses with the panel’s reason and opens nothing', async () => {
    const a = app();
    a.state.fresh = false;
    await a.open();
    expect(a.toasts).toEqual(['Run a terrain analysis first.']);
    expect(a.aside()).toHaveLength(0);
  });

  it('gives the reason when a cell of a geographic grid has no ground length', async () => {
    const a = app({ isGeographic: true });
    await a.open();
    expect(a.toasts).toEqual([expect.stringMatching(/beyond the ±89°/)]);
    expect(a.aside()).toHaveLength(0);
    expect(a.listeners.size).toBe(0);
  });

  it('shows the basis, the separate counts and the groups, and leaves the terrain as it was', async () => {
    const a = app();
    const before = structuredClone(a.result.dtm);
    await a.open();
    const text = a.ui.root.textContent;
    expect(text).toContain('900 of 5,000 points (resident streaming set); whole-dataset support not claimed');
    const dl = a.ui.root.find((e) => e.tagName === 'dl')!.children.map((e) => e.ownText);
    expect(dl.slice(0, 12)).toEqual(['Measured', '127 cells', 'Interpolated', '12 cells', 'No height', '1 cell', 'Residual sampled', '127 cells', 'Residual found', '127 cells', 'Not sampled', '0 cells']);
    expect(text).toContain('Sensitivity is not included, so no cell is flagged for it.');
    expect(a.ui.status()).toMatch(/groups need a check\.$/);
    expect(a.ui.rows().map((r) => r.children[0]!.ownText)).toEqual(expect.arrayContaining(['Long interpolation, 12 terrain cells', 'Low support, 6 terrain cells']));
    expect(a.result.dtm).toEqual(before);
    expect(a.objects).toHaveLength(0);
  });

  it('gives the focus back when it is closed with Escape, twice in a row, and leaves nothing behind', async () => {
    const a = app();
    for (let round = 0; round < 2; round++) {
      opener.focused = false;
      await a.open();
      a.ui.rows()[0]!.fire('click');
      expect(a.objects).toHaveLength(2);
      expect(overlayRegistry.available().map((e) => e.id)).toEqual(['terrain-inspection']);
      a.ui.root.fire('keydown', { key: 'Escape', stopPropagation: () => {} });
      expect(a.objects).toHaveLength(0);
      expect(a.aside()).toHaveLength(0);
      expect(a.listeners.size).toBe(0);
      expect(overlayRegistry.available()).toEqual([]);
      expect(opener.focused).toBe(true);
    }
    expect(JobWorker.all.every((w) => w.terminated)).toBe(true);
  });

  it('offers the clip box for a grid that is too large', async () => {
    const big = flaggedTerrain();
    Object.assign(big.dtm, { cols: 6000, rows: 6000 });
    const a = app({}, big);
    await a.open();
    expect(a.ui.status()).toMatch(/^This grid has 36,000,000 cells/);
    expect(JobWorker.all).toHaveLength(0);
    expect(a.ui.button('Inspect again').hidden).toBe(true);
    a.ui.button('Open the clip box').fire('click');
    expect(a.shell.openClipBox).toHaveBeenCalledOnce();
    expect(a.aside()).toHaveLength(0);
  });
});

describe('a run that does not count', () => {
  it('cancels, ends its worker and can start again', async () => {
    JobWorker.held = true;
    const a = app();
    await a.open();
    expect(a.ui.status()).toBe('Inspecting the terrain…');
    a.ui.button('Cancel').fire('click');
    expect(JobWorker.all[0]!.terminated).toBe(true);
    JobWorker.all[0]!.answer();
    await settle();
    expect(a.ui.status()).toBe('The run was cancelled.');
    expect(a.ui.rows()).toHaveLength(0);
    JobWorker.held = false;
    a.ui.button('Inspect again').fire('click');
    await settle();
    expect(a.ui.rows().length).toBeGreaterThan(0);
  });

  it('drops an answer once another result of the same scan is on screen', async () => {
    JobWorker.held = true;
    const a = app();
    await a.open();
    const late = JobWorker.all[0]!;
    // The panel holds a new result and no listener was told.
    a.state.held = flaggedTerrain();
    late.answer();
    await settle();
    expect(a.ui.rows()).toHaveLength(0);
    expect(a.ui.status()).toMatch(/^The terrain result changed/);
  });

  it('takes the cells out when the same scan is analysed again, and inspects the new result on request', async () => {
    const a = app();
    await a.open();
    a.ui.rows()[0]!.fire('click');
    expect(a.objects).toHaveLength(2);
    const next = flaggedTerrain();
    next.dtm.confidence.fill(95);
    a.change(next);
    expect(a.objects).toHaveLength(0);
    expect(a.ui.root.find((e) => e.hasClass('olv-inspection-results'))!.hidden).toBe(true);
    a.ui.button('Inspect again').fire('click');
    await settle();
    expect(a.aside()).toHaveLength(1);
    expect(a.ui.rows().map((r) => r.children[0]!.ownText)).not.toContain('Low support, 6 terrain cells');
    a.ui.root.fire('keydown', { key: 'Escape', stopPropagation: () => {} });
    expect(opener.focused).toBe(true);
  });

  it('refuses to select, draw or save on a result that went out of date with no word of it', async () => {
    const a = app();
    await a.open();
    const row = a.ui.rows()[0]!;
    row.fire('click');
    a.state.fresh = false;
    a.ui.button('Save as finding').fire('click');
    expect(a.notes).toHaveLength(0);
    expect(a.objects).toHaveLength(0);
    row.fire('click');
    expect(a.objects).toHaveLength(0);
  });

  it('ends with a scan that another one replaced, though the panel keeps its result', async () => {
    const OPENED: ReadonlyArray<readonly [string, object]> = [['loaded', { getCloud: () => ({}) }], ['streamed', { getCloud: () => undefined, streamingCloud: { name: 'a.copc.laz' } }]];
    for (const [how, viewer] of OPENED) {
      const a = app();
      Object.assign(a.shell.viewer, viewer);
      await a.open();
      a.ui.rows()[0]!.fire('click');
      a.ui.field('Note').value = 'Check this corner';
      a.ui.field('Note').fire('input');
      // Another scan is open, and the panel still holds the result of the first.
      a.state.fresh = false;
      Object.assign(a.shell.viewer, { getCloud: () => undefined, streamingCloud: how === 'loaded' ? null : { name: 'b.copc.laz' } });
      for (const next of [a.result, flaggedTerrain()]) {
        a.change(next);
        expect(a.ui.root.textContent, how).toContain('The scan was closed, so the inspection ended. The typed text below is not saved.');
        expect(a.ui.button('Inspect again').hidden, how).toBe(true);
      }
      closeTerrainInspection();
      const b = app();
      Object.assign(b.shell.viewer, viewer);
      await b.open();
      b.state.fresh = false;
      Object.assign(b.shell.viewer, { getCloud: () => undefined, streamingCloud: null });
      b.change(b.result);
      expect(b.aside(), how).toHaveLength(0);
    }
  });

  it('keeps its scene switch out of a saved session, so a later selection is drawn', async () => {
    const a = app();
    await a.open();
    a.ui.rows()[0]!.fire('click');
    overlayRegistry.available()[0]!.set(false);
    expect(overlayRegistry.snapshot()).toEqual({});
  });

  it('folds to its bar when another side panel is shown, and opens again when it is chosen', async () => {
    const a = app();
    await a.open();
    const other = new FakeEl('aside');
    showSidePanel(other as unknown as HTMLElement);
    const panel = a.aside()[0]!;
    expect(panel.hasClass('is-folded')).toBe(true);
    expect(panel.find((e) => e.ownText === 'Show panel')!.attrs['aria-expanded']).toBe('false');
    await a.open();
    expect(panel.hasClass('is-folded')).toBe(false);
    closeTerrainInspection();
    showSidePanel(other as unknown as HTMLElement);
    expect(panel.hasClass('is-folded')).toBe(false);
  });

  it('closes with the scan', async () => {
    const a = app();
    await a.open();
    a.change(null);
    expect(a.aside()).toHaveLength(0);
  });
});

describe('the selected group', () => {
  const pick = (a: ReturnType<typeof app>, title: string) => a.ui.rows().find((r) => r.children[0]!.ownText.startsWith(title))!.fire('click');

  it('filters the list only: the selection stays in the scene', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    const reason = a.ui.field('Main reason');
    reason.value = '1';
    const all = a.ui.rows().length;
    reason.fire('change');
    expect(a.ui.rows().length).toBeLessThan(all);
    expect(a.objects).toHaveLength(2);
    expect(a.ui.heading('h3')).toContain('Low support, 6 terrain cells');
  });

  it('is found on its own page of a long list', async () => {
    const t = flaggedTerrain();
    // Every other cell of every other row: groups of one cell each.
    t.dtm.confidence.fill(95);
    t.dtm.coverage.fill(2);
    t.dtm.z.fill(10);
    t.dtm.interpDistanceCells.fill(0);
    for (let i = 0; i < t.dtm.confidence.length; i++) if (i % 14 % 2 === 0 && Math.floor(i / 14) % 2 === 0) t.dtm.confidence[i] = 5;
    const a = app({}, t);
    await a.open();
    const total = Number(/^(\d+) groups/.exec(a.ui.status())![1]);
    const page = a.ui.rows().length;
    expect(total).toBeGreaterThan(page);
    const [previous, next] = [a.ui.button('Previous'), a.ui.button('Next')];
    expect([previous.disabled, next.disabled]).toEqual([true, false]);
    let seen = page;
    while (!next.disabled) { next.fire('click'); seen += a.ui.rows().length; }
    expect(seen).toBe(total);
    a.ui.rows()[0]!.fire('click');
    expect(previous.disabled).toBe(false);
    expect(a.ui.rows()[0]!.attrs['aria-pressed']).toBe('true');
  });

  it('is hidden and shown from the panel and from the overlay list alike', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    const box = a.ui.root.find((e) => e.tagName === 'label' && e.children[1]?.ownText === 'Show in the scene')!.children[0] as Box;
    const entry = overlayRegistry.available()[0]!;
    entry.set(false);
    expect([box.checked, a.objects.length]).toEqual([false, 0]);
    box.checked = true;
    box.fire('change');
    expect([entry.get(), a.objects.length]).toEqual([true, 2]);
  });

  for (const up of ['z', 'y'] as const) {
    it(`is framed by Focus where its cells lie, ${up}-up`, async () => {
      const a = app({ sceneUpAxis: up });
      await a.open();
      pick(a, 'Low support');
      a.ui.button('Focus').fire('click');
      const [min, max] = a.frames[0]!;
      const [x, y, z] = inspectionFrame(a.result.dtm, up)(4, 2.5, a.result.dtm.z[4]!);
      [x, y, z].forEach((v, k) => { expect(v).toBeGreaterThanOrEqual(min[k]!); expect(v).toBeLessThanOrEqual(max[k]!); });
      expect(a.ui.root.hasClass('is-folded')).toBe(true);
    });
  }

  it('draws the proposed profile, or the edited one, and says how much of it has points', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    expect(['From column', 'From row', 'To column', 'To row'].map((f) => a.ui.field(f).value)).toEqual(['3', '0', '3', '5']);
    a.ui.button('Draw profile').fire('click');
    expect(a.ui.root.textContent).toContain('Profile 1 was added to the measurements. 2 of 3 stations have points, 7 points in all.');
    const at = inspectionFrame(a.result.dtm, 'z');
    expect(a.profiles[0]!.points).toEqual([[...at(3, 0, a.result.dtm.z[3]!)], [...at(3, 5, a.result.dtm.z[3 + 5 * 14]!)]]);
    expect([a.measure.active, a.measure.kind, a.measure.snapMode]).toEqual([false, 'distance', 'point']);
    a.ui.field('To column').value = '6';
    a.ui.button('Draw profile').fire('click');
    expect(a.profiles[1]!.points[1]![0]).toBe(at(6, 0, 0)[0]);
    a.ui.field('To column').value = '99';
    a.ui.button('Draw profile').fire('click');
    expect(a.ui.root.textContent).toContain('Columns run from 0 to 13 and rows from 0 to 9.');
    expect(a.profiles).toHaveLength(2);
  });

  it('records the profile and the finding on a scan the terrain was read from', async () => {
    const stream = { name: 'stream.las' }, active = { name: 'hill.laz' }, tile = { name: 'tile.laz' };
    const open = new Map([['cloud_1', active], ['cloud_3', tile], ['cloud_4', { name: 'last.laz' }]]);
    // The active scan, the loaded scans the run read, the scan the profile is drawn on, and the pick that owns the note. cloud_2 is closed.
    const RUNS = [
      ['cloud_1', ['cloud_1', 'cloud_3'], active, 'active scan'], ['cloud_1', null, active, 'active scan'], ['stream-1', [], stream, 'active scan'],
      ['cloud_1', ['cloud_3', 'cloud_4'], tile, { pickedCloud: tile }], ['cloud_1', ['cloud_2', 'cloud_3'], tile, { pickedCloud: tile }],
      ['cloud_1', [], stream, { pickedStream: stream }], ['stream-1', ['cloud_3'], tile, { pickedCloud: tile }],
    ] as const;
    for (const [layerId, sources, on, owner] of RUNS) {
      const a = app({ layerId });
      Object.assign(a.shell.viewer, { getCloud: (id: string) => open.get(id), streamingCloud: stream });
      a.state.sources = sources;
      await a.open();
      pick(a, 'Low support');
      a.ui.button('Draw profile').fire('click');
      a.ui.button('Save as finding').fire('click');
      // A note saved without an owner gets the active scan's. Its file name is that of the terrain, hill.laz here, or of the scan that owns it.
      const owners = a.notes.map((n) => [n.owner ?? 'active scan', n.layerId]);
      expect([a.drawnOn, owners], `${layerId}, read ${String(sources)}`).toEqual([[on, on], [[owner, owner === 'active scan' ? 'hill.laz' : on.name]]]);
      closeTerrainInspection();
    }
  });

  it('keeps no profile where the points give none, and does not disturb a measurement in progress', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    for (const stations of [[0, 0], null]) {
      a.chart.stations = stations;
      a.ui.button('Draw profile').fire('click');
      expect(a.ui.root.textContent).toContain('Insufficient support: the loaded points give no height along this line. No profile was kept.');
      expect(a.profiles).toHaveLength(0);
    }
    a.measure.draftPointCount = 1;
    a.ui.button('Draw profile').fire('click');
    expect(a.ui.root.textContent).toContain('Finish or cancel the measurement in progress first.');
  });
});

describe('a saved finding', () => {
  const save = async (over: Partial<InspectedTerrain> = {}) => {
    const a = app(over);
    await a.open();
    a.ui.rows().find((r) => r.children[0]!.ownText.startsWith('Low support'))!.fire('click');
    a.ui.field('Note').value = 'Dense shrub here.';
    a.ui.button('Save as finding').fire('click');
    return a;
  };

  it('holds the camera, the note, the survey position and the figures of the group', async () => {
    const a = await save();
    const [note] = a.notes;
    const { payload, basis, method, scans } = note!.terrainFinding!;
    expect(note).toMatchObject({ title: 'Low support, 6 terrain cells', note: 'Dense shrub here.', layerId: 'hill.laz', crs: 'EPSG:32616', cameraState: { position: [0, 0, 9] } });
    expect(payload).toMatchObject({ bounds: [3, 2, 5, 3], componentKey: 31, measured: 6, interpolated: 0, zUnit: 'm', sensitivityIncluded: false });
    expect(payload.gridId).toMatch(/^grid-[0-9a-f]+$/);
    expect(basis).toMatchObject({ analysed: 900, declared: 5000, coverage: 'resident-only' });
    expect([method.id, scans]).toEqual(['olv.terrain.evidence.attention-groups', 1]);
    const [col, row] = cellAt(payload.focusCell[0] + payload.focusCell[1] * 14, 14);
    const h = a.result.dtm.z[row * 14 + col]!;
    expect(note!.worldPosition).toEqual({ x: 500_000 + 100 + (col + 0.5) * 2, y: 4_000_000 + 40 + (row + 0.5) * 2, z: 200 + h });
    a.ui.button('Save as finding').fire('click');
    expect(a.notes).toHaveLength(1);
    a.ui.field('Note').fire('input');
    a.ui.button('Save as finding').fire('click');
    expect(a.notes).toHaveLength(2);
  });

  it('has no survey position when the terrain has no world origin', async () => {
    const a = await save({ worldOriginX: null, worldOriginY: null, worldOriginZ: null });
    expect(a.notes[0]!.worldPosition).toBeUndefined();
    expect(a.notes[0]!.terrainFinding).toBeDefined();
    // Listed as soon as it is saved.
    expect(a.ui.button('Show cells').disabled).toBe(false);
  });

  it('shows its cells again on the same grid, and keeps only the note on another', async () => {
    const a = await save();
    closeTerrainInspection();
    await a.open();
    const show = a.ui.button('Show cells');
    expect(show.disabled).toBe(false);
    show.fire('click');
    expect(a.objects).toHaveLength(2);
    expect(a.ui.heading('h3')).toContain('Low support, 6 terrain cells');

    closeTerrainInspection();
    const moved = flaggedTerrain();
    moved.dtm.z[0]! += 0.01;
    a.state.held = moved;
    await a.open();
    expect(a.ui.button('Show cells').disabled).toBe(true);
    expect(a.ui.root.textContent).toContain('It was made on another terrain grid');
    expect(a.notes).toHaveLength(1);
  });

  it('does not show cells for a note whose scan is not confirmed', async () => {
    const a = await save();
    (a.notes[0] as { sourceRecord?: unknown }).sourceRecord = {};
    closeTerrainInspection();
    await a.open();
    expect(a.ui.button('Show cells').disabled).toBe(true);
    expect(a.ui.root.textContent).toContain('not confirmed to be the one it was made on');
  });
});

describe('sensitivity', () => {
  it('is run on request, then inspected with the same grid', async () => {
    const a = app();
    const { dtm } = a.result;
    recordDtmRebuild(dtm, { params: { cellSizeM: 2 }, run: async () => ({ ...dtm, z: dtm.z.map((v, i) => (i === 0 ? v + 3 : v)) }) });
    await a.open();
    a.ui.button('Include sensitivity').fire('click');
    await settle();
    await settle();
    expect(a.ui.root.textContent).toContain('Sensitivity is included');
    expect(a.ui.button('Include sensitivity').hidden).toBe(true);
    expect(a.ui.rows().map((r) => r.children[0]!.ownText)).toContain('Model sensitivity, 1 terrain cell');
  });

  it('keeps the inspection on screen when the runs fail', async () => {
    const a = app();
    await a.open();
    const rows = a.ui.rows().length;
    a.ui.button('Include sensitivity').fire('click');
    await settle();
    expect(a.ui.rows()).toHaveLength(rows);
    expect(a.ui.status()).not.toBe('');
  });
});

describe('the step search', () => {
  const stepped = () => {
    const t = flaggedTerrain();
    const { z, cols } = t.dtm;
    for (let i = 0; i < z.length; i++) z[i] = i % cols >= 7 ? 12 : 10;
    return t;
  };

  it('asks for both thresholds, and saves a candidate as a note that states them', async () => {
    const a = app({}, stepped());
    const before = structuredClone(a.result.dtm);
    await a.open();
    const search = a.ui.button('Search');
    expect(search.disabled).toBe(true);
    expect([a.ui.field('Height floor (m)').value, a.ui.field('Ratio to the change beside it').value]).toEqual(['', '']);
    a.ui.field('Height floor (m)').value = '0.5';
    a.ui.field('Ratio to the change beside it').value = '3';
    a.ui.field('Ratio to the change beside it').fire('input');
    expect(search.disabled).toBe(false);
    search.fire('click');
    await settle();
    expect(a.ui.root.textContent).toContain('With a floor of 0.5 m and a ratio of 3:');
    a.ui.rows().find((r) => r.children[0]!.ownText.startsWith('Height step'))!.fire('click');
    expect(a.objects).toHaveLength(1);
    a.ui.button('Save as finding').fire('click');
    expect(a.notes[0]!.terrainFinding).toBeUndefined();
    expect(a.notes[0]!.note).toContain('Step search olv.terrain.step-preview, version 1: height floor 0.5 m, ratio 3.');
    expect(a.result.dtm).toEqual(before);
  });

  it('is off while the height unit is not known', async () => {
    const t = stepped();
    (t as unknown as { verticalScaleResolved: boolean }).verticalScaleResolved = false;
    const a = app({ verticalUnitToMetres: null }, t);
    await a.open();
    expect(a.ui.button('Search').disabled).toBe(true);
    expect(a.ui.root.textContent).toContain('The height unit of this terrain is not known');
  });
});

const pick = (a: ReturnType<typeof app>, title: string): void => a.ui.rows().find((r) => r.children[0]!.ownText.startsWith(title))!.fire('click');
/** Press a control as a keyboard does: it holds the focus while it acts. */
const press = (e: FakeEl): void => { e.focus(); e.fire('click'); };
const type = (a: ReturnType<typeof app>, text: string): void => { const f = a.ui.field('Note'); f.focus(); f.value = text; f.fire('input'); };
const escape = (a: ReturnType<typeof app>): void => a.ui.root.fire('keydown', { key: 'Escape', stopPropagation: () => {} });
/** A terrain whose other settings move one cell, so sensitivity can run. */
const withRebuild = (cell = 0): AnalyseContoursResult => {
  const t = flaggedTerrain();
  recordDtmRebuild(t.dtm, { params: { cellSizeM: 2 }, run: async () => ({ ...t.dtm, z: t.dtm.z.map((v, i) => (i === cell ? v + 3 : v)) }) });
  return t;
};

describe('the note of a group', () => {
  it('starts empty, and a package without the terrain record holds none of the figures', async () => {
    const a = app();
    await a.open();
    pick(a, 'Long interpolation');
    expect(a.ui.root.textContent).toContain('0 measured and 12 interpolated');
    expect(a.ui.field('Note').value).toBe('');
    a.ui.button('Save as finding').fire('click');
    const [note] = a.notes;
    expect(note!.note ?? '').toBe('');
    expect(note!.terrainFinding!.payload.interpolated).toBe(12);

    const made = await assembleReviewPackage({
      title: 'Hill', project: {}, createdAt: '2026-12-24T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
      sessionJson: serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [note!] } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>),
      findings: [{ id: note!.id, choice: { kind: 'snapshot' } }], sources: [{ id: 's1', name: 'hill.laz', sha256: null, file: null }],
      includeScans: false, report: null, overview: null, attachmentBlob: () => undefined,
    });
    const all = new TextDecoder().decode(await (await buildReviewPackage(made.input)).blob.arrayBuffer());
    expect(all).toContain('Long interpolation, 12 terrain cells');
    for (const figure of ['Highest level', 'Level 1', 'measured and', 'residual', 'Columns ', 'terrainFinding', 'gridId', note!.terrainFinding!.payload.gridId]) expect(all).not.toContain(figure);
  });

  it('is listed with its figures, also where its cells cannot be shown', async () => {
    const a = app();
    await a.open();
    pick(a, 'Long interpolation');
    a.ui.button('Save as finding').fire('click');
    (a.notes[0] as { sourceRecord?: unknown }).sourceRecord = {};
    a.noteChange([...a.notes]);
    expect(a.ui.button('Show cells').disabled).toBe(true);
    expect(a.ui.text('Saved from an inspection').textContent).toContain('0 measured and 12 interpolated. No cell has a residual. Columns 8 to 11, rows 5 to 7 from the south.');
  });
});

describe('a saved finding that is removed while the inspection is open', () => {
  it('leaves the list, and can be saved again', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    type(a, 'Dense shrub here.');
    const save = a.ui.button('Save as finding');
    press(save);
    expect(save.attrs['aria-disabled']).toBe('true');
    a.noteChange([]);
    expect(a.ui.text('Saved from an inspection').hidden).toBe(true);
    expect(save.attrs['aria-disabled']).toBeUndefined();
    expect(a.ui.root.textContent).toContain('That note was removed. Save as finding adds it again.');
    press(save);
    expect(a.notes.map((x) => x.note)).toEqual(['Dense shrub here.']);
    expect(save.attrs['aria-disabled']).toBe('true');
  });

  it('counts as saved again when the removal is undone', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    const save = a.ui.button('Save as finding');
    press(save);
    const held = [...a.notes];
    a.noteChange([]);
    a.noteChange(held);
    expect(save.attrs['aria-disabled']).toBe('true');
    press(save);
    expect(a.notes).toHaveLength(1);
  });

  it('stops listening to the notes when the panel closes', async () => {
    const a = app();
    await a.open();
    expect(a.noteListeners.size).toBe(1);
    escape(a);
    expect(a.noteListeners.size).toBe(0);
  });
});

describe('keyboard focus in the panel', () => {
  it('goes to Cancel during a run, and to Inspect again when the first run is cancelled', async () => {
    JobWorker.held = true;
    const a = app();
    await a.open();
    press(a.ui.button('Cancel'));
    expect(a.ui.inUse()).toBe('Inspect again');
    JobWorker.held = false;
    press(a.ui.button('Inspect again'));
    expect(a.ui.inUse()).toBe('Cancel');
    await settle();
    expect(a.ui.inUse()).toBe('Inspect terrain');
  });

  it('comes back to Include sensitivity when it is cancelled, and to its result when it ends', async () => {
    const a = app({}, withRebuild());
    await a.open();
    press(a.ui.button('Include sensitivity'));
    expect(a.ui.inUse()).toBe('Cancel');
    press(a.ui.button('Cancel'));
    expect(a.ui.inUse()).toBe('Include sensitivity');
    press(a.ui.button('Include sensitivity'));
    await settle();
    await settle();
    expect(a.ui.inUse()).toMatch(/^Sensitivity is included/);
  });

  it('comes back to Search, stays on the list buttons at either end, and survives a new terrain result', async () => {
    const a = app();
    await a.open();
    a.ui.field('Height floor (m)').value = '0.5';
    a.ui.field('Ratio to the change beside it').value = '3';
    a.ui.field('Ratio to the change beside it').fire('input');
    press(a.ui.button('Search'));
    expect(a.ui.inUse()).toBe('Cancel');
    await settle();
    expect(a.ui.inUse()).toBe('Search');
    a.change(flaggedTerrain());
    expect(a.ui.inUse()).not.toBe('lost');
  });

  it('moves to the other list button at the last page', async () => {
    const t = flaggedTerrain();
    t.dtm.confidence.fill(95);
    t.dtm.coverage.fill(2);
    t.dtm.z.fill(10);
    t.dtm.interpDistanceCells.fill(0);
    for (let i = 0; i < t.dtm.confidence.length; i++) if (i % 14 % 2 === 0 && Math.floor(i / 14) % 2 === 0) t.dtm.confidence[i] = 5;
    const a = app({}, t);
    await a.open();
    while (!a.ui.button('Next').disabled) press(a.ui.button('Next'));
    expect(a.ui.inUse()).toBe('Previous');
    while (!a.ui.button('Previous').disabled) press(a.ui.button('Previous'));
    expect(a.ui.inUse()).toBe('Next');
  });

  it('stays in the list of saved notes when one is removed', async () => {
    const a = app();
    await a.open();
    for (const title of ['Low support', 'Long interpolation']) { pick(a, title); a.ui.button('Save as finding').fire('click'); }
    a.ui.root.findAll((e) => e.ownText === 'Show cells')[1]!.focus();
    a.noteChange(a.notes.slice(1));
    expect(a.ui.inUse()).toBe('Show cells');
    a.noteChange([]);
    expect(a.ui.inUse()).toBe('Inspect terrain');
  });

  it('is left alone outside the panel', async () => {
    const a = app({}, withRebuild());
    await a.open();
    opener.focus();
    a.ui.button('Include sensitivity').fire('click');
    await settle();
    await settle();
    expect((document as unknown as { activeElement: FakeEl }).activeElement).toBe(opener);
  });
});

describe('a typed note that is not saved', () => {
  it('is asked about before Escape or Close discards it', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    type(a, 'Twenty minutes of typing');
    escape(a);
    await settle();
    expect(asked.dialogs).toEqual([expect.objectContaining({ message: 'A typed note is not saved.', confirmLabel: 'Close without saving' })]);
    expect([a.aside().length, a.ui.field('Note').value]).toEqual([1, 'Twenty minutes of typing']);
    asked.answer = true;
    a.ui.button('Close').fire('click');
    await settle();
    expect(a.aside()).toHaveLength(0);
  });

  it('is not asked about once it is saved, emptied or never typed', async () => {
    for (const end of ['save', 'empty', 'none']) {
      const a = app();
      await a.open();
      pick(a, 'Low support');
      if (end !== 'none') type(a, 'Shrub');
      if (end === 'save') a.ui.button('Save as finding').fire('click');
      if (end === 'empty') type(a, ' ');
      escape(a);
      await settle();
      expect([end, a.aside().length, asked.dialogs.length]).toEqual([end, 0, 0]);
    }
  });

  it('counts again when its saved note is removed', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    type(a, 'Shrub');
    a.ui.button('Save as finding').fire('click');
    a.noteChange([]);
    escape(a);
    await settle();
    expect(asked.dialogs).toHaveLength(1);
  });

  it('is kept while another group is looked at', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    type(a, 'Shrub');
    pick(a, 'Long interpolation');
    expect(a.ui.field('Note').value).toBe('');
    type(a, 'Pond');
    pick(a, 'Low support');
    expect(a.ui.field('Note').value).toBe('Shrub');
    escape(a);
    await settle();
    expect(asked.dialogs[0]!.message).toBe('2 typed notes are not saved.');
  });

  it('stays with its cells, and the selection stays open, when sensitivity is included', async () => {
    // The moved cell joins the group: its main reason, so its key, can change.
    const a = app({}, withRebuild(2 * 14 + 3));
    await a.open();
    pick(a, 'Low support');
    type(a, 'Resurvey before April');
    a.ui.button('Include sensitivity').fire('click');
    await settle();
    await settle();
    expect(a.ui.root.textContent).toContain('Sensitivity is included');
    expect(a.ui.text(a.ui.heading('h3').find((h) => /terrain cells?$/.test(h))!).hidden).toBe(false);
    expect(a.ui.field('Note').value).toBe('Resurvey before April');
    expect(a.objects).toHaveLength(2);
    expect(a.ui.rows().filter((r) => r.attrs['aria-pressed'] === 'true')).toHaveLength(1);
    // The caret stays where the text is typed.
    expect((document as unknown as { activeElement: FakeEl }).activeElement).toBe(a.ui.field('Note'));
  });

  it('stays with its cell when sensitivity gives that cell a new group with another selected cell', async () => {
    const t = flaggedTerrain();
    const [typedAt, higher] = [2 * 14 + 3, 2 * 14 + 4];
    for (const r of [2, 3]) for (const c of [3, 4, 5]) t.dtm.confidence[r * 14 + c] = 15;
    const raised = new Map([[typedAt, 0.25], [higher, 3]]);
    recordDtmRebuild(t.dtm, { params: { cellSizeM: 2 }, run: async () => ({ ...t.dtm, z: t.dtm.z.map((v, i) => v + (raised.get(i) ?? 0)) }) });
    const a = app({}, t);
    await a.open();
    pick(a, 'Low support');
    type(a, 'Resurvey before April');
    a.ui.button('Include sensitivity').fire('click');
    await settle();
    await settle();
    expect(a.ui.heading('h3')).toContain('Model sensitivity, 2 terrain cells');
    expect(a.ui.field('Note').value).toBe('Resurvey before April');
    a.ui.button('Save as finding').fire('click');
    expect(a.notes[0]).toMatchObject({ note: 'Resurvey before April', terrainFinding: { payload: { focusCell: [4, 2], sensitivityIncluded: true } } });
    escape(a);
    await settle();
    expect(asked.dialogs).toHaveLength(0);
  });

  it('is shown for copying when the terrain changes or the scan is closed', async () => {
    for (const next of [flaggedTerrain(), null]) {
      const a = app();
      await a.open();
      pick(a, 'Low support');
      type(a, 'Resurvey before April');
      a.change(next);
      expect(a.objects).toHaveLength(0);
      const kept = () => a.ui.root.find((e) => e.attrs['aria-label'] === 'Typed text that is not saved') as Box;
      expect(kept().value).toBe('Low support, 6 terrain cells: Resurvey before April');
      if (next) {
        a.ui.button('Inspect again').fire('click');
        await settle();
        expect(kept().value).toContain('Resurvey before April');
        expect(a.ui.rows().length).toBeGreaterThan(0);
      } else expect(a.ui.button('Inspect again').hidden).toBe(true);
      escape(a);
      await settle();
      expect(asked.dialogs.length).toBeGreaterThan(0);
      closeTerrainInspection();
    }
  });

  it('is kept when Inspect terrain is chosen again on the same result', async () => {
    const a = app();
    await a.open();
    pick(a, 'Low support');
    type(a, 'Shrub');
    const runs = JobWorker.all.length;
    await a.open();
    expect([a.aside().length, JobWorker.all.length, a.ui.field('Note').value, a.ui.inUse()]).toEqual([1, runs, 'Shrub', 'Inspect terrain']);
  });
});

describe('what the scene holds', () => {
  it('is released with its materials, in two rounds', async () => {
    const a = app();
    for (let round = 0; round < 2; round++) {
      await a.open();
      const freed: string[] = [];
      const seen = new Set<string>();
      const watch = (): void => {
        for (const o of a.objects as Array<{ geometry: Freed; material: Freed }>) for (const [name, x] of [['geometry', o.geometry], ['material', o.material]] as const) {
          if (seen.has(x.uuid)) continue;
          seen.add(x.uuid);
          x.addEventListener('dispose', () => freed.push(`${name} ${x.uuid}`));
        }
      };
      pick(a, 'Low support');
      watch();
      pick(a, 'Long interpolation');
      watch();
      expect(seen.size).toBeGreaterThanOrEqual(4);
      escape(a);
      expect(a.objects).toHaveLength(0);
      expect(new Set(freed).size).toBe(seen.size);
    }
  });
});
interface Freed { uuid: string; addEventListener(type: 'dispose', fn: () => void): void }

describe('the picture of a review package', () => {
  const NOTE = 'The cells selected in Inspect terrain are left out of the picture.';

  it('is taken without the selected cells, which come back after it, also when it fails', async () => {
    const a = app();
    await openTerrainInspection(a.shell);
    await settle();
    a.ui.rows()[0]!.fire('click');
    await settle();
    const drawn = a.objects.length;
    expect(drawn).toBeGreaterThan(0);
    const r = await withoutSceneMarks(async () => a.objects.length);
    expect(r).toEqual({ value: 0, leftOut: [NOTE] });
    expect(a.objects).toHaveLength(drawn);
    await expect(withoutSceneMarks(async () => { throw new Error('no picture'); })).rejects.toThrow('no picture');
    expect(a.objects).toHaveLength(drawn);
  });

  it('has no note with nothing selected, with the cells switched off, and after the panel closes', async () => {
    const a = app();
    await openTerrainInspection(a.shell);
    await settle();
    expect((await withoutSceneMarks(async () => 1)).leftOut).toEqual([]);
    a.ui.rows()[0]!.fire('click');
    await settle();
    overlayRegistry.available().find((e) => e.label === 'Inspected terrain cells')!.set(false);
    expect((await withoutSceneMarks(async () => 1)).leftOut).toEqual([]);
    expect(a.objects).toHaveLength(0);
    closeTerrainInspection();
    expect((await withoutSceneMarks(async () => 1)).leftOut).toEqual([]);
    expect(a.objects).toHaveLength(0);
  });
});
