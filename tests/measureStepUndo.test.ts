/**
 * measureStepUndo.test.ts
 *
 * With nothing drafted, Undo (Backspace, Ctrl/Cmd+Z or the bar's Undo) takes
 * back one step: the measurement just saved comes back as a draft with its id
 * and name, the last vertex move is put back, or the draft the first Esc
 * cleared returns. Only that one step is kept; anything else clears it.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import type { MeasureController as MC } from '../src/render/measure/MeasureController';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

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

async function controller(): Promise<MC> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  measure.setCrsKnown(true);
  measure.setUnitToMetres(1);
  (measure.overlay as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
  measure.setActive(true);
  return measure;
}

const hintText = (m: MC): string => (m.hint as unknown as FakeEl).querySelectorAll('.olv-measure-hint-text')[0]!.textContent;
const undoButton = (m: MC): FakeEl => (m.hint as unknown as FakeEl).querySelectorAll('.olv-measure-undo')[0]!;
const draft = (m: MC) => (m as unknown as { _draft: Measurement | null })._draft;
const SQUARE: Vec3[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]];

describe('undo after a save', () => {
  it('reopens a distance without its second point, keeping its id and name', async () => {
    const m = await controller();
    m.addPoint([0, 0, 0]);
    m.addPoint([3, 0, 0]);
    const saved = m.getMeasurements()[0]!;
    expect(saved.name).toBe('Distance 1');
    expect(undoButton(m).disabled).toBe(false);
    m.undoLastPoint();
    expect(m.getMeasurements()).toHaveLength(0);
    expect(draft(m)?.id).toBe(saved.id);
    expect(draft(m)?.points).toEqual([[0, 0, 0]]);
    expect(hintText(m)).toMatch(/^Distance 1 reopened\. /);
    m.addPoint([5, 0, 0]);
    expect(m.getMeasurements().map((x) => [x.id, x.name])).toEqual([[saved.id, 'Distance 1']]);
  });

  it('reopens a finished area with all its vertices, so Finish saves it again', async () => {
    const m = await controller();
    m.setKind('area');
    for (const p of SQUARE) m.addPoint(p);
    m.finishCurrent();
    expect(m.getMeasurements()).toHaveLength(1);
    m.undoLastPoint();
    expect(m.getMeasurements()).toHaveLength(0);
    expect(draft(m)?.points).toHaveLength(4);
    expect(draft(m)?.closed).toBe(false);
    m.finishCurrent();
    expect(m.getMeasurements().map((x) => x.name)).toEqual(['Area 1']);
  });

  it('keeps one step only: a second undo has nothing to take back', async () => {
    const { NOTHING_TO_UNDO_HINT } = await import('../src/render/measure/MeasureController');
    const m = await controller();
    m.addPoint([0, 0, 0]);
    m.addPoint([3, 0, 0]);
    m.undoLastPoint(); // reopened with one point
    m.undoLastPoint(); // that point goes
    expect(draft(m)).toBeNull();
    m.undoLastPoint();
    expect(hintText(m)).toBe(NOTHING_TO_UNDO_HINT);
    expect(undoButton(m).disabled).toBe(true);
  });

  it('is cleared by leaving the tool and by a delete', async () => {
    const m = await controller();
    m.addPoint([0, 0, 0]);
    m.addPoint([3, 0, 0]);
    m.setActive(false);
    m.setActive(true);
    m.undoLastPoint();
    expect(m.getMeasurements()).toHaveLength(1);
    m.addPoint([0, 1, 0]);
    m.addPoint([3, 1, 0]);
    m.removeMeasurement(m.getMeasurements()[0]!.id);
    m.undoLastPoint();
    expect(m.getMeasurements()).toHaveLength(1);
    expect(draft(m)).toBeNull();
  });
});

describe('undo after a vertex move', () => {
  it('puts the moved vertex back', async () => {
    const m = await controller();
    const line = { id: 'd', kind: 'distance', name: 'd', closed: false, points: [[0, 0, 0], [4, 0, 0]] as Vec3[] } as Measurement;
    m.loadMeasurements([line]);
    m.setActive(true);
    (m as unknown as { _handlePointerDown(e: unknown): void })._handlePointerDown({
      target: { dataset: { mid: 'd', vi: '1' } }, preventDefault: () => {}, clientX: 10, clientY: 10,
    });
    m.setPicker(() => ({ point: [9, 9, 9], layer: undefined }) as never);
    for (const fn of listeners.get('pointermove') ?? []) fn({ clientX: 60, clientY: 60, pointerType: 'mouse' });
    for (const fn of [...(listeners.get('pointerup') ?? [])]) fn({ clientX: 60, clientY: 60, pointerType: 'mouse' });
    expect(m.dragging).toBe(false);
    expect(m.getMeasurements()[0]!.points[1]).toEqual([9, 9, 9]);
    m.undoLastPoint();
    expect(m.getMeasurements()[0]!.points[1]).toEqual([4, 0, 0]);
    expect(hintText(m)).toMatch(/^Vertex move undone\./);
  });

  it('forgets a scan the drag passed over, as Esc does', async () => {
    const m = await controller();
    const line = { id: 'd', kind: 'distance', name: 'd', closed: false, points: [[0, 0, 0], [4, 0, 0]] as Vec3[], pickLayers: ['scan-a'] } as Measurement;
    m.loadMeasurements([line]);
    m.setActive(true);
    m.setLayerResolver((l) => (l as { id: string }).id);
    (m as unknown as { setPicker(p: () => unknown): void }).setPicker(() => ({ point: [5, 1, 0], layer: { id: 'scan-b' } }));
    (m as unknown as { _handlePointerDown(e: unknown): void })._handlePointerDown({
      target: { dataset: { mid: 'd', vi: '1' } }, preventDefault: () => {}, clientX: 10, clientY: 10,
    });
    for (const fn of listeners.get('pointermove') ?? []) fn({ clientX: 60, clientY: 60, pointerType: 'mouse' });
    for (const fn of [...(listeners.get('pointerup') ?? [])]) fn({ clientX: 60, clientY: 60, pointerType: 'mouse' });
    expect(m.getMeasurements()[0]!.pickLayers).toEqual(['scan-a', 'scan-b']);
    m.undoLastPoint();
    expect(m.getMeasurements()[0]!.points[1]).toEqual([4, 0, 0]);
    expect(m.getMeasurements()[0]!.pickLayers).toEqual(['scan-a']);
  });
});

describe('the first Esc with a draft open', () => {
  it('clears the draft and stays in Measure; undo brings it back', async () => {
    const m = await controller();
    m.setKind('area');
    m.addPoint([0, 0, 0]);
    m.addPoint([4, 0, 0]);
    expect(m.dropDraft()).toBe(true);
    expect(draft(m)).toBeNull();
    expect(m.active).toBe(true);
    expect(hintText(m)).toMatch(/^Draft cleared\. .*Esc again to leave Measure/);
    m.undoLastPoint();
    expect(draft(m)?.points).toHaveLength(2);
  });

  it('reports nothing to clear with no draft, so the next Esc leaves', async () => {
    const m = await controller();
    expect(m.dropDraft()).toBe(false);
  });

  it('is what the app Esc and the viewer Esc run before leaving Measure', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main).toMatch(/viewer\?\.measureMode && viewer\.measure\.dropDraft\(\)\) return true/);
    const viewer = readFileSync(new URL('../src/render/Viewer.ts', import.meta.url), 'utf8');
    expect(viewer).toMatch(/escapeExitsTool\(e, this\._toolMode\) && !\(this\._toolMode === 'measure' && this\._measure\.dropDraft\(\)\)/);
  });
});
