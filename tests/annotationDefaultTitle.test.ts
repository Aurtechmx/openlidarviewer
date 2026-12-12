/**
 * annotationDefaultTitle.test.ts
 *
 * A note saved with no title is named after its category and marker number,
 * so a list of untitled notes can be told apart. The name is an ordinary,
 * editable title.
 */
import { describe, it, expect, beforeAll } from 'vitest';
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

async function rig() {
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const c = new AnnotationController();
  await c.ensureEditor();
  const card = c.editorElement as unknown as FakeEl;
  const q = (sel: string) => card.querySelectorAll(sel)[0]!;
  return { c, q, save: () => q('.olv-anno-editor-save').click() };
}

describe('a note saved with no title', () => {
  it('is named after its category and marker number', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.save();
    r.c.beginDraft({ x: 1, y: 0, z: 0 }, 0, 0);
    r.q('.olv-anno-chip-warning').click();
    r.save();
    expect(r.c.getSummaries().map((s) => s.title)).toEqual(['Note 1', 'Warning 2']);
  });

  it('keeps a typed title, and an edit that clears it keeps the one it had', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    (r.q('.olv-anno-editor-title') as unknown as { value: string }).value = 'Crack at pier 2';
    r.save();
    expect(r.c.getSummaries()[0]!.title).toBe('Crack at pier 2');
    const id = r.c.getSummaries()[0]!.id;
    r.c.beginEdit(id, 0, 0);
    (r.q('.olv-anno-editor-title') as unknown as { value: string }).value = '  ';
    r.save();
    expect(r.c.getSummaries()[0]!.title).toBe('Crack at pier 2');
  });

  it('the title field shows an example', async () => {
    const r = await rig();
    expect((r.q('.olv-anno-editor-title') as unknown as { placeholder: string }).placeholder).toBe('Title (e.g. Crack at pier 2)');
  });
});
