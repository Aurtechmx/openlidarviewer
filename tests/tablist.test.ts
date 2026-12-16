/**
 * tablist.test.ts
 *
 * The shared ARIA roving-tabindex tablist (src/ui/tablist.ts), extracted from
 * DesktopWorkspace and MobileSheet, which had authored the identical
 * construction/keydown/sync pattern twice. Runs through the same
 * recording DOM stub the two host tests use, asserting on the same contract
 * DesktopWorkspace's and MobileSheet's own tests already pin: aria-controls
 * wiring, roving tabindex, Arrow/Home/End navigation with wraparound, and a
 * caller-supplied dataset stamp (since the two hosts key their tab lookups off
 * different dataset properties — `dataset.mode` vs `dataset.tab`).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(installLiveFakeDom);

type Id = 'a' | 'b' | 'c';

function make(activate: (id: Id) => void) {
  // Deferred import so the module-not-found case (before tablist.ts exists)
  // surfaces as a normal test failure rather than a collection-time crash.
  return import('../src/ui/tablist').then(({ buildTablist }) =>
    buildTablist<Id>({
      items: [
        { id: 'a', label: 'A', title: 'Tab A' },
        { id: 'b', label: 'B', title: 'Tab B' },
        { id: 'c', label: 'C', title: 'Tab C' },
      ],
      tablistClassName: 'olv-test-tabs',
      tablistLabel: 'Test group',
      tabClassName: 'olv-test-tab',
      tabId: (id) => `olv-test-tab-${id}`,
      panelId: (id) => `olv-test-panel-${id}`,
      setDataset: (tab, id) => { tab.dataset.kind = id; },
      activate,
    }),
  );
}

describe('buildTablist', () => {
  it('renders a role=tablist over role=tab buttons wired by aria-controls, id and the caller dataset key', async () => {
    const tl = await make(() => {});
    const root = tl.element as unknown as FakeEl;
    expect(root.attrs['role']).toBe('tablist');
    expect(root.attrs['aria-label']).toBe('Test group');
    expect(root.hasClass('olv-test-tabs')).toBe(true);
    const tabs = root.findAll((e) => e.attrs['role'] === 'tab');
    expect(tabs.map((t) => t.dataset.kind)).toEqual(['a', 'b', 'c']);
    for (const t of tabs) {
      expect(t.hasClass('olv-test-tab')).toBe(true);
      expect(t.id).toBe(`olv-test-tab-${t.dataset.kind}`);
      expect(t.attrs['aria-controls']).toBe(`olv-test-panel-${t.dataset.kind}`);
    }
    expect(tl.tabs.get('a')).toBe(tabs[0]);
    expect(tl.tabs.get('c')).toBe(tabs[2]);
  });

  it('sync() reflects the active id as aria-selected/tabindex/is-active, non-colour-only', async () => {
    const tl = await make(() => {});
    tl.sync('b');
    const b = tl.tabs.get('b') as unknown as FakeEl;
    const a = tl.tabs.get('a') as unknown as FakeEl;
    expect(b.attrs['aria-selected']).toBe('true');
    expect(b.attrs['tabindex']).toBe('0');
    expect(b.hasClass('is-active')).toBe(true);
    expect(a.attrs['aria-selected']).toBe('false');
    expect(a.attrs['tabindex']).toBe('-1');
    expect(a.hasClass('is-active')).toBe(false);
  });

  it('clicking a tab calls activate with its id', async () => {
    const seen: Id[] = [];
    const tl = await make((id) => seen.push(id));
    (tl.tabs.get('c') as unknown as FakeEl).fire('click');
    expect(seen).toEqual(['c']);
  });

  describe('as a step track', () => {
    type Mode = 'data' | 'work' | 'analyse' | 'view';
    const makeTrack = () =>
      import('../src/ui/tablist').then(({ buildTablist }) =>
        buildTablist<Mode>({
          items: [
            { id: 'data', label: 'Data', title: 'Data tab', icon: '<svg data-i="data"></svg>' },
            { id: 'work', label: 'Tools', title: 'Tools tab', icon: '<svg data-i="work"></svg>' },
            { id: 'analyse', label: 'Analyse', title: 'Analyse tab', icon: '<svg data-i="analyse"></svg>' },
            { id: 'view', label: 'View', title: 'View tab', icon: '<svg data-i="view"></svg>' },
          ],
          track: ['data', 'work', 'analyse'],
          tablistClassName: 'olv-test-tabs',
          tablistLabel: 'Test group',
          tabClassName: 'olv-test-tab',
          tabId: (id) => `olv-test-tab-${id}`,
          panelId: (id) => `olv-test-panel-${id}`,
          setDataset: (tab, id) => { tab.dataset.kind = id; },
          activate: () => {},
        }),
      );
    const tabOf = (tl: Awaited<ReturnType<typeof makeTrack>>, id: Mode): FakeEl => tl.tabs.get(id) as unknown as FakeEl;

    it('adds the track classes and keeps the caller classes, role and name', async () => {
      const tl = await makeTrack();
      const root = tl.element as unknown as FakeEl;
      expect(root.hasClass('olv-test-tabs')).toBe(true);
      expect(root.hasClass('olv-lt-tabs')).toBe(true);
      expect(root.children.length).toBe(4);
      for (const id of ['data', 'work', 'analyse', 'view'] as const) {
        const tab = tabOf(tl, id);
        expect(tab.hasClass('olv-test-tab')).toBe(true);
        expect(tab.hasClass('olv-lt-tab')).toBe(true);
        expect(tab.attrs['role']).toBe('tab');
        expect(tab.title).toBe(`${tab.textContent} tab`);
      }
      expect(tabOf(tl, 'analyse').textContent).toBe('Analyse');
    });

    it('gives each tab its own icon in a decorative dot ahead of the label', async () => {
      const tl = await makeTrack();
      for (const id of ['data', 'work', 'analyse', 'view'] as const) {
        const dot = tabOf(tl, id).children[0];
        expect(dot.hasClass('olv-lt-dot')).toBe(true);
        expect(dot.attrs['aria-hidden']).toBe('true');
        expect((dot as unknown as { innerHTML: string }).innerHTML).toBe(`<svg data-i="${id}"></svg>`);
        expect(tabOf(tl, id).children[1].hasClass('olv-lt-tab-label')).toBe(true);
      }
    });

    it('marks where the track starts and ends and which tab is off it', async () => {
      const tl = await makeTrack();
      expect(tabOf(tl, 'data').hasClass('is-track-start')).toBe(true);
      expect(tabOf(tl, 'analyse').hasClass('is-track-end')).toBe(true);
      expect(tabOf(tl, 'work').hasClass('is-track-start') || tabOf(tl, 'work').hasClass('is-track-end')).toBe(false);
      expect(tabOf(tl, 'view').hasClass('is-off-track')).toBe(true);
      expect(tabOf(tl, 'data').hasClass('is-off-track')).toBe(false);
    });

    it('sync() marks the current tab only; the tabs before it stay plain', async () => {
      const tl = await makeTrack();
      const ids = ['data', 'work', 'analyse', 'view'] as const;
      const lit = (): boolean[] => ids.map((id) => tabOf(tl, id).hasClass('is-lit'));
      const active = (): boolean[] => ids.map((id) => tabOf(tl, id).hasClass('is-active'));
      tl.sync('analyse');
      expect(lit()).toEqual([false, false, false, false]);
      expect(active()).toEqual([false, false, true, false]);
      tl.sync('data');
      expect(lit()).toEqual([false, false, false, false]);
      tl.sync('work');
      expect(lit()).toEqual([false, false, false, false]);
      expect(active()).toEqual([false, true, false, false]);
    });

    it('lights nothing while a tab off the track is current', async () => {
      const tl = await makeTrack();
      tl.sync('analyse');
      tl.sync('view');
      expect((['data', 'work', 'analyse', 'view'] as const).map((id) => tabOf(tl, id).hasClass('is-lit'))).toEqual([false, false, false, false]);
      expect(tabOf(tl, 'view').hasClass('is-active')).toBe(true);
    });

    it('a tablist without a track keeps its plain tabs', async () => {
      const tl = await make(() => {});
      const root = tl.element as unknown as FakeEl;
      expect(root.hasClass('olv-lt-tabs')).toBe(false);
      const a = tl.tabs.get('a') as unknown as FakeEl;
      expect(a.hasClass('olv-lt-tab')).toBe(false);
      expect(a.children.length).toBe(0);
      tl.sync('c');
      expect(a.hasClass('is-lit')).toBe(false);
    });
  });

  /** Fire `key` on tab `from` and assert the activation order seen so far,
   * plus (when given) which tab took focus — the shape shared by the
   * forward (Right/Down) and backward (Left/Up) roving-focus tests below. */
  function pressAndExpect(
    tl: Awaited<ReturnType<typeof make>>,
    seen: Id[],
    from: Id,
    key: string,
    expectSeen: Id[],
    focused?: Id,
  ): void {
    (tl.tabs.get(from) as unknown as FakeEl).fire('keydown', { key, preventDefault: () => {} });
    expect(seen).toEqual(expectSeen);
    if (focused) expect((tl.tabs.get(focused) as unknown as FakeEl).focused).toBe(true);
  }

  it('ArrowRight/ArrowDown activates and focuses the next tab, wrapping past the last', async () => {
    const seen: Id[] = [];
    const tl = await make((id) => seen.push(id));
    pressAndExpect(tl, seen, 'a', 'ArrowRight', ['b'], 'b');
    pressAndExpect(tl, seen, 'c', 'ArrowDown', ['b', 'a']); // wraps from the last tab back to the first
  });

  it('ArrowLeft/ArrowUp activates and focuses the previous tab, wrapping before the first', async () => {
    const seen: Id[] = [];
    const tl = await make((id) => seen.push(id));
    pressAndExpect(tl, seen, 'a', 'ArrowLeft', ['c']); // wraps from the first tab to the last
    pressAndExpect(tl, seen, 'b', 'ArrowUp', ['c', 'a']);
  });

  it('Home and End jump to the first and last tab', async () => {
    const seen: Id[] = [];
    const tl = await make((id) => seen.push(id));
    (tl.tabs.get('b') as unknown as FakeEl).fire('keydown', { key: 'End', preventDefault: () => {} });
    expect(seen).toEqual(['c']);
    (tl.tabs.get('b') as unknown as FakeEl).fire('keydown', { key: 'Home', preventDefault: () => {} });
    expect(seen).toEqual(['c', 'a']);
  });

  it('an unhandled key neither activates nor calls preventDefault', async () => {
    const seen: Id[] = [];
    let prevented = false;
    const tl = await make((id) => seen.push(id));
    (tl.tabs.get('a') as unknown as FakeEl).fire('keydown', { key: 'Tab', preventDefault: () => { prevented = true; } });
    expect(seen).toEqual([]);
    expect(prevented).toBe(false);
  });
});
