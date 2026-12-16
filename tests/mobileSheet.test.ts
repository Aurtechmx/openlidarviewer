/**
 * mobileSheet.test.ts
 *
 * The phone bottom-sheet chrome: the four workspace modes plus View as a
 * tablist over five tabpanel slots the host re-parents panels into, plus a collapse
 * handle. Runs in the node environment through the shared live fake DOM
 * (tests/helpers/liveFakeDom.ts), asserting on state and ARIA rather than
 * pixels.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(installLiveFakeDom);

async function makeSheet(opts = {}) {
  const { MobileSheet } = await import('../src/ui/MobileSheet');
  const sheet = new MobileSheet(opts);
  const root = sheet.element as unknown as FakeEl;
  const tab = (id: string): FakeEl =>
    root.find((e) => e.attrs['role'] === 'tab' && e.dataset.tab === id)!;
  const slot = (id: string): FakeEl => sheet.slot(id as never) as unknown as FakeEl;
  return { sheet, root, tab, slot };
}

describe('MobileSheet', () => {
  it('is a region named Panels, since ARIA allows no name on a plain div', async () => {
    const { root } = await makeSheet();
    expect(root.attrs['role']).toBe('region');
    expect(root.attrs['aria-label']).toBe('Panels');
  });

  it('renders the four modes plus View as tabs and slots', async () => {
    const { root } = await makeSheet();
    expect(root.hasClass('olv-mobile-sheet')).toBe(true);
    const tabs = root.findAll((e) => e.attrs['role'] === 'tab');
    expect(tabs.map((t) => t.dataset.tab)).toEqual(['data', 'work', 'analyse', 'output', 'view']);
    const panels = root.findAll((e) => e.attrs['role'] === 'tabpanel');
    expect(panels.map((p) => p.dataset.tab)).toEqual(['data', 'work', 'analyse', 'output', 'view']);
    // Every tab points at its panel via aria-controls.
    for (const t of tabs) {
      expect(t.attrs['aria-controls']).toBe(`olv-msheet-panel-${t.dataset.tab}`);
    }
  });

  it('draws the tabs as a step track, with View beside it', async () => {
    const { sheet, root, tab } = await makeSheet({ initialTab: 'analyse' });
    const tablist = root.find((e) => e.attrs['role'] === 'tablist')!;
    expect(tablist.hasClass('olv-msheet-tabs')).toBe(true);
    expect(tablist.hasClass('olv-lt-tabs')).toBe(true);
    const ids = ['data', 'work', 'analyse', 'output', 'view'];
    const icons = new Set<string>();
    for (const id of ids) {
      const t = tab(id);
      expect(t.hasClass('olv-msheet-tab')).toBe(true);
      expect(t.hasClass('olv-lt-tab')).toBe(true);
      const dot = t.children[0];
      expect(dot.hasClass('olv-lt-dot')).toBe(true);
      expect(dot.attrs['aria-hidden']).toBe('true');
      icons.add((dot as unknown as { innerHTML: string }).innerHTML);
    }
    expect(icons.size).toBe(5);
    expect(tab('view').textContent).toBe('View');
    expect(ids.map((id) => tab(id).hasClass('is-off-track'))).toEqual([false, false, false, false, true]);
    const lit = (): boolean[] => ids.map((id) => tab(id).hasClass('is-lit'));
    expect(lit()).toEqual([false, false, false, false, false]);
    sheet.setActive('output');
    expect(lit()).toEqual([false, false, false, false, false]);
    expect(tab('output').hasClass('is-active')).toBe(true);
    sheet.setActive('view');
    expect(lit()).toEqual([false, false, false, false, false]);
  });

  it('defaults to the Analyse tab when the host passes it', async () => {
    const { sheet, tab, slot } = await makeSheet({ initialTab: 'analyse' });
    expect(sheet.getActive()).toBe('analyse');
    expect(tab('analyse').attrs['aria-selected']).toBe('true');
    expect(tab('view').attrs['aria-selected']).toBe('false');
    expect(slot('analyse').hasClass('is-active')).toBe(true);
    expect(slot('view').hasClass('is-active')).toBe(false);
    // Roving tabindex: only the active tab is focusable.
    expect(tab('analyse').attrs['tabindex']).toBe('0');
    expect(tab('view').attrs['tabindex']).toBe('-1');
  });

  it('honours an explicit initial tab', async () => {
    const { sheet } = await makeSheet({ initialTab: 'view' });
    expect(sheet.getActive()).toBe('view');
  });

  it('clicking a tab selects it and fires onTabChange exactly once', async () => {
    const seen: string[] = [];
    const { tab, slot, sheet } = await makeSheet({ onTabChange: (t: string) => seen.push(t) });
    tab('output').fire('click');
    expect(sheet.getActive()).toBe('output');
    expect(slot('output').hasClass('is-active')).toBe(true);
    expect(slot('analyse').hasClass('is-active')).toBe(false);
    expect(seen).toEqual(['output']);
    // Re-selecting the active tab does not re-fire.
    tab('output').fire('click');
    expect(seen).toEqual(['output']);
  });

  it('slot() returns a stable, distinct container per tab', async () => {
    const { slot } = await makeSheet();
    expect(slot('view')).not.toBe(slot('analyse'));
    expect(slot('analyse')).not.toBe(slot('output'));
    // Re-parenting target is stable across calls.
    const { sheet } = await makeSheet();
    expect(sheet.slot('view' as never)).toBe(sheet.slot('view' as never));
  });

  it('starts COLLAPSED by default', async () => {
    const { root, sheet } = await makeSheet();
    const body = root.find((e) => e.hasClass('olv-msheet-body'))!;
    const handle = root.find((e) => e.attrs['role'] !== 'tab' && e.tagName === 'button' && e.attrs['aria-expanded'] != null)!;
    expect(sheet.isExpanded()).toBe(false);
    expect(root.hasClass('is-collapsed')).toBe(true);
    expect(body.hasClass('olv-hidden')).toBe(true);
    // aria-expanded reflects the collapsed state at construction time.
    expect(handle.attrs['aria-expanded']).toBe('false');
  });

  it('initialExpanded: true starts expanded', async () => {
    const { root, sheet } = await makeSheet({ initialExpanded: true });
    const body = root.find((e) => e.hasClass('olv-msheet-body'))!;
    const handle = root.find((e) => e.attrs['role'] !== 'tab' && e.tagName === 'button' && e.attrs['aria-expanded'] != null)!;
    expect(sheet.isExpanded()).toBe(true);
    expect(root.hasClass('is-collapsed')).toBe(false);
    expect(body.hasClass('olv-hidden')).toBe(false);
    expect(handle.attrs['aria-expanded']).toBe('true');
  });

  it('collapse handle toggles body visibility + aria-expanded', async () => {
    const flips: boolean[] = [];
    const { root, sheet } = await makeSheet({
      initialExpanded: true,
      onExpandedChange: (e: boolean) => flips.push(e),
    });
    const handle = root.find((e) => e.attrs['role'] !== 'tab' && e.tagName === 'button' && e.attrs['aria-expanded'] != null)!;
    const body = root.find((e) => e.hasClass('olv-msheet-body'))!;
    expect(sheet.isExpanded()).toBe(true);
    handle.fire('click', { target: handle });
    expect(sheet.isExpanded()).toBe(false);
    expect(root.hasClass('is-collapsed')).toBe(true);
    expect(body.hasClass('olv-hidden')).toBe(true);
    expect(handle.attrs['aria-expanded']).toBe('false');
    expect(flips).toEqual([false]);
  });

  it('tapping the head (non-tab region) toggles the sheet', async () => {
    const flips: boolean[] = [];
    const { root, sheet } = await makeSheet({ onExpandedChange: (e: boolean) => flips.push(e) });
    const head = root.find((e) => e.hasClass('olv-msheet-head'))!;
    expect(sheet.isExpanded()).toBe(false);
    // A tap on the grip (the head itself) expands the collapsed sheet.
    head.fire('click', { target: head });
    expect(sheet.isExpanded()).toBe(true);
    // And toggles back closed.
    head.fire('click', { target: head });
    expect(sheet.isExpanded()).toBe(false);
    expect(flips).toEqual([true, false]);
  });

  it('tapping the head toggles exactly once when the handle is hit', async () => {
    const flips: boolean[] = [];
    const { root, sheet } = await makeSheet({
      initialExpanded: true,
      onExpandedChange: (e: boolean) => flips.push(e),
    });
    const head = root.find((e) => e.hasClass('olv-msheet-head'))!;
    const handle = root.find((e) => e.hasClass('olv-msheet-handle'))!;
    // In the real DOM a handle click bubbles to the head; simulate both
    // listeners firing for the same tap and assert a single net toggle.
    handle.fire('click', { target: handle });
    head.fire('click', { target: handle });
    expect(sheet.isExpanded()).toBe(false);
    expect(flips).toEqual([false]);
  });

  it('tapping a tab does NOT toggle collapse via the head handler', async () => {
    const flips: boolean[] = [];
    const { root, sheet, tab } = await makeSheet({ onExpandedChange: (e: boolean) => flips.push(e) });
    const head = root.find((e) => e.hasClass('olv-msheet-head'))!;
    expect(sheet.isExpanded()).toBe(false);
    // A tap whose target is inside a tab is ignored by the head toggle.
    head.fire('click', { target: tab('view') });
    expect(sheet.isExpanded()).toBe(false);
    expect(flips).toEqual([]);
  });

  it('selecting a tab opens a collapsed sheet to half height, so the scene stays in view', async () => {
    const { sheet, tab } = await makeSheet();
    sheet.setExpanded(false);
    expect(sheet.isExpanded()).toBe(false);
    tab('view').fire('click');
    expect(sheet.isExpanded()).toBe(true);
    expect(sheet.getDetent()).toBe('half');
    expect(sheet.getActive()).toBe('view');
  });

  it('selecting a tab leaves a sheet the user opened to full where it is', async () => {
    const { sheet, tab } = await makeSheet({ initialDetent: 'full' });
    tab('view').fire('click');
    expect(sheet.getDetent()).toBe('full');
  });

  it('ArrowRight moves the active tab and focuses it', async () => {
    const { sheet, tab } = await makeSheet({ initialTab: 'analyse' });
    tab('analyse').fire('keydown', { key: 'ArrowRight', preventDefault() {} });
    expect(sheet.getActive()).toBe('output');
    expect(tab('output').focused).toBe(true);
    // Wraps from the last tab back to the first.
    tab('view').fire('keydown', { key: 'ArrowRight', preventDefault() {} });
    expect(sheet.getActive()).toBe('data');
  });

  it('select() mirrors a tab without opening the sheet or notifying', async () => {
    const seen: string[] = [];
    const { sheet, slot } = await makeSheet({ onTabChange: (t: string) => seen.push(t) });
    sheet.select('work');
    expect(sheet.getActive()).toBe('work');
    expect(slot('work').hasClass('is-active')).toBe(true);
    expect(sheet.isExpanded()).toBe(false);
    expect(seen).toEqual([]);
  });
});

describe('phone tab and router mode mapping', () => {
  it('maps each mode tab to its mode and View to none, both ways', async () => {
    const { modeForSheetTab, sheetTabForMode, TABS } = await import('../src/ui/MobileSheet');
    for (const m of ['data', 'work', 'analyse', 'output'] as const) {
      expect(modeForSheetTab(sheetTabForMode(m))).toBe(m);
    }
    expect(modeForSheetTab('view')).toBeNull();
    expect(TABS.map((t) => t.label)).toEqual(['Data', 'Tools', 'Analyse', 'Export', 'View']);
  });

  it('uses the desktop tab tips, so labels and tips name what each tab holds', async () => {
    const { TABS } = await import('../src/ui/MobileSheet');
    const { workspaceModeTitle } = await import('../src/ui/workspace/DesktopWorkspace');
    for (const t of TABS.filter((x) => x.id !== 'view')) expect(t.title).toBe(workspaceModeTitle(t.id as never));
    expect(TABS.find((t) => t.id === 'analyse')!.title).not.toMatch(/Measure|export/i);
    expect(TABS.find((t) => t.id === 'work')!.title).toMatch(/measure/i);
  });

  it('setVisible(false) hides the whole sheet', async () => {
    const { sheet, root } = await makeSheet();
    sheet.setVisible(false);
    expect(root.hasClass('olv-hidden')).toBe(true);
    sheet.setVisible(true);
    expect(root.hasClass('olv-hidden')).toBe(false);
  });
});

// ── Pure snap-math helpers ───────────────────────────────────────────────────
// These carry the drag decision logic so it can be tested without pointer
// events: nearestDetent snaps by position, flingTarget steps on a fast flick.
describe('snap helpers', () => {
  const heights = { peek: 56, half: 400, full: 700 };

  it('nearestDetent picks the closest detent by position', async () => {
    const { nearestDetent } = await import('../src/ui/MobileSheet');
    expect(nearestDetent(58, heights)).toBe('peek');
    expect(nearestDetent(120, heights)).toBe('peek');
    expect(nearestDetent(390, heights)).toBe('half');
    expect(nearestDetent(690, heights)).toBe('full');
    expect(nearestDetent(9999, heights)).toBe('full');
    // An exact midpoint ties; the scan resolves toward the lower detent.
    expect(nearestDetent((heights.peek + heights.half) / 2, heights)).toBe('peek');
  });

  it('flingTarget steps one detent on a fast flick and clamps at the ends', async () => {
    const { flingTarget } = await import('../src/ui/MobileSheet');
    const T = 0.5;
    // Up (negative velocity) expands one step; down (positive) collapses one.
    expect(flingTarget('peek', -1, T)).toBe('half');
    expect(flingTarget('half', -1, T)).toBe('full');
    expect(flingTarget('full', 1, T)).toBe('half');
    expect(flingTarget('half', 1, T)).toBe('peek');
    // Clamp at the ends — no wraparound.
    expect(flingTarget('full', -3, T)).toBe('full');
    expect(flingTarget('peek', 3, T)).toBe('peek');
    // A slow release (below threshold) stays put; the caller snaps by position.
    expect(flingTarget('half', -0.2, T)).toBe('half');
    expect(flingTarget('half', 0.2, T)).toBe('half');
    // At exactly the threshold it still steps (boundary is inclusive).
    expect(flingTarget('peek', -T, T)).toBe('half');
  });
});

// ── Detent state → DOM/ARIA ──────────────────────────────────────────────────
describe('MobileSheet detents', () => {
  it('setDetent moves through peek/half/full and reflects in the DOM + ARIA', async () => {
    const detents: string[] = [];
    const flips: boolean[] = [];
    const { root, sheet } = await makeSheet({
      onDetentChange: (d: string) => detents.push(d),
      onExpandedChange: (e: boolean) => flips.push(e),
    });
    const body = root.find((e) => e.hasClass('olv-msheet-body'))!;
    const handle = root.find((e) => e.attrs['role'] !== 'tab' && e.tagName === 'button' && e.attrs['aria-expanded'] != null)!;

    // Starts collapsed at 'peek' (the default).
    expect(sheet.getDetent()).toBe('peek');
    expect(root.hasClass('olv-msheet--peek')).toBe(true);
    expect(root.dataset.detent).toBe('peek');

    // peek → half: expands, swaps the detent class, updates ARIA, flips expanded.
    sheet.setDetent('half');
    expect(sheet.getDetent()).toBe('half');
    expect(sheet.isExpanded()).toBe(true);
    expect(root.hasClass('olv-msheet--half')).toBe(true);
    expect(root.hasClass('olv-msheet--peek')).toBe(false);
    expect(root.hasClass('is-collapsed')).toBe(false);
    expect(body.hasClass('olv-hidden')).toBe(false);
    expect(handle.attrs['aria-expanded']).toBe('true');
    expect(root.dataset.detent).toBe('half');

    // half → full: the detent changes but the expanded boolean does NOT flip.
    sheet.setDetent('full');
    expect(root.hasClass('olv-msheet--full')).toBe(true);
    expect(root.hasClass('olv-msheet--half')).toBe(false);
    expect(sheet.isExpanded()).toBe(true);

    // full → peek: collapses again.
    sheet.setDetent('peek');
    expect(sheet.isExpanded()).toBe(false);
    expect(root.hasClass('is-collapsed')).toBe(true);
    expect(body.hasClass('olv-hidden')).toBe(true);
    expect(handle.attrs['aria-expanded']).toBe('false');

    // onDetentChange fires on every change; onExpandedChange only on the two
    // peek⇄expanded boundary crossings (not on half⇄full).
    expect(detents).toEqual(['half', 'full', 'peek']);
    expect(flips).toEqual([true, false]);
  });

  it('initialDetent starts the sheet at the given detent', async () => {
    const { sheet, root } = await makeSheet({ initialDetent: 'half' });
    expect(sheet.getDetent()).toBe('half');
    expect(sheet.isExpanded()).toBe(true);
    expect(root.hasClass('olv-msheet--half')).toBe(true);
    expect(root.hasClass('is-collapsed')).toBe(false);
  });

  it('setDetent is idempotent — no callbacks when the detent is unchanged', async () => {
    const detents: string[] = [];
    const flips: boolean[] = [];
    const { sheet } = await makeSheet({
      onDetentChange: (d: string) => detents.push(d),
      onExpandedChange: (e: boolean) => flips.push(e),
    });
    sheet.setDetent('peek'); // already at peek
    expect(detents).toEqual([]);
    expect(flips).toEqual([]);
  });

  it('toggleExpanded moves between the head and half height', async () => {
    const { sheet } = await makeSheet({ initialDetent: 'half' });
    // From an expanded detent a toggle collapses to peek…
    sheet.toggleExpanded();
    expect(sheet.getDetent()).toBe('peek');
    // …and from peek it opens to half, so the scene stays above the sheet.
    sheet.toggleExpanded();
    expect(sheet.getDetent()).toBe('half');
  });
});

/**
 * A run's result must not land below the fold.
 *
 * On a phone the Analyse panel lives in this sheet, and the sheet opens at
 * 'peek', which is just its head. A terrain run therefore finished with its verdict
 * scrolled out of sight under the parameters that asked for it, and with
 * nothing on screen saying the run had produced anything at all.
 */
describe('MobileSheet.revealResult', () => {
  it('opens a collapsed sheet to half on the result tab', async () => {
    const { sheet, tab } = await makeSheet({ initialTab: 'view', initialDetent: 'peek' });
    expect(sheet.revealResult('analyse', '.olv-analyse-assessment')).toBe(true);
    expect(sheet.getDetent()).toBe('half');
    expect(sheet.getActive()).toBe('analyse');
    expect(tab('analyse').attrs['aria-selected']).toBe('true');
  });

  it('leaves a sheet the user has already opened where they put it', async () => {
    const { sheet } = await makeSheet({ initialTab: 'view', initialDetent: 'full' });
    expect(sheet.revealResult('analyse', '.olv-analyse-assessment')).toBe(true);
    expect(sheet.getDetent()).toBe('full');
    expect(sheet.getActive()).toBe('analyse');
  });

  it('does nothing while the sheet is hidden, which is the desktop layout', async () => {
    const { sheet } = await makeSheet({ initialTab: 'view', initialDetent: 'peek' });
    sheet.setVisible(false);
    expect(sheet.revealResult('analyse', '.olv-analyse-assessment')).toBe(false);
    expect(sheet.getDetent()).toBe('peek');
    expect(sheet.getActive()).toBe('view');
  });
});
