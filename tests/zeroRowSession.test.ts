/**
 * zeroRowSession.test.ts: a session of several scans that records a point list
 * with a row 0 0 0 at the origin 0 0 0, as versions 0.7.1 and 0.7.2 write it,
 * restored on the same file.
 *
 * The reader draws such a file from its other points (`zeroRowOrigin.test.ts`),
 * so the record and the open layer state two origins for one file. What these
 * tests would catch: work that is held as work of another file, or that is
 * placed off by the difference of the two origins.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { openScan } from '../src/app/openScan';
import { importSession, restoreHeldSessionWork } from '../src/app/sessionIo';
import { decodeFull } from '../src/convert/decodeFull';
import type { InspectionSession } from '../src/io/session';
import { recordBase } from '../src/io/sessionFrame';
import { alignStreamRecords, mapSessionLayers, type LiveLayerEvidence } from '../src/io/sessionOwnership';
import { PointCloud } from '../src/model/PointCloud';
import { sessionFile, settled, useSessionScenes, type Doc, type V3 } from './support/sessionScenes';
import { workScene, type WorkScene } from './support/workScene';

useSessionScenes();

/** A grid of 20 by 20 points in UTM zone 12, in whole millimetres. */
const site = ([e, n, z]: V3): V3[] => Array.from({ length: 400 }, (_, i): V3 => [e + (i % 20), n + Math.floor(i / 20), z + i / 100].map((v) => Number(v.toFixed(3))) as V3);
const ZERO = site([457632.986, 4483374.791, 1500.25]);
const PLAIN = site([457700.25, 4483400.5, 1501.75]);
const POINTS: Record<string, readonly V3[]> = { 'zero.xyz': [[0, 0, 0], ...ZERO], 'plain.xyz': PLAIN };
const textOf = (points: readonly V3[]): string => `${points.map((p) => p.map((v) => v.toFixed(3)).join(' ')).join('\n')}\n`;

/** A page with the files `names` open. `fromZero`: `zero.xyz` is drawn from 0 0 0. */
async function page(names: readonly string[], fromZero = false, points = POINTS): Promise<WorkScene> {
  const s = await workScene();
  s.a.deps.loadLocalSource = async (file: File) => {
    const cloud = fromZero && file.name === 'zero.xyz'
      ? new PointCloud({ positions: Float32Array.from(points[file.name]!.flat()), origin: [0, 0, 0], sourceFormat: 'xyz', name: file.name })
      : await decodeFull(await file.arrayBuffer(), file.name);
    return { cloud, originalPointCount: cloud.pointCount, downsampled: false };
  };
  for (const name of names) await open(s, name, points);
  s.said();
  return s;
}
const open = async (s: WorkScene, name: string, points = POINTS): Promise<string> => {
  await openScan(new File([textOf(points[name]!)], name), s.a.deps);
  await settled();
  return idOf(s, name);
};
const idOf = (s: WorkScene, name: string): string => s.a.viewer.clouds().find((id) => s.a.clouds.get(id)!.name === name)!;
const restore = async (s: WorkScene, doc: Doc): Promise<void> => {
  await importSession(sessionFile(doc), {}, s.a.io);
  await settled();
};
/** A distance, a note and a view on `zero.xyz`, and a distance on `plain.xyz`. */
function work(s: WorkScene): void {
  s.distance(idOf(s, 'zero.xyz'), ZERO[45]!, ZERO[60]!);
  s.distance(idOf(s, 'plain.xyz'), PLAIN[45]!, PLAIN[60]!);
  s.note(idOf(s, 'zero.xyz'), ZERO[150]!);
  s.view(idOf(s, 'zero.xyz'), ZERO[210]!, 'Corner');
}
/** Each item of a saved session: its file, and the survey position of its first point through the record of that file. */
function placesOf(doc: Doc): Record<string, string> {
  const at = (x: { owner?: { layerId?: string; frame: string } }, local: readonly number[]): string => {
    const r = doc.projectFrame!.layers.find((l) => l.layerId === x.owner?.layerId)!;
    const from = x.owner!.frame === 'project' ? recordBase(r) : r.sourceOrigin;
    return `${r.sourceName} ${local.map((v, k) => Number((v + from[k]!).toFixed(3))).join(' ')}`;
  };
  return Object.fromEntries([
    ...doc.measurements.map((m) => [m.name, at(m, m.points[0]!)]),
    ...doc.annotations.map((n) => [n.title, at(n, [n.localPosition.x, n.localPosition.y, n.localPosition.z])]),
  ]);
}
/** The session with records as version 0.7.0 writes them: they state no content of the files. */
const withoutContent = (doc: Doc): Doc => ({ ...doc, projectFrame: { ...doc.projectFrame!, layers: doc.projectFrame!.layers.map(({ contentFingerprint: _content, sha256: _sha256, ...r }) => r) } });
const PLACES = { 'Distance 1': `zero.xyz ${ZERO[45]!.join(' ')}`, 'Distance 2': `plain.xyz ${PLAIN[45]!.join(' ')}`, Crack: `zero.xyz ${ZERO[150]!.join(' ')}` };
const VIEWS = { Corner: `zero.xyz ${ZERO[210]!.join(' ')}` };
const setSystem = (s: WorkScene, name: string, epsg: number): void => {
  s.a.deps.scans.setActive(idOf(s, name));
  s.a.pickCrs(epsg);
};

describe('a session that records a point list with a row 0 0 0 at the origin 0 0 0', () => {
  it.each([
    ['each scan is drawn in its own frame', false],
    ['the scans share a coordinate system', true],
  ])('puts the work back in its place on the same file, when %s', async (_when, shared) => {
    const was = await page(['zero.xyz', 'plain.xyz'], true);
    work(was);
    const doc = was.a.save(true);
    expect(doc.projectFrame!.layers.map((l) => [l.sourceName, l.sourceOrigin])).toEqual([['zero.xyz', [0, 0, 0]], ['plain.xyz', [457700, 4483400, 1501]]]);
    expect(placesOf(doc)).toEqual(PLACES);

    const s = await page(['zero.xyz', 'plain.xyz']);
    if (shared) for (const name of ['zero.xyz', 'plain.xyz']) setSystem(s, name, 32612);
    expect(s.a.clouds.get(idOf(s, 'zero.xyz'))!.sourceOrigin).toEqual([457632, 4483374, 0]);
    expect(s.a.io.projectOrigin!()).toEqual(shared ? [457632, 4483374, 0] : null);
    await restore(s, doc);
    expect(s.held()).toEqual({});
    expect(placesOf(s.a.save(true))).toEqual(PLACES);
    expect(s.savedViews()).toEqual(VIEWS);
    expect(s.said().join(' ')).not.toContain('does not match');
  });

  it('puts work local to the file back too, beside held work of the other scan', async () => {
    const was = await page(['zero.xyz', 'plain.xyz'], true);
    work(was);
    const one = await page(['zero.xyz'], true);
    await restore(one, was.a.save(true));
    const doc = one.a.save(true);
    expect(doc.measurements.map((m) => m.owner?.frame)).toContain('source-local');
    expect(placesOf(doc)).toEqual(PLACES);

    const s = await page(['zero.xyz', 'plain.xyz']);
    await restore(s, doc);
    expect(s.held()).toEqual({});
    expect(placesOf(s.a.save(true))).toEqual(PLACES);
  });

  it('puts the work back when the file opens after the import', async () => {
    const was = await page(['zero.xyz', 'plain.xyz'], true);
    work(was);
    const s = await page(['plain.xyz']);
    await restore(s, was.a.save(true));
    expect(Object.keys(s.held()).sort()).toEqual(['Corner', 'Crack', 'Distance 1']);
    await restoreHeldSessionWork(s.a.io, s.a.identity.stableIdFor(await open(s, 'zero.xyz')));
    await settled();
    expect(s.held()).toEqual({});
    expect(placesOf(s.a.save(true))).toEqual(PLACES);
  });

  it('writes the held work with that of the open file after a declined question, so the next session has all of it', async () => {
    const was = await page(['zero.xyz', 'plain.xyz'], true);
    work(was);
    const s = await page(['plain.xyz']);
    await restore(s, was.a.save(true));
    s.a.confirm.mockResolvedValue(false);
    await restoreHeldSessionWork(s.a.io, s.a.identity.stableIdFor(await open(s, 'zero.xyz')));
    await settled();
    expect(Object.keys(s.held()).sort()).toEqual(['Corner', 'Crack', 'Distance 1']);
    const doc = s.a.save(true);
    expect(doc.projectFrame!.layers.map((l) => [l.sourceName, l.sourceOrigin])).toEqual([['plain.xyz', [457700, 4483400, 1501]], ['zero.xyz', [457632, 4483374, 0]]]);
    expect(placesOf(doc)).toEqual(PLACES);

    const next = await page(['zero.xyz', 'plain.xyz']);
    await restore(next, doc);
    expect(next.held()).toEqual({});
    expect(placesOf(next.a.save(true))).toEqual(PLACES);
    expect(next.savedViews()).toEqual(VIEWS);
  });

  it('puts the work back from records that state no content of the files', async () => {
    const was = await page(['zero.xyz', 'plain.xyz'], true);
    work(was);
    const doc = withoutContent(was.a.save(true));
    const s = await page(['zero.xyz', 'plain.xyz']);
    await restore(s, doc);
    expect(s.held()).toEqual({});
    expect(placesOf(s.a.save(true))).toEqual(PLACES);
    expect(s.savedViews()).toEqual(VIEWS);

    const later = await page(['plain.xyz']);
    await restore(later, doc);
    later.a.confirm.mockResolvedValue(false);
    await restoreHeldSessionWork(later.a.io, later.a.identity.stableIdFor(await open(later, 'zero.xyz')));
    await settled();
    const both = later.a.save(true);
    expect(both.projectFrame!.layers.map((l) => l.sourceName)).toEqual(['plain.xyz', 'zero.xyz']);
    expect(placesOf(both)).toEqual(PLACES);
  });

  it.each([
    ['that state the content of the files', (doc: Doc): Doc => doc],
    ['that state none', withoutContent],
  ])('keeps the work held for a file of that name with other points, from records %s', async (_records, as) => {
    const was = await page(['zero.xyz', 'plain.xyz'], true);
    work(was);
    const moved = { ...POINTS, 'zero.xyz': [[0, 0, 0] as V3, ...ZERO.map(([e, n, z]): V3 => [e + 5, n, z])] };
    const s = await page(['zero.xyz', 'plain.xyz'], false, moved);
    await restore(s, as(was.a.save(true)));
    expect(Object.keys(s.held()).sort()).toEqual(['Corner', 'Crack', 'Distance 1']);
    expect(placesOf(s.a.save(true))).toEqual(PLACES);
    expect(s.work()).toEqual({ 'Distance 2': 'plain.xyz' });
  });
});

describe('the record of a file at the origin 0 0 0', () => {
  const CONTENT = `olvsrc1-file:${'1'.repeat(64)}`;
  /** The key of `site.ply` with 401 points and the extents `span`. */
  const keyOf = (span: string): string => ['f', 'site.ply', '401', span, span, span, '', ''].join('\0');
  const FRAME = { projectOrigin: [0, 0, 0] as V3, layers: [{ layerId: 'saved', sourceFingerprint: keyOf('1.000000'), contentFingerprint: CONTENT, sourceName: 'site.ply', sourceOrigin: [0, 0, 0] as V3, sourceToProject: [0, 0, 0] as V3, upAxis: 'y' as const }] };
  const layer = (over: Partial<LiveLayerEvidence>): LiveLayerEvidence => ({ layerId: 'open', fingerprint: keyOf('2.000000'), contentFingerprint: CONTENT, sourceOrigin: [457632, 0, 4483374], upAxis: 'y', ...over });
  const matchOf = (l: LiveLayerEvidence, at: V3 = [0, 0, 0]) => mapSessionLayers({ ...FRAME, layers: [{ ...FRAME.layers[0]!, sourceOrigin: at }] }, [l]).byId.get('saved')!.kind;

  it('is the open layer of the same sampled content, and no other', () => {
    expect(matchOf(layer({}))).toBe('resolved');
    expect(matchOf(layer({}), [457632, 0, 0])).toBe('resolved');
    expect(matchOf(layer({}), [457631, 0, 0])).toBe('missing');
    expect(matchOf(layer({}), [457632, 5, 4483374])).toBe('missing');
    expect(matchOf(layer({ contentFingerprint: `olvsrc1-file:${'2'.repeat(64)}` }))).toBe('missing');
    expect(matchOf(layer({ contentFingerprint: undefined }))).toBe('missing');
    expect(matchOf(layer({ upAxis: 'z' }))).toBe('missing');
  });

  it('moves work local to it by the difference, and its heights along the up axis of the file', () => {
    const live = [layer({ sourceOrigin: [457632, 20_000, 4483374] })];
    const s = {
      origin: [0, 0, 0], upAxis: 'z', views: [], annotations: [], projectFrame: FRAME,
      measurements: [{ id: 'm', kind: 'volume', points: [[457640, 20_012, 4483380]], volume: { referenceZ: 20_010 }, owner: { layerId: 'saved', frame: 'source-local' } }],
    } as unknown as InspectionSession;
    const moved = alignStreamRecords(s, mapSessionLayers(FRAME, live), live);
    expect(moved.measurements[0]!.points).toEqual([[8, 12, 6]]);
    expect(moved.measurements[0]!.volume!.referenceZ).toBe(10);
    expect(moved.projectFrame!.layers[0]).toMatchObject({ sourceOrigin: [457632, 20_000, 4483374], sourceToProject: [457632, 20_000, 4483374] });
  });
});
