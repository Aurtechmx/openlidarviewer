/**
 * sessionBesideStream.test.ts: a session saved or imported with a large LAS or
 * LAZ streamed beside loaded scans.
 *
 * The summary of such a file names the streamed scan, so its coordinate system
 * is that scan's. The up frame, the reference plane and the flight path are the
 * active loaded scan's. An import puts each on the scan it is of and leaves the
 * other one as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});
vi.mock('../src/render/FlightPathOverlay', () => ({
  FlightPathOverlay: class { show(): void {} hide(): void {} dispose(): void {} },
}));
vi.mock('../src/ui/flightPathDialog', () => ({ openFlightPathDialog: () => {} }));
// Opening a scan starts the checksum of its file two seconds later, and the result reaches every page made in this test file. Here a checksum settles only when a test calls `checksum`.
vi.mock('../src/app/sourceDigestPrefetch', async (importActual) => ({ ...(await importActual<typeof import('../src/app/sourceDigestPrefetch')>()), prefetchDigestWhenIdle: () => {} }));

import { flightPathForSession, removeFlightPath, restoreFlightPathFromSession } from '../src/app/flightPathWiring';
import { importSession } from '../src/app/sessionIo';
import { serializeActiveSession, serializeForRecovery, type SessionSnapshotDeps, type SessionWriterModules } from '../src/app/sessionSnapshot';
import { writeLas14 } from '../src/convert/writeLas';
import type { CrsInfo } from '../src/io/crs';
import { datasetIdentity } from '../src/geo/CrsService';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import * as sessionModule from '../src/io/session';
import type { SessionFlightPath } from '../src/io/session';
import { streamRecordOf } from '../src/io/previewRecord';
import type { WorkplaneSettings } from '../src/model/workplaneSettings';
import type { Measurement } from '../src/render/measure/types';
import { app, NAME, pickStore, sessionFile, settled, useSessionScenes, type AppOptions, type Doc, type StaticLayer } from './support/sessionScenes';

useSessionScenes();
beforeEach(removeFlightPath);
afterEach(removeFlightPath);

/** UTM zone 33N, UTM zone 34N, a scan that states no system, and a PLY, whose format reads Y up. */
const A: StaticLayer = { id: 's1', name: 'a.las', origin: [500000, 4000000, 200], crs: 'flat' };
const B: StaticLayer = { id: 's2', name: 'b.las', origin: [600000, 4100000, 100], crs: 'other' };
const PLAIN: StaticLayer = { id: 's3', name: 'plain.las', origin: [500000, 4000000, 200], crs: 'none' };
const PLY: StaticLayer = { id: 's4', name: 'p.ply', origin: [500000, 4000000, 200], crs: 'none', format: 'ply' };

/** A LAS of 60,000 points on a grid, in the system with this code, or in none. */
function las(epsg: number | null, unit = 9001): ArrayBuffer {
  const n = 60_000;
  const axis = (at: (i: number) => number): Float64Array => Float64Array.from({ length: n }, (_, i) => at(i));
  const bytes = writeLas14(
    { count: n, x: axis((i) => 400000 + (i % 200) * 1.5), y: axis((i) => 5200000 + Math.floor(i / 200) * 1.5), z: axis((i) => 55 + (i % 13) * 0.4) },
    epsg === null ? {} : { epsg, isGeographic: false, linearUnitCode: unit },
  );
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
const ZONE_31 = las(32631);
const FEET = las(2277, 9003);
const NONE = las(null);
/** A loaded scan and the streamed file beside it. */
const PAIRS: [string, StaticLayer, ArrayBuffer][] = [
  ['two UTM zones', A, ZONE_31],
  ['metres beside US survey feet', A, FEET],
  ['a streamed scan without a system', A, NONE],
  ['a loaded scan without a system', PLAIN, ZONE_31],
];

const PLANE: WorkplaneSettings = { enabled: true, orientation: 'horizontal', originH: [500100, 4000100], elevation: 203.5, elevationSource: 'typed', fixedSpacing: null, points: null };
/** Over a.las, and over the streamed scan. */
const PATH_A: SessionFlightPath = { name: 'flight-a.csv', runs: [[500010, 4000010, 260, 500150, 4000050, 260]], skipped: 0, skippedLines: [] };
const PATH_T: SessionFlightPath = { name: 'flight-t.csv', runs: [[400010, 5200010, 160, 400150, 5200050, 160]], skipped: 0, skippedLines: [] };

/** A page with `statics` open, `stream` streamed beside them, and a reference plane and a flight path as the page holds them. */
async function page(statics: StaticLayer[], stream: ArrayBuffer | null = null, opts: AppOptions & { streamName?: string } = {}) {
  removeFlightPath();
  const a = await app({ statics, ...opts });
  if (stream) await a.open(() => {}, stream, opts.streamName ?? NAME);
  a.toasts.length = 0;
  let plane: WorkplaneSettings | undefined;
  const shell = { viewer: Object.assign(a.viewer, { derivedLayerHost: () => ({}) }), activeScanId: a.active, crsService: a.crsService, toast: () => {} } as unknown as Parameters<typeof restoreFlightPathFromSession>[0];
  const actions: (() => void)[] = [];
  Object.assign(a.io, {
    restoreReferencePlane: (s: WorkplaneSettings) => { plane = s; },
    restoreFlightPath: (d: SessionFlightPath | null) => (d ? Promise.resolve(restoreFlightPathFromSession(shell, d)) : removeFlightPath()),
    showToast: (m: string, action?: { onClick: () => void }) => { a.toasts.push(m); if (action) actions.push(action.onClick); },
  });
  const toSave = (): SessionSnapshotDeps => ({ ...a.saveDeps(), referencePlane: () => plane, flightPath: () => flightPathForSession() ?? undefined });
  let revision = 0;
  let told = 0;
  a.crsService.subscribe(() => { told++; });
  return {
    ...a, toSave,
    activate: (id: string) => a.deps.scans.setActive(id),
    setPlane: (s: WorkplaneSettings) => { plane = s; },
    openPath: (d: SessionFlightPath) => { restoreFlightPathFromSession(shell, d); },
    plane: () => plane, path: () => flightPathForSession()?.name,
    save: (): Doc => sessionModule.parseSession(serializeActiveSession(sessionModule, toSave())),
    /** Import a session. Returns what the page says of it. */
    load: async (doc: Doc): Promise<string> => {
      a.toasts.length = actions.length = 0;
      told = 0;
      revision = a.crsService.crsRevision();
      expect(await importSession(sessionFile(doc), {}, a.io), a.toasts.join(' | ')).toBe(true);
      return a.toasts.at(-1) ?? '';
    },
    /** Press the button of the last message. */
    press: () => actions.at(-1)!(),
    /** How often the listeners were told since the import began, and how far the revision went. */
    heard: () => ({ told, revised: a.crsService.crsRevision() - revision }),
    /** The system of the active loaded scan, and the one of the streamed scan: its header's, or the one set for its file. */
    ofScan: (): ResolvedCrs | null => a.crsService.current(),
    ofStream: (): ResolvedCrs => {
      const t = a.viewer.streamingCloud as unknown as { name: string; crs(): CrsInfo | null };
      return a.crsService.resolveFor({ name: t.name, detected: t.crs() ?? undefined, source: 'las-vlr', identity: datasetIdentity(t as Parameters<typeof datasetIdentity>[0]) });
    },
  };
}

/** A store in which UTM zone 32N is set by hand for the file streamed in zone 31N. */
async function pickedForStream(bytes = ZONE_31): Promise<ReturnType<typeof pickStore>> {
  const picks = pickStore();
  const t = await page([], bytes, { picks });
  t.pickCrs(32632);
  await t.checksum(t.viewer.streamingCloud!);
  return picks;
}

const SET = 'This session set the coordinate system to';
const BY_HAND = { epsg: 32632, source: 'user-override', userConfirmed: true };

describe('a session saved beside a streamed scan', () => {
  it.each([
    ['another UTM zone', ZONE_31, 32631, 1],
    ['US survey feet', FEET, 2277, 1200 / 3937],
  ])('holds the system of the scan its summary names, in %s, and the up frame of the loaded scan', async (_what, bytes, epsg, unit) => {
    const doc = (await page([A], bytes)).save();
    expect(doc.scanSummary!.fileName).toBe(NAME);
    expect(doc.crs).toMatchObject({ kind: 'projected', epsg });
    expect(doc.crs!.linearUnitToMetres).toBeCloseTo(unit, 12);
    expect(doc.upFrame).toEqual({ axis: 'z', basis: 'specification' });
  });

  it('holds no system when the streamed scan states none', async () => {
    const doc = (await page([A], NONE)).save();
    expect(doc.scanSummary!.fileName).toBe(NAME);
    expect(doc.crs).toMatchObject({ kind: 'unknown' });
  });

  it('holds the same one after another loaded scan is made active', async () => {
    const s = await page([A, B], ZONE_31);
    s.activate(B.id);
    expect(s.ofScan()).toMatchObject({ epsg: 32634 });
    expect(s.save().crs).toMatchObject({ epsg: 32631 });
  });

  it('holds a system set by hand for the streamed scan as the choice it is', async () => {
    const s = await page([A], ZONE_31, { picks: await pickedForStream() });
    await s.checksum(s.viewer.streamingCloud!);
    expect(s.save().crs).toMatchObject(BY_HAND);
    expect(s.toasts).toEqual([]);
  });

  it.each(PAIRS)('leaves out a system set by hand for the loaded scan, and says so: %s', async (_what, scan, bytes) => {
    const s = await page([scan], bytes);
    const own = s.save().crs;
    expect(own).toMatchObject({ userConfirmed: false });
    expect(s.toasts).toEqual([]);
    s.pickCrs(32632);
    expect(s.ofScan()).toMatchObject(BY_HAND);
    expect(s.save().crs).toEqual(own);
    expect(s.toasts).toEqual([`withheld: The coordinate system set for “${scan.name}” left out of the session: a session holds the coordinate system of one scan, “${NAME}”.`]);
    s.toasts.length = 0;
    s.pickCrs(null, 'detected');
    s.save();
    expect(s.toasts).toEqual([]);
  });

  it('is of the loaded scan in the recovery copy written while the index is built', async () => {
    const s = await page([A]);
    let text: string | null = null;
    await s.open(() => { text = serializeForRecovery(sessionModule, s.toSave()); }, ZONE_31);
    const doc = sessionModule.parseSession(text!);
    expect(doc.scanSummary!.fileName).toBe('a.las');
    expect(doc.crs).toMatchObject({ epsg: 32633 });
  });

  it('names the loaded scan as the source of its analysis history', async () => {
    const s = await page([A], ZONE_31);
    const named: unknown[] = [];
    const write = (manifest: unknown): string => serializeActiveSession({
      ...sessionModule,
      buildExportProvenance: ((_result: unknown, o: { basename: string | null }) => { named.push(o.basename); return {}; }) as never,
      processingManifestFromProvenance: (() => manifest) as never,
    } as SessionWriterModules, { ...s.toSave(), analysedResult: () => ({}) as never });
    write({ ops: [] });
    expect(named).toEqual(['a']);
    write({ ops: ['x'.repeat(sessionModule.MAX_MANIFEST_BYTES)] });
    expect(s.toasts.join(' ')).toContain('The analysis history for a.las was too large');
  });
});

describe('a session imported beside a streamed scan', () => {
  it.each(PAIRS)('puts the system of a file saved with the loaded scan alone on that scan, as with that scan alone: %s', async (_what, scan, bytes) => {
    const a = await page([scan]);
    a.pickCrs(32632);
    const doc = a.save();
    const alone = await page([scan]);
    const said = await alone.load(doc);
    expect(said).toContain(SET);
    const s = await page([scan], bytes);
    const streamed = s.ofStream();
    const beside = await s.load(doc);
    expect(s.ofScan()).toEqual(alone.ofScan());
    expect(s.ofScan()).toMatchObject(BY_HAND);
    expect(s.ofStream()).toEqual(streamed);
    expect(s.heard()).toEqual(alone.heard());
    expect(beside).toBe(said.replace('applies to this scan', `applies to ${scan.name}`));
    // The scan has that system already: nothing is changed, and nothing is said of it.
    expect(await s.load(doc)).not.toContain(SET);
    expect(s.heard().revised).toBe(0);
  });

  it.each(PAIRS)('puts the system of a file saved with the streamed scan alone on the streamed scan: %s', async (_what, loaded, bytes) => {
    const t = await page([], bytes);
    t.pickCrs(32632);
    const doc = t.save();
    const s = await page([loaded], bytes);
    const scan = s.ofScan();
    const said = await s.load(doc);
    expect(s.ofStream()).toMatchObject(BY_HAND);
    expect(s.ofScan()).toEqual(scan);
    // What was made from the loaded scan stays current, and the readers of the streamed scan are told.
    expect(s.heard()).toEqual({ told: 1, revised: 0 });
    expect(said).toContain(SET);
    expect(said).toContain(`It applies to ${NAME} for now`);
    expect(await s.load(doc)).not.toContain(SET);
    expect(s.heard().revised).toBe(0);
    // The streamed scan has it as the only scan too.
    s.removeStatic(loaded.id);
    expect(s.ofScan()).toMatchObject(BY_HAND);
  });

  it('puts the system of a file saved beside it on the streamed scan, beside the loaded scan and alone', async () => {
    const from = await page([A], ZONE_31, { picks: await pickedForStream() });
    await from.checksum(from.viewer.streamingCloud!);
    const doc = from.save();
    const s = await page([A], ZONE_31);
    const scan = s.ofScan();
    const said = await s.load(doc);
    expect(s.ofStream()).toMatchObject(BY_HAND);
    expect(s.ofScan()).toEqual(scan);
    expect(said).toContain(`It applies to ${NAME} for now`);
    const t = await page([], ZONE_31);
    expect(await t.load(doc)).toContain('It applies to this scan for now');
    expect(t.ofStream()).toMatchObject(BY_HAND);
    const a = await page([A]);
    expect(await a.load(doc)).toContain(`Its coordinate system is that of “${NAME}”, so it was not applied.`);
    expect(a.ofScan()).toEqual(scan);
  });

  it.each([['set by hand for the loaded scan beside it', true], ['set by hand for no scan', false]])('puts on no scan a system that was %s', async (_what, byHand) => {
    const from = await page([A], ZONE_31);
    if (byHand) from.pickCrs(32632);
    const doc = from.save();
    for (const [statics, stream] of [[[A], ZONE_31], [[A], null], [[], ZONE_31]] as const) {
      const s = await page([...statics], stream);
      const before = [s.ofScan(), stream && s.ofStream()];
      expect(await s.load(doc)).not.toContain(SET);
      expect([s.ofScan(), stream && s.ofStream()]).toEqual(before);
      expect(s.heard().revised).toBe(0);
    }
  });

  it('keeps the system for the streamed scan when its button is pressed with another loaded scan active', async () => {
    const t = await page([], ZONE_31);
    t.pickCrs(32632);
    const doc = t.save();
    const picks = pickStore();
    const s = await page([A, B], ZONE_31, { picks });
    await s.checksum(s.viewer.streamingCloud!);
    await s.load(doc);
    expect(picks.keys!()).toEqual([]);
    s.activate(B.id);
    s.press();
    expect(picks.keys!()).toHaveLength(1);
    const next = await page([A, B], ZONE_31, { picks });
    await next.checksum(next.viewer.streamingCloud!);
    expect(next.ofStream()).toMatchObject(BY_HAND);
    expect(next.ofScan()).toMatchObject({ epsg: 32633, userConfirmed: false });
  });

  it('says of the up axis what it says with the loaded scan alone, and nothing for a session of the streamed scan', async () => {
    const doc = (await page([PLY])).save();
    const alone = await page([PLY]);
    alone.pickCrs(32633);
    const said = await alone.load(doc);
    expect(said).toContain('heights are now read Z-up (its coordinate system)');
    const s = await page([PLY], ZONE_31);
    s.pickCrs(32633);
    expect(await s.load(doc)).toBe(said);
    // Saved beside it, the up axis is the loaded scan's too.
    const mixed = (await page([PLY], ZONE_31)).save();
    expect(mixed.upFrame!.axis).toBe('y');
    const again = await page([PLY, B], ZONE_31);
    again.activate(PLY.id);
    again.pickCrs(32633);
    expect(await again.load(mixed)).toContain('heights are now read Z-up (its coordinate system)');
    again.activate(B.id);
    expect(await again.load(mixed)).not.toContain('heights are now read');
    const t = await page([], ZONE_31);
    expect(await t.load(mixed)).not.toContain('heights are now read');
    const ofStream = (await page([], ZONE_31)).save();
    const beside = await page([PLY], ZONE_31);
    expect(await beside.load(ofStream)).not.toContain('heights are now read');
  });
});

describe('the reference plane and the flight path of a session', () => {
  /** A page with both set up on the active one of `statics`, and the streamed scan opened beside it. */
  async function setUp(statics: StaticLayer[]): Promise<Awaited<ReturnType<typeof page>>> {
    const a = await page(statics);
    a.setPlane(PLANE);
    a.openPath(PATH_A);
    await a.open(() => {}, ZONE_31);
    return a;
  }
  const OF_A = 'Its reference plane and flight path are those of “a.las”, so they were not applied.';

  it('go on the loaded scan they were set up on, beside the streamed scan and without it', async () => {
    const doc = (await setUp([A])).save();
    expect([doc.referencePlane, doc.flightPath?.name]).toEqual([PLANE, PATH_A.name]);
    for (const stream of [ZONE_31, null]) {
      const s = await page([A], stream);
      const said = await s.load(doc);
      expect([s.plane(), s.path()]).toEqual([PLANE, PATH_A.name]);
      expect(said).toContain('flight-a.csv: 2 positions in 1 part, drawn in file order.');
      expect(said).not.toContain('not applied');
    }
  });

  it('are left out with the streamed scan alone, and the message names the loaded scan', async () => {
    const doc = (await setUp([A])).save();
    const t = await page([], ZONE_31);
    expect(await t.load(doc)).toContain(OF_A);
    expect([t.plane(), t.path()]).toEqual([undefined, undefined]);
    const one = await page([], ZONE_31);
    expect(await one.load({ ...doc, referencePlane: undefined })).toContain('Its flight path is that of “a.las”, so it was not applied.');
  });

  it('are those of the loaded scan that was active, and go on no other one', async () => {
    const doc = (await setUp([A, B])).save();
    const s = await page([A, B], ZONE_31);
    await s.load(doc);
    expect([s.plane(), s.path()]).toEqual([PLANE, PATH_A.name]);
    const other = await page([A, B], ZONE_31);
    other.activate(B.id);
    expect(await other.load(doc)).toContain(OF_A);
    expect([other.plane(), other.path()]).toEqual([undefined, undefined]);
  });

  it('wait with a session imported while no scan is open, for the loaded scan', async () => {
    const doc = (await setUp([A])).save();
    const s = await page([]);
    await s.load(doc);
    expect([s.plane(), s.path()]).toEqual([undefined, undefined]);
    await s.openStatic(A);
    await settled();
    expect(s.toasts.join(' ')).toContain('Session restored');
    expect([s.plane(), s.path()]).toEqual([PLANE, PATH_A.name]);
    // The streamed scan opened first drops the session, and does not take them.
    const t = await page([]);
    await t.load(doc);
    await t.open(() => {}, ZONE_31);
    expect(t.toasts.join(' ')).toContain('The imported session was not applied to this streamed scan');
    expect([t.plane(), t.path()]).toEqual([undefined, undefined]);
  });

  it('of the streamed scan alone are not drawn over a loaded scan beside it, whose own path stays', async () => {
    const t = await page([], ZONE_31);
    t.setPlane(PLANE);
    t.openPath(PATH_T);
    const doc = t.save();
    const s = await page([A], ZONE_31);
    s.openPath(PATH_A);
    expect(await s.load(doc)).toContain(`Its reference plane and flight path are those of “${NAME}”, so they were not applied.`);
    expect([s.plane(), s.path()]).toEqual([undefined, PATH_A.name]);
    const none = await page([A], ZONE_31);
    none.openPath(PATH_A);
    expect(await none.load({ ...doc, referencePlane: undefined, flightPath: undefined })).not.toContain('not applied');
    expect(none.path()).toBe(PATH_A.name);
    // The streamed scan open alone takes them back.
    const back = await page([], ZONE_31);
    await back.load(doc);
    expect([back.plane(), back.path()]).toEqual([PLANE, PATH_T.name]);
  });

  it('of a loaded scan alone go on it beside a streamed scan', async () => {
    const a = await page([A]);
    a.setPlane(PLANE);
    a.openPath(PATH_A);
    const doc = a.save();
    const s = await page([A], ZONE_31);
    await s.load(doc);
    expect([s.plane(), s.path()]).toEqual([PLANE, PATH_A.name]);
  });

  it('of a file that does not name the loaded scan go on one at the same place, else the message says so', async () => {
    const whole = (await setUp([A])).save();
    const { streamOrigin: _origin, ...summary } = whole.scanSummary!;
    const doc = { ...whole, scanSummary: summary, projectFrame: undefined } as Doc;
    const s = await page([A], ZONE_31);
    await s.load(doc);
    expect([s.plane(), s.path()]).toEqual([PLANE, PATH_A.name]);
    const t = await page([], ZONE_31);
    expect(await t.load(doc)).toContain('Its reference plane and flight path were not applied: the session does not record the scan they are on.');
    expect([t.plane(), t.path()]).toEqual([undefined, undefined]);
  });

  it('are named by their scan when the file is taken for its work on a streamed scan only', async () => {
    const from = await setUp([A]);
    const t1 = streamRecordOf(from.viewer.streamingCloud as never)!;
    from.work.measure.getMeasurements().push({ id: 'on-stream', kind: 'distance', name: 'D', closed: false, points: [[1, 1, 1], [8, 1, 1]], pickLayers: [t1.layerId], owner: { layerId: t1.layerId, frame: 'project' } } as Measurement);
    const saved = from.save();
    // A page with another file streamed holds that work, and its own file names the other one.
    const holds = await page([A], NONE, { streamName: 'second.las' });
    await holds.load(saved);
    const doc = holds.save();
    expect([doc.scanSummary!.fileName, doc.referencePlane, doc.flightPath?.name]).toEqual(['second.las', PLANE, PATH_A.name]);
    const t = await page([], ZONE_31);
    await t.load(doc);
    const said = t.toasts.join(' ');
    expect(said).toContain('Its view and coordinate system are those of “second.las”, so they were not applied.');
    expect(said).toContain(OF_A);
    expect([t.plane(), t.path()]).toEqual([undefined, undefined]);
  });
});
