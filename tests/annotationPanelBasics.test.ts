/**
 * annotationPanelBasics.test.ts
 *
 * Small Annotations panel behaviours: the empty-state text names the real
 * way to add one, titles sort with their numbers in order, and Edit pressed
 * from the keyboard opens the card beside its row.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { AnnotationSummary } from '../src/render/annotate/AnnotationController';
import { FakeEl } from './support/measurePanelDom';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    querySelector: () => null,
  };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
  g.HTMLTextAreaElement = class HTMLTextAreaElement {};
  g.window = { innerWidth: 1280, innerHeight: 800 };
});

let seq = 0;
const summary = (title: string): AnnotationSummary => {
  seq += 1;
  return {
    id: `a${seq}`, index: seq, title, type: 'note', note: '',
    createdAt: 1000 + seq, updatedAt: 1000 + seq, selected: false,
    localPosition: { x: 0, y: 0, z: 0 },
  };
};

async function mount(list: AnnotationSummary[]) {
  const { AnnotationPanel } = await import('../src/ui/AnnotationPanel');
  const onEdit = vi.fn();
  const panel = new AnnotationPanel({
    onActivate: () => {}, onEdit, onDelete: () => {}, onClearAll: () => {}, onHover: () => {}, onSetIssueStatus: () => {},
  });
  panel.update(list);
  return { panel, el: panel.element as unknown as FakeEl, onEdit };
}

describe('the Annotations panel', () => {
  it('says how to add the first annotation, for keys and touch alike', async () => {
    const { el } = await mount([]);
    expect(el.textContent).toContain('No annotations yet. Choose Annotate (A), then click or tap a point on the scan.');
    expect(el.textContent).not.toContain('region');
  });

  it('sorts titles with their numbers in order', async () => {
    const { el } = await mount([summary('Crack 10'), summary('crack 2'), summary('Crack 1')]);
    const select = el.querySelectorAll('select')[0]!;
    (select as unknown as { value: string }).value = 'title';
    select.dispatchEvent({ type: 'change' });
    const titles = el.querySelectorAll('.olv-ap-name').map((n) => n.textContent);
    expect(titles).toEqual(['Crack 1', 'crack 2', 'Crack 10']);
  });

  it('opens the card beside the row when Edit is pressed from the keyboard', async () => {
    const { el, onEdit } = await mount([summary('Pier')]);
    const edit = el.querySelectorAll('.olv-ap-edit')[0]! as FakeEl & { getBoundingClientRect(): unknown };
    edit.getBoundingClientRect = () => ({ left: 300, top: 120, right: 340, bottom: 144, width: 40, height: 24 });
    edit.dispatchEvent({ type: 'click', detail: 0, clientX: 0, clientY: 0 });
    expect(onEdit).toHaveBeenLastCalledWith('a4', 340, 132);
    edit.dispatchEvent({ type: 'click', detail: 1, clientX: 55, clientY: 66 });
    expect(onEdit).toHaveBeenLastCalledWith('a4', 55, 66);
  });
});
