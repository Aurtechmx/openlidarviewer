/**
 * The controls of the editable copy: a button beside the notice that classes
 * cannot be edited on a stream and beside the clip export, offered for a COPC
 * scan open alone, and a note with Save copy while a copy is unsaved.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const lazy = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('../src/lazyChunks', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/lazyChunks')>()), loadEditableClipCopy: lazy.load }));

import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { editableCopyOffer, type EditableCopyHost } from '../src/ui/editableCopyControls';
import { editableCopyHost, type EditableCopyShell } from '../src/app/editableCopyHost';
import { rememberMemoryCopy } from '../src/app/memoryCopies';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { setClipOn } from '../src/render/clip/clipScope';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ fragment: true }));
beforeEach(() => setClipOn(null));

const hidden = (n: FakeEl | null | undefined): boolean => !n || n.classList.contains('olv-hidden');

function host(over: Partial<EditableCopyHost> = {}) {
  const calls: string[] = [];
  const h: EditableCopyHost = { offered: () => true, open: () => { calls.push('open'); }, unsaved: () => null, save: () => { calls.push('save'); }, ...over };
  return { h, calls };
}

describe('the button that opens an editable copy', () => {
  const build = (h: EditableCopyHost) => {
    const offer = editableCopyOffer(h);
    const el = offer.element as unknown as FakeEl;
    return { offer, el, button: el.querySelector('.olv-copy-open')!, hint: el.querySelector('.olv-copy-hint')! };
  };

  it('is shown for a scan that can be copied, says what it needs, and opens on a click', () => {
    const { h, calls } = host();
    const { offer, el, button, hint } = build(h);
    expect([hidden(el), button.textContent, hint.textContent]).toEqual([false, 'Open editable copy', 'Needs a Keep inside clip box.']);
    setClipOn('keep-outside');
    offer.refresh();
    expect(hint.textContent).toBe('Needs a Keep inside clip box.');
    setClipOn('keep-inside');
    offer.refresh();
    expect(hint.textContent).toBe('Opens the points inside the clip box as a loaded scan whose classes can be edited.');
    button.click();
    expect(calls).toEqual(['open']);
  });

  it('is hidden for a scan that cannot be copied', () => {
    expect(hidden(build(host({ offered: () => false }).h).el)).toBe(true);
  });
});

describe('the Classes page', () => {
  it('offers the copy beside the notice that classes cannot be edited on a stream', () => {
    const { h, calls } = host();
    const panel = new ClassLegendPanel();
    panel.setEditableCopy(h);
    panel.setStreamingMode(true);
    const root = panel.element as unknown as FakeEl;
    expect(hidden(root.querySelector('.olv-cl-editnote'))).toBe(false);
    expect(hidden(root.querySelector('.olv-copy-offer'))).toBe(false);
    root.querySelector('.olv-copy-open')!.click();
    expect(calls).toEqual(['open']);
  });

  it('shows no button for a loaded scan or with no host', () => {
    const panel = new ClassLegendPanel();
    panel.setStreamingMode(true);
    expect((panel.element as unknown as FakeEl).querySelector('.olv-copy-offer')).toBeNull();
    let offered = true;
    panel.setEditableCopy(host({ offered: () => offered }).h);
    offered = false;
    panel.setStreamingMode(false);
    expect(hidden((panel.element as unknown as FakeEl).querySelector('.olv-copy-offer'))).toBe(true);
  });

  it('says that an unsaved copy is held only in memory, and saves it on a click', () => {
    let unsaved: string | null = 'survey.copc.laz';
    const { h, calls } = host({ offered: () => false, unsaved: () => unsaved });
    const panel = new ClassLegendPanel();
    panel.setEditableCopy(h);
    const note = (panel.element as unknown as FakeEl).querySelector('.olv-copy-unsaved')!;
    expect(hidden(note)).toBe(false);
    expect(note.textContent).toContain('This scan is a copy of a clip of survey.copc.laz and exists only in memory. Save copy writes it as it was opened; export the scan to keep class edits.');
    note.querySelector('.olv-copy-save')!.click();
    expect(calls).toEqual(['save']);
    unsaved = null;
    panel.refreshEditableCopy();
    expect(hidden(note)).toBe(true);
  });
});

describe('the keyboard focus of the copy controls', () => {
  it('stays on the button that opens the copy, so the question gives it back', () => {
    const { h, calls } = host();
    const button = (editableCopyOffer(h).element as unknown as FakeEl).querySelector('.olv-copy-open')!;
    const blur = vi.fn();
    Object.assign(button, { blur });
    button.click();
    expect(calls).toEqual(['open']);
    expect(blur).not.toHaveBeenCalled();
  });

  it('goes to the Classes page when Save copy hides its note, and stays where it is otherwise', () => {
    let unsaved: string | null = 'survey.copc.laz';
    const { h } = host({ offered: () => false, unsaved: () => unsaved });
    const panel = new ClassLegendPanel();
    panel.setEditableCopy(h);
    const root = panel.element as unknown as FakeEl & { focus: () => void };
    const focus = vi.fn();
    Object.assign(root, { focus });
    const save = root.querySelector('.olv-copy-save')!;
    const doc = document as unknown as { activeElement: unknown };
    const was = doc.activeElement;
    try {
      doc.activeElement = save;
      panel.refreshEditableCopy();
      expect(focus).not.toHaveBeenCalled();
      unsaved = null;
      panel.refreshEditableCopy();
      expect(focus).toHaveBeenCalledTimes(1);
      doc.activeElement = null;
      panel.refreshEditableCopy();
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      doc.activeElement = was;
    }
  });

  it('is told that the copy takes the place of the open scan', () => {
    const button = (editableCopyOffer(host().h).element as unknown as FakeEl).querySelector('.olv-copy-open')!;
    expect(button.dataset.tip).toBe('Reads every point inside the clip box and opens them as a loaded scan in place of the open one. The source file is not changed.');
  });
});

describe('the scans a copy is offered for', () => {
  const shell = (stream: object | null, clouds: string[] = [], decoder: object | null = {}) => {
    const cloud = {};
    const downloads: File[] = [];
    const s = { viewer: () => ({ streamingCloud: stream, streamingDecoder: decoder, clouds: () => clouds }), activeCloud: () => cloud, save: (f: File) => { downloads.push(f); }, toast: vi.fn() } as unknown as EditableCopyShell;
    return { h: editableCopyHost(s), cloud, downloads };
  };

  it('is a COPC stream open alone', () => {
    expect(shell({ kind: 'copc' }).h.offered()).toBe(true);
    expect(shell({ kind: 'copc' }, ['a']).h.offered()).toBe(false);
    expect(shell({ kind: 'copc' }, [], null).h.offered()).toBe(false);
    expect(shell({ kind: 'ept' }).h.offered()).toBe(false);
    expect(shell({ kind: 'tiles' }).h.offered()).toBe(false);
    expect(shell(null).h.offered()).toBe(false);
  });

  it('saves the file the active copy was opened from, once', () => {
    const { h, cloud, downloads } = shell(null, ['a']);
    expect(h.unsaved()).toBeNull();
    const file = new File(['x'], 'survey-clip.las');
    rememberMemoryCopy(file, 'survey.copc.laz', []);
    rememberCloudFile(cloud, file);
    expect(h.unsaved()).toBe('survey.copc.laz');
    h.save();
    expect(downloads).toEqual([file]);
    expect(h.unsaved()).toBeNull();
  });

  it('says that an export holds the points of the active copy, and still saves the file', () => {
    const { h, cloud, downloads } = shell(null, ['a']);
    const file = new File(['x'], 'survey-clip.las');
    Object.assign(cloud, { pointCount: 10 });
    rememberMemoryCopy(file, 'survey.copc.laz', []);
    rememberCloudFile(cloud, file);
    const panel = new ClassLegendPanel();
    panel.setEditableCopy(h);
    const note = (panel.element as unknown as FakeEl).querySelector('.olv-copy-unsaved')!;
    expect(note.textContent).toContain('exists only in memory');
    h.noteExport!(9);
    panel.refreshEditableCopy();
    expect(note.textContent).toContain('exists only in memory');
    h.noteExport!(10);
    panel.refreshEditableCopy();
    expect(hidden(note)).toBe(false);
    expect(note.textContent).toContain('This scan is a copy of a clip of survey.copc.laz. An export holds all its points.');
    expect(note.textContent).not.toContain('memory');
    h.save();
    expect(downloads).toEqual([file]);
    expect(h.unsaved()).toBeNull();
  });

  it('asks once for a second click while the question is open, and says so while a file loads', async () => {
    let loading = false;
    let answer: () => void = () => {};
    const openEditableCopy = vi.fn(() => new Promise<void>((r) => { answer = r; }));
    lazy.load.mockResolvedValue({ openEditableCopy });
    const s = { viewer: () => ({ streamingCloud: { kind: 'copc' }, streamingDecoder: {}, clouds: () => [] }), activeCloud: () => null, isLoading: () => loading, toast: vi.fn() } as unknown as EditableCopyShell;
    const h = editableCopyHost(s);
    const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    h.open();
    h.open();
    await settle();
    h.open();
    await settle();
    expect(openEditableCopy).toHaveBeenCalledTimes(1);
    loading = true;
    h.open(); // answered by the busy message of the open itself
    await settle();
    expect(openEditableCopy).toHaveBeenCalledTimes(2);
    loading = false;
    answer();
    await settle();
    h.open();
    await settle();
    expect(openEditableCopy).toHaveBeenCalledTimes(3);
  });
});
