/**
 * annotationAttachmentEditor.test.ts: the annotation card's Attachments row.
 *
 * A file attached while creating or editing is kept by SHA-256 and listed on
 * the annotation. Removing one, or all, is saved. A refused file is named with
 * the reason. Resetting the document drops the bytes.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl } from './support/measurePanelDom';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    querySelector: () => null,
    contains: () => true,
    activeElement: null,
  };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
  g.HTMLTextAreaElement = class HTMLTextAreaElement {};
  g.window = { innerWidth: 1280, innerHeight: 800 };
  g.ResizeObserver = class { observe(): void {} disconnect(): void {} };
});

const png = (n: number) => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, n, n, n, 0, 0, 0, 0])], `photo-${n}.png`);
/** Wait until the chosen files are read: Save is disabled until then. */
const settle = (save: FakeEl) => vi.waitFor(() => expect((save as unknown as { disabled: boolean }).disabled).toBe(false), 5000);

async function rig() {
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const c = new AnnotationController();
  await c.ensureEditor();
  const card = c.editorElement as unknown as FakeEl;
  const all = (sel: string) => card.querySelectorAll(sel) as unknown as FakeEl[];
  const pick = async (...files: File[]) => {
    const input = all('input').find((i) => i.getAttribute('aria-label') === 'Choose files to attach')! as unknown as FakeEl & { files: File[] };
    input.files = files;
    input.dispatchEvent({ type: 'change' });
    await settle(all('.olv-anno-editor-save')[0]!);
  };
  return { c, all, pick, save: () => all('.olv-anno-editor-save')[0]!.click() };
}

describe('annotation attachments', () => {
  it('attaches photos on create and keeps their bytes by SHA-256', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    await r.pick(png(1), png(2));
    r.save();
    const a = r.c.getAnnotations()[0]!;
    expect(a.attachments?.map((x) => x.name)).toEqual(['photo-1.png', 'photo-2.png']);
    expect(a.attachments?.every((x) => /^[0-9a-f]{64}$/.test(x.sha256) && x.mediaType === 'image/png')).toBe(true);
    expect(a.attachments!.every((x) => r.c.attachments.has(x))).toBe(true);
  });

  it('holds Save while a chosen file is still being read in', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    const input = r.all('input').find((i) => i.getAttribute('aria-label') === 'Choose files to attach')! as unknown as FakeEl & { files: File[] };
    input.files = [png(7)];
    input.dispatchEvent({ type: 'change' });
    const saveBtn = r.all('.olv-anno-editor-save')[0]! as unknown as { disabled: boolean };
    expect(saveBtn.disabled).toBe(true);
    r.save();
    expect(r.c.getAnnotations()).toHaveLength(0);
    await settle(r.all('.olv-anno-editor-save')[0]!);
    r.save();
    expect(r.c.getAnnotations()[0]!.attachments?.map((x) => x.name)).toEqual(['photo-7.png']);
  });

  it('names a refused file with the reason and attaches nothing for it', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    await r.pick(new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], 'notes.txt'));
    expect(r.all('.olv-anno-attach-note')[0]!.textContent).toBe('notes.txt is not a PNG, JPEG, WebP or PDF file.');
    r.save();
    expect(r.c.getAnnotations()[0]!.attachments).toBeUndefined();
  });

  it('saves a removal on edit, and removing all clears the field', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    await r.pick(png(1), png(2));
    r.save();
    const id = r.c.getAnnotations()[0]!.id;
    r.c.beginEdit(id, 0, 0);
    r.all('.olv-anno-attach-remove')[0]!.click();
    r.save();
    expect(r.c.getAnnotations()[0]!.attachments?.map((x) => x.name)).toEqual(['photo-2.png']);
    r.c.beginEdit(id, 0, 0);
    r.all('.olv-anno-attach-remove')[0]!.click();
    r.save();
    expect(r.c.getAnnotations()[0]!.attachments).toBeUndefined();
  });

  it('marks a listed file whose bytes are gone and says so in the card when clicked', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    await r.pick(png(4));
    r.save();
    const id = r.c.getAnnotations()[0]!.id;
    const ref = r.c.getAnnotations()[0]!.attachments![0]!;
    r.c.attachments.retainOnly([]);
    expect(r.c.attachments.has(ref)).toBe(false);
    r.c.beginEdit(id, 0, 0);
    const name = r.all('.olv-anno-attach-name')[0]!;
    expect(name.textContent).toBe('photo-4.png (not held)');
    name.click();
    const note = r.all('.olv-anno-attach-note')[0]!;
    expect(note.textContent).toBe('photo-4.png is not held in this session. Attach it again to open it.');
    expect((note as unknown as { hidden?: boolean }).hidden).toBe(false);
  });

  it('drops the bytes when the document resets', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    await r.pick(png(3));
    r.save();
    const ref = r.c.getAnnotations()[0]!.attachments![0]!;
    r.c.reset();
    expect(r.c.attachments.has(ref)).toBe(false);
  });
});
