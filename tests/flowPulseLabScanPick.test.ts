/**
 * flowPulseLabScanPick.test.ts: the Flow Pulse Lab's Pick on the scan control.
 *
 * A click on the live scan maps to a cell and takes the same path as a click
 * on the Lab's map: a cell on the grid traces, and a stale result, a point off
 * the grid and a cell with no elevation are refused with the guard's own
 * reason. The Lab is mounted through the recording DOM and a fake worker, as
 * in flowPulseLabHold.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { flowDtmOf } from './helpers/flowFixtures';
import { FakeFieldWorker, press, recordListeners, settle } from './helpers/fieldSimulationFakeWorker';

let undo = (): void => {};
beforeAll(() => {
  installRecordingDom();
  undo = recordListeners();
  vi.stubGlobal('HTMLInputElement', class HTMLInputElement {});
  vi.stubGlobal('HTMLButtonElement', class HTMLButtonElement {});
  const doc = (globalThis as unknown as { document: Record<string, unknown> }).document;
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  vi.stubGlobal('IntersectionObserver', class { observe(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('Worker', FakeFieldWorker);
});
afterAll(() => { undo(); vi.unstubAllGlobals(); });

const lab = await import('../src/ui/fieldSimulation/flowPulseLab');
const { setLabPageHost } = await import('../src/ui/labSurface');
const { publishLabRun, announceTerrainSurfaces, resetResultSignalsForTest } = await import('../src/app/results/resultSignals');
const { fakeHost } = await import('./helpers/sceneOverlayHost');
const SCAN_PICK_STOPPED = 'Picking stopped: another tool is taking clicks on the scan.';

type Host = ReturnType<typeof fakeHost>;

/**
 * 3x3 sloping east, NoData at (2, 1), placed at origin (100, 200) with 2-unit cells:
 *  9 8 7
 *  9 8 ·
 *  9 8 7
 */
const dtm = flowDtmOf([[9, 8, 7], [9, 8, null], [9, 8, 7]], { originH1: 100, originH2: 200, cellSizeM: 2 });

beforeEach(() => {
  FakeFieldWorker.all = [];
  lab.disposePersistentFlowOverlay();
  resetResultSignalsForTest();
  publishLabRun('flow-pulse', null);
  announceTerrainSurfaces(() => ({ held: dtm, current: dtm }));
});
afterEach(() => {
  lab.disposePersistentFlowOverlay();
  resetResultSignalsForTest();
});

type Listener = (e: PointerEvent) => void;
function fakeCanvas() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    clientWidth: 1000,
    clientHeight: 800,
    addEventListener: (t: string, l: Listener) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t)!.add(l); },
    removeEventListener: (t: string, l: Listener) => { listeners.get(t)?.delete(l); },
    click(): void {
      for (const t of ['pointerdown', 'pointerup']) for (const l of [...(listeners.get(t) ?? [])]) l({ button: 0, offsetX: 500, offsetY: 400 } as PointerEvent);
    },
    count: () => (listeners.get('pointerdown')?.size ?? 0) + (listeners.get('pointerup')?.size ?? 0),
  };
}

interface Page {
  readonly root: RecordingEl;
  readonly host: Host;
  readonly canvas: ReturnType<typeof fakeCanvas>;
  readonly viewer: { toolActive: boolean; hit: { x: number; y: number; z: number } | null; pickPoint(): { x: number; y: number; z: number } | null };
  stale: boolean;
  close(): void;
}

async function openPage(upAxis: 'z' | 'y' = 'z'): Promise<Page> {
  const host = fakeHost();
  const canvas = fakeCanvas();
  const viewer = { toolActive: false, hit: null as { x: number; y: number; z: number } | null, pickPoint() { return this.hit; } };
  let root: RecordingEl | null = null;
  let onCloseFn: (() => void) | undefined;
  setLabPageHost((_lab, body, onClose) => {
    root = body as unknown as RecordingEl;
    onCloseFn = onClose;
    return { element: body, close: () => onClose?.() };
  });
  const page = { host, canvas, viewer, stale: false } as Page;
  lab.openFlowPulseLab({
    result: { dtm, horizontalScaleResolved: true } as never,
    isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: 'scan-1', filename: 'site',
    sceneUpAxis: upAxis, overlayHost: host, isStale: () => page.stale,
    scanPick: { viewer, canvas },
  });
  setLabPageHost(null);
  FakeFieldWorker.last().answer();
  await settle();
  return Object.assign(page, { root: root!, close: () => onCloseFn?.() });
}

const toggle = (p: Page): RecordingEl => p.root.findByText('Pick on the scan')[0]!;
const text = (p: Page): string => p.root.textContent;
const pathShown = (host: Host): boolean => host.objects.some((o) => o.name === 'olv-flow-path' && o.visible);

function pickAt(p: Page, point: { x: number; y: number; z: number }): void {
  p.viewer.hit = point;
  p.canvas.click();
}

describe('Pick on the scan', () => {
  it('is offered, and starts listening on the canvas when pressed', async () => {
    const p = await openPage();
    expect(toggle(p).getAttribute('aria-pressed')).toBe('false');
    press(toggle(p));
    expect(toggle(p).getAttribute('aria-pressed')).toBe('true');
    expect(p.canvas.count()).toBe(2);
    press(toggle(p));
    expect(p.canvas.count()).toBe(0);
    p.close();
  });

  it('traces from the cell under a Z-up scan point', async () => {
    const p = await openPage('z');
    press(toggle(p));
    pickAt(p, { x: 100.4, y: 200.3, z: 9 });
    expect(text(p)).toContain('Path traced: 3 cell(s).');
    expect(pathShown(p.host)).toBe(true);
    p.close();
  });

  it('traces from the cell under a Y-up scan point (north drawn at -Z)', async () => {
    const p = await openPage('y');
    press(toggle(p));
    // Cell (0, 2): centre x 101, north 205, drawn at z = -205.
    pickAt(p, { x: 101, y: 9, z: -205 });
    expect(text(p)).toContain('Path traced: 3 cell(s).');
    p.close();
  });

  it('refuses a stale result with the guard reason', async () => {
    const p = await openPage();
    press(toggle(p));
    p.stale = true;
    pickAt(p, { x: 100, y: 200, z: 9 });
    expect(text(p)).toContain('Trace not drawn: The terrain behind this run has changed');
    expect(pathShown(p.host)).toBe(false);
    p.close();
  });

  it('refuses a point off the grid, with outlet snapping on', async () => {
    const p = await openPage();
    press(p.root.findByText('Set catchment outlet')[0]!);
    press(toggle(p));
    // One cell past the east edge, within snapping reach of the outlet column:
    // the point is refused, not snapped onto a channel inside the grid.
    pickAt(p, { x: 106.2, y: 202, z: 9 });
    expect(text(p)).toContain('Catchment not drawn: Cell (3, 1) is outside the 3×3 grid.');
    expect(text(p)).not.toContain('Catchment traced');
    p.close();
  });

  it('refuses the cell with no elevation', async () => {
    const p = await openPage();
    press(toggle(p));
    pickAt(p, { x: 104, y: 202, z: 9 });
    expect(text(p)).toContain('Trace not drawn: Cell (2, 1) carries no elevation');
    p.close();
  });

  it('stops when another tool takes clicks, and says so', async () => {
    const p = await openPage();
    press(toggle(p));
    p.viewer.toolActive = true;
    pickAt(p, { x: 100, y: 200, z: 9 });
    expect(text(p)).toContain(SCAN_PICK_STOPPED);
    expect(toggle(p).getAttribute('aria-pressed')).toBe('false');
    expect(p.canvas.count()).toBe(0);
    p.close();
  });

  it('says why a pick is not taken while a run is in flight', async () => {
    const p = await openPage();
    press(toggle(p));
    const live = p.root.find('olv-flow-live')!;
    press(p.root.findByText('Raw terrain')[0]!);
    pickAt(p, { x: 100.4, y: 200.3, z: 9 });
    expect(live.textContent).toBe('Pick not taken: a Flow Pulse run is in progress.');
    expect(pathShown(p.host)).toBe(false);
    FakeFieldWorker.last().answer();
    await settle();
    pickAt(p, { x: 100.4, y: 200.3, z: 9 });
    expect(live.textContent).toBe('Path traced: 3 cell(s).');
    p.close();
  });

  it('stops listening when the page closes', async () => {
    const p = await openPage();
    press(toggle(p));
    expect(p.canvas.count()).toBe(2);
    p.close();
    expect(p.canvas.count()).toBe(0);
  });
});
