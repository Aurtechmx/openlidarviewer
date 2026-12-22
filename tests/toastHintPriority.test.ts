/**
 * On the phone layout the shared toast waits in the transient lane behind
 * passive cards. A hint for a tool the user just chose goes to the front, and
 * the passive cards keep their order behind it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createToastHost } from '../src/ui/panelChrome';
import { appTransientLane } from '../src/ui/transientLane';

class FakeEl {
  className = '';
  type = '';
  textContent = '';
  readonly children: FakeEl[] = [];
  readonly classes = new Set<string>();
  readonly dataset: Record<string, string> = {};
  setAttribute(): void {}
  append(...kids: FakeEl[]): void { this.children.push(...kids); }
  replaceChildren(...kids: FakeEl[]): void { this.children.length = 0; this.children.push(...kids); }
  addEventListener(): void {}
  get classList() {
    const c = this.classes;
    return { add: (x: string) => c.add(x), remove: (x: string) => c.delete(x), contains: (x: string) => c.has(x) };
  }
}

const g = globalThis as unknown as { document?: unknown; matchMedia?: unknown };
const saved = { document: g.document, matchMedia: g.matchMedia };

beforeAll(() => {
  vi.useFakeTimers();
  g.document = { createElement: () => new FakeEl() };
  g.matchMedia = () => ({ matches: true }); // the phone layout: the lane queues
});
afterAll(() => {
  vi.useRealTimers();
  g.document = saved.document;
  g.matchMedia = saved.matchMedia;
});

const text = (root: FakeEl) => root.children[0]?.textContent;
const waiting = (el: FakeEl) => el.classes.has('olv-lane-wait');

describe('tool hint priority in the phone toast lane', () => {
  it('shows a chosen tool hint ahead of queued passive cards, which keep their order', () => {
    const lane = appTransientLane();
    const body = new FakeEl();
    const toast = createToastHost(() => body as unknown as HTMLElement);
    const projectCard = new FakeEl();
    const recovery = new FakeEl();
    lane.claim(projectCard as unknown as HTMLElement);
    lane.claim(recovery as unknown as HTMLElement);

    toast.show('Terrain scan ready.');
    const root = body.children[0];
    expect(lane.front()).toBe(projectCard);
    expect(waiting(root)).toBe(true);

    toast.hint('Lasso on: draw a shape around the points.');
    expect(lane.front()).toBe(root);
    expect(waiting(root)).toBe(false);
    expect(text(root)).toBe('Lasso on: draw a shape around the points.');
    expect(waiting(projectCard)).toBe(true);
    expect(waiting(recovery)).toBe(true);

    // The hint times out; the passive cards return in their original order.
    vi.advanceTimersByTime(6000);
    expect(lane.front()).toBe(projectCard);
    lane.release(projectCard as unknown as HTMLElement);
    expect(lane.front()).toBe(recovery);
    lane.release(recovery as unknown as HTMLElement);
    expect(lane.front()).toBeNull();
  });

  it('keeps a passive message waiting behind the card on screen', () => {
    const lane = appTransientLane();
    const body = new FakeEl();
    const toast = createToastHost(() => body as unknown as HTMLElement);
    const card = new FakeEl();
    lane.claim(card as unknown as HTMLElement);
    toast.show('Saved.');
    const root = body.children[0];
    expect(lane.front()).toBe(card);
    expect(waiting(root)).toBe(true);
    lane.release(card as unknown as HTMLElement);
    expect(lane.front()).toBe(root);
    vi.advanceTimersByTime(6000);
    expect(lane.front()).toBeNull();
  });
});
