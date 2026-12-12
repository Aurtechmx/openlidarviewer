/**
 * catalogPanelResultOpen.test.ts
 *
 * The location search's result list, its two coordinate fields and the curated
 * Open button.
 *
 * - A tapped result says "Opening…" on its row and ignores repeat taps until
 *   that open settles. The other rows stay usable: an open that never reports
 *   back (a host that never answers) must not leave the list stuck. A failure
 *   is shown in the search's own status line. The open settles on the
 *   handoff's promise when it returns one, otherwise on what the panel is
 *   already told: `markLoaded()` on success, `showOpenError()` or the drop
 *   zone's alert line on failure.
 * - A pasted "lat, lon" pair fills both fields.
 * - The curated Open button says what it opens.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FakeEl } from './helpers/catalogPanelDomFake';
import { parseLatLonPair } from '../src/ui/coordinatePair';
import { DROP_ZONE_ALERT } from '../src/ui/alertWatch';

type Records = Array<{ target: unknown }>;
const observers: Array<{ fn: (r: Records) => void; on: boolean }> = [];

beforeEach(() => {
  observers.length = 0;
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { createElement: (tag: string) => new FakeEl(tag), body: new FakeEl('body') };
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
  g.MutationObserver = class {
    private readonly o: { fn: (r: Records) => void; on: boolean };
    constructor(fn: (r: Records) => void) { this.o = { fn, on: false }; observers.push(this.o); }
    observe(): void { this.o.on = true; }
    disconnect(): void { this.o.on = false; }
  };
});
afterEach(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  delete g.MutationObserver;
  vi.doUnmock('../src/lazyChunks');
  vi.resetModules();
});

/** The drop zone writing a failure into its alert node. */
function alertSays(text: string): void {
  const region = { nodeType: 1, textContent: text, closest: (sel: string) => (sel === DROP_ZONE_ALERT ? region : null) };
  for (const o of observers) if (o.on) o.fn([{ target: region }]);
}

const item = { id: 'DENVER', title: 'Denver 2020', source: 'copc', assetUrl: 'https://x.test/d.copc.laz', bbox: [-105, 39.7, -104.9, 39.8], footprint: [] };
const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

async function panelWithResults(onPickPcItem: (i: unknown) => unknown) {
  vi.resetModules();
  vi.doMock('../src/lazyChunks', async (orig) => ({ ...(await orig<object>()), loadPlanetaryComputerCatalog: async () => ({
    searchCovering: async () => ({ items: [item, { ...item, id: 'B', title: 'Boulder 2019' }], complete: true, problem: null }),
    itemDistanceKm: () => 1,
  }) }));
  const { CatalogPanel } = await import('../src/ui/CatalogPanel');
  const panel = new CatalogPanel({ onPickUrl: () => {}, onPickPcItem: onPickPcItem as never });
  const root = panel.root as unknown as FakeEl;
  const pcStatus = root.allByClass('olv-catalog-status')[1]!;
  const pcForm = root.allByClass('olv-catalog-form')[1]!;
  const [lat, lon] = root.allByClass('olv-catalog-input');
  lat!.value = '39.74'; lon!.value = '-104.99';
  pcForm.fire('submit', { preventDefault() {} });
  await tick();
  const rows = () => root.allByClass('olv-catalog-result');
  return { panel, root, pcStatus, rows };
}

describe('tapping a search result', () => {
  it('marks the row Opening…, ignores repeat taps on it, and lets go when the scan loads', async () => {
    const picks: unknown[] = [];
    const { panel, rows } = await panelWithResults((i) => { picks.push(i); });
    const [first] = rows();
    first!.fire('click');
    expect(first!.textContent).toContain('Opening…');
    expect(first!.getAttribute('aria-disabled')).toBe('true');
    first!.fire('click');
    first!.fire('click');
    expect(picks).toHaveLength(1);
    panel.markLoaded();
    expect(first!.textContent).not.toContain('Opening…');
    expect(first!.getAttribute('aria-disabled')).toBe('false');
    first!.fire('click');
    expect(picks).toHaveLength(2);
  });

  it('keeps the other rows usable while one opens, so an open that never reports back cannot hold the list', async () => {
    const picks: string[] = [];
    const { root, rows } = await panelWithResults((i) => { picks.push((i as { id: string }).id); });
    const [first, second] = rows();
    first!.fire('click');
    expect(rows().some((r) => r.disabled)).toBe(false);
    // The open of the first row never settles; the second row still opens, and takes the mark.
    second!.fire('click');
    expect(picks).toEqual(['DENVER', 'B']);
    expect(first!.textContent).not.toContain('Opening…');
    expect(first!.getAttribute('aria-disabled')).toBe('false');
    expect(second!.textContent).toContain('Opening…');
    // A new search gives rows that are free, with nothing marked.
    root.allByClass('olv-catalog-form')[1]!.fire('submit', { preventDefault() {} });
    await tick();
    expect(rows().every((r) => !r.disabled && !r.textContent.includes('Opening…'))).toBe(true);
    rows()[0]!.fire('click');
    expect(picks).toEqual(['DENVER', 'B', 'DENVER']);
  });

  it('awaits a handoff that returns a promise, and shows its failure in the search status', async () => {
    let fail: (e: Error) => void = () => {};
    const { rows, pcStatus } = await panelWithResults(() => new Promise((_, reject) => { fail = reject; }));
    rows()[0]!.fire('click');
    expect(rows()[0]!.textContent).toContain('Opening…');
    fail(new Error('The host refused the range request.'));
    await tick();
    expect(pcStatus.ownText).toBe('The host refused the range request.');
    expect(pcStatus.classList.contains('is-error')).toBe(true);
    expect(rows()[0]!.getAttribute('aria-disabled')).toBe('false');
    expect(rows()[0]!.textContent).not.toContain('Opening…');
  });

  it('shows a failure the drop zone reports while the tile opens', async () => {
    const { root, rows, pcStatus } = await panelWithResults(() => undefined);
    rows()[0]!.fire('click');
    alertSays('Couldn’t authorise the Planetary Computer asset (SAS 503).');
    expect(pcStatus.ownText).toBe('Couldn’t authorise the Planetary Computer asset (SAS 503).');
    expect(rows()[0]!.textContent).not.toContain('Opening…');
    // The curated picker's own status line is not where this search reports.
    expect(root.allByClass('olv-catalog-status')[0]!.ownText).toBe('');
    // Settled: a later alert is not this open's.
    alertSays('Something else entirely.');
    expect(pcStatus.ownText).toBe('Couldn’t authorise the Planetary Computer asset (SAS 503).');
  });

  it('routes showOpenError to the search status while a result is opening', async () => {
    const { panel, root, rows, pcStatus } = await panelWithResults(() => undefined);
    rows()[0]!.fire('click');
    panel.showOpenError('The GPU could not render this scan.');
    expect(pcStatus.ownText).toBe('The GPU could not render this scan.');
    expect(root.allByClass('olv-catalog-status')[0]!.ownText).toBe('');
    expect(rows()[0]!.textContent).not.toContain('Opening…');
  });

  it('clears the failure colour when the next search starts', async () => {
    const { root, rows, pcStatus } = await panelWithResults(() => Promise.reject(new Error('no')));
    rows()[0]!.fire('click');
    await tick();
    expect(pcStatus.classList.contains('is-error')).toBe(true);
    root.allByClass('olv-catalog-form')[1]!.fire('submit', { preventDefault() {} });
    expect(pcStatus.classList.contains('is-error')).toBe(false);
  });
});

describe('pasting a coordinate pair', () => {
  async function fields() {
    const { CatalogPanel } = await import('../src/ui/CatalogPanel');
    const root = new CatalogPanel({ onPickUrl: () => {} }).root as unknown as FakeEl;
    const [lat, lon] = root.allByClass('olv-catalog-input');
    const paste = (into: FakeEl, text: string): boolean => {
      let prevented = false;
      into.fire('paste', { clipboardData: { getData: () => text }, preventDefault: () => { prevented = true; } });
      return prevented;
    };
    return { lat: lat!, lon: lon!, paste };
  }

  it('fills both fields from either one', async () => {
    const f = await fields();
    expect(f.paste(f.lat, '39.74, -104.99')).toBe(true);
    expect([f.lat.value, f.lon.value]).toEqual(['39.74', '-104.99']);
    expect(f.paste(f.lon, '40.78 -73.97')).toBe(true);
    expect([f.lat.value, f.lon.value]).toEqual(['40.78', '-73.97']);
  });

  it('leaves a single number to the field', async () => {
    const f = await fields();
    expect(f.paste(f.lat, '39.74')).toBe(false);
    expect(f.lat.value).toBe('');
  });
});

describe('parseLatLonPair', () => {
  it('reads a comma, a space, degrees and hemisphere letters', () => {
    expect(parseLatLonPair('39.74, -104.99')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('  39.74 -104.99\n')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('39.74,-104.99')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('39.74° N, 104.99° W')).toEqual({ lat: 39.74, lon: -104.99 });
    expect(parseLatLonPair('33.86°S 151.21°E')).toEqual({ lat: -33.86, lon: 151.21 });
  });

  it('refuses what is not one latitude and one longitude', () => {
    expect(parseLatLonPair('39.74')).toBeNull();
    expect(parseLatLonPair('95, 10')).toBeNull();
    expect(parseLatLonPair('10, 190')).toBeNull();
    expect(parseLatLonPair('1, 2, 3')).toBeNull();
    expect(parseLatLonPair('Denver')).toBeNull();
    expect(parseLatLonPair('104.99 W, 39.74 N')).toBeNull();
  });
});

describe('the curated Open button', () => {
  it('says it opens the picked dataset', async () => {
    const { CatalogPanel } = await import('../src/ui/CatalogPanel');
    const root = new CatalogPanel({ onPickUrl: () => {} }).root as unknown as FakeEl;
    const open = root.allByClass('olv-catalog-btn').find((b) => b.ownText === 'Open')!;
    expect(open.title).toBe('Open the selected public LiDAR dataset');
  });
});
