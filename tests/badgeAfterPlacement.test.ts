/**
 * The support badge of a measurement when a scan is placed after it was taken.
 *
 * A badge counts the returns around the points where the scans are drawn. A
 * scan that is opened, opened again or given another coordinate system is
 * placed once its system is known, and the badge is that of the placed scene:
 * its colour and its reasons do not say that a frame is missing which the
 * figure beside it is read in.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { CrsInfo } from '../src/io/crs';
import { at, gridTile, installPage, openMixedScene, UTM31, UTM33, UTM33_NO_DATUM, type MixedScene } from './support/mixedScene';

beforeAll(installPage);

const tileA = () => gridTile('a.las', [500_000, 4_500_000, 100], UTM33);
const tileB = (crs: CrsInfo = UTM33, z = 100) => gridTile('b.las', [500_030, 4_500_000, z], crs);

/** The figure and the badge of every row. */
const read = (s: MixedScene) => s.measure.getSummaries().map(({ name, value, trust }) => ({ name, value, trust }));

/** Work across both scans and on each one alone. */
function survey(s: MixedScene, a: string, b: string): void {
  s.draw('distance', [[a, at(0, 0)], [b, at(20, 3)]]);
  s.draw('height', [[a, at(0, 0)], [b, at(20, 3)]]);
  s.draw('distance', [[a, at(0, 0)], [a, at(20, 3)]]);
  s.draw('height', [[b, at(0, 0)], [b, at(20, 3)]]);
}

const SCENES: readonly (readonly [string, CrsInfo, number])[] = [
  ['in one frame', UTM33, 100],
  ['in one frame with another height origin', UTM33, 250],
  ['whose heights are not in one frame', UTM33_NO_DATUM, 250],
];

describe('a scan is placed after the work was taken', () => {
  for (const closed of ['a.las', 'b.las']) {
    it.each(SCENES)(`${closed} is closed and opened again beside a scan %s: the badges are those from before`, (_, crs, z) => {
      const s = openMixedScene(), files = { 'a.las': tileA(), 'b.las': tileB(crs, z) };
      const a = s.open(files['a.las']), b = s.open(files['b.las']);
      survey(s, a, b);
      const before = read(s);
      expect(before[0]!.trust?.grade).toBe('yellow');
      s.remove(closed === 'a.las' ? a : b);
      s.open(files[closed as 'a.las' | 'b.las']);
      expect(read(s)).toEqual(before);
    });
  }

  it.each(SCENES)('a system set by hand takes the scan out of the frame and back, beside a scan %s', (_, crs, z) => {
    const s = openMixedScene();
    const a = s.open(tileA()), b = s.open(tileB(crs, z));
    s.setCrs(32633);
    survey(s, a, b);
    const before = read(s);
    s.setCrs(32631);
    const other = openMixedScene();
    const a2 = other.open(tileA());
    other.open(tileB({ ...crs, epsg: UTM31.epsg, name: UTM31.name }, z));
    other.draw('distance', [[a2, at(0, 0)], [a2, at(20, 3)]]);
    expect(read(s)[2]).toEqual({ ...read(other)[0]!, name: 'Distance 2' });
    s.setCrs(32633);
    expect(read(s)).toEqual(before);
  });

  it('a second scan opened beside the work of the first does not raise its badge', () => {
    const s = openMixedScene();
    const a = s.open(tileA());
    s.draw('distance', [[a, at(0, 0)], [a, at(20, 3)]]);
    const before = read(s);
    expect(before[0]!.trust?.grade).toBe('yellow');
    s.open(tileB());
    expect(read(s)).toEqual(before);
  });
});
