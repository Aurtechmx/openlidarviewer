/**
 * clipHandles.test.ts: resizing the clip box by its face handles.
 *
 *   - A face moves along its own axis by the pointer's travel along that axis
 *     on screen; travel across the axis does nothing, and an axis pointing at
 *     the camera does not move.
 *   - The box keeps a minimum size.
 *   - A press on a handle is taken (capture, no propagation to the camera);
 *     the drag ends in one step, and Esc or a cancelled gesture puts the box back.
 *   - The Clip page follows the drag in its fields, offers Undo resize for the
 *     whole drag, and draws handles only while the page is open.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { ClipHandles, moveFace, travelAlongAxis, minClipSize, faceCentre, axisUnit } from '../src/render/clip/clipHandles';
import type { BoxBounds } from '../src/render/measure/geometry';
import type { ClipBox } from '../src/render/clip/clipBox';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom();
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

const BOX: BoxBounds = { min: [-5, -5, -1], max: [5, 5, 1] };

describe('the face maths', () => {
  it('moves only the dragged face, along its axis', () => {
    expect(moveFace(BOX, { axis: 0, side: 1 }, 2)).toEqual({ min: [-5, -5, -1], max: [7, 5, 1] });
    expect(moveFace(BOX, { axis: 1, side: -1 }, -3)).toEqual({ min: [-5, -8, -1], max: [5, 5, 1] });
  });

  it('keeps a minimum size', () => {
    const min = minClipSize(BOX, 0);
    expect(min).toBeGreaterThan(0);
    expect(moveFace(BOX, { axis: 0, side: 1 }, -100).max[0]).toBeCloseTo(-5 + min);
    expect(moveFace(BOX, { axis: 2, side: -1 }, 100).min[2]).toBeCloseTo(1 - minClipSize(BOX, 2));
  });

  it('never pushes a face out on a thin slab', () => {
    const slab: BoxBounds = { min: [0, 0, 0], max: [1000, 1000, 5] };
    expect(minClipSize(slab, 2)).toBeLessThanOrEqual(5);
    expect(moveFace(slab, { axis: 2, side: 1 }, 0.1).max[2]).toBeCloseTo(5.1);
    expect(moveFace(slab, { axis: 2, side: -1 }, -0.1).min[2]).toBeCloseTo(-0.1);
    expect(moveFace(slab, { axis: 2, side: 1 }, -100).max[2]).toBeGreaterThan(0);
  });

  it('keeps each axis in its own unit on a scan in degrees', () => {
    const geo: BoxBounds = { min: [-105.01, 40, 1500], max: [-105.0, 40.01, 1600] };
    expect(minClipSize(geo, 0)).toBeLessThanOrEqual(0.01);
    expect(moveFace(geo, { axis: 0, side: 1 }, 0.0001).max[0]).toBeCloseTo(-104.9999, 6);
    expect(moveFace(geo, { axis: 1, side: -1 }, -0.0001).min[1]).toBeCloseTo(39.9999, 6);
    expect(axisUnit(geo, 0)).toBeLessThanOrEqual(0.01 + 1e-12);
    expect(axisUnit(geo, 2)).toBeCloseTo(100);
  });

  it('reads a flat axis against the box size', () => {
    const flat: BoxBounds = { min: [0, 0, 3], max: [10, 20, 3] };
    expect(axisUnit(flat, 2)).toBeGreaterThan(0);
    expect(axisUnit(flat, 2)).toBeLessThanOrEqual(10);
    expect(moveFace(flat, { axis: 2, side: 1 }, 0.5).max[2]).toBeCloseTo(3.5);
  });

  it('reads travel along the axis on screen, not across it', () => {
    const s0 = { x: 100, y: 100 }, s1 = { x: 200, y: 100 };
    expect(travelAlongAxis(s0, s1, 10, 20, 0)).toBeCloseTo(2);
    expect(travelAlongAxis(s0, s1, 10, 0, 50)).toBeCloseTo(0);
    expect(travelAlongAxis(s0, { x: 100.5, y: 100 }, 10, 20, 0)).toBeNull();
  });

  it('puts a handle at each face centre', () => {
    expect(faceCentre(BOX, { axis: 0, side: 1 })).toEqual([5, 0, 0]);
    expect(faceCentre(BOX, { axis: 2, side: -1 })).toEqual([0, 0, -1]);
  });
});

/** Looking down -Z from z = 10, orthographic, 20 scene units across a 200 px overlay: x px = 10x + 100. */
const camera = {
  matrixWorldInverse: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -10, 1] },
  projectionMatrix: { elements: [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, -2 / 99.9, 0, 0, 0, -100.1 / 99.9, 1] },
};

function rig(box: BoxBounds = BOX) {
  let on = true;
  const host = new FakeEl('div');
  host.clientWidth = 200;
  host.clientHeight = 200;
  const drags: BoxBounds[] = [];
  const ends: Array<[BoxBounds, BoxBounds | null]> = [];
  const h = new ClipHandles({
    host: host as unknown as HTMLElement,
    camera: () => camera,
    enabled: () => on,
    onDrag: (b) => drags.push(b),
    onEnd: (a, b) => ends.push([a, b]),
  });
  h.setBox(box);
  const handle = (label: string) => host.children.find((c) => c.getAttribute('aria-label') === `Resize the clip box: ${label} face`)!;
  const ev = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => {
    const e = { type, pointerId: 1, button: 0, clientX: x, clientY: y, propagated: true, prevented: false, stopPropagation() { e.propagated = false; }, preventDefault() { e.prevented = true; }, ...extra };
    return e;
  };
  return { host, h, drags, ends, handle, ev, setEnabled: (v: boolean) => { on = v; } };
}

describe('dragging a handle', () => {
  it('draws a handle for each face, over its centre', () => {
    const t = rig();
    expect(t.host.children).toHaveLength(6);
    const xmax = t.handle('X max') as FakeEl & { hidden: boolean };
    expect(xmax.hidden).toBe(false);
    expect(xmax.style.transform).toBe('translate(150.0px, 100.0px)');
  });

  it('takes the press from the camera and moves the face with the pointer', () => {
    const t = rig();
    const xmax = t.handle('X max');
    const down = t.ev('pointerdown', 150, 100);
    xmax.dispatchEvent(down);
    expect(down.propagated).toBe(false);
    expect(down.prevented).toBe(true);
    expect(t.h.dragging).toBe(true);
    const move = t.ev('pointermove', 170, 140);
    xmax.dispatchEvent(move);
    expect(move.propagated).toBe(false);
    expect(t.drags.at(-1)!.max[0]).toBeCloseTo(7);
    xmax.dispatchEvent(t.ev('pointerup', 170, 140));
    expect(t.h.dragging).toBe(false);
    expect(t.ends).toHaveLength(1);
    expect(t.ends[0][0]).toEqual(BOX);
    expect(t.ends[0][1]!.max[0]).toBeCloseTo(7);
  });

  it('puts the box back on a cancelled gesture', () => {
    const t = rig();
    const ymin = t.handle('Y min');
    ymin.dispatchEvent(t.ev('pointerdown', 100, 150));
    ymin.dispatchEvent(t.ev('pointermove', 100, 170));
    expect(t.drags.at(-1)!.min[1]).toBeCloseTo(-7);
    ymin.dispatchEvent(t.ev('pointercancel', 100, 170));
    expect(t.ends).toEqual([[BOX, null]]);
  });

  it('hides and does not move a face whose axis points at the camera', () => {
    const t = rig();
    const zmax = t.handle('Z max');
    expect((zmax as FakeEl & { hidden: boolean }).hidden).toBe(true);
    const down = t.ev('pointerdown', 100, 100);
    zmax.dispatchEvent(down);
    expect(t.h.dragging).toBe(false);
    expect(down.propagated).toBe(true);
  });

  it('ignores a press that is not the main button', () => {
    const t = rig();
    t.handle('X max').dispatchEvent(t.ev('pointerdown', 150, 100, { button: 2 }));
    expect(t.h.dragging).toBe(false);
  });

  it('ignores a press once a picking tool owns the pointer, before the next frame hides it', () => {
    const t = rig();
    const xmax = t.handle('X max') as FakeEl & { hidden: boolean };
    expect(xmax.hidden).toBe(false);
    t.setEnabled(false);
    const down = t.ev('pointerdown', 150, 100);
    xmax.dispatchEvent(down);
    expect(t.h.dragging).toBe(false);
    expect(down.propagated).toBe(true);
  });

  it('hides a handle whose face centre is outside the view', () => {
    const t = rig({ min: [-5, -5, -1], max: [15, 15, 1] });
    const hidden = (label: string) => (t.handle(label) as FakeEl & { hidden: boolean }).hidden;
    expect(hidden('X max')).toBe(true);
    expect(hidden('Y max')).toBe(true);
    expect(hidden('X min')).toBe(false);
    expect(hidden('Y min')).toBe(false);
  });

  it('hides the handles with no box', () => {
    const t = rig();
    t.h.setBox(null);
    expect(t.host.children.every((c) => (c as FakeEl & { hidden: boolean }).hidden)).toBe(true);
  });
});

describe('the Clip page during a handle drag', () => {
  async function panel() {
    const { ClipPanel } = await import('../src/ui/ClipPanel');
    const applied: (ClipBox | null)[] = [];
    const outlines: Array<{ box: BoxBounds | null; pageOpen: boolean | undefined }> = [];
    const p = new ClipPanel({
      onApply: (c) => applied.push(c),
      fitBounds: () => ({ min: [-10, -10, -10], max: [10, 10, 10] }),
      keptCount: () => ({ kept: 1, total: 2 }),
      units: () => ['m', 'm', 'm'],
      onOutline: (box, _active, pageOpen) => outlines.push({ box, pageOpen }),
    });
    p.adoptBounds({ box: BOX, mode: 'keep-inside', enabled: true });
    const root = p.element as unknown as FakeEl;
    const nums = root.querySelectorAll('.olv-clip-num') as Array<FakeEl & { value: string }>;
    const undo = root.querySelectorAll('.olv-clip-undo')[0];
    return { p, applied, outlines, nums, undo };
  }

  it('follows the drag in its fields and applies it', async () => {
    const t = await panel();
    t.p.previewBounds({ min: [-5, -5, -1], max: [7, 5, 1] });
    expect(t.nums[1].value).toBe('7.000');
    expect(t.applied.at(-1)?.box.max[0]).toBe(7);
  });

  it('offers Undo resize for the whole drag, once', async () => {
    const t = await panel();
    expect(t.undo.classList.contains('olv-hidden')).toBe(true);
    t.p.previewBounds({ min: [-5, -5, -1], max: [6, 5, 1] });
    t.p.previewBounds({ min: [-5, -5, -1], max: [7, 5, 1] });
    t.p.offerUndoResize(BOX);
    expect(t.undo.classList.contains('olv-hidden')).toBe(false);
    t.undo.click();
    expect(t.nums[1].value).toBe('5.000');
    expect(t.applied.at(-1)?.box.max[0]).toBe(5);
    expect(t.undo.classList.contains('olv-hidden')).toBe(true);
  });

  it('drops the Undo resize offer after another change', async () => {
    const t = await panel();
    t.p.previewBounds({ min: [-5, -5, -1], max: [7, 5, 1] });
    t.p.offerUndoResize(BOX);
    t.p.fitToScan();
    expect(t.undo.classList.contains('olv-hidden')).toBe(true);
  });

  it('tells the outline whether the page is open, so handles show only there', async () => {
    const t = await panel();
    expect(t.outlines.at(-1)?.pageOpen).toBe(false);
    t.p.setPageOpen(true);
    expect(t.outlines.at(-1)?.pageOpen).toBe(true);
  });
});

describe('the handle styling', () => {
  it('keeps touch gestures on the handle', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', '90-converter-export.css'), 'utf8');
    expect(css).toMatch(/\.olv-clip-handle \{[^}]*touch-action: none/);
    expect(css).toMatch(/\.olv-clip-handle \{[^}]*pointer-events: auto/);
  });
});

void vi;
