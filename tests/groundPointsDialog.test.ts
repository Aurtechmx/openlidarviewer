/**
 * groundPointsDialog.test.ts: footprint fields, the selection summary, the
 * note on the coordinate system and a save that is cancelled or changed.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { FakeEl } from './helpers/liveFakeDom';
import { installFakeDom, uninstallFakeDom, type FakeEl as PanelEl } from './support/measurePanelDom';
import { footprintOf, openGroundPointsDialog, selectionSummary } from '../src/ui/groundPointsDialog';
import type { GroundSelection } from '../src/terrain/export/groundPointsExport';

interface Opened { body: unknown; footer?: unknown; onClose?: () => void }
const opened = vi.hoisted(() => [] as Opened[]);
const closed = vi.hoisted(() => vi.fn());
vi.mock('../src/ui/Modal', () => ({
  openModal: (o: Opened) => { opened.push(o); return { element: null, close: () => { closed(); o.onClose?.(); } }; },
}));
afterEach(() => { vi.unstubAllGlobals(); opened.length = 0; closed.mockClear(); });

describe('ground points dialog', () => {
  it('reads all four footprint fields, none, or refuses a partial or inverted rectangle', () => {
    expect(footprintOf(['', ' ', '', ''])).toBeNull();
    expect(footprintOf(['500000', '4100000', '500010.5', '4100008'])).toEqual({ minX: 500000, minY: 4100000, maxX: 500010.5, maxY: 4100008 });
    expect(footprintOf(['500000', '', '500010', '4100008'])).toBe('invalid');
    expect(footprintOf(['500010', '4100000', '500000', '4100008'])).toBe('invalid');
    expect(footprintOf(['a', '4100000', '500010', '4100008'])).toBe('invalid');
  });

  it('states the whole-file read, every exclusion, the spacing and the exact row count', () => {
    const sel = {
      counts: { records: 823909, ground: 375000, withheld: 12, synthetic: 3, outsideFootprint: 0, eligible: 374985 },
      spacing: 2,
      ladder: [{ spacing: 1, cells: 48959 }, { spacing: 2, cells: 14072 }],
      rows: new Array(14072),
    } as unknown as GroundSelection;
    const lines = selectionSummary(sel, 'm');
    expect(lines[0]).toBe('Records in the file: 823,909. The whole file was read.');
    expect(lines[1]).toBe('Ground (class 2): 375,000. Withheld: 12. Synthetic: 3. Outside the footprint: 0.');
    expect(lines).toContain('Occupied cells by spacing: 1 m: 48,959; 2 m: 14,072.');
    expect(lines.at(-1)).toBe('Spacing: 2 m. Rows to write: 14,072, one source return per occupied cell.');
  });

  it('shows the note on the coordinate system under the source, and no element without one', () => {
    vi.stubGlobal('document', { createElement: (tag: string) => new FakeEl(tag) });
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLAnchorElement', class {});
    const notesOf = (crsNote: string | null): string[] => {
      openGroundPointsDialog({ sourceName: 'utah.las', unitLabel: 'US ft', ladder: [1, 2], crsNote, preview: async () => ({}) as GroundSelection, save: async () => {}, notSaved: () => {} });
      return (opened.at(-1)!.body as FakeEl).children.filter((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.ownText);
    };
    const plain = notesOf(null);
    expect(plain[0]).toMatch(/^Source: utah\.las\. /);
    const note = 'This export uses the system of the file.';
    expect(notesOf(note)).toEqual([plain[0], note, ...plain.slice(1)]);
  });
});

describe('ground points dialog: a save in progress', () => {
  beforeEach(installFakeDom);
  afterEach(uninstallFakeDom);
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

  /** The dialog with a selection previewed, and each save it started. */
  async function previewed() {
    const notSaved = vi.fn();
    const previews: { finish: () => void; progress: (pass: number, fraction: number) => void }[] = [];
    const saves: { frame: string; signal: AbortSignal | undefined; finish: () => void; fail: (e: Error) => void }[] = [];
    const counts = { records: 1, ground: 1, withheld: 0, synthetic: 0, outsideFootprint: 0, eligible: 1 };
    openGroundPointsDialog({
      sourceName: 'quarry.las', unitLabel: 'm', ladder: [1, 2], crsNote: null, notSaved,
      preview: (_req, _signal, progress) => new Promise((done) => { previews.push({ progress, finish: () => done({ counts, spacing: 2, rows: [{}] } as unknown as GroundSelection) }); }),
      save: (_selection, opts) => new Promise<void>((finish, fail) => { saves.push({ frame: opts.frame, signal: opts.signal, finish, fail }); }),
    });
    const { body, footer } = opened.at(-1)! as { body: PanelEl; footer: PanelEl };
    const all = (e: PanelEl): PanelEl[] => [e, ...e.children.flatMap(all)];
    const button = (text: string): PanelEl => [...all(body), ...all(footer)].find((e) => e.textContent === text)!;
    button('Preview selection').click();
    previews[0]!.finish();
    await settle();
    const status = (): string => all(body).find((e) => e.getAttribute('aria-label') === 'Selection status')!.textContent ?? '';
    // The last one: the button of a selection mode has the label of its field.
    const field = (label: string): PanelEl => all(body).filter((e) => e.getAttribute('aria-label') === label).at(-1)!;
    const send = (label: string, ...types: string[]): void => { for (const type of types) field(label).dispatchEvent({ type }); };
    return { saves, previews, notSaved, button, send, status, save: button('Save ZIP') };
  }

  it('stops the save when the dialog is dismissed, and does not close it a second time', async () => {
    const d = await previewed();
    d.save.click();
    expect(d.saves.map((s) => s.signal?.aborted)).toEqual([false]);
    d.button('Cancel').click();
    expect(d.saves[0]!.signal?.aborted).toBe(true);
    d.saves[0]!.finish();
    await settle();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  const SELECT_AGAIN = 'The save was stopped, since its settings changed. Preview the selection again.';
  const SAVE_AGAIN = 'The save was stopped, since its settings changed. Save again to use them.';

  // A select sends input and change for one choice, and a text field sends input for each character.
  it.each([
    ['Grid spacing', ['input', 'change'], SELECT_AGAIN],
    ['Footprint min X', ['input', 'input'], SELECT_AGAIN],
    ['Point budget', ['input', 'input'], SELECT_AGAIN],
    ['Source attribution (optional)', ['input', 'input'], SAVE_AGAIN],
  ] as const)('stops the save, with a message that stays, when %s is changed', async (label, events, want) => {
    const d = await previewed();
    d.save.click();
    d.send(label, ...events);
    expect(d.saves[0]!.signal?.aborted).toBe(true);
    expect(d.status()).toBe(want);
    d.saves[0]!.finish();
    await settle();
    expect(closed).not.toHaveBeenCalled();
    expect(d.status()).toBe(want);
  });

  it('asks for a new preview when the selection is changed after a stopped save', async () => {
    const d = await previewed();
    d.save.click();
    d.send('Source attribution (optional)', 'input');
    d.send('Footprint min X', 'input');
    expect(d.status()).toBe(SELECT_AGAIN);
    expect(d.save.disabled).toBe(true);
  });

  it('takes the message of a stopped save away at the next preview and at the next save', async () => {
    const d = await previewed();
    d.save.click();
    d.send('Source attribution (optional)', 'input');
    d.save.click();
    expect(d.status()).toBe('Preparing ZIP…');
    d.send('Grid spacing', 'input', 'change');
    d.button('Preview selection').click();
    expect(d.status()).toBe('Reading the file…');
    d.previews[1]!.finish();
    await settle();
    expect(d.status()).toBe('');
  });

  it('shows no read in progress after a change stopped the preview', async () => {
    const d = await previewed();
    d.save.click();
    d.send('Grid spacing', 'input', 'change');
    d.button('Preview selection').click();
    d.previews[1]!.progress(1, 0.5);
    expect(d.status()).toBe('Reading the file (pass 1 of 2)… 50%');
    d.send('Footprint min X', 'input', 'input');
    d.previews[1]!.progress(1, 0.6);
    d.previews[1]!.finish();
    await settle();
    expect(d.status()).toBe('');
    expect(d.save.disabled).toBe(true);
  });

  it('tells the app once when it is closed while the ZIP is being made, and not after a save or a preview', async () => {
    const cancelled = await previewed();
    cancelled.save.click();
    cancelled.button('Cancel').click();
    // Escape and the close button of the dialog.
    const dismissed = await previewed();
    dismissed.save.click();
    opened.at(-1)!.onClose!();
    for (const d of [cancelled, dismissed]) {
      expect(d.saves[0]!.signal?.aborted).toBe(true);
      d.saves[0]!.finish();
      await settle();
      expect(d.notSaved).toHaveBeenCalledTimes(1);
    }

    const written = await previewed();
    written.save.click();
    written.saves[0]!.finish();
    await settle();
    const reading = await previewed();
    reading.send('Grid spacing', 'input', 'change');
    reading.button('Preview selection').click();
    reading.button('Cancel').click();
    const idle = await previewed();
    idle.button('Cancel').click();
    for (const d of [written, reading, idle]) expect(d.notSaved).not.toHaveBeenCalled();
  });

  it('writes one file for two presses, and can save again after a failure', async () => {
    const d = await previewed();
    d.save.click();
    d.save.click();
    expect(d.saves).toHaveLength(1);
    d.saves[0]!.fail(new Error('disk full'));
    await settle();
    expect(d.status()).toContain('disk full');
    d.save.click();
    expect(d.saves).toHaveLength(2);
    d.saves[1]!.finish();
    await settle();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
