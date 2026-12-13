/**
 * annotationEditorControls.test.ts
 *
 * The annotation card's controls: the type choices are chips that report the
 * chosen one as pressed, Save is the card's one bright button and keeps its
 * mark when the caller changes its text, and Cancel and Move pin are quiet.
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

async function open(saveLabel?: string) {
  const { AnnotationEditor } = await import('../src/ui/AnnotationEditor');
  const editor = new AnnotationEditor();
  editor.open({ screenX: 0, screenY: 0, saveLabel, onSave: () => {}, onCancel: () => {} } as never);
  const card = editor.element as unknown as FakeEl;
  return { card, q: (sel: string) => card.querySelectorAll(sel) as unknown as FakeEl[] };
}
const has = (n: FakeEl, c: string): boolean => n.classList.contains(c);

describe('annotation card controls', () => {
  it('offers the types as chips, one of them pressed', async () => {
    const { q } = await open();
    const chips = q('.olv-anno-chip');
    expect(chips.length).toBeGreaterThan(1);
    expect(chips.every((c) => has(c, 'olv-lt-chip'))).toBe(true);
    expect(chips.filter((c) => c.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
  });

  it('makes Save the one go pill, with a decorative mark and its text in a label', async () => {
    const { q, card } = await open();
    const save = q('.olv-anno-editor-save')[0];
    expect(has(save, 'olv-lt-go')).toBe(true);
    expect(card.querySelectorAll('.olv-lt-go')).toHaveLength(1);
    const mark = save.children.find((c) => has(c, 'olv-lt-go-mark'))!;
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    expect(save.textContent).toBe('Save');
  });

  it('keeps the mark when the caller names the button', async () => {
    const { q } = await open('Save changes');
    const save = q('.olv-anno-editor-save')[0];
    expect(save.textContent).toBe('Save changes');
    expect(save.children.some((c) => has(c, 'olv-lt-go-mark'))).toBe(true);
  });

  it('draws Cancel and Move pin as quiet buttons', async () => {
    const { q } = await open();
    expect(has(q('.olv-anno-editor-cancel')[0], 'olv-lt-quiet')).toBe(true);
    expect(has(q('.olv-anno-editor-move')[0], 'olv-lt-quiet')).toBe(true);
  });
});
