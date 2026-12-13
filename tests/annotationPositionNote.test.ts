/**
 * annotationPositionNote.test.ts
 *
 * A pin with no survey coordinate says so on its card, so a report row in the
 * viewer's own frame is not read as a surveyed location.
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

const NOTE = 'Position kept in viewer coordinates only.';

async function rig() {
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const c = new AnnotationController();
  await c.ensureEditor();
  const card = c.editorElement as unknown as FakeEl;
  const note = () => card.querySelectorAll('.olv-anno-editor-position')[0]!;
  return { c, note };
}

describe('the card says when a pin has no survey coordinate', () => {
  it('on a new note picked with no survey coordinate', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    expect(r.note().textContent).toBe(NOTE);
    expect(r.note().className).not.toContain('olv-hidden');
  });

  it('not on a new note that has one', async () => {
    const r = await rig();
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0, undefined, { worldPosition: { x: 1, y: 2, z: 3 }, layerId: 's' });
    expect(r.note().className).toContain('olv-hidden');
  });

  it('on the Edit card of a pin without one, and not of a pin with one', async () => {
    const r = await rig();
    const local = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 } });
    const world = r.c.add({ title: 'B', type: 'note', localPosition: { x: 0, y: 0, z: 0 }, worldPosition: { x: 1, y: 1, z: 1 } });
    r.c.beginEdit(local.id, 0, 0);
    expect(r.note().className).not.toContain('olv-hidden');
    r.c.beginEdit(world.id, 0, 0);
    expect(r.note().className).toContain('olv-hidden');
  });
});
