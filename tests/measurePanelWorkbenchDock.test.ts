/**
 * measurePanelWorkbenchDock.test.ts
 *
 * The docked workbench as the Measurements-panel mount actually wires it: a
 * real MeasurePanel, the real launcher, the real dock, and a scene seam over a
 * stand-in profile seam.
 *
 * Two things are pinned that no smaller piece can pin on its own.
 *
 *   - The mount hands the presenter the corridor GENERATOR. Running the walk
 *     to completion instead freezes the app with the dock already mounted and
 *     empty, and that is invisible to anything that only checks the result.
 *   - The dock is closed on the two events that make its plot a picture of a
 *     scene nobody is looking at any more: the measurement is deleted, and a
 *     scan is loaded. A dock left behind keeps its `calc(100% - Npx)` claim on
 *     the stage over an unrelated scene.
 *
 * Node environment, per-test recording DOM stub, the convention the other
 * MeasurePanel suites use. No jsdom.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/** What the mount hands the workbench runtime. */
let runtimeDeps: { camera?: { apply(pose: unknown): void } } = {};
vi.mock('../src/app/profileWorkbenchRuntime', async (importActual) => {
  const real = await importActual<typeof import('../src/app/profileWorkbenchRuntime')>();
  return { ...real, createProfileWorkbenchRuntime: (d: Parameters<typeof real.createProfileWorkbenchRuntime>[0]) => { runtimeDeps = d as typeof runtimeDeps; return real.createProfileWorkbenchRuntime(d); } };
});

import { createMeasurePanelMount } from '../src/app/measurePanelMount';
import { SLICE_BUDGET_MS } from '../src/app/profileWorkbenchSection';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import type { ProfileChartSample } from '../src/render/measure/types';
import type { ProfileSectionResult } from '../src/render/measure/profileSectionSeam';

import { FakeEl, installFakeDom, uninstallFakeDom } from './support/measurePanelDom';

/** Frames the presenter asked for, run only when a test says so. */
let frames: (() => void)[] = [];

beforeEach(() => {
  frames = [];
  installFakeDom({ ns: true, docListeners: true });
  const g = globalThis as unknown as Record<string, unknown>;
  g.requestAnimationFrame = (fn: () => void): number => frames.push(fn);
  g.window = {
    // The stored chart's dialog, which opens in place of a refused dock, listens here.
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
  };
});

afterEach(() => {
  uninstallFakeDom();
  const g = globalThis as unknown as Record<string, unknown>;
  delete g.requestAnimationFrame;
  delete g.window;
});

/** A section over a handful of returns, enough to describe and draw. */
function tinySection(count = 32): ProfileSectionResult {
  const chainage = new Float32Array(count);
  const height = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    chainage[i] = i;
    height[i] = i * 0.25;
  }
  return {
    points: {
      count,
      chainage,
      height,
      lateralOffset: new Float32Array(count),
      sourceSlot: new Uint16Array(count),
      pointIndex: new Uint32Array(count),
      channelPresence: new Uint8Array(count),
    },
    frame: null as never,
    band: 1.5,
    scope: 'static' as never,
    scopeLabel: 'One loaded layer.',
    classificationOnEverySource: true,
    streamingComplete: null,
    sources: [],
    generation: 1,
    aborted: false,
    skippedSlots: [],
    examined: count,
    withheld: { sourcePoints: count, withheldExcluded: 0, analysedPoints: count },
  };
}

/** A profile row with enough samples for the chart strip (and its Expand). */
function profileSummary(id = 'p1', name = 'Section A'): MeasurementSummary {
  const profileChart: ProfileChartSample[] = [];
  for (let i = 0; i < 8; i++) {
    profileChart.push({ distance: i * 10, height: 100 + i * 0.5, count: 12 });
  }
  return { id, kind: 'profile', name, value: '70.00 m', profileChart };
}

interface Rig {
  readonly mount: ReturnType<typeof createMeasurePanelMount>;
  readonly appRoot: FakeEl;
  readonly stageEl: FakeEl;
  readonly section: ReturnType<typeof vi.fn>;
  readonly sectionChunks: ReturnType<typeof vi.fn>;
  readonly removed: string[];
  /** The profile the fake controller holds; its record of the scan it was picked on can change. */
  readonly profile: { pickLayers?: string[] };
  readonly toast: ReturnType<typeof vi.fn>;
  /** The camera poses set, and the scans each was placed on. */
  readonly placed: unknown[];
  /** Chunks the fake seam has been asked for. */
  chunks(): number;
}

/**
 * The mount, wired to a stand-in scene.
 *
 * `chunkCount` chunks are yielded, each holding the thread past the slice
 * budget, so a walk that is genuinely spread across frames cannot finish
 * inside the first slice and a walk that is not, does.
 */
function rig(chunkCount = 2): Rig {
  const appRoot = new FakeEl('div');
  appRoot.clientHeight = 900;
  const stageEl = new FakeEl('div');
  appRoot.append(stageEl);

  let pulled = 0;
  const section = vi.fn(() => tinySection());
  const sectionChunks = vi.fn(function* (): Generator<number, ProfileSectionResult | null, void> {
    for (let i = 0; i < chunkCount; i++) {
      const from = Date.now();
      // Past the budget, deterministically: the presenter must hand the thread
      // back rather than carry on to the end of the scene.
      while (Date.now() - from <= SLICE_BUDGET_MS) {
        /* hold the slice */
      }
      pulled++;
      yield pulled * 1000;
    }
    return tinySection();
  });

  const removed: string[] = [];
  const toast = vi.fn();
  const placed: unknown[] = [];
  const measurements: { id: string; kind: string; name: string; points: number[][]; pickLayers?: string[] }[] = [
    { id: 'p1', kind: 'profile', name: 'Section A', points: [[0, 0, 0], [70, 0, 0]] },
  ];
  const viewer = {
    hasStreamingCloud: true,
    measure: {
      datumResolved: false,
      worldUp: [0, 0, 1],
      unitToMetres: 1,
      verticalUnitToMetres: 1,
      unitSystem: 'metric',
      getMeasurements: () => measurements,
      unitFrameOf: () => ({ geographic: false, verticalRefused: false }),
      getSummaries: () => [profileSummary()],
      removeMeasurement: (id: string) => { removed.push(id); return { measurement: { id, name: id }, index: 0 }; },
      sceneOrigin: null,
      elevationDatum: null,
      profileCorridorOf: () => null,
      renameMeasurement: () => {},
      resampleProfile: () => {},
      setHoveredStation: () => false,
    },
    measureMode: false,
    clouds: () => [{}],
    classificationEpoch: () => 0,
    profileSeam: { section, sectionChunks },
    requestFrame: () => {},
    applyCameraPose: (pose: unknown) => { placed.push(pose); },
  };

  const mount = createMeasurePanelMount({
    getViewer: () => viewer as never,
    crsService: {
      context: () => ({ linearUnitKnown: true, linearUnitToMetres: 1 }),
      current: () => null,
    } as never,
    getExportPanel: () => ({ refresh: () => {} }),
    exportSession: () => {},
    handleFile: () => {},
    recordUsage: () => {},
    workbenchStage: { root: stageEl as unknown as HTMLElement },
    toast,
    placeCamera: (set, ids) => { set(); placed.push(ids); },
  });

  return { placed, mount, appRoot, stageEl, section, sectionChunks, removed, profile: measurements[0]!, toast, chunks: () => pulled };
}

/**
 * Wait for `done`, one macrotask at a time.
 *
 * Expand answers through two chained dynamic imports, and the panel's own
 * handler is fire-and-forget, so there is no promise a caller can await.
 */
async function settleUntil(done: () => boolean, ticks = 500): Promise<void> {
  for (let i = 0; i < ticks && !done(); i++) await new Promise((r) => setTimeout(r, 0));
}

const dockOf = (r: Rig): FakeEl | null => r.appRoot.querySelector('section.olv-workbench');

/** Mount the panel, press Expand on its profile row, and let the dock mount. */
async function openDock(r: Rig): Promise<void> {
  await r.mount.ensure();
  const panel = r.mount.panel!;
  const expand = (panel.element as unknown as FakeEl).querySelector('button.olv-mp-open-workbench');
  expect(expand).not.toBeNull();
  expand!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
  await settleUntil(() => dockOf(r) !== null);
  expect(dockOf(r)).not.toBeNull();
}
const statusOf = (r: Rig): string =>
  dockOf(r)?.querySelector('div.olv-workbench-status')?.textContent ?? '';

describe('the mount hands the presenter the corridor generator', () => {
  it('walks the corridor in chunks and never calls the run-to-completion seam', async () => {
    const r = rig(2);
    await openDock(r);

    expect(r.sectionChunks).toHaveBeenCalledTimes(1);
    expect(r.section).not.toHaveBeenCalled();
    const request = r.sectionChunks.mock.calls[0]![0] as { chunkSize: number; signal: unknown };
    expect(request.chunkSize).toBeGreaterThan(0);
    expect(request.signal).toBeDefined();

    // The dock is mounted, sized and saying what it is doing, with the walk
    // still outstanding: the extraction did not run to the end in one pass.
    expect(dockOf(r)).not.toBeNull();
    expect(r.stageEl.style.height).toMatch(/^calc\(100% - \d+px\)$/);
    expect(r.chunks()).toBe(1);
    expect(frames).toHaveLength(1);
    expect(statusOf(r)).toBe('Reading the returns inside this corridor.');

    while (frames.length > 0) frames.shift()!();
    expect(r.chunks()).toBe(2);
    expect(statusOf(r)).toBe('Showing 32 returns.');
  });
});

describe('the dock moves the camera to a return', () => {
  it('on the scans its profile was picked on', async () => {
    const r = rig(1);
    await openDock(r);
    await settleUntil(() => statusOf(r) !== '');
    r.profile.pickLayers = ['layer-a'];
    const pose = { position: [0, 0, 9], target: [0, 0, 0] };
    runtimeDeps.camera!.apply(pose);
    expect(r.placed).toEqual([pose, ['layer-a']]);
  });
});

describe('the dock exports its returns', () => {
  it('offers the control, and says on the panel why nothing was saved', async () => {
    const r = rig(1);
    await openDock(r);
    const button = [...(dockOf(r)!.querySelectorAll('button') as unknown as FakeEl[])].find((b) => b.textContent === 'Export returns')!;
    expect(button).toBeDefined();
    button.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    await settleUntil(() => statusOf(r).startsWith('The section is still'));
    expect(statusOf(r)).toBe('The section is still being read. Export again when it has finished.');

    while (frames.length > 0) frames.shift()!();
    await settleUntil(() => button.textContent === 'Export returns');
    r.profile.pickLayers = ['closed-scan'];
    button.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    await settleUntil(() => statusOf(r).startsWith('Not exported'));
    expect(statusOf(r)).toMatch(/^Not exported: a scan this profile was measured on is not open/);
    expect(button.disabled).toBe(false);
  });
});

describe('the dock opens only on a settled source', () => {
  /** Press Expand, then wait for the stored chart's dialog, which opens in place of a refused dock. */
  const pressExpandAndFallBack = async (r: Rig): Promise<void> => {
    const body = new FakeEl('body');
    (globalThis as unknown as { document: { body: FakeEl } }).document.body = body;
    const expand = (r.mount.panel!.element as unknown as FakeEl).querySelector('button.olv-mp-open-workbench');
    expand!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    await settleUntil(() => body.querySelector('div.olv-result-focus') !== null);
    expect(body.querySelector('div.olv-result-focus')).not.toBeNull();
  };

  it('says why and walks nothing when the source is not open', async () => {
    const r = rig(1);
    await r.mount.ensure();
    r.profile.pickLayers = ['closed-scan'];
    await pressExpandAndFallBack(r);

    expect(r.toast.mock.calls[0]![0]).toMatch(/is not open/);
    expect(dockOf(r)).toBeNull();
    expect(r.sectionChunks).not.toHaveBeenCalled();
  });

  it('closes a dock whose source closed while it was opening', async () => {
    const r = rig(1);
    await r.mount.ensure();
    const walk = r.sectionChunks.getMockImplementation() as (...args: unknown[]) => unknown;
    r.sectionChunks.mockImplementationOnce((...args: unknown[]) => {
      r.profile.pickLayers = ['closed-scan'];
      return walk(...args);
    });
    await pressExpandAndFallBack(r);

    expect(r.toast.mock.calls[0]![0]).toMatch(/is not open/);
    expect(dockOf(r)).toBeNull();
  });

  it('closes an open dock when its source closes', async () => {
    const r = rig(1);
    await openDock(r);
    while (frames.length > 0) frames.shift()!();

    r.profile.pickLayers = ['closed-scan'];
    r.mount.refresh();

    expect(dockOf(r)).toBeNull();
    expect(r.toast.mock.calls[0]![0]).toMatch(/is not open/);
    expect(r.stageEl.style.height).toBe('');
  });
});

describe('a dock whose line changed after it was read', () => {
  const buttonOf = (r: Rig, label: string): FakeEl | undefined =>
    [...(dockOf(r)!.querySelectorAll('button') as unknown as FakeEl[])].find((b) => b.textContent === label);

  it('says so, refuses to export the old section, and re-reads on request', async () => {
    const r = rig(1);
    await openDock(r);
    while (frames.length > 0) frames.shift()!();
    const reread = buttonOf(r, 'Re-read section')!;
    expect(reread).toBeDefined();
    expect(reread.classList.contains('olv-hidden')).toBe(true);

    r.mount.refresh();
    expect(reread.classList.contains('olv-hidden')).toBe(true);

    (r.profile as unknown as { points: number[][] }).points = [[0, 0, 0], [80, 0, 0]];
    r.mount.refresh();
    expect(statusOf(r)).toBe('This section was read before the line or corridor changed. Re-read it to see the section as it is now.');
    expect(reread.classList.contains('olv-hidden')).toBe(false);

    const exportReturns = buttonOf(r, 'Export returns')!;
    exportReturns.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    await settleUntil(() => statusOf(r).startsWith('Not exported'));
    expect(statusOf(r)).toBe('Not exported: the line or corridor changed after this section was read. Re-read the section, then export.');

    reread.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    await settleUntil(() => r.sectionChunks.mock.calls.length === 2);
    expect(r.sectionChunks).toHaveBeenCalledTimes(2);
    while (frames.length > 0) frames.shift()!();
    expect(buttonOf(r, 'Re-read section')!.classList.contains('olv-hidden')).toBe(true);
  });

  it('takes the notice down when the line goes back to the one that was read', async () => {
    const r = rig(1);
    await openDock(r);
    while (frames.length > 0) frames.shift()!();
    const profile = r.profile as unknown as { points: number[][] };
    const read = profile.points;
    profile.points = [[0, 0, 0], [80, 0, 0]];
    r.mount.refresh();
    expect(statusOf(r)).toMatch(/^This section was read before/);

    profile.points = read;
    r.mount.refresh();
    expect(buttonOf(r, 'Re-read section')!.classList.contains('olv-hidden')).toBe(true);
    expect(statusOf(r)).not.toMatch(/changed/);
  });
});

describe('the dock does not outlive what it is a section of', () => {
  it('closes when the measurement it plots is deleted, and hands the stage back', async () => {
    const r = rig(1);
    await openDock(r);
    while (frames.length > 0) frames.shift()!();
    expect(dockOf(r)).not.toBeNull();

    const del = (r.mount.panel!.element as unknown as FakeEl).querySelector('button.olv-mp-profile-clear');
    expect(del).not.toBeNull();
    del!.dispatchEvent({ type: 'click', stopPropagation: () => {} });

    expect(r.removed).toEqual(['p1']);
    expect(dockOf(r)).toBeNull();
    expect(r.stageEl.style.height).toBe('');
  });

  it('closes on a scan load, which is the call every reveal makes', async () => {
    const r = rig(1);
    await openDock(r);
    while (frames.length > 0) frames.shift()!();
    expect(dockOf(r)).not.toBeNull();

    await r.mount.ensure();
    expect(dockOf(r)).toBeNull();
    expect(r.stageEl.style.height).toBe('');
  });

  it('closes when the session resets to the empty state', async () => {
    const r = rig(1);
    await openDock(r);
    while (frames.length > 0) frames.shift()!();
    r.mount.hide();
    expect(dockOf(r)).toBeNull();
    expect(r.stageEl.style.height).toBe('');
  });
});

describe('the mount deletes a measurement itself', () => {
  it('removes it from the controller before the panel chunk has landed, and says so', () => {
    const r = rig();
    expect(r.mount.deleteMeasurement('p1')).toBe(true);
    expect(r.removed).toEqual(['p1']);
  });
});
