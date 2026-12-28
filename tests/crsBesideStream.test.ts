/**
 * The coordinate system service with a large streamed file open beside the
 * loaded scans.
 *
 * The service describes the active loaded scan while one is open, and the
 * stream only when it is the whole scene. A stream that opens, closes, is
 * replaced or gets another system beside a loaded scan leaves the current
 * system, the dataset key and the revision as they are, and tells the
 * subscribers once, so that what is shown about the stream is read again.
 * Everything set on the Coordinate system card goes to the scan it describes.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import { createCrsCoordinator, type CrsIdentityActions, type CrsIdentityCheck, type CrsSuggestionActions } from '../src/app/crsCoordinator';
import { CrsService, keyForSourceSha256, type OverrideSuggestion } from '../src/geo/CrsService';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestFailed, markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import type { PointCloud } from '../src/model/PointCloud';
import type { Viewer } from '../src/render/Viewer';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, US_FOOT, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const DEGREES: CrsInfo = { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true };
/** What the stream declares beside a scan in EPSG:32633, in metres. */
const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['another UTM zone', UTM31], ['US survey feet', COLORADO_FEET], ['degrees', DEGREES], ['no coordinate system', undefined],
];

beforeAll(installPage);

const tile = (name: string, crs: CrsInfo | undefined, x = 500_000): PointCloud => gridTile(name, [x, 4_500_000, 100], crs, { n: 3 });
let bytes = 0;
const fileNamed = (name: string): File => new File([new Uint8Array([bytes++])], name);

/** Everything a reader of the active scan takes from the service. */
const read = (s: MixedScene) => ({
  current: s.crs.current(), context: s.crs.context(), key: s.crs.currentDatasetKey(), validation: s.crs.validation(), saved: s.crs.overrideSaveState(),
  suggested: s.crs.overrideSuggestion(), notRead: s.crs.recordsNotRead(), datum: s.crs.horizontalDatum(), label: s.crs.displayLabel(), inspect: s.inspectContext(),
});
/** How often the subscribers were told while `go` ran, and how far the revision went. */
function told(s: MixedScene, go: () => void): { told: number; revised: number } {
  let n = -1; // a subscriber is told once when it joins
  const leave = s.crs.subscribe(() => { n += 1; });
  const from = s.crs.crsRevision();
  go();
  leave();
  return { told: n, revised: s.crs.crsRevision() - from };
}
const ONCE = { told: 1, revised: 0 };

describe('a stream beside the active loaded scan', () => {
  it.each(STREAMS)('that declares %s leaves the service on the loaded scan, and tells the subscribers once', (_, crs) => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    const alone = read(s);
    expect(alone.current?.epsg).toBe(32633);
    expect(told(s, () => s.stream(crs))).toEqual(ONCE);
    expect(read(s)).toEqual(alone);
    expect(s.crs.context()).toBe(alone.context);
  });

  it('leaves a scan that states no system without one', () => {
    const s = openMixedScene();
    s.open(tile('a.las', undefined));
    expect(told(s, () => s.stream(UTM31))).toEqual(ONCE);
    expect(s.crs.current()?.kind).toBe('unknown');
    expect(s.crs.context().metricClaimsPermitted).toBe(false);
  });

  it.each(STREAMS)('that declares %s closes without a change of the loaded scan', (_, crs) => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    const alone = read(s);
    s.stream(crs);
    expect(told(s, () => s.closeStream())).toEqual(ONCE);
    expect(read(s)).toEqual(alone);
  });

  it('is replaced by another large file without a change of the loaded scan', () => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    const alone = read(s);
    s.stream(UTM31);
    expect(told(s, () => s.stream(COLORADO_FEET, undefined, { name: 'second.las' }))).toEqual(ONCE);
    expect(read(s)).toEqual(alone);
    expect(s.streamCrs.current()?.epsg).toBe(6430);
  });

  it('hands no change of a frame on for the loaded scan', () => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    s.frameChanges.length = 0;
    s.stream(UTM31);
    s.closeStream();
    expect(s.frameChanges).toEqual([]);
  });

  it('follows a switch between two loaded scans as without it', () => {
    const steps = (withStream: boolean) => {
      const s = openMixedScene();
      const a = s.open(tile('a.las', UTM33)), b = s.open(tile('b.las', COLORADO_FEET, 3_000_000));
      if (withStream) s.stream(UTM31);
      return [a, b, a].map((id) => [told(s, () => s.activate(id)), read(s)]);
    };
    const beside = steps(true);
    expect(beside).toEqual(steps(false));
    expect((beside[0]![1] as ReturnType<typeof read>).current?.epsg).toBe(32633);
    expect((beside[1]![1] as ReturnType<typeof read>).current?.epsg).toBe(6430);
  });

  it('is told of a loaded scan that closes while another stays active', () => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33));
    s.open(tile('b.las', UTM33, 500_010));
    s.stream(UTM31);
    const alone = read(s);
    expect(told(s, () => s.remove(a))).toEqual(ONCE);
    expect(read(s)).toEqual(alone);
  });
});

describe('the last loaded scan beside a stream is removed', () => {
  it('the service describes the stream, under a new revision', () => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33));
    const t = s.stream(COLORADO_FEET);
    s.frameChanges.length = 0;
    expect(told(s, () => s.remove(a))).toEqual({ told: 1, revised: 1 });
    expect(s.crs.current()).toMatchObject({ epsg: 6430, linearUnitToMetres: US_FOOT });
    expect(s.crs.currentDatasetKey()).toBe('stream.las');
    expect(s.inspectContext()).toMatchObject({ origin: t.renderOrigin, crs: { epsg: 6430 } });
    expect(s.frameChanges).toEqual([t]);
  });

  it('it reads what it read when the stream was opened alone', () => {
    const only = openMixedScene();
    only.stream(COLORADO_FEET);
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33));
    s.stream(COLORADO_FEET);
    s.remove(a);
    expect(read(s)).toEqual(read(only));
  });
});

describe('a stream alone, and loaded scans alone', () => {
  it('a stream that opens alone is published as the current scan', () => {
    const s = openMixedScene();
    expect(told(s, () => s.stream(UTM31))).toEqual({ told: 1, revised: 1 });
    expect(s.crs.current()?.epsg).toBe(32631);
    expect(s.streamCrs.current()).toBe(s.crs.current());
    expect(s.streamCrs.context()).toBe(s.crs.context());
  });

  it('a stream alone that closes tells nobody', () => {
    const s = openMixedScene();
    s.stream(UTM31);
    expect(told(s, () => s.closeStream())).toEqual({ told: 0, revised: 0 });
  });

  it('a loaded scan that is removed beside another tells nobody', () => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33));
    s.open(tile('b.las', UTM33, 500_010));
    expect(told(s, () => s.remove(a))).toEqual({ told: 0, revised: 0 });
  });

  it('a system set by hand on a stream alone is the stream\'s', () => {
    const s = openMixedScene();
    s.stream(UTM31);
    s.setCrs(32632);
    expect(s.crs.current()).toMatchObject({ epsg: 32632, source: 'user-override' });
    s.useDetected();
    expect(s.crs.current()).toMatchObject({ epsg: 32631, source: 'las-vlr' });
  });
});

describe('the system a reader of the stream takes', () => {
  it.each(STREAMS)('is its own beside a loaded scan: it declares %s', (_, crs) => {
    const only = openMixedScene();
    only.stream(crs);
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    s.stream(crs);
    expect(s.streamCrs.current()).toEqual(only.crs.current());
    expect(s.streamCrs.context()).toEqual(only.crs.context());
    // Kept until the subscribers are told, not worked out per read.
    expect(s.streamCrs.context()).toBe(s.streamCrs.context());
  });

  it('is the one stored for its file once the checksum of the file is known', () => {
    const s = openMixedScene();
    const file = fileNamed('stream.las'), sha = 'a'.repeat(64);
    s.stored.set(keyForSourceSha256(sha), { epsg: 32632, kind: 'projected', updatedAt: 1 });
    s.open(tile('a.las', UTM33));
    const t = s.stream(UTM31, undefined, { file });
    const alone = read(s);
    s.frameChanges.length = 0;
    expect(s.streamCrs.current()?.epsg).toBe(32631);
    expect(told(s, () => markSourceDigestSettled(file, sha))).toEqual(ONCE);
    expect(s.streamCrs.current()).toMatchObject({ epsg: 32632, source: 'user-override' });
    expect(read(s)).toEqual(alone);
    expect(s.frameChanges).toEqual([t]);
  });

  it('tells nobody when the checksum changes nothing about it', () => {
    const s = openMixedScene();
    const file = fileNamed('stream.las');
    s.open(tile('a.las', UTM33));
    s.stream(UTM31, undefined, { file });
    s.frameChanges.length = 0;
    expect(told(s, () => markSourceDigestSettled(file, 'b'.repeat(64)))).toEqual({ told: 0, revised: 0 });
    expect(s.frameChanges).toEqual([]);
  });

  it('is told once also when the loaded scan has a file of its own', () => {
    const s = openMixedScene();
    const file = fileNamed('stream.las'), sha = 'c'.repeat(64), a = tile('a.las', UTM33);
    rememberCloudFile(a, fileNamed('a.las'));
    s.stored.set(keyForSourceSha256(sha), { epsg: 32632, kind: 'projected', updatedAt: 1 });
    s.open(a);
    s.stream(UTM31, undefined, { file });
    expect(told(s, () => markSourceDigestSettled(file, sha))).toEqual(ONCE);
    expect(s.streamCrs.current()?.epsg).toBe(32632);
    expect(s.crs.current()?.epsg).toBe(32633);
  });
});

describe('a loaded scan whose system came from a session', () => {
  const SHA = 'e'.repeat(64);
  /** An import sets the system on the service (`setCrsOverride` in `main.ts`). */
  const fromSession = (s: MixedScene, scan: PointCloud): void => {
    s.crs.setOverride({ override: { epsg: 32632, kind: 'projected' }, detected: UTM33, source: 'user-override', target: scan, persist: false });
  };
  /** A scan with its file open, and a streamed file to open beside it. */
  function scene() {
    const s = openMixedScene(), a = tile('a.las', UTM33), own = fileNamed('a.las'), file = fileNamed('stream.las');
    rememberCloudFile(a, own);
    s.open(a);
    return { s, a, own, file, openStream: (f = file) => s.stream(UTM31, undefined, { file: f }) };
  }
  type Scene = ReturnType<typeof scene>;

  it.each<[string, (o: Scene) => void]>([
    ['before the stream opens', (o) => { fromSession(o.s, o.a); o.openStream(); }],
    ['while the stream is open', (o) => { o.openStream(); fromSession(o.s, o.a); }],
    ['and the stream is closed again', (o) => { o.openStream(); fromSession(o.s, o.a); o.s.closeStream(); }],
    ['and another large file takes the place of the stream', (o) => { o.openStream(); fromSession(o.s, o.a); o.openStream(fileNamed('stream.las')); }],
  ])('keeps its results when the checksum of the streamed file is computed or fails: the session is opened %s', (_, go) => {
    for (const settle of [(f: File) => markSourceDigestSettled(f, SHA), markSourceDigestFailed]) {
      const o = scene();
      go(o);
      const { current, context } = read(o.s);
      expect(current).toMatchObject({ epsg: 32632, source: 'user-override' });
      expect(told(o.s, () => settle(o.file)).revised).toBe(0);
      expect(read(o.s).current).toEqual(current);
      expect(read(o.s).context).toEqual(context);
    }
  });

  it('follows the checksum of its own file as without the stream', () => {
    const settled = (withStream: boolean) => {
      const o = scene();
      if (withStream) o.openStream();
      fromSession(o.s, o.a);
      return [told(o.s, () => markSourceDigestSettled(o.own, SHA)), told(o.s, () => markSourceDigestSettled(o.own, SHA)), read(o.s)];
    };
    expect(settled(true)).toEqual(settled(false));
  });

  it('follows the checksum of a file that was streamed before it was loaded', () => {
    const settled = (streamedFirst: boolean) => {
      const s = openMixedScene(), big = tile('big.las', UTM33), file = fileNamed('big.las');
      s.stored.set(keyForSourceSha256(SHA), { epsg: 32632, kind: 'projected', updatedAt: 1 });
      if (streamedFirst) { s.stream(UTM33, undefined, { file }); s.closeStream(); }
      rememberCloudFile(big, file);
      s.open(big);
      s.open(tile('b.las', UTM33));
      const drawn = s.states();
      const heard = told(s, () => markSourceDigestSettled(file, SHA));
      return { heard, drawn, states: s.states(), read: read(s) };
    };
    const alone = settled(false);
    expect(alone.heard.revised).toBe(1);
    expect(alone.states).not.toEqual(alone.drawn);
    expect(settled(true)).toEqual(alone);
  });
});

describe('the Coordinate system card beside a stream', () => {
  it.each(STREAMS)('sets the system of the active loaded scan: the stream declares %s', (_, crs) => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    s.stream(crs);
    const own = s.streamCrs.current();
    s.setCrs(32632);
    expect(s.crs.current()).toMatchObject({ epsg: 32632, source: 'user-override' });
    expect(s.crs.currentDatasetKey()).toBe('a.las');
    expect([...s.stored.keys()]).toEqual(['a.las']);
    expect(s.stored.get('a.las')).toMatchObject({ detectedEpsg: 32633 });
    expect(s.streamCrs.current()).toEqual(own);
  });

  it('"Use detected" goes back to what the loaded scan declares', () => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    s.setCrs(32632);
    s.stream(COLORADO_FEET);
    s.useDetected();
    expect(s.crs.current()).toMatchObject({ epsg: 32633, source: 'las-vlr' });
    expect(s.stored.size).toBe(0);
    expect(s.streamCrs.current()?.epsg).toBe(6430);
  });

  it('does it as without the stream: the same system, revision and calls', () => {
    const steps = (withStream: boolean) => {
      const s = openMixedScene();
      s.open(tile('a.las', UTM33));
      if (withStream) s.stream(COLORADO_FEET);
      const out = [told(s, () => s.setCrs(32632)), read(s), told(s, () => s.useDetected()), read(s)];
      return { out, frames: s.frameChanges.length };
    };
    expect(steps(true)).toEqual(steps(false));
  });

  /** A coordinator over loaded scans and a stream that the test names, with the notices of the card. */
  function card(active: PointCloud, stored: ReadonlyMap<string, object> = new Map()) {
    const kept = new Map<string, object>(stored);
    const service = new CrsService({ get: (k: string) => kept.get(k), set: (k: string, o: object) => void kept.set(k, { ...o, updatedAt: 1 }), clear: (k: string) => void kept.delete(k), keys: () => [...kept.keys()] } as never);
    const stream = { name: 'stream.las', kind: 'tiles' as const, renderOrigin: [1, 2, 3] as [number, number, number], crs: () => UTM31 };
    const viewer = { streamingCloud: null as unknown, clouds: () => ['a'], getCloud: () => active, setInspectCoordinateContext: vi.fn() };
    const showSuggestion = vi.fn<(s: OverrideSuggestion | null, a: CrsSuggestionActions) => void>();
    const showIdentityCheck = vi.fn<(c: CrsIdentityCheck | null, a: CrsIdentityActions) => void>();
    const notify = vi.fn();
    const coordinator = createCrsCoordinator({ crsService: service, getViewer: () => viewer as unknown as Viewer, isViewerReady: () => true, getActiveId: () => 'a', debug: false, notify, showSuggestion, showIdentityCheck });
    coordinator.refreshCrsForStaticCloud(active);
    const openStream = (): void => { viewer.streamingCloud = stream; coordinator.refreshCrsForStreamingCloud(stream); };
    return { service, kept, showSuggestion, showIdentityCheck, notify, openStream };
  }

  it('an accepted suggestion is applied to the loaded scan it was made for', () => {
    const c = card(tile('a.las', UTM33), new Map([['a.las', { epsg: 32632, kind: 'projected', updatedAt: 1 }], ['stream.las', { epsg: 32630, kind: 'projected', updatedAt: 1 }]]));
    c.openStream();
    // The one offered is still the loaded scan's, and it was offered once.
    expect(c.notify).toHaveBeenCalledTimes(1);
    const [suggestion, actions] = c.showSuggestion.mock.lastCall!;
    expect(suggestion).toMatchObject({ datasetKey: 'a.las', epsg: 32632 });
    actions.apply();
    expect(c.service.current()?.epsg).toBe(32632);
    expect(c.kept.get('stream.las')).toMatchObject({ epsg: 32630 });
  });

  it('"Confirm header CRS" is about the loaded scan', () => {
    const a = tile('a.las', UTM33), file = fileNamed('a.las');
    rememberCloudFile(a, file);
    const c = card(a, new Map([[keyForSourceSha256('d'.repeat(64)), { epsg: 32632, kind: 'projected', updatedAt: 1 }]]));
    c.openStream();
    markSourceDigestFailed(file);
    const [check, actions] = c.showIdentityCheck.mock.lastCall!;
    expect(check).toEqual({ name: 'a.las' });
    actions.confirm();
    expect(c.service.layerIdentityState(a)).toBe('confirmed');
    expect(c.showIdentityCheck.mock.lastCall![0]).toBeNull();
  });
});
