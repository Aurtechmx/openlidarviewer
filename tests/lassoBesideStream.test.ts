/**
 * A lasso volume while a large LAS is streamed from disk beside a loaded scan.
 *
 * The lasso reads the loaded scans that are shown and unlocked, and the stream
 * only when there is none. The volume in its message, the reason it is refused
 * for and the check its Save makes are in the coordinate system of the scan
 * whose points it read, so the message and the saved row state one figure.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { CrsInfo } from '../src/io/crs';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, US_FOOT, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const DEGREES: CrsInfo = { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true };
const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['US survey feet', COLORADO_FEET], ['another UTM zone', UTM31], ['WGS 84 degrees', DEGREES], ['no coordinate system', undefined],
];

beforeAll(installPage);

const tile = (crs: CrsInfo | undefined) => gridTile('a.las', [500_000, 4_500_000, 100], crs, { n: 81, step: 0.25 });
const scan = (crs: CrsInfo | undefined): { s: MixedScene; a: string } => {
  const s = openMixedScene();
  return { s, a: s.open(tile(crs)) };
};

/** The points the stream has loaded: a slope of the same shape as the loaded scan's, twice as steep. */
const resident = (): Float32Array => {
  const p: number[] = [];
  for (let i = 0; i <= 80; i++) for (let j = 0; j <= 80; j++) p.push(i / 4, j / 4, i / 20);
  return Float32Array.from(p);
};

/** The message, and the row its Save adds, or what Save says when it adds none. */
function measured(s: MixedScene): { said: string; row: string | null } {
  const r = s.lasso();
  if (!r.save) return { said: r.said, row: null };
  const { said, saved } = r.save();
  return { said: r.said, row: saved ? s.value(saved.id) : said };
}

/** The same result with the scan it was read from in its message, since the stream was left out. */
const fromA = (r: ReturnType<typeof measured>): ReturnType<typeof measured> => ({ ...r, said: r.said.replace(' points · ', ' points · from a.las only · ') });

describe('a lasso on a loaded scan beside a stream', () => {
  it.each(STREAMS)('states and saves the volume it has with the scan alone: the stream declares %s', (_, crs) => {
    const alone = measured(scan(UTM33).s);
    const { s } = scan(UTM33);
    s.stream(crs);
    const beside = measured(s);
    expect(alone.said).toMatch(/^Lasso volume: fill 175\.32 m³ · cut 0\.6188 m³ · net 174\.70 m³/);
    expect(alone.row).toMatch(/^249\.50 m² · \+175\.32 m³ fill/);
    expect(beside).toEqual(fromA(alone));
  });

  it.each(STREAMS)('on a scan with no coordinate system is refused as with the scan alone: the stream declares %s', (_, crs) => {
    const alone = measured(scan(undefined).s);
    const { s } = scan(undefined);
    s.stream(crs);
    expect(alone.said).toMatch(/^Volume can't be claimed in this CRS: No CRS metadata was detected/);
    expect(measured(s)).toEqual(alone);
  });

  it('follows a system set on the scan by hand', () => {
    const set = (stream: boolean): MixedScene => {
      const { s } = scan(undefined);
      s.setCrs(32633);
      if (stream) s.stream(COLORADO_FEET);
      return s;
    };
    expect(measured(set(true))).toEqual(fromA(measured(set(false))));
  });
});

describe('a lasso that reads the stream', () => {
  const alone = (): MixedScene => {
    const s = openMixedScene();
    s.stream(COLORADO_FEET, undefined, { node: resident() });
    return s;
  };

  it('is in the units of the stream, with the loaded scan hidden', () => {
    const { s, a } = scan(UTM33);
    s.stream(COLORADO_FEET, undefined, { node: resident() });
    s.hide(a);
    const r = measured(s);
    expect(r).toEqual(measured(alone()));
    expect(r.said).toContain('streamed points not highlighted');
    const net = Number(/net ([\d.]+) m³/.exec(r.said)?.[1]);
    expect(net).toBeGreaterThan(0);
    expect(net).toBeLessThan(400 * US_FOOT ** 3 * 2);
  });

  it('keeps those units after a click on the row of a loaded scan', () => {
    const { s, a } = scan(UTM33);
    const b = s.open(gridTile('b.las', [500_100, 4_500_000, 100], UTM33));
    s.stream(COLORADO_FEET, undefined, { node: resident() });
    s.activate(a);
    s.hide(a);
    s.hide(b);
    expect(measured(s).said).toBe(measured(alone()).said);
  });
});
