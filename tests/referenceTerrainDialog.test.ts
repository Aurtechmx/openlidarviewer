/**
 * referenceTerrainDialog.test.ts: the file, Compare and Cancel handlers of the
 * reference terrain dialog over a small element stand-in. Focus and layout are
 * checked in the browser (tests/e2e/referenceTerrain.spec.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEl } from './helpers/liveFakeDom';
import { metres, openReferenceTerrainDialog, type ReferencePreview, type ReferenceRunResult, type ReferenceTerrainDialogDeps } from '../src/ui/referenceTerrainDialog';
import type { ReferenceDifference } from '../src/terrain/change/referenceComparison';

vi.mock('../src/ui/Modal', () => ({
  openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
    modal = { body: o.body as FakeEl, footer: o.footer as FakeEl };
    let closed = false;
    const card = new FakeEl('div');
    card.className = 'olv-modal';
    card.append(modal.body, modal.footer);
    return { element: card, close: () => { if (closed) return; closed = true; o.onClose?.(); } };
  },
}));
let modal: { body: FakeEl; footer: FakeEl };

const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const none = { cells: 0, mean: null, lowest: null, highest: null, meanAbsolute: null, largestAbsolute: null };
const figures = { cells: 3, mean: 1, lowest: -0.0001, highest: 3, meanAbsolute: 1.25, largestAbsolute: 3 };
const ready = (o: Partial<ReferenceDifference> = {}, save: (dropped: AbortSignal) => Promise<string> = async () => 'ridge-minus-ref.zip'): ReferenceRunResult => ({
  save,
  state: 'ready', name: 'ref.tif',
  value: { cells: 5, compared: 3, missingInTerrain: 1, missingInReference: 1, missingInBoth: 0, all: figures, measured: figures, interpolated: none, ...o } as ReferenceDifference,
  reference: { source: { name: 'ref.tif', byteLength: 9, lastModified: 1, prj: null, sha256: 'c'.repeat(64) }, window: { col: 0, row: 0, width: 5, height: 1 }, provenance: { format: 'geotiff', sampleType: 'float32', scale: 1, offset: 0, cellsWithHeight: 4, absentCells: 0 } } as never,
});
const never: ReferencePreview['run'] = () => new Promise(() => {});
const previewOf = (o: Partial<ReferencePreview> = {}): ReferencePreview => ({
  name: 'ref.tif', facts: [['Format', 'GeoTIFF']], notes: ['A note.'], asksMissing: false, reads: [{ id: 'whole', label: 'The whole file', refusal: null }],
  issues: (c) => (c.surface === null ? [{ code: 'surface.undeclared', label: 'Surface', detail: 'State what the heights show.' }] : []),
  run: never, ...o,
});

const FULL = { basis: 'Terrain built from: 500 of 500 points (full read).', limited: false };
function open(preview: ReferenceTerrainDialogDeps['preview'], terrain: ReferenceTerrainDialogDeps['terrain'] = FULL) {
  let changed = (): void => {};
  const unwatch = vi.fn();
  const handle = openReferenceTerrainDialog({ scanLabel: 'ridge.laz', terrain, preview, onTerrainChange: (f) => { changed = f; return unwatch; } });
  const button = (text: string): FakeEl => modal.footer.find((e) => e.tagName === 'button' && e.textContent === text)!;
  const labelled = (label: string) => modal.body.find((e) => e.attrs['aria-label'] === label)! as FakeEl & { value: string; hidden: boolean };
  const input = modal.body.find((e) => e.type === 'file')! as FakeEl & { files?: unknown[]; value?: string; click?: () => void };
  return {
    handle, unwatch, input, labelled, changed: () => changed(), run: button('Compare'), cancel: button('Cancel reading'),
    pick: modal.body.find((e) => e.tagName === 'button' && /Choose an elevation raster/.test(e.textContent))!,
    status: () => labelled('Reference terrain status').textContent,
    blocks: () => labelled('What blocks the comparison').textContent,
    text: () => modal.body.textContent,
    why: () => modal.footer.find((e) => e.className === 'olv-reference-why')!.textContent,
    choose: async (...names: string[]) => { input.files = names.map((name) => ({ name })); input.fire('change'); await settle(); },
    set: (label: string, value: string) => { const s = labelled(label); s.value = value; s.fire('change'); },
    drop: async (type: string, names: string[]) => {
      const ev = { preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { files: names.map((name) => ({ name })) } };
      modal.body.closest('.olv-modal')!.fire(type, ev);
      await settle();
      return [ev.preventDefault.mock.calls.length, ev.stopPropagation.mock.calls.length];
    },
  };
}
const SURFACE = 'What the heights of the file show';
const MISSING = 'How the file marks a cell with no height';
const READ = 'What to read';

beforeEach(() => {
  const body = new FakeEl('body');
  const make = (tag: string): FakeEl => new FakeEl(tag);
  vi.stubGlobal('document', { createElement: make, createElementNS: (_: string, tag: string) => make(tag), activeElement: null, body });
  vi.stubGlobal('HTMLInputElement', { [Symbol.hasInstance]: (e: FakeEl) => e.tagName === 'input' });
  vi.stubGlobal('HTMLButtonElement', class {});
  vi.stubGlobal('HTMLAnchorElement', class {});
});

describe('metres', () => {
  it('has three decimals, no sign on a zero, and a word for none', () => {
    expect([1.23456, -0.0001, 0, -2, null].map(metres)).toEqual(['1.235 m', '0.000 m', '0.000 m', '-2.000 m', 'None']);
  });
});

describe('the reference terrain dialog', () => {
  it('starts with no file, and each disabled button says why', () => {
    const d = open(async () => previewOf());
    expect(d.status()).toBe('No file chosen.');
    expect([d.run.disabled, d.run.title]).toEqual([true, 'Choose an elevation raster first.']);
    expect([d.cancel.disabled, d.cancel.title]).toEqual([true, 'Nothing is being read.']);
  });

  it('states what blocks until the surface is stated, and reads no height before Compare', async () => {
    const run = vi.fn(never);
    const d = open(async () => previewOf({ run }));
    await d.choose('ref.tif');
    expect(d.status()).toBe('ref.tif is ready. No height has been read yet.');
    expect(d.text()).toContain('A note.');
    expect(d.blocks()).toContain('State what the heights show.');
    expect([d.run.disabled, d.run.title]).toEqual([true, 'State what the heights show.']);
    d.set(SURFACE, 'dtm');
    expect([d.run.disabled, d.blocks()]).toEqual([false, '']);
    expect(run).not.toHaveBeenCalled();
    d.run.fire('click');
    expect(run.mock.calls[0]![0]).toEqual({ surface: 'dtm', missing: null, read: 'whole' });
    expect([d.run.disabled, d.cancel.disabled, d.pick.disabled]).toEqual([true, false, true]);
  });

  it('shows the figures with their denominators and what they do not say', async () => {
    const d = open(async () => previewOf({ run: async () => ready() }));
    await d.choose('ref.tif');
    d.set(SURFACE, 'dtm');
    d.run.fire('click');
    await settle();
    expect(d.status()).toBe('ref.tif is compared: mean difference 1.000 m over 3 of 5 shared cells.');
    const text = d.text();
    for (const part of ['Terrain minus ref.tif.', 'of the compared cells, in metres', '1.250', '3 (60.0 %)', '1 (20.0 %)', '0.000', 'None', 'its support is unknown', 'not an accuracy figure', 'c'.repeat(64)]) expect(text).toContain(part);
    d.set(SURFACE, '');
    expect(d.status()).toBe('A choice changed. Press Compare for its figures.');
    expect(d.text()).not.toContain('60.0 %');
  });

  describe('saving the difference', () => {
    const saveOf = (): FakeEl | null => modal.body.find((e) => e.tagName === 'button' && e.textContent === 'Save difference (ZIP)') ?? null;
    async function compared(save: (dropped: AbortSignal) => Promise<string>, o: Partial<ReferenceDifference> = {}) {
      const d = open(async () => previewOf({ issues: () => [], run: async () => ready(o, save) }));
      await d.choose('ref.tif');
      expect(saveOf()).toBeNull();
      d.run.fire('click');
      await settle();
      return d;
    }

    it('names the file saved, or says why nothing was, and can be pressed again', async () => {
      let answer = async (): Promise<string> => 'ridge-minus-ref.zip';
      const d = await compared(() => answer());
      saveOf()!.fire('click');
      expect([d.status(), saveOf()!.disabled]).toEqual(['Saving the difference.', true]);
      await settle();
      expect([d.status(), saveOf()!.disabled]).toEqual(['Saved ridge-minus-ref.zip.', false]);
      answer = async () => { throw new Error('No room.'); };
      saveOf()!.fire('click');
      await settle();
      expect([d.status(), saveOf()!.disabled]).toEqual(['The difference was not saved: No room.', false]);
    });

    it('is not offered when no cell was compared', async () => {
      await compared(async () => 'x.zip', { compared: 0, all: none, measured: none });
      expect(saveOf()).toBeNull();
    });

    it.each([
      ['a choice changes', (d: ReturnType<typeof open>) => d.set(SURFACE, 'dtm'), 'A choice changed. Press Compare for its figures.'],
      ['the terrain changes', (d: ReturnType<typeof open>) => d.changed(), 'The terrain on screen changed, so nothing is shown for it here. Close this dialog and open it again.'],
    ] as const)('ends with the figures when %s', async (_what, act, status) => {
      let signal: AbortSignal | null = null;
      let finish!: (name: string) => void;
      const d = await compared((s) => { signal = s; return new Promise((r) => { finish = r; }); });
      saveOf()!.fire('click');
      act(d);
      expect([signal!.aborted, saveOf()]).toEqual([true, null]);
      finish('late.zip');
      await settle();
      expect(d.status()).toBe(status);
    });
  });

  it('names what is open beside Compare, and nothing once it can be pressed', async () => {
    const issues: ReferencePreview['issues'] = (c) => [
      ...(c.surface === null ? [{ code: 'surface.undeclared' as const, label: 'Surface', detail: 'State what the heights show.' }] : []),
      { code: 'vertical.unverified' as const, label: 'Height unit', detail: 'a' }, { code: 'vertical.unverified' as const, label: 'Height unit', detail: 'b' },
    ];
    let open1 = issues;
    const d = open(async () => previewOf({ issues: (c) => open1(c) }));
    expect(d.why()).toBe('');
    await d.choose('ref.tif');
    expect(d.why()).toBe('Compare waits for: Surface, Height unit. The reasons are listed above.');
    open1 = () => [];
    d.set(SURFACE, 'dtm');
    expect([d.why(), d.run.disabled]).toEqual(['', false]);
  });

  it('says what the terrain was built from with the figures, and before them when it is not the whole scan', async () => {
    const run = async (terrain: ReferenceTerrainDialogDeps['terrain']) => {
      const d = open(async () => previewOf({ issues: () => [], run: async () => ready() }), terrain);
      const before = d.text();
      await d.choose('ref.tif');
      d.run.fire('click');
      await settle();
      return [before.includes(terrain.basis), d.labelled('Difference').textContent.includes(terrain.basis)];
    };
    expect(await run(FULL)).toEqual([false, true]);
    expect(await run({ basis: 'Terrain built from: 300 of 9,000 points.', limited: true })).toEqual([true, true]);
  });

  it('says when no shared cell has a height in both', async () => {
    const d = open(async () => previewOf({ run: async () => ready({ compared: 0, all: none, measured: none }) }));
    await d.choose('ref.tif');
    d.set(SURFACE, 'dtm');
    d.run.fire('click');
    await settle();
    expect(d.status()).toBe('ref.tif was read. No shared cell has a height in both grids.');
  });

  it('asks how a missing cell is marked only when the file does not say', async () => {
    const run = vi.fn(never);
    const d = open(async () => previewOf({ asksMissing: true, run, issues: (c) => (c.missing === null ? [{ code: 'missing.undeclared', label: 'Missing', detail: 'State it.' }] : []) }));
    await d.choose('ref.asc');
    expect(d.run.disabled).toBe(true);
    d.set(MISSING, 'default');
    d.run.fire('click');
    expect(run.mock.calls[0]![0]).toMatchObject({ missing: 'default' });
  });

  it('does not choose a part of the file by itself', async () => {
    const run = vi.fn(never);
    const d = open(async () => previewOf({ issues: () => [], run, reads: [{ id: 'whole', label: 'The whole file', refusal: 'It is too large.' }, { id: 'crop', label: 'Only the part', refusal: null }] }));
    await d.choose('ref.tif');
    expect(d.text()).toContain('The whole file: It is too large.');
    expect([d.run.disabled, d.run.title]).toEqual([true, 'Choose what to read above.']);
    d.set(READ, 'crop');
    d.run.fire('click');
    expect(run.mock.calls[0]![0]).toMatchObject({ read: 'crop' });
  });

  it('a refused file and one that could not be read leave nothing to compare', async () => {
    let answer: Promise<{ refusal: string }> = Promise.resolve({ refusal: 'It has 3 bands.' });
    const d = open(() => answer);
    await d.choose('photo.tif');
    expect(d.status()).toBe('photo.tif was not used. It has 3 bands.');
    expect(d.run.disabled).toBe(true);
    answer = Promise.reject(new Error('x'));
    await d.choose('b.tif');
    expect(d.status()).toBe('b.tif could not be read.');
  });

  it('drops the answer of an earlier file', async () => {
    const answers: Array<(p: ReferencePreview) => void> = [];
    const signals: AbortSignal[] = [];
    const d = open((_f, signal) => { signals.push(signal); return new Promise((r) => answers.push(r)); });
    await d.choose('a.tif');
    await d.choose('b.tif');
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
    answers[1]!(previewOf({ name: 'b.tif' }));
    await settle();
    answers[0]!(previewOf({ name: 'a.tif' }));
    await settle();
    expect(d.status()).toBe('b.tif is ready. No height has been read yet.');
  });

  it('cancels a read of what the file states, and a comparison', async () => {
    let answer: Promise<ReferencePreview> = new Promise(() => {});
    const d = open(() => answer);
    await d.choose('a.tif');
    d.cancel.fire('click');
    expect(d.status()).toBe('Cancelled. No file is open here.');
    answer = Promise.resolve(previewOf({
      issues: () => [],
      run: (_c, signal) => new Promise((r) => signal.addEventListener('abort', () => r({ state: 'cancelled', message: 'Cancelled. Nothing was compared.' }))),
    }));
    await d.choose('a.tif');
    d.run.fire('click');
    d.cancel.fire('click');
    expect(d.status()).toBe('Cancelling.');
    await settle();
    expect(d.status()).toBe('Cancelled. Nothing was compared.');
    expect([d.run.disabled, d.cancel.disabled]).toEqual([false, true]);
  });

  it('shows a failure and can be run again', async () => {
    const d = open(async () => previewOf({ issues: () => [], run: async () => { throw new Error('boom'); } }));
    await d.choose('a.tif');
    d.run.fire('click');
    await settle();
    expect([d.status(), d.run.disabled]).toEqual(['The comparison stopped: boom', false]);
  });

  it('a new terrain ends it', async () => {
    let signal: AbortSignal | null = null;
    let finish!: (r: ReferenceRunResult) => void;
    const d = open(async () => previewOf({ issues: () => [], run: (_c, s) => { signal = s; return new Promise((r) => { finish = r; }); } }));
    await d.choose('a.tif');
    d.run.fire('click');
    d.changed();
    expect(signal!.aborted).toBe(true);
    finish(ready());
    await settle();
    expect(d.status()).toBe('The terrain on screen changed, so nothing is shown for it here. Close this dialog and open it again.');
    expect([d.run.disabled, d.pick.disabled, d.pick.title]).toEqual([true, true, 'Close this dialog and open it again.']);
    expect(d.text()).not.toContain('60.0 %');
  });

  it('closing aborts the read and stops watching the terrain', async () => {
    let signal: AbortSignal | null = null;
    const d = open(async () => previewOf({ issues: () => [], run: (_c, s) => { signal = s; return never(_c, s, () => {}); } }));
    await d.choose('a.tif');
    d.run.fire('click');
    d.handle.close();
    expect(signal!.aborted).toBe(true);
    expect(d.unwatch).toHaveBeenCalledTimes(1);
  });

  it('a file dropped on it stays in it', async () => {
    const names: string[][] = [];
    const d = open(async (files) => { names.push(files.map((f) => f.name)); return previewOf(); });
    expect(await d.drop('dragover', [])).toEqual([1, 1]);
    expect(await d.drop('drop', ['a.asc', 'a.prj'])).toEqual([1, 1]);
    expect(names).toEqual([['a.asc', 'a.prj']]);
  });
});
