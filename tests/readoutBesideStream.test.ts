/**
 * The coordinate readout of the probe with several scans open.
 *
 * A point reads in the coordinate system and along the up axis of the scan it
 * is on, a loaded one or the stream beside it, as it does with that scan open
 * alone.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { CrsInfo } from '../src/io/crs';
import type { PointCloud } from '../src/model/PointCloud';
import { at, COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const DEGREES: CrsInfo = { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true };
const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['US survey feet', COLORADO_FEET], ['another UTM zone', UTM31], ['WGS 84 degrees', DEGREES], ['no coordinate system', undefined],
];
const SCANS: readonly (readonly [string, () => PointCloud])[] = [
  ['a mesh with no coordinate system', () => gridTile('a.glb', [0, 0, 0], undefined, { format: 'glb' })],
  ['a point cloud in UTM 33N', () => gridTile('a.las', [500_000, 4_500_000, 100], UTM33)],
  ['a point cloud in degrees', () => gridTile('a.las', [14.8734567, 40.4, 100], DEGREES, { step: 0.0001 })],
  ['a point cloud with no coordinate system', () => gridTile('a.las', [500_000, 4_500_000, 100], undefined)],
];

beforeAll(installPage);

/** The stream, with one point loaded. */
const stream = (s: MixedScene, crs: CrsInfo | undefined) => s.stream(crs, [500_000, 4_600_000, 80], { node: Float32Array.of(12.3, 45.6, 8.8) });
const P = at(3, 7);

describe('the coordinate readout beside a stream', () => {
  for (const [scan, open] of SCANS) {
    it.each(STREAMS)(`reads ${scan} and the stream each as with that scan alone: the stream declares %s`, (_, crs) => {
      const loaded = openMixedScene(), streamed = openMixedScene(), both = openMixedScene();
      const own = loaded.readout(loaded.open(open()), P);
      stream(streamed, crs);
      const a = both.open(open());
      stream(both, crs);
      expect([both.readout(a, P), both.readout('stream')]).toEqual([own, streamed.readout('stream')]);
    });
  }

  it('reads the one scan that is open in the system it has', () => {
    const read = (s: MixedScene, open: () => PointCloud): string => s.readout(s.open(open()), P);
    expect(SCANS.map(([, open]) => read(openMixedScene(), open))).toEqual([
      'X 3.25 Z 0.55 Y 7.25 CRS unknown frame unresolved',
      'Easting 500,003.25 m Northing 4,500,007.25 m Height (datum unknown) 100.55 m EPSG:32633 georeferenced',
      'Longitude 15.123757° Latitude 40.650700° Height (datum unknown) 100.25 m EPSG:4326 georeferenced',
      'X 500,003.25 Y 4,500,007.25 Z 100.55 CRS unknown frame unresolved',
    ]);
    const s = openMixedScene();
    stream(s, COLORADO_FEET);
    expect(s.readout('stream')).toBe('Easting 500,012.30 ft Northing 4,600,045.60 ft Elevation 88.80 ft EPSG:6430 georeferenced');
  });

  it('follows a system set by hand on the stream while it was open alone', () => {
    const s = openMixedScene();
    stream(s, undefined);
    s.setCrs(32632);
    s.closeStream();
    const a = s.open(SCANS[1]![1]());
    stream(s, undefined);
    expect(s.readout('stream')).toBe('Easting 500,012.30 m Northing 4,600,045.60 m Height (datum unknown) 88.80 m EPSG:32632 georeferenced');
    expect(s.readout(a, P)).toContain('EPSG:32633');
  });
});

describe('the coordinate readout with two scans loaded', () => {
  it('reads each in its own system, whichever is active', () => {
    const alone = [UTM33, COLORADO_FEET].map((crs) => { const s = openMixedScene(); return s.readout(s.open(gridTile('a.las', [500_000, 4_500_000, 100], crs)), P); });
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33)), b = s.open(gridTile('b.las', [500_000, 4_500_000, 100], COLORADO_FEET));
    for (const active of [a, b]) {
      s.activate(active);
      expect([s.readout(a, P), s.readout(b, P)]).toEqual(alone);
    }
  });
});
