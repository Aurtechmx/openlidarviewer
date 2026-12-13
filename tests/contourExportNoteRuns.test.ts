/**
 * contourExportNoteRuns.test.ts
 *
 * Contour Studio's one note line under its exports says why the last export
 * wrote nothing. Two exports can run at once (the DEM package writes while a
 * GeoJSON press is refused), so the line follows the runs in order: a run
 * clears it when it starts, and one that finishes clears it again only when
 * nothing wrote to it after that run started. Driven through the real
 * workspace render and the real adapter, on a recording DOM with parent
 * links so the adapter finds the line from the pressed button.
 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { createContourStudioController } from '../src/terrain/contourStudio/contourStudioController';
import { renderContourStudioWorkspace } from '../src/ui/contourStudioWorkspace';
import { ContourExportAdapter, type ContourExportHost } from '../src/ui/contourExportAdapter';
import { POLITE_REGION_SELECTOR } from '../src/ui/politeAnnounce';
import { GeoJsonFrameError } from '../src/terrain/contour/geojsonContours';
import { lonLatDatumRefusal } from '../src/export/lonLatMapper';
import type { ContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import type { ContourExportIntent } from '../src/terrain/contourStudio/contourExportIntent';
import type { ContourExportFrameFacts } from '../src/export/contourExportPermit';

const region = { textContent: '' };
const fakeDocument = {
  createElement: (tag: string) => new FakeEl(tag),
  querySelector: (s: string) => (s.endsWith(POLITE_REGION_SELECTOR) ? region : null),
};

class FakeEl {
  readonly tagName: string;
  className = '';
  textContent = '';
  title = '';
  type = '';
  id = '';
  value = '';
  hidden = false;
  disabled = false;
  open = false;
  parent: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  readonly ownerDocument = fakeDocument;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<() => void>>();
  readonly classList = { contains: (c: string): boolean => this.className.split(/\s+/).includes(c) };
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  append(...kids: FakeEl[]): void {
    for (const k of kids) {
      if (k.parent) k.parent.children.splice(k.parent.children.indexOf(k), 1);
      k.parent = this;
      this.children.push(k);
    }
  }
  replaceChildren(): void {
    for (const k of this.children) k.parent = null;
    this.children.length = 0;
  }
  setAttribute(n: string, v: string): void { this.attrs.set(n, v); }
  getAttribute(n: string): string | null { return this.attrs.get(n) ?? null; }
  addEventListener(t: string, fn: () => void): void {
    const a = this.listeners.get(t) ?? []; a.push(fn); this.listeners.set(t, a);
  }
  click(): void { if (!this.disabled) for (const fn of this.listeners.get('click') ?? []) fn(); }
  private matches(sel: string): boolean { return sel.startsWith('.') && this.classList.contains(sel.slice(1)); }
  closest(sel: string): FakeEl | null {
    for (let n: FakeEl | null = this; n; n = n.parent) if (n.matches(sel)) return n;
    return null;
  }
  querySelector(sel: string): FakeEl | null {
    for (const c of this.children) {
      if (c.matches(sel)) return c;
      const hit = c.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }
  byClass(c: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl): void => { if (n.classList.contains(c)) out.push(n); n.children.forEach(walk); };
    walk(this); return out;
  }
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = fakeDocument;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  region.textContent = '';
});

const AVAILABLE: ContourStudioLaunchState = {
  status: 'available', title: 't', message: 'm', visible: true, actionEnabled: true, actionLabel: 'Create Contour Deliverable',
};

const intent = {
  purpose: 'Survey Review', shapeStyle: 'crisp', generalizeToleranceCells: 0, generalizeMode: 'uniform',
  labelsIndexOnly: false, methodId: 'olv.contour.analytical', methodVersion: 1, methodTag: 'olv.contour.analytical@2',
  deliverable: {
    label: 'Survey Review', statement: '', analytical: true, cartographic: false, cartographicSmoothing: false,
    generalizeToleranceCells: 0, indexEvery: 5, labelsIndexOnly: true, hillshade: false, hypsometricTint: false,
    allowExploratory: false, completePackage: false, appendixRequired: true,
  },
} as unknown as ContourExportIntent;

const okFrame: ContourExportFrameFacts = { launchStatus: 'available', verticalUnitsKnown: true, crsProjected: true, precision: null };

function quietHost(over: Partial<ContourExportHost> = {}): ContourExportHost {
  return {
    setContourStyle: () => {},
    exportVector: async () => {},
    openMapPdf: () => {},
    exportDemPackage: async () => {},
    exportCompletePackage: async () => {},
    exportTerrainReport: async () => {},
    ...over,
  };
}

/** A promise the test settles. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

function studio(host: ContourExportHost) {
  const adapter = new ContourExportAdapter(host);
  const root = renderContourStudioWorkspace({
    controller: createContourStudioController(),
    launch: AVAILABLE,
    onExport: (product, btn) => { adapter.handle(product, btn, intent, okFrame); },
  }) as unknown as FakeEl;
  const button = (label: string): FakeEl => root.byClass('olv-cs-export-btn').find((b) => b.textContent === label)!;
  return { button, note: (): FakeEl => root.byClass('olv-cs-export-status')[0]! };
}

describe('Contour Studio note line with two exports', () => {
  it('a DEM package that finishes keeps the GeoJSON refusal given while it ran', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dem = deferred();
    const reason = lonLatDatumRefusal(26712);
    const s = studio(quietHost({
      exportDemPackage: () => dem.promise,
      exportVector: async () => { throw new GeoJsonFrameError(reason); },
    }));
    s.button('DEM (ZIP)').click();
    s.button('GeoJSON').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().textContent).toBe(`Export refused. ${reason}`);
    dem.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().textContent).toBe(`Export refused. ${reason}`);
    expect(s.note().hidden).toBe(false);
  });

  it('a new export clears the last reason when it starts, not only when it writes', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dxf = deferred();
    const s = studio(quietHost({
      exportVector: (fmt) => (fmt === 'dxf' ? dxf.promise : Promise.reject(new Error('chunk load failed'))),
    }));
    s.button('GeoJSON').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().textContent).toBe('Export failed. Try again.');
    s.button('DXF').click();
    expect(s.note().textContent).toBe('');
    expect(s.note().hidden).toBe(true);
    dxf.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().textContent).toBe('');
  });

  it('a run that writes clears a reason that came before it started', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    const s = studio(quietHost({ exportTerrainReport: async () => { if (fail) throw new Error('chunk load failed'); } }));
    s.button('Terrain report (PDF)').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().textContent).toBe('Export failed. Try again.');
    vi.runAllTimers();
    fail = false;
    s.button('Terrain report (PDF)').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().textContent).toBe('');
    expect(s.note().hidden).toBe(true);
  });
});
