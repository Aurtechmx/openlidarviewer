/**
 * flowPulseHiddenRerun.test.ts: a Flow Pulse run made while Drainage in 3D is
 * off still replaces the drainage kept for the 3D view. After the page
 * closes, switching Drainage lines on in Created layers draws the run that
 * Results lists, never an earlier one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { flowDtmOfCounted as dtmOf } from './helpers/flowFixtures';
import { FakeFieldWorker, press, recordListeners, settle } from './helpers/fieldSimulationFakeWorker';
import { fakeHost } from './helpers/sceneOverlayHost';
import { buildFlowAccumulationBuffers, flowOverlayFrame, type FlowOverlayMeshBuffers } from '../src/render/flowOverlayGeometry';
import { FlowOverlay } from '../src/render/FlowOverlay';
import type { FlowPulseResult } from '../src/simulation/flowPulse/flowPulseRunner';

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
const { labRun, publishLabRun } = await import('../src/app/results/resultSignals');
const { overlayRegistry } = await import('../src/app/overlayRegistry');

// A pit at (1,1): Raw terrain and Priority-Flood route it differently.
const pitDtm = () => dtmOf([[9, 9, 9, 9, 9], [9, 2, 6, 6, 9], [9, 6, 6, 6, 9], [9, 6, 6, 5, 9], [9, 9, 9, 9, 1]]);

function openDrawn(host: ReturnType<typeof fakeHost>, dtm: ReturnType<typeof dtmOf>): { root: RecordingEl; close: () => void } {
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

/** The drainage a run draws in 3D, built the way the page builds it. */
function drainageOf(run: FlowPulseResult, dtm: ReturnType<typeof dtmOf>): FlowOverlayMeshBuffers {
  return buildFlowAccumulationBuffers(run.grid, run.routed, run.accumulation, flowOverlayFrame(undefined, dtm.originH1, dtm.originH2, dtm.cellSizeM));
}

/** Record every drainage upload, still made as before. */
function recordUploads(): { uploads: FlowOverlayMeshBuffers[]; spy: { mockRestore(): void } } {
  const uploads: FlowOverlayMeshBuffers[] = [];
  const upload = FlowOverlay.prototype.setAccumulation;
  const spy = vi.spyOn(FlowOverlay.prototype, 'setAccumulation').mockImplementation(function (this: FlowOverlay, b: FlowOverlayMeshBuffers) {
    uploads.push(b);
    upload.call(this, b);
  });
  return { uploads, spy };
}

const pathDrawn = (host: ReturnType<typeof fakeHost>): boolean => host.objects.some((o) => o.name === 'olv-flow-path');
const listedRun = (): FlowPulseResult => labRun('flow-pulse')!.outcome as FlowPulseResult;
const row = (): { set(on: boolean): void } | undefined => overlayRegistry.available().find((e) => e.id === 'flow-drainage');

describe('a Flow Pulse run made with Drainage in 3D off', () => {
  it('replaces the hidden drainage, so Drainage lines draws the run Results lists after the page closes', async () => {
    lab.disposePersistentFlowOverlay();
    publishLabRun('flow-pulse', null);
    const { uploads, spy } = recordUploads();
    const host = fakeHost();
    const dtm = pitDtm();
    try {
      const page = openDrawn(host, dtm);
      FakeFieldWorker.last().answer();
      await settle();
      const flooded = listedRun();
      expect(flooded.conditioned).not.toBeNull();
      // A path and a catchment drawn on the first run, beside its drainage.
      const canvas = page.root.find('olv-flow-grid-canvas') as RecordingEl & { __on?: Record<string, ((e: unknown) => void)[]> };
      for (const fn of canvas.__on?.keydown ?? []) fn({ key: 'Enter', preventDefault() {} });
      press(page.root.findByText('Set catchment outlet')[0]);
      for (const fn of canvas.__on?.keydown ?? []) fn({ key: 'Enter', preventDefault() {} });
      expect(pathDrawn(host)).toBe(true);
      expect(host.objects.filter((o) => o.visible)).toHaveLength(3);
      press(page.root.find('olv-flow-overlay-toggle'));
      await settle();
      press(page.root.findByText('Raw terrain')[0]);
      FakeFieldWorker.last().answer();
      await settle();
      const raw = listedRun();
      expect(raw.conditioned).toBeNull();
      // The two runs draw different drainage, so the check below tells them apart.
      expect(drainageOf(raw, dtm).verts).not.toEqual(drainageOf(flooded, dtm).verts);
      // Hidden while the page's toggle is off, and the path and catchment of the earlier run are gone.
      expect(host.objects.some((o) => o.visible)).toBe(false);
      expect(pathDrawn(host)).toBe(false);
      page.close();
      expect(row()).toBeDefined();
      row()!.set(true);
      expect(labRun('flow-pulse')!.outcome).toBe(raw);
      expect(uploads.at(-1)!.verts).toEqual(drainageOf(raw, dtm).verts);
      // Only the drainage is drawn: no path or catchment of the earlier run.
      expect(host.objects.filter((o) => o.visible)).toHaveLength(1);
      expect(pathDrawn(host)).toBe(false);
    } finally {
      spy.mockRestore();
      lab.disposePersistentFlowOverlay();
    }
  });

  it('a page opened again replaces the hidden drainage with its own run', async () => {
    lab.disposePersistentFlowOverlay();
    publishLabRun('flow-pulse', null);
    const { uploads, spy } = recordUploads();
    const host = fakeHost();
    const dtm = pitDtm();
    try {
      // An earlier Raw run, left with Drainage in 3D off.
      const first = openDrawn(host, dtm);
      FakeFieldWorker.last().answer();
      await settle();
      press(first.root.findByText('Raw terrain')[0]);
      FakeFieldWorker.last().answer();
      await settle();
      press(first.root.find('olv-flow-overlay-toggle'));
      await settle();
      const raw = listedRun();
      expect(raw.conditioned).toBeNull();
      first.close();
      // The page opened again runs Priority-Flood.
      const next = openDrawn(host, dtm);
      FakeFieldWorker.last().answer();
      await settle();
      const flooded = listedRun();
      expect(flooded.conditioned).not.toBeNull();
      next.close();
      expect(row()).toBeDefined();
      row()!.set(true);
      expect(uploads.at(-1)!.verts).toEqual(drainageOf(flooded, dtm).verts);
      expect(uploads.at(-1)!.verts).not.toEqual(drainageOf(raw, dtm).verts);
    } finally {
      spy.mockRestore();
      lab.disposePersistentFlowOverlay();
    }
  });
});
