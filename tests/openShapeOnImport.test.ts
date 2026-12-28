/**
 * openShapeOnImport.test.ts: a shape is being drawn while a session is
 * imported, or while a session that waited is applied to the scan it waited
 * for. The import replaces the saved measurements and leaves the scans where
 * they are, so the shape goes on. What these tests would catch:
 *
 *  - A shape that is gone, with nothing said and nothing for Undo to bring back.
 *  - A shape at another place on its scan, or on another scan.
 *  - Two measurements with one id, when the file holds the measurement that Undo
 *    opened again.
 *  - A shape that was cleared because the coordinate system of the session moved
 *    its scans apart, with a message that does not say so.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { add, BYTES, NAME, OTHER, sessionFile, settled, useSessionScenes, type StaticLayer, type V3 } from './support/sessionScenes';
import { workScene, type On, type WorkScene } from './support/workScene';

useSessionScenes();
afterEach(() => { vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's2', name: 'third.las', origin: [399100, 5199100, 12] };
/** The first place of a shape on each scan; big.las is streamed. */
const ON_OTHER: V3 = [399010, 5199020, 13];
const ON_THIRD: V3 = [399110, 5199120, 14];
const ON_BIG: V3 = [400110, 5200120, 60];
const path = (from: V3, n = 4): V3[] => Array.from({ length: n }, (_, i): V3 => [from[0] + 5 * i, from[1] + i, from[2]]);

/** The survey places of the shape being drawn on the scan `on`; null when none is. */
const drawn = (s: WorkScene, on: On): V3[] | null => s.measure.openShape?.points.map((p) => add(p, s.originOf(on))) ?? null;
/** The survey places of the saved measurements on the scan `on`, by name. */
const saved = (s: WorkScene, on: On): Record<string, V3[]> => Object.fromEntries(s.measure.getMeasurements().map((m) => [m.name, m.points.map((p) => add(p, s.originOf(on)))]));
const load = async (s: WorkScene, file: File, how: object = {}): Promise<unknown> => { const ok = await s.a.deps.importSession(file, how); await settled(); return ok; };
/** Take the last point back, click the next one, and finish the shape. Returns the places it is saved at. */
const goOn = (s: WorkScene, on: On, points: readonly V3[]): V3[] => {
  const next = add(points[0]!, [40, 10, 0]);
  s.measure.undoLastPoint();
  expect(drawn(s, on)).toEqual(points.slice(0, -1));
  s.click(on, next);
  s.measure.finishCurrent();
  return [...points.slice(0, -1), next];
};

/** The open scans, and the scan the shape is on. */
const SCENES: Record<string, { statics: StaticLayer[]; stream?: true; on: On; at: V3 }> = {
  'other.las alone': { statics: [OTHER], on: OTHER.id, at: ON_OTHER },
  'third.las beside other.las': { statics: [OTHER, THIRD], on: THIRD.id, at: ON_THIRD },
  'streamed big.las alone': { statics: [], stream: true, on: 'stream', at: ON_BIG },
  'streamed big.las beside other.las': { statics: [OTHER], stream: true, on: 'stream', at: ON_BIG },
  'other.las beside streamed big.las': { statics: [OTHER], stream: true, on: OTHER.id, at: ON_OTHER },
};
const opened = async (name: string): Promise<{ s: WorkScene; on: On; at: V3 }> => {
  const { statics, stream, on, at } = SCENES[name]!;
  const s = await workScene(statics);
  if (stream) await s.a.open(() => {}, BYTES, NAME);
  s.said();
  return { s, on, at };
};

describe('a polyline being drawn when a session is imported', () => {
  it.each(Object.keys(SCENES).flatMap((scene) => ['a distance', 'no work'].map((work) => [scene, work] as const)))('on %s, with %s in the scene and in the file: it goes on where it is', async (scene, work) => {
    const { s, on, at } = await opened(scene);
    if (work === 'a distance') s.distance(on, add(at, [2, 30, 0]));
    const file = sessionFile(s.a.save(true));
    s.begin(on, path(at));
    expect(await load(s, file)).toBe(true);
    expect(drawn(s, on)).toEqual(path(at));
    expect(s.said().join(' ')).not.toContain('The shape being drawn');
    const before = saved(s, on);
    expect(Object.keys(before)).toEqual(work === 'a distance' ? ['Distance 1'] : []);
    const line = goOn(s, on, path(at));
    expect(saved(s, on)).toEqual({ ...before, 'Polyline 1': line });
    // The shape names its scan, or none when that is the only one open.
    expect(s.work()['Polyline 1']).toBe(scene.includes('beside') ? s.nameOf(on) : 'no scan');
    expect(s.saved()['Polyline 1']).toBe(`${s.nameOf(on)} ${at.join(' ')}`);
  });

  it.each(['with Apply anyway', 'by recovery'])('goes on when the session is applied %s', async (how) => {
    const s = await workScene([OTHER]);
    s.distance(OTHER.id, add(ON_OTHER, [2, 30, 0]));
    const file = sessionFile(s.a.save(true));
    s.begin(OTHER.id, path(ON_OTHER));
    expect(await load(s, file, how === 'by recovery' ? { keepFlightPath: true } : { skipScanConfirm: true })).toBe(true);
    expect(drawn(s, OTHER.id)).toEqual(path(ON_OTHER));
  });

  it('goes on from its first point', async () => {
    const s = await workScene([OTHER]);
    const file = sessionFile(s.a.save(true));
    s.begin(OTHER.id, path(ON_OTHER, 1));
    await load(s, file);
    expect(drawn(s, OTHER.id)).toEqual(path(ON_OTHER, 1));
    s.click(OTHER.id, path(ON_OTHER, 2)[1]!);
    s.measure.finishCurrent();
    expect(saved(s, OTHER.id)).toEqual({ 'Polyline 1': path(ON_OTHER, 2) });
  });

  it('is not in the question, which counts the saved measurements the file replaces', async () => {
    const s = await workScene([OTHER]);
    const empty = sessionFile(s.a.save(true));
    s.distance(OTHER.id, add(ON_OTHER, [2, 30, 0]));
    s.begin(OTHER.id, path(ON_OTHER));
    await load(s, empty);
    expect(s.asked).toEqual(['Importing s.olvsession replaces 1 measurement in the viewer.\nSave the current session first to keep it.']);
    expect([drawn(s, OTHER.id), s.measure.getMeasurements()]).toEqual([path(ON_OTHER), []]);
  });
});

describe('a measurement of the file that Undo opened again', () => {
  it.each(['other.las alone', 'streamed big.las alone', 'streamed big.las beside other.las'])('on %s: the file puts it back, and the open shape goes on beside it as another one', async (scene) => {
    const { s, on, at } = await opened(scene);
    s.begin(on, path(at));
    s.measure.finishCurrent();
    const file = sessionFile(s.a.save(true));
    s.measure.undoLastPoint();
    expect([drawn(s, on), s.measure.getMeasurements()]).toEqual([path(at), []]);
    await load(s, file);
    expect([drawn(s, on), saved(s, on)]).toEqual([path(at), { 'Polyline 1': path(at) }]);
    const line = goOn(s, on, path(at));
    expect(saved(s, on)).toEqual({ 'Polyline 1': path(at), 'Polyline 2': line });
    expect(new Set(s.measure.getMeasurements().map((m) => m.id)).size).toBe(2);
  });
});

describe('a polyline being drawn when the session sets the coordinate system of its scan', () => {
  /** low.las has a coordinate system and other.las none, so other.las is drawn from another origin once it is given the same one. */
  const LAYERS: StaticLayer[] = [{ ...OTHER, crs: 'none' }, { id: 's0', name: 'low.las', origin: [398000, 5190000, 2], crs: 'flat' }];
  const ON_LOW: V3 = [398020, 5190030, 3];
  const withCrs = async (): Promise<File> => {
    const s = await workScene(LAYERS);
    s.a.pickCrs(32633);
    s.distance(OTHER.id, add(ON_OTHER, [2, 30, 0]));
    return sessionFile(s.a.save(true));
  };

  it('moves with the scan and goes on', async () => {
    const file = await withCrs();
    const s = await workScene(LAYERS);
    s.begin(OTHER.id, path(ON_OTHER));
    const from = s.originOf(OTHER.id);
    await load(s, file);
    expect(s.originOf(OTHER.id)).not.toEqual(from);
    expect(drawn(s, OTHER.id)).toEqual(path(ON_OTHER));
    expect(s.said().join(' ')).not.toContain('The shape being drawn');
    expect(saved(s, OTHER.id)).toEqual({ 'Distance 1': [add(ON_OTHER, [2, 30, 0]), add(ON_OTHER, [7, 30, 0])] });
  });

  it('is cleared when it has a point on the other scan too, and the message of the import says so', async () => {
    const file = await withCrs();
    const s = await workScene(LAYERS);
    s.begin(OTHER.id, path(ON_OTHER));
    s.click(LAYERS[1]!.id, ON_LOW);
    await load(s, file);
    expect(s.measure.openShape).toBeNull();
    const last = s.said().at(-1)!;
    expect(last).toMatch(/^Session restored: 1 item /);
    expect(last).toContain(' The shape being drawn had points on scans that moved apart, so it was cleared. Draw it again.');
  });
});

describe('a polyline being drawn when a session that waited reaches its scan', () => {
  /** A session of one scan, the streamed one when `layer` is absent, with a distance on it. */
  const sessionOf = async (at: V3, layer?: StaticLayer): Promise<File> => {
    const s = await workScene(layer ? [layer] : []);
    if (!layer) await s.a.open(() => {}, BYTES, NAME);
    s.distance(layer?.id ?? 'stream', at);
    return sessionFile(s.a.save(true));
  };

  it.each([true, false])('drawn on that scan while the question about its source is open: it goes on when the answer is %s', async (answer) => {
    const file = await sessionOf(add(ON_OTHER, [2, 30, 0]), OTHER);
    const s = await workScene([]);
    await load(s, file);
    s.said();
    s.a.confirm.mockImplementation(async () => { s.begin(OTHER.id, path(ON_OTHER)); return answer; });
    await s.a.openStatic(OTHER);
    await settled();
    expect(s.a.confirm).toHaveBeenCalledTimes(1);
    expect(s.said().at(-1)).toMatch(answer ? /^Session restored: 1 item / : /^Session not applied\. The open file is not confirmed as its source/);
    expect([drawn(s, OTHER.id), Object.keys(saved(s, OTHER.id))]).toEqual([path(ON_OTHER), answer ? ['Distance 1'] : []]);
    const line = goOn(s, OTHER.id, path(ON_OTHER));
    expect(saved(s, OTHER.id)['Polyline 1']).toEqual(line);
  });

  it.each([true, false])('begun on that scan while the file of the session is still read: it goes on when the answer to its source question is %s', async (answer) => {
    const file = await sessionOf(add(ON_OTHER, [2, 30, 0]), OTHER);
    const s = await workScene([]);
    await load(s, file);
    s.said();
    // Reading a file takes a moment in a browser; the scan can be used in it.
    file.text = async () => { await new Promise((read) => setTimeout(read, 0)); return File.prototype.text.call(file); };
    s.a.confirm.mockImplementation(async () => answer);
    await s.a.openStatic(OTHER);
    s.begin(OTHER.id, path(ON_OTHER));
    await vi.waitFor(() => expect(s.said().at(-1)).toMatch(answer ? /^Session restored: 1 item / : /^Session not applied\. The open file is not confirmed as its source/));
    expect([drawn(s, OTHER.id), Object.keys(saved(s, OTHER.id))]).toEqual([path(ON_OTHER), answer ? ['Distance 1'] : []]);
    const line = goOn(s, OTHER.id, path(ON_OTHER));
    expect(saved(s, OTHER.id)['Polyline 1']).toEqual(line);
  });

  it.each(['third.las', 'streamed big.las'])('drawn on another scan that stays open while %s opens: it goes on when the session is applied', async (scan) => {
    const streamed = scan !== 'third.las';
    const at = streamed ? ON_BIG : ON_THIRD;
    const file = await sessionOf(at, streamed ? undefined : THIRD);
    const s = await workScene([OTHER]);
    s.distance(OTHER.id, add(ON_OTHER, [2, 30, 0]));
    expect(await load(s, file)).toBe(false);
    s.begin(OTHER.id, path(ON_OTHER));
    await (streamed ? s.a.open(() => {}, BYTES, NAME) : s.a.openStatic(THIRD));
    await settled();
    expect(saved(s, streamed ? 'stream' : THIRD.id)).toEqual({ 'Distance 1': [at, add(at, [5, 0, 0])] });
    expect(drawn(s, OTHER.id)).toEqual(path(ON_OTHER));
    goOn(s, OTHER.id, path(ON_OTHER));
    expect(s.work()).toEqual({ 'Distance 1': streamed ? NAME : 'third.las', 'Polyline 1': 'other.las' });
  });
});
