/**
 * flowPulseLabRun.test.ts: a Flow Pulse run in the lab. It waits with a
 * status line and a Cancel, a cancel keeps the result from before and says
 * so, a failure shows the lab's own failure message, and closing the lab
 * stops the worker.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
beforeEach(() => { FakeFieldWorker.all = []; });

const lab = await import('../src/ui/fieldSimulation/flowPulseLab');
const { setLabPageHost } = await import('../src/ui/labSurface');
const { labRun, publishLabRun, requestResultReopen } = await import('../src/app/results/resultSignals');

function open(dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]), keep = false): { root: RecordingEl; close: () => void } {
  let root: RecordingEl | null = null;
  let onCloseFn: (() => void) | undefined;
  setLabPageHost((_lab, body, onClose) => {
    root = body as unknown as RecordingEl;
    onCloseFn = onClose;
    return { element: body, close: () => onClose?.() };
  });
  if (!keep) publishLabRun('flow-pulse', null);
  lab.openFlowPulseLab({
    result: { dtm, horizontalScaleResolved: true } as never,
    isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: 'scan-1', filename: 'site',
  });
  setLabPageHost(null);
  return { root: root!, close: () => onCloseFn?.() };
}
const pressed = (root: RecordingEl): string[] => {
  const out: string[] = [];
  const walk = (n: RecordingEl): void => {
    if (n.className.includes('olv-flow-cond-btn') && n.attrs['aria-pressed'] === 'true') out.push(n.textContent);
    n.children.forEach(walk);
  };
  walk(root);
  return out;
};
const condButton = (root: RecordingEl, label: string): RecordingEl => root.findByText(label)[0];

describe('a Flow Pulse run in the lab', () => {
  it('opens waiting, with a status line and a quiet Cancel, and does not compute on the page', () => {
    const { root, close } = open();
    expect(root.hasClass('olv-flow-busy')).toBe(true);
    expect(root.find('olv-flow-run-status')!.textContent).toBe(lab.FLOW_RUN_STATUS.sent);
    expect(root.find('olv-flow-run-cancel')!.className).toContain('olv-lt-quiet');
    expect(FakeFieldWorker.last().posted).toHaveLength(1);
    expect(labRun('flow-pulse')).toBeNull();
    close();
  });

  it('shows the result when the worker answers', async () => {
    const { root, close } = open();
    FakeFieldWorker.last().answer();
    await settle();
    expect(root.hasClass('olv-flow-busy')).toBe(false);
    expect(root.hasClass('olv-flow-result-grid') || root.hasClass('olv-lab-actions')).toBe(true);
    expect(labRun('flow-pulse')).not.toBeNull();
    close();
  });

  it('a cancel of the first run says there is no result and offers the run again', async () => {
    const { root, close } = open();
    const worker = FakeFieldWorker.last();
    press(root.find('olv-flow-run-cancel'));
    await settle();
    expect(worker.terminated).toBe(true);
    expect(root.find('olv-flow-run-note')!.textContent).toBe(lab.FLOW_RUN_CANCELLED_FIRST);
    expect(root.hasClass('olv-flow-busy')).toBe(false);
    press(root.find('olv-flow-run'));
    expect(root.hasClass('olv-flow-busy')).toBe(true);
    FakeFieldWorker.last().answer();
    await settle();
    expect(root.find('olv-flow-run-note')!.textContent).toBe('');
    expect(root.hasClass('olv-lab-actions')).toBe(true);
    close();
  });

  it('a cancel of a re-run keeps the result from before and says so', async () => {
    const { root, close } = open();
    FakeFieldWorker.last().answer();
    await settle();
    const before = labRun('flow-pulse');
    const stats = root.find('olv-flow-body')!.children.slice();
    press(condButton(root, 'Raw terrain'));
    expect(root.hasClass('olv-flow-busy')).toBe(true);
    press(root.find('olv-flow-run-cancel'));
    await settle();
    expect(root.find('olv-flow-run-note')!.textContent).toBe(lab.FLOW_RUN_CANCELLED);
    expect(root.find('olv-flow-live')!.textContent).toBe(lab.FLOW_RUN_CANCELLED);
    expect(root.find('olv-flow-body')!.children).toEqual(stats);
    expect(pressed(root)).toEqual(['Priority-Flood conditioned']);
    expect(labRun('flow-pulse')).toBe(before);
    close();
  });

  it('a failure in the worker shows the failure message with Retry, never a blank page', async () => {
    const { root, close } = open();
    FakeFieldWorker.last().fail('z.length 4 does not match');
    await settle();
    expect(root.find('olv-flow-error-text')!.textContent).toContain('Flow simulation failed: z.length 4 does not match.');
    expect(root.hasClass('olv-flow-retry')).toBe(true);
    close();
  });

  it('closing the lab while a run is in flight stops the worker and drops the answer', async () => {
    const { root, close } = open();
    const worker = FakeFieldWorker.last();
    close();
    expect(worker.terminated).toBe(true);
    await settle();
    expect(labRun('flow-pulse')).toBeNull();
    expect(root.hasClass('olv-flow-busy')).toBe(true);
  });

  it('a Results Focus shows the kept run only over the surface it was built on', async () => {
    const dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]);
    const first = open(dtm);
    FakeFieldWorker.last().answer();
    await settle();
    expect(labRun('flow-pulse')!.surface).toBe(dtm);
    first.close();
    // The same scan, a new terrain result: the kept run was built on the old grid, so it runs again.
    let posted = FakeFieldWorker.all.length;
    requestResultReopen('flow-pulse');
    const other = open(dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]), true);
    expect(other.root.hasClass('olv-flow-busy')).toBe(true);
    expect(FakeFieldWorker.all.length).toBe(posted + 1);
    other.close();
    // Over the grid it was built on, the kept run is shown as it is.
    publishLabRun('flow-pulse', null);
    const again = open(dtm);
    FakeFieldWorker.last().answer();
    await settle();
    again.close();
    posted = FakeFieldWorker.all.length;
    requestResultReopen('flow-pulse');
    const same = open(dtm, true);
    expect(same.root.hasClass('olv-flow-busy')).toBe(false);
    expect(FakeFieldWorker.all.length).toBe(posted);
    same.close();
  });

  it('with no Worker the run is on the page and the status line says so', async () => {
    vi.stubGlobal('Worker', undefined);
    try {
      const { root, close } = open();
      expect(root.find('olv-flow-run-status')!.textContent).toBe(lab.FLOW_RUN_STATUS['on-page']);
      await settle();
      expect(root.hasClass('olv-flow-busy')).toBe(false);
      expect(labRun('flow-pulse')).not.toBeNull();
      close();
    } finally {
      vi.stubGlobal('Worker', FakeFieldWorker);
    }
  });

  it('with no Worker the run on the page keeps its Cancel, and a cancel leaves no result', async () => {
    vi.stubGlobal('Worker', undefined);
    try {
      const { root, close } = open();
      const cancel = root.find('olv-flow-run-cancel') as RecordingEl & { hidden?: boolean };
      expect(root.find('olv-flow-run-status')!.textContent).toBe(lab.FLOW_RUN_STATUS['on-page']);
      expect(cancel.hidden).not.toBe(true);
      press(cancel);
      await settle();
      expect(root.find('olv-flow-run-note')!.textContent).toBe(lab.FLOW_RUN_CANCELLED_FIRST);
      expect(root.hasClass('olv-flow-busy')).toBe(false);
      expect(root.hasClass('olv-flow-result-grid')).toBe(false);
      expect(labRun('flow-pulse')).toBeNull();
      close();
    } finally {
      vi.stubGlobal('Worker', FakeFieldWorker);
    }
  });
});

const { fakeHost } = await import('./helpers/sceneOverlayHost');
const { overlayRegistry } = await import('../src/app/overlayRegistry');

describe('an earlier Flow Pulse page closed after the next one opened', () => {

  function openOn(dtm: ReturnType<typeof dtmOf>, host: ReturnType<typeof fakeHost>, isStale: () => boolean): { root: RecordingEl; close: () => void } {
    let root: RecordingEl | null = null;
    let onCloseFn: (() => void) | undefined;
    setLabPageHost((_lab, body, onClose) => {
      root = body as unknown as RecordingEl;
      onCloseFn = onClose;
      return { element: body, close: () => onClose?.() };
    });
    lab.openFlowPulseLab({
      result: { dtm, horizontalScaleResolved: true } as never,
      isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: 'scan-1', filename: 'site',
      overlayHost: host, isStale,
    });
    setLabPageHost(null);
    return { root: root!, close: () => onCloseFn?.() };
  }

  for (const replaced of [false, true]) {
    it(`leaves the new page's drainage in 3D (${replaced ? 'a new overlay' : 'the same overlay'})`, async () => {
      lab.disposePersistentFlowOverlay();
      publishLabRun('flow-pulse', null);
      const host = fakeHost();
      let stale = false;
      // The earlier page, with its drainage switched off.
      const first = openOn(dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]), host, () => stale);
      FakeFieldWorker.last().answer();
      await settle();
      press(first.root.find('olv-flow-overlay-toggle'));
      expect(first.root.find('olv-flow-overlay-toggle')!.attrs['aria-pressed']).toBe('false');
      // A new terrain result: the next page mounts before the earlier one closes.
      stale = replaced;
      const next = openOn(dtmOf([[8, 7, 6], [7, 6, 5], [6, 5, 4]]), host, () => false);
      first.close();
      FakeFieldWorker.last().answer();
      await settle();
      const toggle = next.root.find('olv-flow-overlay-toggle')!;
      if (toggle.attrs['aria-pressed'] !== 'true') press(toggle);
      expect(host.objects.some((o) => o.visible)).toBe(true);
      expect(overlayRegistry.available().some((e) => e.id === 'flow-drainage')).toBe(true);
      next.close();
      lab.disposePersistentFlowOverlay();
    });
  }
});

describe('a path traced while the terrain result is out of date', () => {
  // A defensive path: the app's own isStale is true whenever the result is
  // held, so it refuses the click first. This page is given one that is not.
  it('is not drawn in 3D while the result is held, and is drawn once it is current again', async () => {
    const { announceTerrainSurfaces, restateLabRuns, resetResultSignalsForTest } = await import('../src/app/results/resultSignals');
    lab.disposePersistentFlowOverlay();
    publishLabRun('flow-pulse', null);
    const host = fakeHost();
    const dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]);
    let surfaces: { held: object | null; current: object | null } = { held: dtm, current: dtm };
    announceTerrainSurfaces(() => surfaces);
    let root: RecordingEl | null = null;
    let onCloseFn: (() => void) | undefined;
    setLabPageHost((_lab, body, onClose) => {
      root = body as unknown as RecordingEl;
      onCloseFn = onClose;
      return { element: body, close: () => onClose?.() };
    });
    lab.openFlowPulseLab({
      result: { dtm, horizontalScaleResolved: true } as never,
      isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: 'scan-1', filename: 'site',
      overlayHost: host, isStale: () => false,
    });
    setLabPageHost(null);
    const path = (): boolean => host.objects.some((o) => o.name === 'olv-flow-path');
    try {
      FakeFieldWorker.last().answer();
      await settle();
      surfaces = { held: dtm, current: null };
      restateLabRuns();
      const canvas = root!.find('olv-flow-grid-canvas') as RecordingEl & { __on?: Record<string, ((e: unknown) => void)[]> };
      for (const fn of canvas.__on?.keydown ?? []) fn({ key: 'Enter', preventDefault() {} });
      expect(path()).toBe(false);
      surfaces = { held: dtm, current: dtm };
      restateLabRuns();
      expect(path()).toBe(true);
    } finally {
      onCloseFn?.();
      lab.disposePersistentFlowOverlay();
      resetResultSignalsForTest();
    }
  });
});

describe('a Flow Pulse run still running when the run is ended', () => {
  it('the first run: a class edit or coordinate system change during it leaves it out of Results', async () => {
    const { root, close } = open();
    // A class edit on a scan the result read, or a coordinate system change, ends the run.
    // The terrain runner ends the lab runs on that path.
    (await import('../src/app/terrainAnalysisRunner')).createTerrainAnalysisRunner({
      getViewer: () => null as never, getAnalysePanel: () => null as never, getActiveId: () => 'a',
      crsService: { current: () => null, context: () => null } as never,
    }).endLabRuns();
    FakeFieldWorker.last().answer();
    await settle();
    expect(labRun('flow-pulse')).toBeNull();
    expect(root.hasClass('olv-flow-busy')).toBe(false);
    expect(root.find('olv-flow-run-note')!.textContent).toBe(lab.FLOW_RUN_ENDED);
    expect(root.find('olv-flow-live')!.textContent).toBe(lab.FLOW_RUN_ENDED);
    close();
  });

  it('a re-run with a 3D view: it is neither listed nor drawn, and the page keeps what it showed', async () => {
    lab.disposePersistentFlowOverlay();
    publishLabRun('flow-pulse', null);
    const host = fakeHost();
    let root: RecordingEl | null = null;
    let onCloseFn: (() => void) | undefined;
    setLabPageHost((_lab, body, onClose) => {
      root = body as unknown as RecordingEl;
      onCloseFn = onClose;
      return { element: body, close: () => onClose?.() };
    });
    lab.openFlowPulseLab({
      result: { dtm: dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]), horizontalScaleResolved: true } as never,
      isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: 'scan-1', filename: 'site',
      overlayHost: host, isStale: () => false,
    });
    setLabPageHost(null);
    try {
      FakeFieldWorker.last().answer();
      await settle();
      const stats = root!.find('olv-flow-body')!.children.slice();
      press(condButton(root!, 'Raw terrain'));
      lab.disposePersistentFlowOverlay();
      FakeFieldWorker.last().answer();
      await settle();
      expect(labRun('flow-pulse')).toBeNull();
      expect(host.objects).toHaveLength(0);
      expect(root!.find('olv-flow-body')!.children).toEqual(stats);
      expect(pressed(root!)).toEqual(['Priority-Flood conditioned']);
      expect(root!.find('olv-flow-run-note')!.textContent).toBe(lab.FLOW_RUN_ENDED);
    } finally {
      onCloseFn?.();
      lab.disposePersistentFlowOverlay();
    }
  });

  it('a new terrain result during the run leaves it out of Results', async () => {
    const { announceTerrainSurfaces, restateLabRuns, resetResultSignalsForTest } = await import('../src/app/results/resultSignals');
    const dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]);
    let surfaces: { held: object | null; current: object | null } = { held: dtm, current: dtm };
    announceTerrainSurfaces(() => surfaces);
    try {
      const { close } = open(dtm);
      const next = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]);
      surfaces = { held: next, current: next };
      restateLabRuns();
      FakeFieldWorker.last().answer();
      await settle();
      expect(labRun('flow-pulse')).toBeNull();
      close();
    } finally {
      resetResultSignalsForTest();
    }
  });
});

describe('a re-run that ends with no result', () => {
  function openDrawn(host: ReturnType<typeof fakeHost>, dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]])): { root: RecordingEl; close: () => void } {
    let root: RecordingEl | null = null;
    let onCloseFn: (() => void) | undefined;
    setLabPageHost((_lab, body, onClose) => {
      root = body as unknown as RecordingEl;
      onCloseFn = onClose;
      return { element: body, close: () => onClose?.() };
    });
    lab.openFlowPulseLab({
      result: { dtm, horizontalScaleResolved: true } as never,
      isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: 'scan-1', filename: 'site',
      overlayHost: host, isStale: () => false,
    });
    setLabPageHost(null);
    return { root: root!, close: () => onCloseFn?.() };
  }

  /** A shown run with a traced path, drawn in 3D and listed in Results. */
  async function shownWithPath(host: ReturnType<typeof fakeHost>, dtm?: ReturnType<typeof dtmOf>): Promise<{ root: RecordingEl; close: () => void }> {
    const page = openDrawn(host, dtm);
    FakeFieldWorker.last().answer();
    await settle();
    const canvas = page.root.find('olv-flow-grid-canvas') as RecordingEl & { __on?: Record<string, ((e: unknown) => void)[]> };
    for (const fn of canvas.__on?.keydown ?? []) fn({ key: 'Enter', preventDefault() {} });
    expect(labRun('flow-pulse')).not.toBeNull();
    expect(host.objects.some((o) => o.name === 'olv-flow-path')).toBe(true);
    expect(host.objects.length).toBeGreaterThan(1);
    return page;
  }

  for (const how of ['is refused', 'fails', 'is cancelled'] as const) {
    it(`a page opened again on the same surface whose first run ${how} ${how === 'is cancelled' ? 'keeps' : 'takes out'} the earlier run in Results and the 3D view`, async () => {
      lab.disposePersistentFlowOverlay();
      publishLabRun('flow-pulse', null);
      const host = fakeHost();
      const dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]);
      const first = await shownWithPath(host, dtm);
      const kept = labRun('flow-pulse');
      // The palette opens the page again; the earlier page closes after it mounts.
      const next = openDrawn(host, dtm);
      first.close();
      try {
        const w = FakeFieldWorker.last();
        if (how === 'is refused') {
          const { jobId } = w.newest();
          w.onmessage!({ data: { jobId, type: 'started' } });
          w.onmessage!({ data: { jobId, type: 'done', reply: { kind: 'flow-pulse', outcome: { ok: false, code: 'TOO_LARGE', reason: 'The grid is too large.' } } } });
        } else if (how === 'fails') {
          w.fail('out of memory');
        } else {
          press(next.root.find('olv-flow-run-cancel'));
        }
        await settle();
        if (how === 'is cancelled') {
          expect(labRun('flow-pulse')).toBe(kept);
          expect(host.objects.some((o) => o.name === 'olv-flow-path')).toBe(true);
        } else {
          expect(labRun('flow-pulse')).toBeNull();
          expect(host.objects).toHaveLength(0);
        }
      } finally {
        next.close();
        lab.disposePersistentFlowOverlay();
      }
    });
  }

  for (const when of ['after its first run is cancelled', 'while its first run is running'] as const) {
    it(`a page opened again on the same surface keeps the earlier drainage when Drainage lines is switched off and on ${when}`, async () => {
      lab.disposePersistentFlowOverlay();
      publishLabRun('flow-pulse', null);
      const host = fakeHost();
      const dtm = dtmOf([[7, 6, 5], [6, 5, 4], [5, 4, 3]]);
      const first = await shownWithPath(host, dtm);
      const kept = labRun('flow-pulse');
      const drawn = host.objects.slice();
      const next = openDrawn(host, dtm);
      first.close();
      try {
        if (when === 'after its first run is cancelled') {
          press(next.root.find('olv-flow-run-cancel'));
          await settle();
          // The page agrees with Results: the earlier run is still listed.
          expect(next.root.find('olv-flow-run-note')!.textContent).toBe(lab.FLOW_RUN_CANCELLED_KEPT);
          expect(next.root.find('olv-flow-live')!.textContent).toBe(lab.FLOW_RUN_CANCELLED_KEPT);
        }
        const row = (): { set(on: boolean): void } | undefined => overlayRegistry.available().find((e) => e.id === 'flow-drainage');
        expect(row()).toBeDefined();
        row()!.set(false);
        row()!.set(true);
        expect(row()).toBeDefined();
        expect(labRun('flow-pulse')).toBe(kept);
        expect(host.objects).toEqual(drawn);
      } finally {
        next.close();
        lab.disposePersistentFlowOverlay();
      }
    });
  }

  it('a refused re-run takes the run from before out of Results and the 3D view', async () => {
    lab.disposePersistentFlowOverlay();
    publishLabRun('flow-pulse', null);
    const host = fakeHost();
    const { root, close } = await shownWithPath(host);
    try {
      press(condButton(root, 'Raw terrain'));
      const w = FakeFieldWorker.last();
      const { jobId } = w.newest();
      w.onmessage!({ data: { jobId, type: 'started' } });
      w.onmessage!({ data: { jobId, type: 'done', reply: { kind: 'flow-pulse', outcome: { ok: false, code: 'TOO_LARGE', reason: 'The grid is too large.' } } } });
      await settle();
      expect(root.textContent).toContain('The grid is too large.');
      expect(labRun('flow-pulse')).toBeNull();
      expect(host.objects).toHaveLength(0);
      expect(overlayRegistry.available().some((e) => e.id === 'flow-drainage')).toBe(false);
    } finally {
      close();
      lab.disposePersistentFlowOverlay();
    }
  });

  it('a failed re-run takes the run from before out of Results and the 3D view, and a cancelled retry says there is no result', async () => {
    lab.disposePersistentFlowOverlay();
    publishLabRun('flow-pulse', null);
    const host = fakeHost();
    const { root, close } = await shownWithPath(host);
    try {
      press(condButton(root, 'Raw terrain'));
      FakeFieldWorker.last().fail('out of memory');
      await settle();
      expect(root.find('olv-flow-error-text')!.textContent).toContain('Flow simulation failed: out of memory.');
      expect(labRun('flow-pulse')).toBeNull();
      expect(host.objects).toHaveLength(0);
      // Retry, then cancel it: there is no run to fall back on.
      press(root.find('olv-flow-retry'));
      press(root.find('olv-flow-run-cancel'));
      await settle();
      expect(root.find('olv-flow-run-note')!.textContent).toBe(lab.FLOW_RUN_CANCELLED_FIRST);
      expect(host.objects).toHaveLength(0);
    } finally {
      close();
      lab.disposePersistentFlowOverlay();
    }
  });
});
