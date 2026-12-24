/**
 * catalogPanelPcSearchAria.test.ts
 *
 * The "Search by location (Planetary Computer)" disclosure's own status line
 * (distinct from the curated-dropdown `_status` field catalogPanelStatus.test
 * covers) carried no role/aria-live, so a screen reader announced nothing at
 * the start, empty-result, or error stage of a PC search.
 * Pins that the PC-search status node is wired as a
 * role="status" aria-live="polite" live region from construction, and that
 * every message `_runPcSearch` writes into it — the empty-input guard
 * messages fired synchronously on submit — lands inside that live node.
 *
 * Runs in the node environment via the same recording DOM stub
 * catalogPanelStatus.test.ts uses (FakeEl records `setAttribute` into
 * `.attrs`).
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl } from './helpers/catalogPanelDomFake';

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

async function makePanel() {
  const { CatalogPanel } = await import('../src/ui/CatalogPanel');
  const panel = new CatalogPanel({ onPickUrl: () => {} });
  const root = panel.root as unknown as FakeEl;
  // Two nodes carry `olv-catalog-status`: the curated-dropdown one (mounted
  // first) and the PC-search disclosure's own one (mounted second, inside
  // the `<details>` `_buildPcSearch` returns). Distinguish by position, not
  // by adding a new class, so the fix stays a two-line attribute change.
  const [curatedStatus, pcStatus] = root.allByClass('olv-catalog-status');
  const pcForm = root.allByClass('olv-catalog-form')[1];
  return { panel, root, curatedStatus, pcStatus, pcForm };
}

describe('CatalogPanel: PC-search status is a live region', () => {
  it('the PC-search status node exists and is distinct from the curated one', async () => {
    const { curatedStatus, pcStatus } = await makePanel();
    expect(curatedStatus).toBeDefined();
    expect(pcStatus).toBeDefined();
    expect(pcStatus).not.toBe(curatedStatus);
  });

  it('carries role="status" aria-live="polite" from construction', async () => {
    const { pcStatus } = await makePanel();
    expect(pcStatus.attrs['role']).toBe('status');
    expect(pcStatus.attrs['aria-live']).toBe('polite');
  });

  it('the curated-dropdown status is unaffected (still no PC-search live-region wiring bleeding onto it)', async () => {
    const { curatedStatus } = await makePanel();
    // The live region is scoped to the PC-search node only.
    expect(curatedStatus.attrs['role']).toBeUndefined();
    expect(curatedStatus.attrs['aria-live']).toBeUndefined();
  });

  it('a non-numeric coordinate submit writes its guard message into the live PC-search status', async () => {
    const { pcStatus, pcForm } = await makePanel();
    pcForm.fire('submit');
    expect(pcStatus.ownText).toBe('Enter a numeric latitude and longitude.');
    expect(pcStatus.attrs['role']).toBe('status');
    expect(pcStatus.attrs['aria-live']).toBe('polite');
  });

  it('an out-of-range coordinate submit writes its guard message into the live PC-search status', async () => {
    const { root, pcStatus, pcForm } = await makePanel();
    const [latInput, lonInput] = root.allByClass('olv-catalog-input');
    latInput.value = '95';
    lonInput.value = '0';
    pcForm.fire('submit');
    expect(pcStatus.ownText).toBe('Latitude must be -90..90 and longitude -180..180.');
    expect(pcStatus.attrs['role']).toBe('status');
    expect(pcStatus.attrs['aria-live']).toBe('polite');
  });
});

describe('results belong to the place searched', () => {
  const item = { id: 'DENVER', source: 'copc', assetUrl: 'https://x.test/d.copc.laz', bbox: [-105, 39.7, -104.9, 39.8] };
  async function searchable() {
    vi.resetModules();
    const answers: Array<(found: unknown) => void> = [];
    vi.doMock('../src/lazyChunks', async (orig) => ({ ...(await orig<object>()), loadPlanetaryComputerCatalog: async () => ({
      searchCovering: () => new Promise((r) => { answers.push((found) => r(Array.isArray(found) ? { items: found, complete: true, problem: null } : found)); }), itemDistanceKm: () => 1,
    }) }));
    const { root, pcStatus, pcForm } = await makePanel();
    const all = (pred: (n: FakeEl) => boolean, n: FakeEl = pcForm!): FakeEl[] => [...(pred(n) ? [n] : []), ...n.children.flatMap((c) => all(pred, c))];
    const [lat, lon] = all((n) => n.tagName === 'input'), chip = (name: string) => all((n) => n.textContent === name)[0]!;
    const tick = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    const rowText = () => root.allByClass('olv-catalog-result').map((n) => n.textContent);
    const rows = () => root.allByClass('olv-catalog-result').length;
    const search = async (): Promise<void> => { pcForm!.fire('submit', { preventDefault() {} }); await tick(); };
    return { answers, lat: lat!, lon: lon!, chip, tick, rows, rowText, search, pcStatus };
  }

  it('drops them when a preset or a coordinate changes', async () => {
    const s = await searchable();
    s.chip('Denver').fire('click');
    await s.search();
    s.answers[0]!([item]); await s.tick();
    expect(s.rows()).toBe(1);
    s.chip('Grand Canyon').fire('click');
    expect(s.rows()).toBe(0);
    await s.search();
    s.answers[1]!([item]); await s.tick();
    expect(s.rows()).toBe(1);
    s.lat.value = '10'; s.lat.fire('input');
    expect(s.rows()).toBe(0);
    expect(s.pcStatus!.textContent).toBe('');
  });

  it('ignores a late answer for the earlier place', async () => {
    const s = await searchable();
    s.chip('Denver').fire('click');
    await s.search();
    s.chip('Grand Canyon').fire('click');
    s.answers[0]!([item]); await s.tick();
    expect(s.rows()).toBe(0);
    await s.search();
    s.answers[1]!([]); await s.tick();
    expect(s.rows()).toBe(0);
    expect(s.pcStatus!.textContent).toContain('covers this point');
  });

  it('says a search that did not finish is not a gap, and that an extent alone is unverified', async () => {
    const s = await searchable();
    s.chip('Denver').fire('click');
    await s.search();
    s.answers[0]!({ items: [], complete: false, problem: 'page 2 could not be read (offline)' }); await s.tick();
    expect(s.pcStatus!.ownText).toBe('No covering tile in the results read so far. The search did not finish: page 2 could not be read (offline). This is not a confirmed gap.');
    await s.search();
    s.answers[1]!({ items: [item, { ...item, id: 'B', footprint: [] }], complete: false, problem: 'the search stopped after 20 pages' }); await s.tick();
    expect(s.pcStatus!.ownText).toBe('Found 1 tile covering this point. 1 tile states only an extent around it, so coverage is unverified. The search did not finish: the search stopped after 20 pages.');
    expect(s.rowText()).toEqual([expect.stringContaining('Extent only, unverified'), expect.not.stringContaining('unverified')]);
  });
});

describe('the area search section', () => {
  it('comes after the point search, says where it searches, and starts closed and empty', async () => {
    const { root } = await makePanel();
    const sections = root.allByClass('olv-empty-formats');
    expect(sections).toHaveLength(2);
    expect(sections[1]!.children[0]!.ownText).toBe('Find surveys for this area (US only: Planetary Computer)');
    expect(sections[1]!.children[1]!.attrs['role']).toBe('status');
    expect(sections[1]!.children[1]!.ownText).toBe('');
  });

  it('is absent when the page makes no provider requests', async () => {
    const { CatalogPanel } = await import('../src/ui/CatalogPanel');
    const root = new CatalogPanel({ onPickUrl: () => {}, suppressed: true }).root as unknown as FakeEl;
    expect(root.allByClass('olv-area-search-disclosure')).toHaveLength(0);
  });
});
