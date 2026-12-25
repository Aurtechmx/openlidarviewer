/**
 * reportSeriesDialog.test.ts: choosing and ordering the items of a report
 * series, the pages made of the current choice only, and what Export PDF writes.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ modals: [] as Array<{ body: unknown; footer: unknown; close: () => void }> }));
vi.mock('../src/ui/Modal', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return {
    openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
      const m = { body: o.body, footer: o.footer, close: () => o.onClose?.() };
      h.modals.push(m);
      return { element: new FakeEl('div'), close: m.close };
    },
  };
});
vi.mock('../src/lazyChunks', async (orig) => (await import('./helpers/mapSheetDialogHarness')).lazyChunksWithoutPreview(orig as never));

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import type { ReportSeriesMade } from '../src/render/measure/mapSheetSeriesPdf';
import type { SeriesPlan } from '../src/terrain/contour/mapSheetSeriesPlan';
import { openReportSeriesDialog, type ReportSeriesDialogDeps, type SeriesBuildHooks, type SeriesChoices, type SeriesDialogItem } from '../src/ui/reportSeriesDialog';

beforeAll(() => installLiveFakeDom());
beforeEach(() => { h.modals.length = 0; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type Control = FakeEl & { checked: boolean; value: string };

const PLAN = { value: 'plan', label: 'Map in plan, to scale' };
const CAMERA = { value: 'camera', label: 'View when it was placed' };
const item = (id: string, over: Partial<SeriesDialogItem> = {}): SeriesDialogItem => ({
  id, title: `Item ${id}`, kind: 'finding', displays: [PLAN, CAMERA], unavailable: null, note: true, position: true, attachments: 0, ...over,
});
const planOf = (ids: readonly string[], over: Partial<SeriesPlan> = {}): SeriesPlan => ({
  items: ids.map((id) => ({ id, title: `Item ${id}`, display: 'plan', denominator: 500, annexPages: 0, annexPage: null, disclosures: ['evidence', 'coverage'] })),
  pages: ids.map((_, i) => ({ number: i + 1, total: ids.length, kind: 'item', item: i, part: 1, of: 1 })),
  exceptions: [], revisedDenominator: 500, estimatedBytes: 40 * 1024 * 1024, ...over,
});

interface Call { readonly choices: SeriesChoices; readonly hooks: SeriesBuildHooks; readonly finish: (made: ReportSeriesMade) => void }

function open(items: readonly SeriesDialogItem[], over: Partial<ReportSeriesDialogDeps> = {}, held = false) {
  const calls: Call[] = [];
  const saved: Array<{ bytes: Uint8Array; title: string }> = [];
  let changed: (why: string) => void = () => {};
  const unwatch = vi.fn();
  openReportSeriesDialog({
    scanLabel: 'site.laz', items, notes: [], methodPage: null,
    build: (choices, hooks) => new Promise((resolve) => {
      calls.push({ choices, hooks, finish: resolve });
      const n = calls.length;
      if (!held) resolve(choices.items.length > 0
        ? { state: 'ready', notes: [], bytes: new Uint8Array([n]), plan: planOf(choices.items.map((i) => i.id)) }
        : { state: 'refused', code: 'selection.empty', detail: 'Choose at least one item.' });
    }),
    save: (bytes, title) => { saved.push({ bytes, title }); return { name: 'series.pdf' }; },
    onScanChange: (fn) => { changed = fn; return unwatch; },
    ...over,
  });
  const m = h.modals.at(-1)!;
  const body = m.body as FakeEl, footer = m.footer as FakeEl;
  const settings = body.find((e) => e.hasClass('olv-series-dialog'))!;
  const list = body.find((e) => e.hasClass('olv-series-items'))!;
  const named = (label: string): Control => settings.find((e) => e.attrs['aria-label'] === label) as Control;
  return {
    calls, saved, body, settings, unwatch, close: m.close, named,
    lose: (why: string) => changed(why),
    rows: () => list.children.map((li) => ({
      box: li.find((e) => e.type === 'checkbox' || e.tagName === 'input') as Control,
      show: li.find((e) => e.tagName === 'select') as Control | undefined,
      up: li.findAll((e) => e.hasClass('olv-series-move'))[0]!, down: li.findAll((e) => e.hasClass('olv-series-move'))[1]!,
      text: li.textContent,
    })),
    tick: (label: string): Control => settings.find((e) => e.hasClass('olv-series-check') && e.textContent.includes(label))!.find((e) => e.tagName === 'input') as Control,
    button: (text: string) => [...footer.findAll((e) => e.tagName === 'button'), ...settings.findAll((e) => e.tagName === 'button')].find((e) => e.ownText === text)!,
    says: (cls: string) => (footer.find((e) => e.hasClass(cls)) ?? settings.find((e) => e.hasClass(cls)))!.textContent,
    edit: () => settings.fire('change'),
    settle: () => vi.advanceTimersByTimeAsync(700),
  };
}

describe('the items of a report series', () => {
  it('chooses every item that can have a page and gives the reason for the others', async () => {
    const d = open([item('a'), item('b', { displays: [], unavailable: 'It has no recorded view.' }), item('c')]);
    await d.settle();
    expect(d.rows().map((r) => [r.box.checked, r.box.disabled])).toEqual([[true, false], [false, true], [true, false]]);
    expect(d.rows()[1]!.text).toContain('It has no recorded view.');
    expect(d.calls.at(-1)!.choices.items).toEqual([{ id: 'a', display: 'plan' }, { id: 'c', display: 'plan' }]);
  });

  it('holds 50 items and says why a 51st cannot be chosen', async () => {
    const d = open(Array.from({ length: 53 }, (_, i) => item(String(i))));
    await d.settle();
    expect(d.calls.at(-1)!.choices.items).toHaveLength(50);
    expect(d.says('olv-series-count')).toBe('50 of 53 items chosen. One PDF holds up to 50.');
    const last = d.rows()[52]!;
    expect(last.box.disabled).toBe(true);
    expect(last.text).toContain('50 items are chosen. Clear one to choose this one.');
    d.rows()[0]!.box.checked = false;
    d.edit();
    expect(d.rows()[52]!.box.disabled).toBe(false);
  });

  it('moves an item, keeps the focus on its button and makes the pages in the new order', async () => {
    const d = open([item('a'), item('b'), item('c')]);
    await d.settle();
    expect(d.rows()[0]!.up.disabled).toBe(true);
    expect(d.rows()[0]!.up.attrs['aria-label']).toBe('Item a is already first');
    const { down } = d.rows()[0]!;
    down.fire('click');
    expect(down.focused).toBe(true);
    expect(d.says('olv-series-moved')).toBe('Item a is number 2 of 3.');
    await d.settle();
    expect(d.calls.at(-1)!.choices.items.map((i) => i.id)).toEqual(['b', 'a', 'c']);
    d.rows()[1]!.down.fire('click');
    // The last row has nowhere further to go, so the focus goes to its other button.
    expect(d.rows()[2]!.up.focused).toBe(true);
  });

  it('prints each item as the page chosen for it', async () => {
    const d = open([item('a'), item('b', { displays: [CAMERA] })]);
    await d.settle();
    expect(d.rows()[1]!.show).toBeUndefined();
    d.rows()[0]!.show!.value = 'camera';
    d.edit();
    await d.settle();
    expect(d.calls.at(-1)!.choices.items).toEqual([{ id: 'a', display: 'camera' }, { id: 'b', display: 'camera' }]);
  });
});

describe('what the pages include', () => {
  it('leaves coordinates and dates out until they are ticked, and names the attached files as not printed', async () => {
    const d = open([item('a', { attachments: 2 }), item('b', { attachments: 1 })]);
    await d.settle();
    expect(d.calls[0]!.choices).toMatchObject({ notes: true, coordinates: false, dates: false, methodPage: false });
    expect(d.says('olv-series-included')).toContain('Coordinates are left out. A map or a picture can still show where a place is.');
    expect(d.says('olv-series-included')).toContain('3 attached files are not printed.');
    for (const label of ['Coordinates', 'Dates']) d.tick(label).checked = true;
    d.edit();
    await d.settle();
    expect(d.calls.at(-1)!.choices).toMatchObject({ coordinates: true, dates: true });
    expect(d.says('olv-series-included')).toContain('Coordinates are printed.');
  });

  it('gives the reason the terrain page cannot be added', () => {
    const d = open([item('a')], { methodPage: 'Maps in plan need a current terrain result.' });
    expect(d.tick('Method and accuracy page').disabled).toBe(true);
    expect(d.settings.textContent).toContain('Maps in plan need a current terrain result.');
  });
});

describe('the scale of the maps', () => {
  it('reads a set scale with or without thousands marks and refuses anything else', async () => {
    const d = open([item('a')]);
    const scale = d.named('Map scale'), ratio = d.named('Set scale, the number after 1:');
    scale.value = 'fixed';
    for (const [typed, n] of [['1000', 1000], ['1,000', 1000], ['1.000', 1000], ['1:2 500', 2500], ['12.5', Number.NaN], ['', Number.NaN], ['abc', Number.NaN]] as const) {
      ratio.value = typed;
      d.edit();
      await d.settle();
      expect(d.calls.at(-1)!.choices.policy, typed).toEqual({ kind: 'fixed', denominator: n });
    }
  });

  it('names each map that does not fit at the set scale and offers one that fits every map', async () => {
    const d = open([item('a'), item('b')], {}, true);
    d.named('Map scale').value = 'fixed';
    await d.settle();
    d.calls[0]!.finish({ state: 'ready', notes: [], bytes: new Uint8Array([1]), plan: planOf(['a', 'b'], { exceptions: [{ id: 'b', title: 'Item b', denominator: 1000 }], revisedDenominator: 1000 }) });
    await d.settle();
    expect(d.says('olv-series-scale-note')).toBe('Not at the set scale: Item b at 1:1,000.');
    d.button('Use 1:1,000 for every map').fire('click');
    await d.settle();
    expect(d.calls.at(-1)!.choices.policy).toEqual({ kind: 'fixed', denominator: 1000 });
  });
});

describe('making and saving the pages', () => {
  it('states the pages and the memory, and saves exactly the file previewed', async () => {
    const d = open([item('a'), item('b')]);
    expect(d.button('Export PDF').disabled).toBe(true);
    await d.settle();
    expect(d.says('olv-series-status')).toBe('2 pages for 2 items, about 40 MiB of memory to make.');
    expect(d.button('Export PDF').disabled).toBe(false);
    d.button('Export PDF').fire('click');
    expect(d.saved).toEqual([{ bytes: new Uint8Array([d.calls.length]), title: 'Report series' }]);
    expect(d.says('olv-series-status')).toBe('Saved series.pdf, 2 pages.');
  });

  it('lists beside the pages what they could not print as written, until the choice changes', async () => {
    const said = '"Мост" holds characters the PDF font does not have, printed as "?": М, о, с, т.';
    const d = open([item('a'), item('b')], {}, true);
    await d.settle();
    d.calls[0]!.finish({ state: 'ready', notes: [said], bytes: new Uint8Array([1]), plan: planOf(['a', 'b']) });
    await d.settle();
    const notes = d.body.find((e) => e.hasClass('olv-sp-notes'))!;
    expect(notes.textContent).toBe(said);
    d.edit();
    await d.settle();
    d.calls[1]!.finish({ state: 'ready', notes: [], bytes: new Uint8Array([2]), plan: planOf(['a']) });
    await d.settle();
    expect(notes.textContent).toBe('');
  });

  it('stops a build whose choice changed and never offers its file', async () => {
    const d = open([item('a')], {}, true);
    await d.settle();
    d.tick('Dates').checked = true;
    d.edit();
    expect(d.calls[0]!.hooks.signal.aborted).toBe(true);
    expect(d.button('Export PDF').disabled).toBe(true);
    d.calls[0]!.finish({ state: 'ready', notes: [], bytes: new Uint8Array([99]), plan: planOf(['a']) });
    await d.settle();
    expect(d.calls).toHaveLength(2);
    expect(d.button('Export PDF').disabled).toBe(true);
    d.calls[1]!.finish({ state: 'ready', notes: [], bytes: new Uint8Array([2]), plan: planOf(['a']) });
    await d.settle();
    d.button('Export PDF').fire('click');
    expect(d.saved.map((s) => [...s.bytes])).toEqual([[2]]);
  });

  it('stops on request without a file, and makes the pages again on request', async () => {
    const d = open([item('a')], {}, true);
    await d.settle();
    d.calls[0]!.hooks.onPage(1, 3);
    expect(d.says('olv-series-status')).toBe('Page 1 of 3 is made.');
    d.button('Stop').fire('click');
    expect(d.calls[0]!.hooks.signal.aborted).toBe(true);
    d.calls[0]!.finish({ state: 'cancelled', code: 'series.cancelled', detail: 'The series was cancelled. No file was made.' });
    await d.settle();
    expect(d.says('olv-series-reason')).toBe('Stopped. Press Make pages to go on.');
    expect(d.button('Export PDF').disabled).toBe(true);
    expect(d.saved).toEqual([]);
    d.button('Make pages').fire('click');
    await d.settle();
    expect(d.calls).toHaveLength(2);
  });

  it('shows why no pages can be made and keeps Save off', async () => {
    const d = open([item('a')], { build: async () => ({ state: 'refused', code: 'budget.exceeded', detail: 'Choose 12 items or fewer.' }) });
    await d.settle();
    expect(d.says('olv-series-reason')).toBe('Choose 12 items or fewer.');
    expect(d.button('Export PDF').title).toBe('There are no pages of the current choice yet.');
  });

  it('stops the pages and writes nothing when it is closed during a build', async () => {
    const d = open([item('a')], {}, true);
    await d.settle();
    d.close();
    expect(d.calls[0]!.hooks.signal.aborted).toBe(true);
    expect(d.unwatch).toHaveBeenCalled();
    d.calls[0]!.finish({ state: 'ready', notes: [], bytes: new Uint8Array([1]), plan: planOf(['a']) });
    await d.settle();
    expect(d.saved).toEqual([]);
    expect(d.calls).toHaveLength(1);
  });

  it('drops the pages when the scan changes, and says why', async () => {
    const d = open([item('a')]);
    await d.settle();
    d.lose('The scan changed.');
    expect(d.button('Export PDF').disabled).toBe(true);
    expect(d.button('Export PDF').title).toBe('The scan changed.');
    await d.settle();
    expect(d.says('olv-series-reason')).toBe('The scan changed.');
    expect(d.rows()[0]!.box.disabled).toBe(true);
    expect(d.calls).toHaveLength(1);
  });

  it('shows the reason when the file cannot be written', async () => {
    const d = open([item('a')], { save: () => ({ refused: 'The terrain changed.' }) });
    await d.settle();
    d.button('Export PDF').fire('click');
    expect(d.says('olv-series-status')).toBe('The terrain changed.');
  });
});
