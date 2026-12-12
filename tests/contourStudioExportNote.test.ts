/**
 * contourStudioExportNote.test.ts
 *
 * A refused or failed Contour Studio export says why on screen, not only to
 * the live region and the console. The workspace carries one note line under
 * its exports; the export adapter, which only sees the pressed button, finds
 * that line from the button and writes the first reason into it. The next
 * export that starts writing clears it, and a new result (a new workspace)
 * starts without it. Driven end to end: the real workspace render, the real
 * adapter, a recording DOM with parent links so `closest()` and
 * `querySelector()` resolve the way they do in the browser.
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

/** The one polite live region, reachable from every element's ownerDocument. */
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
  /** Class selectors only (`.a`), which is all the Studio note lookup uses. */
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
const blockedFrame: ContourExportFrameFacts = {
  launchStatus: 'unavailable', verticalUnitsKnown: true, crsProjected: true, precision: null,
  blockedReasons: ['No usable ground points.', 'Too much of the grid is unsupported.'],
};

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

/** Render a Studio whose buttons run the real adapter against `frame`. */
function studio(host: ContourExportHost, frame: ContourExportFrameFacts) {
  const controller = createContourStudioController();
  const adapter = new ContourExportAdapter(host);
  const root = renderContourStudioWorkspace({
    controller,
    launch: AVAILABLE,
    onExport: (product, btn) => { adapter.handle(product, btn, intent, frame); },
  }) as unknown as FakeEl;
  const button = (label: string): FakeEl => root.byClass('olv-cs-export-btn').find((b) => b.textContent === label)!;
  const notes = (): FakeEl[] => root.byClass('olv-cs-export-status');
  return { controller, root, button, notes, note: (): FakeEl => notes()[0] };
}

describe('Contour Studio export note line', () => {
  it('starts as one empty, hidden line in the export section', () => {
    const s = studio(quietHost(), okFrame);
    expect(s.notes()).toHaveLength(1);
    expect(s.note().textContent).toBe('');
    expect(s.note().hidden).toBe(true);
    expect(s.note().closest('.olv-cs-export')).not.toBeNull();
  });

  it('shows the first block reason after the "Blocked" flash, and keeps the live-region announcement', () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = studio(quietHost(), blockedFrame);
    const dem = s.button('DEM (ZIP)');
    dem.click();
    expect(dem.textContent).toBe('Blocked');
    expect(region.textContent).toBe('Export blocked. No usable ground points.');
    expect(s.note().textContent).toBe('Export blocked. No usable ground points.');
    expect(s.note().hidden).toBe(false);
    // The flash ends; the reason stays in view.
    vi.runAllTimers();
    expect(dem.textContent).toBe('DEM (ZIP)');
    expect(s.note().textContent).toBe('Export blocked. No usable ground points.');
  });

  it('shows the refusal\'s own message when the GeoJSON is refused', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reason = lonLatDatumRefusal(26712);
    const s = studio(quietHost({ exportVector: async () => { throw new GeoJsonFrameError(reason); } }), okFrame);
    const geojson = s.button('GeoJSON');
    geojson.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(geojson.textContent).toBe('Export refused');
    expect(s.note().textContent).toBe(`Export refused. ${reason}`);
    expect(s.note().hidden).toBe(false);
  });

  it('says a failed export failed, and the next export that writes clears the line', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    const s = studio(quietHost({
      exportVector: async () => { if (fail) throw new Error('chunk load failed'); },
    }), okFrame);
    s.button('GeoJSON').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(region.textContent).toBe('Contour export failed. Try again.');
    expect(s.note().textContent).toBe('Export failed. Try again.');
    vi.runAllTimers();
    fail = false;
    s.button('DXF').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().textContent).toBe('');
    expect(s.note().hidden).toBe(true);
  });

  it('clears the line when the map sheet opens', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = studio(quietHost({ exportVector: async () => { throw new Error('write failed'); } }), okFrame);
    s.button('SVG').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.note().hidden).toBe(false);
    s.button('Contour map sheet (PDF)').click();
    expect(s.note().textContent).toBe('');
    expect(s.note().hidden).toBe(true);
  });

  it('keeps the reason across a purpose change; a new result starts without it', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = quietHost({ exportTerrainReport: async () => { throw new Error('chunk load failed'); } });
    const s = studio(host, okFrame);
    s.button('Terrain report (PDF)').click();
    await vi.advanceTimersByTimeAsync(0);
    s.controller.dispatch({ type: 'set-purpose', purpose: 'survey-review' });
    expect(s.notes()).toHaveLength(1);
    expect(s.note().textContent).toBe('Export failed. Try again.');
    // A new result mounts a new workspace: its line is empty.
    const next = studio(host, okFrame);
    expect(next.note().textContent).toBe('');
    expect(next.note().hidden).toBe(true);
  });
});
