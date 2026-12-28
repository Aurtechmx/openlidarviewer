/**
 * openShapeThroughListChanges.test.ts: work of another scan joins the list of
 * measurements, or leaves it, while a shape is being drawn. It joins when the
 * scan it waits for opens. It leaves when the index of a large file is not
 * built, so its preview goes. The shape being drawn goes on, a corner that is
 * held stays with the pointer, and Undo still takes back what it did.
 *
 * `openScan`, the build of a large file, the session import and the Measure tool
 * are the app's own.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { heldSessionWork, markPendingSessionRestore } from '../src/app/pendingSessionRestore';
import { drawnFrom } from '../src/app/sceneFollow';
import { importSession } from '../src/app/sessionIo';
import type { RemovedMeasurement } from '../src/render/measure/MeasureController';
import type { Measurement } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';
import { add, app, quota, sessionFile, settled, sub, useSessionScenes, type App, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();

const A: StaticLayer = { id: 's1', name: 'a.las', origin: [400000, 5200000, 10], crs: 'shared' };
const B: StaticLayer = { id: 's2', name: 'b.las', origin: [400300, 5200400, 40], crs: 'shared' };
/** Three places on a.las, the ends of a distance on b.las, and places on the large file, in survey coordinates. */
const ON_A: V3[] = [[400030, 5200030, 11], [400040, 5200030, 11], [400040, 5200050, 11]];
const NEXT: V3 = [400045, 5200050, 11];
const ON_B: V3[] = [[400310, 5200412, 41], [400320, 5200412, 41]];
const ON_BIG: V3[] = [[400012.125, 5200034.5, 57.25], [400090.0625, 5200101.75, 58.5], [400090.0625, 5200130.75, 58.5]];

interface Inner {
  _draft: Measurement | null;
  _hintEl: { readonly textContent: string };
  _draw: { element: { getBoundingClientRect: unknown } };
  _handlePointerDown(e: unknown): void;
  _handleDragMove(e: unknown): void;
  _applyDrag(): void;
  _endDrag(e?: unknown): void;
}

async function scene(statics: StaticLayer[], opts: Partial<Parameters<typeof app>[0]> = {}) {
  installFakeDom({ ns: true, textarea: true });
  const page = globalThis as unknown as { document: Record<string, unknown>; window: object };
  page.document.body = { classList: { add: () => {}, remove: () => {} } };
  Object.assign(page.window, { addEventListener: () => {}, removeEventListener: () => {} });
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  const a = await app({ statics, measure, ...opts });
  measure.setActive(true);
  const inner = measure as unknown as Inner;
  const rect = (): object => ({ left: 0, top: 0, width: 200, height: 100 });
  Object.assign(measure, { _lastCanvas: { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect } });
  inner._draw.element.getBoundingClientRect = rect;
  /** Where the scan is drawn from: a layer by its id, the streamed scan with none. */
  const from = (id?: string): V3 => (id === undefined ? [...a.viewer.streamingCloud!.renderOrigin] : [...drawnFrom(a.viewer as never, id)!]) as V3;
  const cloud = (id?: string): unknown => (id === undefined ? a.viewer.streamingCloud : a.clouds.get(id));
  return {
    a, measure, from,
    /** Click on places of a scan. */
    click: (places: readonly V3[], id?: string): void => { for (const p of places) measure.addPoint(sub(p, from(id)), cloud(id)); },
    draft: (): Measurement | null => inner._draft,
    /** The survey places of the shape being drawn, whose points are on one scan. */
    drawn: (id?: string): V3[] => (inner._draft?.points ?? []).map((p) => add(p, from(id))),
    hint: (): string => inner._hintEl.textContent,
    /** Press corner `vi` of `shape` and move it to a place of a scan. The button stays down. */
    hold(shape: Measurement, vi: number, p: V3, id?: string): void {
      inner._handlePointerDown({ target: { dataset: { mid: shape.id, vi: String(vi) } }, clientX: 50, clientY: 50, pointerId: 1, preventDefault: () => {} });
      this.moveTo(p, id);
    },
    moveTo(p: V3, id?: string): void {
      measure.setPicker(() => ({ point: sub(p, from(id)), layer: cloud(id) as never }));
      inner._handleDragMove({ clientX: 90, clientY: 50, pointerType: 'mouse' });
      inner._applyDrag();
    },
    release: (): void => inner._endDrag({ clientX: 91, clientY: 50, pointerType: 'mouse' }),
  };
}
type Scene = Awaited<ReturnType<typeof scene>>;
const polyline = (s: Scene): void => { s.measure.setKind('polyline'); s.click(ON_A, 's1'); };
const distance = (s: Scene, places: readonly V3[], id?: string): Measurement => {
  s.measure.setKind('distance');
  s.click(places.slice(0, 2), id);
  return s.measure.getMeasurements().at(-1)!;
};

/** a.las is open, and a session waits with a distance on b.las. */
async function waitingForB(): Promise<Scene> {
  const first = await scene([A, B]);
  distance(first, ON_B, 's2');
  const s = await scene([A]);
  await importSession(sessionFile(first.a.save()), {}, s.a.io);
  expect(s.measure.getMeasurements()).toEqual([]);
  return s;
}
/** b.las opens, and its distance joins the list. */
async function openB(s: Scene): Promise<void> {
  s.a.toasts.length = 0;
  await s.a.openStatic(B);
  await settled();
  expect(s.a.toasts).toEqual(['Restored 1 measurement and 0 annotations from the session onto “b.las”.']);
  const back = s.measure.getMeasurements().at(-1)!;
  expect([back.kind, back.pickLayers, back.points.map((p) => add(p, s.from('s2')))]).toEqual(['distance', [s.a.identity.stableIdFor('s2')], ON_B]);
}

/** How the build of a large file ends without an index, and where the distance on its preview is then. */
const ENDS: Array<[string, (a: App) => Error | void, 'held' | 'listed']> = [
  ['fails', () => new Error('decode failed'), 'held'],
  ['is cancelled', (a) => { a.cancel(); }, 'held'],
  ['runs out of storage, so a sample opens', () => quota(), 'listed'],
];

describe('a polyline of three points on a.las', () => {
  it('goes on when b.las opens and its distance comes back', async () => {
    const s = await waitingForB();
    polyline(s);
    const open = s.draft();
    await openB(s);
    expect(s.draft()).toBe(open);
    expect(s.drawn('s1')).toEqual(ON_A);
    s.measure.undoLastPoint();
    expect(s.drawn('s1')).toEqual(ON_A.slice(0, 2));
    s.click([NEXT], 's1');
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements().at(-1)).toMatchObject({ kind: 'polyline', points: [...ON_A.slice(0, 2), NEXT].map((p) => sub(p, s.from('s1'))), pickLayers: [s.a.identity.stableIdFor('s1')] });
  });

  it('is brought back by Undo when it was cleared with Esc before b.las opened', async () => {
    const s = await waitingForB();
    polyline(s);
    expect(s.measure.dropDraft()).toBe(true);
    await openB(s);
    s.measure.undoLastPoint();
    expect(s.drawn('s1')).toEqual(ON_A);
    expect(s.hint()).toMatch(/^Draft back\./);
  });

  it.each(ENDS)('goes on when the build of a large file beside it %s, with a distance on its preview', async (_how, end, where) => {
    const s = await scene([A], { sampleOrigin: [398750, 5201200, 12] });
    await s.a.open(() => { distance(s, ON_BIG); polyline(s); return end(s.a); });
    expect(s.drawn('s1')).toEqual(ON_A);
    const list = where === 'held' ? heldSessionWork()!.measurements : s.measure.getMeasurements();
    expect(list.map((m) => m.kind)).toEqual(['distance']);
    s.click([NEXT], 's1');
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements().at(-1)).toMatchObject({ kind: 'polyline', points: [...ON_A, NEXT].map((p) => sub(p, s.from('s1'))) });
  });

  it('goes on when the distance kept from a preview comes back on the streamed scan', async () => {
    const s = await scene([A]);
    await s.a.open(() => { distance(s, ON_BIG); s.a.cancel(); });
    expect(s.measure.getMeasurements()).toEqual([]);
    await s.a.open(() => { polyline(s); });
    expect(s.a.toasts.at(-1)).toMatch(/^Put back 1 measurement on the streamed scan “big\.las”\./);
    expect(s.measure.getMeasurements().map((m) => m.points.map((p) => add(p, s.from())))).toEqual([ON_BIG.slice(0, 2)]);
    expect(s.drawn('s1')).toEqual(ON_A);
  });
});

describe('a corner that is held', () => {
  it.each(['the shape being drawn', 'a saved distance'])('of %s stays with the pointer when the distance on b.las comes back', async (which) => {
    const s = await waitingForB();
    if (which === 'a saved distance') distance(s, ON_A, 's1'); else polyline(s);
    const shape = s.draft() ?? s.measure.getMeasurements()[0]!;
    s.hold(shape, 1, [400033, 5200033, 11], 's1');
    await openB(s);
    expect(s.measure.dragging).toBe(true);
    s.moveTo(NEXT, 's1');
    s.release();
    expect(shape.points[1]).toEqual(sub(NEXT, s.from('s1')));
    if (shape === s.draft()) return;
    s.measure.undoLastPoint();
    expect(shape.points).toEqual(ON_A.slice(0, 2).map((p) => sub(p, s.from('s1'))));
  });

  it.each(ENDS)('of a saved distance on a.las stays with the pointer when the build beside it %s', async (_how, end) => {
    const s = await scene([A]);
    let line: Measurement | undefined;
    await s.a.open(() => {
      line = distance(s, ON_A, 's1');
      distance(s, ON_BIG);
      s.hold(line, 1, [400033, 5200033, 11], 's1');
      return end(s.a);
    });
    expect(s.measure.dragging).toBe(true);
    s.moveTo(NEXT, 's1');
    s.release();
    expect(line!.points).toEqual([ON_A[0]!, NEXT].map((p) => sub(p, s.from('s1'))));
    s.measure.undoLastPoint();
    expect(line!.points).toEqual(ON_A.slice(0, 2).map((p) => sub(p, s.from('s1'))));
  });
});

describe('a corner of a saved distance that is held when its scan goes', () => {
  /** The survey places of the held distance. */
  const held = (): V3[] => {
    const { measurements: [line], layers } = heldSessionWork()!;
    return line!.points.map((p) => add(p, layers[0]!.sourceOrigin));
  };

  it.each(ENDS)('goes back first when the build of the large file it is on %s', async (_how, end, where) => {
    const s = await scene([A], { sampleOrigin: [398750, 5201200, 12] });
    await s.a.open(() => { s.hold(distance(s, ON_BIG), 1, ON_BIG[2]!); return end(s.a); });
    expect(s.measure.dragging).toBe(false);
    const list = s.measure.getMeasurements();
    expect(where === 'held' ? held() : list[0]!.points.map((p) => add(p, s.from(s.a.active()!)))).toEqual(ON_BIG.slice(0, 2));
  });

  it('goes back first when the work on the preview is placed again on the finished scan', async () => {
    const s = await scene([]);
    markPendingSessionRestore(new File(['{}'], 'waiting.olvsession'));
    await s.a.open(() => { s.hold(distance(s, ON_BIG), 1, ON_BIG[2]!); });
    expect(s.measure.dragging).toBe(false);
    expect(s.measure.getMeasurements().map((m) => m.points.map((p) => add(p, s.from())))).toEqual([ON_BIG.slice(0, 2)]);
  });

  it('goes back first when the last loaded scan beside a stream is removed', async () => {
    const s = await scene([A]);
    await s.a.open(() => {});
    s.hold(distance(s, ON_A, 's1'), 1, NEXT, 's1');
    s.a.removeStatic('s1');
    expect(s.measure.dragging).toBe(false);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(held()).toEqual(ON_A.slice(0, 2));
  });

  it('stays with the pointer when the finished scan is drawn from the origin of its preview', async () => {
    const s = await scene([]);
    let line: Measurement | undefined;
    await s.a.open(() => { line = distance(s, ON_BIG); s.hold(line, 1, ON_BIG[2]!); });
    expect(s.measure.dragging).toBe(true);
    s.release();
    expect(line!.points.map((p) => add(p, s.from()))).toEqual([ON_BIG[0]!, ON_BIG[2]!]);
  });
});

describe('a session saved while a corner is held', () => {
  it('has the distance as it was before the drag', async () => {
    const s = await scene([A]);
    const line = distance(s, ON_A, 's1'), before = s.a.save().measurements;
    s.hold(line, 1, NEXT, 's1');
    expect(s.a.save().measurements).toEqual(before);
    expect(line.points[1]).toEqual(sub(NEXT, s.from('s1')));
    s.release();
    expect(s.a.save().measurements[0]!.points[1]).toEqual(sub(NEXT, s.from('s1')));
  });
});

describe('Undo', () => {
  it('opens the shape saved last again after the distance on b.las came back', async () => {
    const s = await waitingForB();
    polyline(s);
    s.measure.finishCurrent();
    await openB(s);
    s.measure.undoLastPoint();
    expect(s.drawn('s1')).toEqual(ON_A);
    expect(s.measure.getMeasurements().map((m) => m.kind)).toEqual(['distance']);
  });

  it('puts a deleted measurement on a.las back after the distance on b.las came back', async () => {
    const s = await waitingForB();
    const line = distance(s, ON_A, 's1');
    const removed = s.measure.removeMeasurement(line.id)!;
    await openB(s);
    expect(s.measure.restoreMeasurement(removed)).toBe(true);
    expect(s.measure.getMeasurements()[0]).toBe(line);
  });

  it('puts a deleted measurement on a.las back once the preview beside it is gone, and none that was on the preview', async () => {
    const s = await scene([A]);
    let onA: RemovedMeasurement | null = null, onPreview: RemovedMeasurement | null = null;
    await s.a.open(() => {
      onA = s.measure.removeMeasurement(distance(s, ON_A, 's1').id);
      onPreview = s.measure.removeMeasurement(distance(s, ON_BIG).id);
      distance(s, ON_BIG);
      s.a.cancel();
    });
    expect(s.measure.restoreMeasurement(onPreview!)).toBe(false);
    expect(s.measure.restoreMeasurement(onA!)).toBe(true);
    // The distance saved last on the preview is held with its scan.
    s.measure.undoLastPoint();
    expect(s.hint()).toMatch(/^Nothing to undo here/);
    expect(s.draft()).toBeNull();
  });
});

describe('a shape being drawn on the preview of a large file', () => {
  it('is finished on the sample that opens in its place, with a distance on the preview', async () => {
    const s = await scene([A], { sampleOrigin: [398750, 5201200, 12] });
    await s.a.open(() => { distance(s, ON_BIG); s.measure.setKind('polyline'); s.click(ON_BIG); return quota(); });
    const sample = s.a.active()!;
    expect(sample).not.toBe('s1');
    expect(s.draft()).toBeNull();
    const list = s.measure.getMeasurements();
    expect(list.map((m) => m.pickLayers)).toEqual([[s.a.identity.stableIdFor(sample)], [s.a.identity.stableIdFor(sample)]]);
    expect(list.map((m) => [m.kind, m.points.map((p) => add(p, s.from(sample)))])).toEqual([['distance', ON_BIG.slice(0, 2)], ['polyline', ON_BIG]]);
  });

  it.each([false, true])('goes on on the finished scan when the session that waited is cleared, with a distance on the preview: %s', async (measured) => {
    const s = await scene([]);
    markPendingSessionRestore(new File(['{}'], 'waiting.olvsession'));
    await s.a.open(() => { if (measured) distance(s, ON_BIG); s.measure.setKind('polyline'); s.click(ON_BIG); });
    expect(s.a.toasts.at(-1)).toMatch(/^The imported session was not applied to this streamed scan/);
    expect(s.drawn()).toEqual(ON_BIG);
    s.click([[400012.125, 5200130.75, 58.5]]);
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements().map((m) => [m.kind, m.points.length])).toEqual([...(measured ? [['distance', 2]] : []), ['polyline', 4]]);
  });
});

describe('opening a session', () => {
  it('keeps the shape being drawn and drops what Undo brings back', async () => {
    const s = await waitingForB();
    const doc = sessionFile(s.a.save());
    const removed = s.measure.removeMeasurement(distance(s, ON_A, 's1').id)!;
    polyline(s);
    const open = s.draft();
    await importSession(doc, {}, s.a.io);
    expect(s.draft()).toBe(open);
    expect(s.drawn('s1')).toEqual(ON_A);
    expect(s.measure.restoreMeasurement(removed)).toBe(false);
  });
});
