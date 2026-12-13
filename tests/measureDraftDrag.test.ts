/**
 * measureDraftDrag.test.ts
 *
 * The vertices of a shape still being drawn can be dragged, as saved ones
 * can, so an early vertex is fixed without undoing every point after it. A
 * press that does not move is still a click: on the first vertex it closes
 * the ring, elsewhere it places a point where it landed. The second click of a
 * double-click lands on the handle its first click just placed, so a
 * double-click on a draft handle finishes the shape.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Vec3 } from '../src/render/measure/types';
import type { MeasureController as MC } from '../src/render/measure/MeasureController';
import type { OverlayModel } from '../src/render/measure/MeasureOverlay';
import { installFakeDom } from './support/measurePanelDom';

const listeners = new Map<string, Set<(e: unknown) => void>>();

beforeAll(() => {
  installFakeDom({ ns: true });
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = {
    addEventListener: (t: string, fn: (e: unknown) => void) => { (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(fn); },
    removeEventListener: (t: string, fn: (e: unknown) => void) => { listeners.get(t)?.delete(fn); },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (h: ReturnType<typeof setTimeout>) => clearTimeout(h),
  };
});

interface Inner {
  _handlePointerDown(e: unknown): void;
  _buildModel(): OverlayModel;
  _draft: { id: string; points: Vec3[] } | null;
  _lastCanvas: unknown;
  _lastCamera: unknown;
  clickAt(x: number, y: number): void;
}

async function drafting(points: Vec3[]) {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const m = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  m.setContext({ worldUp: [0, 0, 1], origin: null });
  m.setCrsKnown(true);
  m.setUnitToMetres(1);
  (m.overlay as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
  m.setActive(true);
  m.setKind('area');
  for (const p of points) m.addPoint(p);
  return { m: m as MC, inner: m as unknown as Inner };
}

const press = (inner: Inner, id: string, vi: number) => inner._handlePointerDown({ target: { dataset: { mid: id, vi: String(vi) } }, preventDefault: () => {}, clientX: 10, clientY: 10 });
const fire = (t: string, e: unknown) => { for (const fn of [...(listeners.get(t) ?? [])]) fn(e); };

describe('dragging a draft vertex', () => {
  it('gives every draft vertex a handle', async () => {
    const { inner } = await drafting([[0, 0, 0], [4, 0, 0], [4, 4, 0]]);
    const handles = inner._buildModel().vertices.filter((v) => v.handle?.mid === inner._draft!.id);
    expect(handles.map((v) => v.handle!.vi)).toEqual([0, 1, 2]);
  });

  it('moves an early vertex of an open area and keeps the draft open', async () => {
    const { m, inner } = await drafting([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]]);
    (m as unknown as { setPicker(p: () => unknown): void }).setPicker(() => ({ point: [5, -1, 0] }));
    press(inner, inner._draft!.id, 1);
    expect(m.dragging).toBe(true);
    fire('pointermove', { clientX: 60, clientY: 60, pointerType: 'mouse' });
    fire('pointerup', { clientX: 60, clientY: 60, pointerType: 'mouse' });
    expect(m.dragging).toBe(false);
    expect(inner._draft?.points).toEqual([[0, 0, 0], [5, -1, 0], [4, 4, 0], [0, 4, 0]]);
    expect(m.getMeasurements()).toHaveLength(0);
  });

  it('Esc during the drag puts the draft vertex back', async () => {
    const { m, inner } = await drafting([[0, 0, 0], [4, 0, 0], [4, 4, 0]]);
    press(inner, inner._draft!.id, 1);
    fire('pointermove', { clientX: 60, clientY: 60, pointerType: 'mouse' });
    inner._draft!.points[1] = [9, 9, 9];
    expect(m.cancelDrag()).toBe(true);
    expect(inner._draft?.points[1]).toEqual([4, 0, 0]);
  });

  it('a press that does not move is a click where it landed', async () => {
    const { m, inner } = await drafting([[0, 0, 0], [4, 0, 0], [4, 4, 0]]);
    const clicks: [number, number][] = [];
    inner.clickAt = (x, y) => { clicks.push([x, y]); };
    inner._lastCanvas = { clientWidth: 100, clientHeight: 100, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
    press(inner, inner._draft!.id, 0);
    fire('pointerup', { clientX: 10, clientY: 10, pointerType: 'mouse' });
    expect(m.dragging).toBe(false);
    expect(clicks).toEqual([[10, 10]]);
  });

  it('a double-click on the vertex its first click placed finishes the shape', async () => {
    const { m, inner } = await drafting([[0, 0, 0], [4, 0, 0], [4, 4, 0]]);
    const id = inner._draft!.id;
    (m.overlay as unknown as { dispatchEvent(e: unknown): boolean }).dispatchEvent({ type: 'dblclick', target: { dataset: { mid: id, vi: '2' } }, preventDefault: () => {} });
    expect(inner._draft).toBeNull();
    expect(m.getMeasurements().map((x) => x.id)).toEqual([id]);
  });

  it('a double-click on a handle while paused for navigation leaves the draft open', async () => {
    const { m, inner } = await drafting([[0, 0, 0], [4, 0, 0], [4, 4, 0]]);
    (m as unknown as { setNavigationPaused(p: boolean): void }).setNavigationPaused(true);
    (m.overlay as unknown as { dispatchEvent(e: unknown): boolean }).dispatchEvent({ type: 'dblclick', target: { dataset: { mid: inner._draft!.id, vi: '2' } }, preventDefault: () => {} });
    expect(inner._draft?.points).toHaveLength(3);
  });
});
