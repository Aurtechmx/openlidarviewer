/**
 * sheetPreview.test.ts: an export dialog's preview. Export may save only the
 * page on screen, and only while it is of the current settings; a setting
 * that cannot make a sheet says why in place of the page; what a sheet
 * shortened is listed above it; while Export waits, a note beside it says
 * so unless a reason is shown; the phone tabs keep one form.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

const pane = vi.hoisted(() => ({
  fail: false, showFails: false, shown: [] as Uint8Array[], failed: [] as string[], said: [] as string[],
  /** What the newest pane was made with. */
  options: null as { onDrawFailed?: (e: unknown) => void } | null,
}));
vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<typeof import('../src/lazyChunks')>()),
  loadPdfPreviewPane: async () => {
    if (pane.fail) throw new Error('no renderer');
    const { FakeEl } = await import('./helpers/liveFakeDom');
    return {
      createPdfPreviewPane: (opts: { onDrawFailed?: (e: unknown) => void }) => {
        pane.options = opts;
        return {
          element: new FakeEl('div'),
          show: async (b: Uint8Array) => { if (pane.showFails) throw new Error('The PDF renderer could not start.'); pane.shown.push(b); },
          say: (t: string) => { pane.said.push(t); },
          fail: (t: string) => { pane.failed.push(t); },
          dispose: () => {},
        };
      },
    };
  },
}));

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { createSheetPreview, sameBytes, type SheetBuild } from '../src/ui/sheetPreview';

beforeAll(installLiveFakeDom);

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function settle(): Promise<void> { for (let i = 0; i < 10; i++) await tick(5); }

/** A form whose fields the preview can read, as a browser's querySelectorAll finds them. */
class FormEl extends FakeEl {
  override querySelectorAll(sel: string): FakeEl[] {
    if (sel !== 'input, select, textarea') return super.querySelectorAll(sel);
    return this.findAll((e) => e !== this && ['input', 'select', 'textarea'].includes(e.tagName));
  }
}

function make(build: () => Promise<SheetBuild | string>, form: FakeEl = new FakeEl('div')) {
  const changes: Array<SheetBuild | null> = [];
  const reasons: Array<string | null> = [];
  const pending: Array<string | null> = [];
  const p = createSheetPreview({
    settings: form as unknown as HTMLElement, name: 'Test sheet', build, delayMs: 5,
    onChange: () => changes.push(p.current()), onReason: (why) => reasons.push(why), onPending: (note) => pending.push(note),
  });
  return { p, form, changes, reasons, pending, root: p.element as unknown as FakeEl };
}

describe('createSheetPreview', () => {
  it('builds the first page as it opens and offers it for Export once it is shown', async () => {
    pane.shown.length = 0; pane.fail = false;
    const b: SheetBuild = { bytes: new Uint8Array([1, 2]), notes: [] };
    const { p } = make(async () => b);
    expect(p.current()).toBeNull();
    await settle();
    expect(pane.shown).toEqual([b.bytes]);
    expect(p.current()).toBe(b);
    expect(pane.said.at(-1)).toBe('This is the file Export saves.');
  });

  it('holds Export while a change is not yet shown, and offers the new page after', async () => {
    let n = 0;
    const { p } = make(async () => ({ bytes: new Uint8Array([++n]), notes: [] }));
    await settle();
    const first = p.current();
    p.changed();
    expect(p.current()).toBeNull();
    await settle();
    expect(p.current()).not.toBe(first);
    expect(p.current()!.bytes[0]).toBe(2);
  });

  it('drops a build that a newer change overtook', async () => {
    let n = 0;
    const slow: Array<() => void> = [];
    const { p } = make(() => new Promise((res) => { const k = ++n; slow.push(() => res({ bytes: new Uint8Array([k]), notes: [] })); }));
    await tick(10);
    p.changed();
    await tick(10);
    slow[0]!();
    await settle();
    expect(p.current()).toBeNull();
    slow[1]!();
    await settle();
    expect(p.current()!.bytes[0]).toBe(2);
  });

  it('builds one page at a time, and once more after it for the changes made meanwhile', async () => {
    let n = 0, running = 0, most = 0;
    const slow: Array<() => void> = [];
    const { p } = make(() => new Promise((res) => {
      const k = ++n;
      running++; most = Math.max(most, running);
      slow.push(() => { running--; res({ bytes: new Uint8Array([k]), notes: [] }); });
    }));
    await tick(10);
    expect(slow.length).toBe(1);
    for (let i = 0; i < 4; i++) { p.changed(); await tick(10); }
    expect(slow.length).toBe(1);
    slow[0]!();
    await settle();
    expect(slow.length).toBe(2);
    slow[1]!();
    await settle();
    expect(slow.length).toBe(2);
    expect(most).toBe(1);
    expect(p.current()!.bytes[0]).toBe(2);
  });

  it('says why in place of the page when the settings cannot make a sheet', async () => {
    pane.failed.length = 0;
    const { p } = make(async () => '“1,250” could be read two ways.');
    await settle();
    expect(p.current()).toBeNull();
    expect(pane.failed).toContain('“1,250” could be read two ways.');
  });

  it('says a refusal in its own words, and anything else plainly', async () => {
    pane.failed.length = 0;
    const refusal = Object.assign(new Error('The ground comparison changed while this page was made.'), { name: 'ProfileExportRefusal' });
    make(async () => { throw refusal; });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    make(async () => { throw new Error('boom'); });
    await settle();
    expect(pane.failed).toContain('The ground comparison changed while this page was made.');
    expect(pane.failed).toContain('The sheet could not be made with these settings, so there is nothing to export.');
  });

  it('lists what the sheet shortened above the page', async () => {
    const { root } = make(async () => ({ bytes: new Uint8Array([1]), notes: ['Title is shortened to fit: “A long…”'] }));
    await settle();
    const notes = root.querySelector('.olv-sp-notes')!;
    expect(notes.hidden).toBe(false);
    expect(notes.textContent).toContain('Title is shortened to fit');
  });

  it('without a renderer, Export still saves the sheet made from the settings, and says so beside Export', async () => {
    pane.fail = true;
    const b: SheetBuild = { bytes: new Uint8Array([9]), notes: [] };
    const { p, root, reasons } = make(async () => b);
    await settle();
    expect(p.current()).toBe(b);
    expect(root.querySelector('.olv-sp-loading')!.textContent).toContain('Export still saves the sheet');
    expect(reasons.at(-1)).toContain('Export still saves the sheet');
    pane.fail = false;
  });

  it('when the page cannot be drawn, Export saves the sheet built and says why beside Export', async () => {
    pane.fail = false; pane.failed.length = 0; pane.said.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    pane.showFails = true;
    const b: SheetBuild = { bytes: new Uint8Array([7]), notes: [] };
    const { p, reasons } = make(async () => b);
    await settle();
    pane.showFails = false;
    expect(p.current()).toBe(b);
    expect(pane.failed.at(-1)).toContain('Export still saves the sheet');
    expect(reasons.at(-1)).toContain('Export still saves the sheet');
    expect(pane.said).not.toContain('This is the file Export saves.');
    // The next build that draws clears the reason.
    p.changed();
    await settle();
    expect(reasons.at(-1)).toBeNull();
    expect(pane.said.at(-1)).toBe('This is the file Export saves.');
  });

  it('when a page shown while the Preview tab was hidden cannot be drawn once it opens, says so, and Export still saves it', async () => {
    pane.fail = false; pane.showFails = false; pane.failed.length = 0; pane.said.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const b: SheetBuild = { bytes: new Uint8Array([5]), notes: [] };
    const { p, reasons, changes } = make(async () => b);
    await settle();
    // The hidden pane took the page: Export is offered, and the line says it is the file.
    expect(p.current()).toBe(b);
    expect(pane.said.at(-1)).toBe('This is the file Export saves.');
    const offered = changes.length;
    // The Preview tab opens and the page cannot be drawn.
    pane.options!.onDrawFailed!(new Error('bad page'));
    expect(pane.failed.at(-1)).toContain('Export still saves the sheet');
    expect(pane.said.at(-1)).toBe('');
    expect(reasons.at(-1)).toContain('Export still saves the sheet');
    expect(p.current()).toBe(b);
    expect(changes.length).toBe(offered);
    // The next build that draws clears the reason.
    p.changed();
    await settle();
    expect(reasons.at(-1)).toBeNull();
    expect(pane.said.at(-1)).toBe('This is the file Export saves.');
  });

  it('says beside Export that the page is being made while Export waits, and clears it once the page is shown', async () => {
    pane.fail = false; pane.showFails = false;
    let n = 0;
    const { p, pending } = make(async () => ({ bytes: new Uint8Array([++n]), notes: [] }));
    await settle();
    expect(pending).toEqual(['Preparing the page…', null]);
    // A change greys Export out at once, and the line beside it says why.
    p.changed();
    expect(p.current()).toBeNull();
    expect(pending.at(-1)).toBe('Updating the page…');
    await settle();
    expect(p.current()!.bytes[0]).toBe(2);
    expect(pending.at(-1)).toBeNull();
  });

  it('a reason beside Export wins over the note, and the note returns once the reason is gone', async () => {
    pane.fail = false; pane.showFails = false;
    let why: string | null = '“1,250” could be read two ways.';
    const { p, pending, reasons } = make(async () => why ?? { bytes: new Uint8Array([1]), notes: [] });
    await settle();
    expect(reasons.at(-1)).toBe(why);
    expect(pending.at(-1)).toBeNull();
    // The reason still stands while the next change is built: no note beside it.
    const before = pending.length;
    p.changed();
    expect(pending.length).toBe(before);
    await settle();
    expect(pending.length).toBe(before);
    // Fixed: the reason goes, the note stands in while the page is drawn, then clears.
    why = null;
    p.changed();
    await settle();
    expect(reasons.at(-1)).toBeNull();
    expect(pending.slice(before)).toEqual(['Updating the page…', null]);
    expect(p.current()).not.toBeNull();
  });

  it('without a renderer, the reason beside Export is said in place of the note', async () => {
    pane.fail = true;
    const { p, pending, reasons } = make(async () => ({ bytes: new Uint8Array([3]), notes: [] }));
    await settle();
    expect(p.current()).not.toBeNull();
    expect(reasons.at(-1)).toContain('Export still saves the sheet');
    expect(pending.at(-1)).toBeNull();
    pane.fail = false;
  });

  it('a Remember box among the settings is not a setting: ticking it keeps the page and Export', async () => {
    pane.fail = false; pane.showFails = false;
    const form = new FormEl('div');
    const title = Object.assign(new FakeEl('input'), { type: 'text', value: 'Sheet' });
    const remember = Object.assign(new FakeEl('input'), { type: 'checkbox', checked: false });
    remember.dataset.spIgnore = '';
    form.append(title, remember);
    let n = 0;
    const build = vi.fn(async () => ({ bytes: new Uint8Array([++n]), notes: [] }));
    const { p } = make(build, form);
    await settle();
    const shown = p.current();
    expect(shown).not.toBeNull();
    remember.checked = true;
    form.fire('input');
    form.fire('change');
    expect(p.current()).toBe(shown);
    await settle();
    expect(build).toHaveBeenCalledTimes(1);
    // A setting still builds the sheet again.
    title.value = 'Sheet 2';
    form.fire('input');
    expect(p.current()).toBeNull();
    await settle();
    expect(build).toHaveBeenCalledTimes(2);
    expect(p.current()!.bytes[0]).toBe(2);
  });

  it('reads the settings when the page is made, so a field the dialog fills after it opens is not a change', async () => {
    pane.fail = false; pane.showFails = false;
    const form = new FormEl('div');
    const title = Object.assign(new FakeEl('input'), { type: 'text', value: '' });
    const remember = Object.assign(new FakeEl('input'), { type: 'checkbox', checked: false });
    remember.dataset.spIgnore = '';
    form.append(title, remember);
    const build = vi.fn(async () => ({ bytes: new Uint8Array([1]), notes: [] }));
    const { p } = make(build, form);
    // The dialog fills a field after it is made, before its first page.
    title.value = 'Site survey';
    await settle();
    const shown = p.current();
    expect(shown).not.toBeNull();
    remember.checked = true;
    form.fire('input');
    form.fire('change');
    expect(p.current()).toBe(shown);
    await settle();
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('reads a field the dialog adds after it opens as it stands, and rebuilds when that field is edited', async () => {
    pane.fail = false; pane.showFails = false;
    const form = new FormEl('div');
    const title = Object.assign(new FakeEl('input'), { type: 'text', value: 'Sheet' });
    const remember = Object.assign(new FakeEl('input'), { type: 'checkbox', checked: false });
    remember.dataset.spIgnore = '';
    form.append(title, remember);
    const build = vi.fn(async () => ({ bytes: new Uint8Array([1]), notes: [] }));
    const { p } = make(build, form);
    await settle();
    const shown = p.current();
    // A field that loads late, holding a setting already in force.
    const language = Object.assign(new FakeEl('select'), { value: 'en' });
    form.append(language);
    remember.checked = true;
    form.fire('input', { target: remember });
    form.fire('change', { target: remember });
    expect(p.current()).toBe(shown);
    await settle();
    expect(build).toHaveBeenCalledTimes(1);
    // Choosing in it is a change.
    language.value = 'es';
    form.fire('change', { target: language });
    expect(p.current()).toBeNull();
    await settle();
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('keeps one form under the Settings and Preview tabs', async () => {
    const { p, form, root } = make(async () => ({ bytes: new Uint8Array([1]), notes: [] }));
    const tabs = root.findAll((e) => e.hasClass('olv-sp-tab'));
    expect(tabs.map((t) => t.textContent)).toEqual(['Settings', 'Preview']);
    expect(root.dataset.tab).toBe('settings');
    tabs[1]!.fire('click');
    expect(root.dataset.tab).toBe('preview');
    expect(tabs[1]!.attrs['aria-selected']).toBe('true');
    tabs[0]!.fire('click');
    expect(root.find((e) => e === form)).toBe(form);
    p.showPreview();
    expect(root.dataset.tab).toBe('preview');
  });

  it('stops building once disposed', async () => {
    const build = vi.fn(async () => ({ bytes: new Uint8Array([1]), notes: [] }));
    const { p, pending } = make(build);
    p.dispose();
    await settle();
    p.changed();
    await settle();
    expect(build).not.toHaveBeenCalled();
    expect(pending).toEqual([]);
  });
});

describe('sameBytes', () => {
  it('is true only for the same file', () => {
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(sameBytes(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});
