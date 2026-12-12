/**
 * flowPulseLabHold.test.ts: what a Flow Pulse run draws in 3D (drainage,
 * traced path, catchment) is hidden while its terrain result is out of date
 * and returns as it was once the result is current again, whether the page
 * is open, closed, or opened again with no run of its own. A path or
 * catchment the page or a new run took away stays away.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { flowDtmOfCounted as dtmOf } from './helpers/flowFixtures';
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
const { labRun, publishLabRun, requestResultReopen, announceTerrainSurfaces, restateLabRuns, resetResultSignalsForTest } = await import('../src/app/results/resultSignals');
const { fakeHost } = await import('./helpers/sceneOverlayHost');

type Host = ReturnType<typeof fakeHost>;
type Dtm = ReturnType<typeof dtmOf>;

const dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]);
let surfaces: { held: object | null; current: object | null } = { held: dtm, current: dtm };
const hold = (): void => { surfaces = { held: dtm, current: null }; restateLabRuns(); };
const current = (): void => { surfaces = { held: dtm, current: dtm }; restateLabRuns(); };

beforeEach(() => {
  FakeFieldWorker.all = [];
  lab.disposePersistentFlowOverlay();
  resetResultSignalsForTest();
  publishLabRun('flow-pulse', null);
  surfaces = { held: dtm, current: dtm };
  announceTerrainSurfaces(() => surfaces);
});
afterEach(() => {
  lab.disposePersistentFlowOverlay();
  resetResultSignalsForTest();
});

function openOn(host: Host, on: Dtm = dtm): { root: RecordingEl; close: () => void } {
  let root: RecordingEl | null = null;
  let onCloseFn: (() => void) | undefined;
  setLabPageHost((_lab, body, onClose) => {
    root = body as unknown as RecordingEl;
    onCloseFn = onClose;
    return { element: body, close: () => onClose?.() };
  });
  lab.openFlowPulseLab({
    result: { dtm: on, horizontalScaleResolved: true } as never,
    isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: 'scan-1', filename: 'site',
    overlayHost: host, isStale: () => false,
  });
  setLabPageHost(null);
  return { root: root!, close: () => onCloseFn?.() };
}

/** Activate the cell under the map's cursor, as Enter on the map does. */
function activate(root: RecordingEl): void {
  const canvas = root.find('olv-flow-grid-canvas') as RecordingEl & { __on?: Record<string, ((e: unknown) => void)[]> };
  for (const fn of canvas.__on?.keydown ?? []) fn({ key: 'Enter', preventDefault() {} });
}

const pathShown = (host: Host): boolean => host.objects.some((o) => o.name === 'olv-flow-path' && o.visible);
/** The catchment fill: the one filled layer drawn under the drainage (renderOrder 1). */
const catchmentShown = (host: Host): boolean => host.objects.some((o) => o.type === 'Mesh' && o.renderOrder === 1 && o.visible);

/** A shown run with a traced path and a catchment, both drawn in 3D. */
async function drawnRun(host: Host): Promise<{ root: RecordingEl; close: () => void }> {
  const page = openOn(host);
  FakeFieldWorker.last().answer();
  await settle();
  activate(page.root);
  press(page.root.findByText('Set catchment outlet')[0]);
  activate(page.root);
  expect(pathShown(host)).toBe(true);
  expect(catchmentShown(host)).toBe(true);
  return page;
}

describe('a Flow Pulse path and catchment over a hold', () => {
  it('return with the drainage after the page has closed', async () => {
    const host = fakeHost();
    const page = await drawnRun(host);
    page.close();
    expect(pathShown(host)).toBe(true);
    expect(catchmentShown(host)).toBe(true);
    hold();
    expect(pathShown(host)).toBe(false);
    expect(catchmentShown(host)).toBe(false);
    current();
    expect(labRun('flow-pulse')).not.toBeNull();
    expect(pathShown(host)).toBe(true);
    expect(catchmentShown(host)).toBe(true);
  });

  it('return while the page stays open', async () => {
    const host = fakeHost();
    const page = await drawnRun(host);
    try {
      hold();
      expect(pathShown(host)).toBe(false);
      current();
      expect(pathShown(host)).toBe(true);
      expect(catchmentShown(host)).toBe(true);
    } finally {
      page.close();
    }
  });

  for (const how of ['is cancelled', 'is still running'] as const) {
    it(`return on a page opened again whose first run ${how}`, async () => {
      const host = fakeHost();
      const first = await drawnRun(host);
      const next = openOn(host);
      first.close();
      try {
        if (how === 'is cancelled') {
          press(next.root.find('olv-flow-run-cancel'));
          await settle();
        }
        hold();
        expect(pathShown(host)).toBe(false);
        current();
        expect(pathShown(host)).toBe(true);
        expect(catchmentShown(host)).toBe(true);
      } finally {
        next.close();
      }
    });
  }

  it('a path traced while the result is held is the one that returns after the page closes', async () => {
    const host = fakeHost();
    const page = openOn(host);
    FakeFieldWorker.last().answer();
    await settle();
    hold();
    activate(page.root);
    expect(pathShown(host)).toBe(false);
    page.close();
    current();
    expect(pathShown(host)).toBe(true);
  });

  it('a Results shelf Focus reopens the run with its path and catchment kept', async () => {
    const host = fakeHost();
    const first = await drawnRun(host);
    first.close();
    const runs = FakeFieldWorker.all.length;
    requestResultReopen('flow-pulse');
    const again = openOn(host);
    try {
      expect(FakeFieldWorker.all.length).toBe(runs);
      expect(pathShown(host)).toBe(true);
      expect(catchmentShown(host)).toBe(true);
      expect(again.root.findByText('Path cells').length).toBeGreaterThan(0);
    } finally {
      again.close();
    }
    hold();
    current();
    expect(pathShown(host)).toBe(true);
    expect(catchmentShown(host)).toBe(true);
  });

  it('a path and catchment a new run took away stay away', async () => {
    const host = fakeHost();
    const page = await drawnRun(host);
    press(page.root.findByText('Raw terrain')[0]);
    FakeFieldWorker.last().answer();
    await settle();
    expect(pathShown(host)).toBe(false);
    page.close();
    hold();
    current();
    expect(pathShown(host)).toBe(false);
    expect(catchmentShown(host)).toBe(false);
  });

  it('a path and catchment a refused re-run took away stay away', async () => {
    const host = fakeHost();
    const page = await drawnRun(host);
    press(page.root.findByText('Raw terrain')[0]);
    const w = FakeFieldWorker.last();
    const { jobId } = w.newest();
    w.onmessage!({ data: { jobId, type: 'started' } });
    w.onmessage!({ data: { jobId, type: 'done', reply: { kind: 'flow-pulse', outcome: { ok: false, code: 'TOO_LARGE', reason: 'The grid is too large.' } } } });
    await settle();
    page.close();
    hold();
    current();
    expect(host.objects).toHaveLength(0);
  });

  it('a page opened on another surface does not draw the earlier path or catchment', async () => {
    const host = fakeHost();
    const first = await drawnRun(host);
    const other = dtmOf([[8, 7, 6], [7, 6, 5], [6, 5, 4]]);
    surfaces = { held: other, current: other };
    const next = openOn(host, other);
    first.close();
    try {
      expect(pathShown(host)).toBe(false);
      expect(catchmentShown(host)).toBe(false);
    } finally {
      next.close();
    }
  });
});
