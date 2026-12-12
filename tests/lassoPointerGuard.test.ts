/**
 * lassoPointerGuard.test.ts
 *
 * The lasso draws with one pointer. A second finger touching down (a pinch
 * attempt), an OS pointercancel, or a right or middle mouse drag must not
 * mix into the path or commit a shape the user never finished.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LassoVolumeTool } from '../src/ui/LassoVolumeTool';

type Handler = (e: unknown) => void;

class FakeSvgNode {
  readonly listeners = new Map<string, Handler[]>();
  readonly captured = new Set<number>();
  addEventListener(t: string, h: Handler): void { this.listeners.set(t, [...(this.listeners.get(t) ?? []), h]); }
  removeEventListener(t: string, h: Handler): void { this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== h)); }
  setAttribute(): void {}
  append(): void {}
  remove(): void {}
  setPointerCapture(id: number): void { this.captured.add(id); }
  releasePointerCapture(id: number): void { this.captured.delete(id); }
  hasPointerCapture(id: number): boolean { return this.captured.has(id); }
  fire(t: string, e: Record<string, unknown>): void {
    for (const h of this.listeners.get(t) ?? []) h({ button: 0, pointerType: 'touch', preventDefault() {}, ...e });
  }
}

let svg: FakeSvgNode;
const saved: Record<string, unknown> = {};

beforeEach(() => {
  svg = new FakeSvgNode();
  const g = globalThis as Record<string, unknown>;
  for (const k of ['document', 'window', 'getComputedStyle']) saved[k] = g[k];
  g.document = {
    documentElement: {},
    createElementNS: (_ns: string, tag: string) => (tag === 'svg' ? svg : new FakeSvgNode()),
  };
  g.window = { addEventListener() {}, removeEventListener() {} };
  g.getComputedStyle = () => ({ getPropertyValue: () => '' });
});
afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  for (const k of Object.keys(saved)) g[k] = saved[k];
});

function armed() {
  const canvas = { parentElement: { append() {} }, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  const tool = new LassoVolumeTool(canvas as never, { onCommit, onCancel });
  tool.enable();
  return { tool, onCommit, onCancel };
}

function drawSquare(id: number): void {
  svg.fire('pointerdown', { pointerId: id, clientX: 0, clientY: 0 });
  svg.fire('pointermove', { pointerId: id, clientX: 100, clientY: 0 });
  svg.fire('pointermove', { pointerId: id, clientX: 100, clientY: 100 });
  svg.fire('pointermove', { pointerId: id, clientX: 0, clientY: 100 });
}

describe('lasso pointer handling', () => {
  it('commits a single-pointer draw', () => {
    const t = armed();
    drawSquare(1);
    svg.fire('pointerup', { pointerId: 1, clientX: 0, clientY: 100 });
    expect(t.onCommit).toHaveBeenCalledTimes(1);
    expect(t.onCommit.mock.calls[0][0]).toHaveLength(4);
  });

  it('a second finger mid-draw drops the stroke without a commit and keeps the tool armed', () => {
    const t = armed();
    drawSquare(1);
    svg.fire('pointerdown', { pointerId: 2, clientX: 300, clientY: 300 });
    svg.fire('pointermove', { pointerId: 2, clientX: 350, clientY: 300 });
    svg.fire('pointermove', { pointerId: 1, clientX: 10, clientY: 50 });
    svg.fire('pointerup', { pointerId: 2, clientX: 350, clientY: 300 });
    svg.fire('pointerup', { pointerId: 1, clientX: 10, clientY: 50 });
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.tool.enabled).toBe(true);
    expect(t.onCancel).not.toHaveBeenCalled();
  });

  it('pointercancel drops the stroke instead of committing it', () => {
    const t = armed();
    drawSquare(1);
    svg.fire('pointercancel', { pointerId: 1, clientX: 0, clientY: 100 });
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.tool.enabled).toBe(true);
    // The next stroke still works.
    drawSquare(3);
    svg.fire('pointerup', { pointerId: 3, clientX: 0, clientY: 100 });
    expect(t.onCommit).toHaveBeenCalledTimes(1);
  });

  it('a right or middle mouse drag does not draw', () => {
    const t = armed();
    for (const button of [1, 2]) {
      svg.fire('pointerdown', { pointerId: 1, button, pointerType: 'mouse', clientX: 0, clientY: 0 });
      svg.fire('pointermove', { pointerId: 1, button, pointerType: 'mouse', clientX: 100, clientY: 0 });
      svg.fire('pointermove', { pointerId: 1, button, pointerType: 'mouse', clientX: 100, clientY: 100 });
      svg.fire('pointerup', { pointerId: 1, button, pointerType: 'mouse', clientX: 100, clientY: 100 });
    }
    expect(t.onCommit).not.toHaveBeenCalled();
  });
});

describe('the arm token', () => {
  it('changes when the tool is disarmed or re-armed, so a late commit can tell', () => {
    const t = armed();
    const first = t.tool.armToken;
    expect(t.tool.armToken).toBe(first);
    t.tool.disable();
    expect(t.tool.armToken).not.toBe(first);
    t.tool.enable();
    expect(t.tool.armToken).not.toBe(first);
  });
});
