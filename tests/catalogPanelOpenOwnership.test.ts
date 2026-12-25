/**
 * catalogPanelOpenOwnership.test.ts
 *
 * Each search result's "Opening…" mark belongs to that result's own open.
 *
 * - When the handoff returns a promise, the row settles on that promise only.
 *   A later tap on another row takes over, and the first open's late failure
 *   neither frees the second row nor shows in the search status, even when the
 *   host also writes that failure into the drop zone's alert node.
 * - `markLoaded()` and `showOpenError()` do not settle an open that has its
 *   own promise; they are for a host that returns nothing.
 * - For a host that returns nothing, only the drop zone's alert node settles
 *   the open. Another panel's role="alert" line (the clip box's error line)
 *   does not.
 */

import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FakeEl } from './helpers/catalogPanelDomFake';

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

/**
 * Write `text` into a role="alert" node with the given classes. `closest`
 * answers the selector forms the watch can ask with: `[role="alert"]` alone,
 * or a class plus `[role="alert"]`, each of which must fit this node.
 */
function alertWrite(text: string, classes: string): void {
  const own = classes.split(/\s+/);
  const fits = (sel: string): boolean => sel.split(',').some((part) => {
    const m = /^(?:\.([\w-]+))?\[role="alert"\]$/.exec(part.trim());
    return !!m && (!m[1] || own.includes(m[1]));
  });
  const node = { nodeType: 1, textContent: text, closest: (sel: string) => (fits(sel) ? node : null) };
  for (const o of observers) if (o.on) o.fn([{ target: node }]);
}
const DROP_ZONE = 'olv-visually-hidden';
const CLIP_ERROR = 'olv-clip-error';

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
  const pickerStatus = root.allByClass('olv-catalog-status')[0]!;
  const pcStatus = root.allByClass('olv-catalog-status')[1]!;
  const pcForm = root.allByClass('olv-catalog-form')[1]!;
  const [lat, lon] = root.allByClass('olv-catalog-input');
  lat!.value = '39.74'; lon!.value = '-104.99';
  pcForm.fire('submit', { preventDefault() {} });
  await tick();
  const rows = () => root.allByClass('olv-catalog-result');
  return { panel, root, pickerStatus, pcStatus, rows };
}

/** A host whose every pick returns its own open, settled by the test. */
function heldOpens() {
  const opens: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  const pick = (): Promise<void> => new Promise<void>((resolve, reject) => { opens.push({ resolve, reject }); });
  return { opens, pick };
}

it('a late failure of the first open neither frees the second row nor shows in the search status', async () => {
  const host = heldOpens();
  const { rows, pcStatus } = await panelWithResults(host.pick);
  const [a, b] = rows();
  a!.fire('click');
  b!.fire('click');
  // The host reports the first open's signing failure in the drop zone, then rejects that open.
  alertWrite('Denver request failed', DROP_ZONE);
  host.opens[0]!.reject(new Error('Denver request failed'));
  await tick();
  expect(b!.textContent).toContain('Opening…');
  expect(b!.getAttribute('aria-disabled')).toBe('true');
  expect(pcStatus.ownText).not.toBe('Denver request failed');
  expect(pcStatus.classList.contains('is-error')).toBe(false);
  // The second open settles on its own promise.
  host.opens[1]!.resolve();
  await tick();
  expect(b!.textContent).not.toContain('Opening…');
  expect(b!.getAttribute('aria-disabled')).toBe('false');
});

it('a second open refused because another is loading shows as not opened', async () => {
  const host = heldOpens();
  const { rows, pcStatus } = await panelWithResults(host.pick);
  const [, b] = rows();
  b!.fire('click');
  host.opens[0]!.reject(new Error('Already loading. Cancel the current load first.'));
  await tick();
  expect(b!.textContent).not.toContain('Opening…');
  expect(pcStatus.ownText).toBe('Already loading. Cancel the current load first.');
  expect(pcStatus.classList.contains('is-error')).toBe(true);
});

it('markLoaded and showOpenError leave an open that has its own promise to that promise', async () => {
  const host = heldOpens();
  const { panel, rows, pcStatus, pickerStatus } = await panelWithResults(host.pick);
  const [a] = rows();
  a!.fire('click');
  panel.markLoaded();
  expect(a!.textContent).toContain('Opening…');
  panel.showOpenError('The GPU could not render this scan.');
  expect(a!.textContent).toContain('Opening…');
  expect(pcStatus.ownText).not.toBe('The GPU could not render this scan.');
  expect(pickerStatus.ownText).toBe('The GPU could not render this scan.');
  host.opens[0]!.resolve();
  await tick();
  expect(a!.textContent).not.toContain('Opening…');
});

it('another panel’s alert line does not settle an open from a host that returns nothing', async () => {
  const { rows, pcStatus } = await panelWithResults(() => undefined);
  const [a] = rows();
  a!.fire('click');
  alertWrite('Clip box needs a width above zero.', CLIP_ERROR);
  expect(a!.textContent).toContain('Opening…');
  expect(pcStatus.ownText).not.toBe('Clip box needs a width above zero.');
  // The drop zone's alert node still settles it.
  alertWrite('Couldn’t authorise the Planetary Computer asset (SAS 503).', DROP_ZONE);
  expect(a!.textContent).not.toContain('Opening…');
  expect(pcStatus.ownText).toBe('Couldn’t authorise the Planetary Computer asset (SAS 503).');
});

it('an open with its own promise does not listen to the drop zone at all', async () => {
  const host = heldOpens();
  const { rows } = await panelWithResults(host.pick);
  rows()[0]!.fire('click');
  expect(observers.some((o) => o.on)).toBe(false);
});

it('an open the host dropped because a newer open took over frees its row without a message', async () => {
  const host = heldOpens();
  const { rows, pcStatus } = await panelWithResults(host.pick);
  const [a] = rows();
  a!.fire('click');
  const superseded = new Error('A newer open took over.');
  superseded.name = 'AbortError';
  host.opens[0]!.reject(superseded);
  await tick();
  expect(a!.textContent).not.toContain('Opening…');
  expect(a!.getAttribute('aria-disabled')).toBe('false');
  expect(pcStatus.ownText).not.toBe('A newer open took over.');
  expect(pcStatus.classList.contains('is-error')).toBe(false);
});

/** The area search's form is replaced by a stand-in, so the test holds what the panel gives it. */
async function panelWithAreaSearch(onPickPcItem: (i: unknown) => unknown) {
  vi.resetModules();
  const cancel = vi.fn();
  let load = 0;
  let given: { open: (...a: unknown[]) => void; release: (list: unknown) => void } | null = null;
  vi.doMock('../src/lazyChunks', async (orig) => ({ ...(await orig<object>()), loadAreaSearch: async () => {
    load++;
    return { createAreaSearch: (d: typeof given) => { given = d; return { element: new FakeEl('div'), cancel, dispose: cancel }; } };
  } }));
  const { CatalogPanel } = await import('../src/ui/CatalogPanel');
  const panel = new CatalogPanel({ onPickUrl: () => {}, onPickPcItem: onPickPcItem as never });
  const details = (panel.root as unknown as FakeEl).byClass('olv-area-search-disclosure')! as FakeEl & { open: boolean };
  const toggle = async (open: boolean): Promise<void> => { details.open = open; details.fire('toggle'); await tick(); };
  return { panel, toggle, cancel, loads: () => load, given: () => given! };
}

it('the area search loads once, when its section is first opened', async () => {
  const p = await panelWithAreaSearch(() => {});
  expect(p.loads()).toBe(0);
  await p.toggle(false);
  expect(p.loads()).toBe(0);
  await p.toggle(true);
  await p.toggle(false);
  await p.toggle(true);
  expect(p.loads()).toBe(1);
  p.panel.cancel();
  expect(p.cancel).toHaveBeenCalledTimes(1);
});

it('a tile of the area search that does not open is marked failed on its own row, and opens on a second try', async () => {
  const host = heldOpens();
  const p = await panelWithAreaSearch(host.pick);
  await p.toggle(true);
  const row = new FakeEl('button'), status = new FakeEl('p');
  const marks: Array<[boolean, boolean | undefined]> = [];
  const open = (): void => p.given().open(row, item, 'Denver 2020', status, (on: boolean, failed?: boolean) => { marks.push([on, failed]); });
  open();
  host.opens[0]!.reject(new Error('Denver request failed'));
  await tick();
  expect(status.ownText).toBe('Denver request failed');
  expect(marks.at(-1)).toEqual([false, true]);
  open();
  expect(host.opens).toHaveLength(2);
  host.opens[1]!.resolve();
  await tick();
  expect(marks.at(-1)).toEqual([false, false]);
});

it('a list that is replaced lets go of the tile it was opening', async () => {
  const host = heldOpens();
  const p = await panelWithAreaSearch(host.pick);
  await p.toggle(true);
  const row = new FakeEl('button'), status = new FakeEl('p');
  p.given().open(row, item, 'Denver 2020', status, () => {});
  p.given().release({ contains: (n: unknown) => n === row });
  const before = status.ownText;
  host.opens[0]!.reject(new Error('Denver request failed'));
  await tick();
  expect(status.ownText).toBe(before);
});

it('the point search lets go of its own opening tile only', async () => {
  const host = heldOpens();
  const p = await panelWithAreaSearch(host.pick);
  await p.toggle(true);
  const row = new FakeEl('button'), status = new FakeEl('p');
  const marks: Array<[boolean, boolean | undefined]> = [];
  p.given().open(row, item, 'Denver 2020', status, (on: boolean, failed?: boolean) => { marks.push([on, failed]); });
  const root = p.panel.root as unknown as FakeEl;
  const [lat, lon] = root.allByClass('olv-catalog-input');
  lat!.value = '39.74'; lat!.fire('input');
  lon!.value = '-104.99'; lon!.fire('input');
  root.allByClass('olv-catalog-form')[1]!.fire('submit', { preventDefault() {} });
  await tick();
  expect(marks).toEqual([[true, undefined]]);
  // The open that fails afterwards is still shown on its own row.
  host.opens[0]!.reject(new Error('Denver request failed'));
  await tick();
  expect(status.ownText).toBe('Denver request failed');
  expect(marks.at(-1)).toEqual([false, true]);
});

it('cancel() stops a point search and frees its form', async () => {
  vi.resetModules();
  let signal: AbortSignal | undefined;
  vi.doMock('../src/lazyChunks', async (orig) => ({ ...(await orig<object>()), loadPlanetaryComputerCatalog: async () => ({
    searchCovering: (q: { signal: AbortSignal }) => { signal = q.signal; return new Promise(() => {}); },
  }) }));
  const { CatalogPanel } = await import('../src/ui/CatalogPanel');
  const panel = new CatalogPanel({ onPickUrl: () => {} });
  const root = panel.root as unknown as FakeEl;
  const form = root.allByClass('olv-catalog-form')[1]!;
  const [lat, lon] = root.allByClass('olv-catalog-input');
  const submit = form.allByClass('olv-catalog-btn')[0]!;
  lat!.value = '39.74'; lon!.value = '-104.99';
  form.fire('submit', { preventDefault() {} });
  await tick();
  expect(submit.disabled).toBe(true);
  panel.cancel();
  expect(signal!.aborted).toBe(true);
  expect(submit.disabled).toBe(false);
  expect(submit.ownText).toBe('Search');
  expect(root.allByClass('olv-catalog-status')[1]!.ownText).toBe('The search was stopped.');
});
