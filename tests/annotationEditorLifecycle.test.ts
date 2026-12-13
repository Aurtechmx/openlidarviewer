/**
 * tests/annotationEditorLifecycle.test.ts
 *
 * The annotation card against what happens around it: the scan closing or a
 * session loading under it, its annotation deleted from the panel, a Save that
 * changed nothing, the discard prompt worded for what the user did, and the
 * type chips while a severity is set.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { FakeEl } from './support/measurePanelDom';
import type { Annotation } from '../src/render/annotate/types';

const confirms: { message?: string }[] = [];
let resolvers: Array<(v: boolean) => void> = [];

vi.mock('../src/ui/Modal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ui/Modal')>()),
  openConfirm: vi.fn((opts: { message?: string }) => {
    confirms.push(opts);
    return new Promise<boolean>((resolve) => resolvers.push(resolve));
  }),
}));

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

beforeEach(() => {
  confirms.length = 0;
  resolvers = [];
});

async function rig() {
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const c = new AnnotationController();
  await c.ensureEditor();
  const card = c.editorElement as unknown as FakeEl;
  const q = (sel: string) => card.querySelectorAll(sel)[0]!;
  return {
    c,
    card,
    q,
    isOpen: () => !card.className.includes('olv-hidden'),
    save: () => q('.olv-anno-editor-save').click(),
    dirty: () => q('.olv-anno-chip-warning').click(),
  };
}

function placed(c: { add(x: unknown): Annotation }, title = 'Crack'): Annotation {
  return c.add({ title, type: 'note', localPosition: { x: 0, y: 0, z: 0 } });
}

describe('the card does not outlive what it was editing', () => {
  it('says when the open card holds unsaved changes, so closing the scan can ask', async () => {
    const r = await rig();
    expect(r.c.hasUnsavedEdit).toBe(false);
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    expect(r.c.hasUnsavedEdit).toBe(false);
    r.dirty();
    expect(r.c.hasUnsavedEdit).toBe(true);
    r.c.closeEditor();
    expect(r.c.hasUnsavedEdit).toBe(false);
  });

  it('closes when the scan closes, even with no annotations left to clear', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.dirty();
    r.c.reset();
    expect(r.isOpen()).toBe(false);
  });

  it('closes without asking when the scan closes', async () => {
    const r = await rig();
    r.c.setActive(true);
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.dirty();
    r.c.closeEditor();
    r.c.setActive(false);
    expect(r.isOpen()).toBe(false);
    expect(confirms).toHaveLength(0);
  });

  it('closes when a session loads', async () => {
    const r = await rig();
    const a = placed(r.c);
    r.c.beginEdit(a.id, 0, 0);
    r.c.loadAnnotations([]);
    expect(r.isOpen()).toBe(false);
  });

  it('closes when the annotation it edits is deleted', async () => {
    const r = await rig();
    const a = placed(r.c);
    r.c.beginEdit(a.id, 0, 0);
    r.c.remove(a.id);
    expect(r.isOpen()).toBe(false);
  });

  it('closes when every annotation is cleared', async () => {
    const r = await rig();
    const a = placed(r.c);
    r.c.beginEdit(a.id, 0, 0);
    r.c.clear();
    expect(r.isOpen()).toBe(false);
  });

  it('stays open when a different annotation is deleted', async () => {
    const r = await rig();
    const a = placed(r.c, 'A');
    const b = placed(r.c, 'B');
    r.c.beginEdit(a.id, 0, 0);
    r.c.remove(b.id);
    expect(r.isOpen()).toBe(true);
  });
});

describe('a Save that changed nothing', () => {
  it('adds no undo step and leaves the edit time alone', async () => {
    const r = await rig();
    const a = placed(r.c);
    r.c.resetHistory();
    const before = r.c.get(a.id)!.updatedAt;
    r.c.beginEdit(a.id, 0, 0);
    r.save();
    expect(r.c.canUndo).toBe(false);
    expect(r.c.get(a.id)!.updatedAt).toBe(before);
  });

  it('records a real change', async () => {
    const r = await rig();
    const a = placed(r.c);
    r.c.resetHistory();
    r.c.beginEdit(a.id, 0, 0);
    r.dirty();
    r.save();
    expect(r.c.canUndo).toBe(true);
    expect(r.c.get(a.id)!.type).toBe('warning');
  });
});

describe('the discard prompt names what the user did', () => {
  it('says leaving the tool, for leaving the tool', async () => {
    const r = await rig();
    r.c.setActive(true);
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.dirty();
    r.c.setActive(false);
    expect(confirms[0]!.message).toBe('This annotation has unsaved changes. Leaving the tool discards them.');
  });

  it('says undo, for an undo', async () => {
    const r = await rig();
    placed(r.c);
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.dirty();
    r.c.undo();
    expect(confirms[0]!.message).toBe('This annotation has unsaved changes. Undo discards them.');
  });

  it('says opening another one, for opening another one', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.dirty();
    r.c.beginDraft({ x: 1, y: 1, z: 1 }, 0, 0);
    expect(confirms[0]!.message).toBe('This annotation has unsaved changes. Opening another one discards them.');
  });
});

describe('a severity sets the Issue category', () => {
  it('selects Issue and holds the other type chips while a severity is set', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.q('.olv-anno-chip-warning').click();
    r.q('.olv-anno-sev-high').click();
    expect(r.q('.olv-anno-chip-issue').getAttribute('aria-pressed')).toBe('true');
    expect(r.q('.olv-anno-chip-warning').getAttribute('aria-pressed')).toBe('false');
    expect(r.q('.olv-anno-chip-warning').getAttribute('aria-disabled')).toBe('true');
    r.q('.olv-anno-chip-note').click();
    expect(r.q('.olv-anno-chip-issue').getAttribute('aria-pressed')).toBe('true');
    const hint = r.card.querySelectorAll('.olv-anno-editor-issue-hint').find((e) => !e.className.includes('note-count'));
    expect(hint!.textContent).toBe('Tracked issues use the Issue category.');
  });

  it('leaves the type chips free on an untracked annotation', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.q('.olv-anno-chip-note').click();
    expect(r.q('.olv-anno-chip-note').getAttribute('aria-pressed')).toBe('true');
    expect(r.q('.olv-anno-chip-warning').getAttribute('aria-disabled')).toBeNull();
  });
});
