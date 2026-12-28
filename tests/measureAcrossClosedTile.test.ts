/**
 * measureAcrossClosedTile.test.ts: a measurement of each kind with points on two
 * tiles that are proven to share one frame, after one of the tiles is removed.
 * It says that a scan it was picked on is not open, states no figure, and has
 * its figure again when the tile opens. It does not say that the scans have no
 * common frame, which is what two open scans that share none read.
 *
 * The scans, the coordinate systems, the unit frames and the Measure tool are
 * the app's own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { CROSS_FRAME_MEASUREMENT, PICKED_SCAN_NOT_OPEN, type MeasurementKind } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';
import { gridScan, scanScene, UTM33, type ScanScene } from './support/scanScene';

beforeAll(() => {
  installFakeDom({ ns: true, textarea: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

const UTM = { ...UTM33, verticalEpsg: 5773 };
/** Tile `k` of one survey: 21 by 21 returns, 20 m east of the tile before. With no `crs` its file declares none. */
const tile = (name: string, k: number, crs?: object) =>
  Object.assign(gridScan(name, [500_000 + 20 * k, 4_500_000, 100], crs), { sourceDigest: `fp-${name}`, declaredPointCount: 441 });
const value = (s: ScanScene): string => s.measure.getSummaries()[0]!.value;

/** By kind: the returns on b.las after the first one on a.las, and what the measurement reads with both open. */
const KINDS: readonly (readonly [kind: MeasurementKind, onB: readonly number[], open: string])[] = [
  ['distance', [30], '20.616 m'],
  ['polyline', [30, 200], '28.900 m'],
  ['area', [30, 200], '8.2462 m²'],
  ['angle', [30, 200], '174.5°'],
  ['height', [200], '80.000 cm'],
  ['slope', [200], '2.77%'],
  ['profile', [30], '3D 20.616 m'],
  ['box', [200], '28.000 m × 7.000 m × 0.800 m'],
  ['volume', [30, 64], '85.000 m² footprint'],
];
const START = 25;

describe('two tiles of one frame, one of them removed', () => {
  it.each(KINDS)('a %s across both', (kind, onB, open) => {
    const s = scanScene();
    const a = s.open(tile('a.las', 0, UTM)), b = s.open(tile('b.las', 1, UTM));
    expect([a, b].map((id) => s.viewer.cloudCompatibility(id))).toEqual(['verified', 'verified']);
    s.tool(kind);
    s.click(a, [START]);
    s.click(b, onB);
    if (['polyline', 'area', 'volume'].includes(kind)) s.measure.finishCurrent();
    const both = value(s);
    expect(both).toContain(open);
    s.remove(a);
    expect(value(s)).toBe(PICKED_SCAN_NOT_OPEN);
    // The figure is back when the tile opens again.
    s.open(tile('a.las', 0, UTM));
    expect(value(s)).toBe(both);
  });

  it('a distance across two tiles that are both removed while another scan is open', () => {
    const s = scanScene();
    const a = s.open(tile('a.las', 0, UTM)), b = s.open(tile('b.las', 1, UTM));
    s.tool('distance');
    s.click(a, [START]);
    s.click(b, [30]);
    s.open(tile('c.las', 2, UTM));
    for (const id of [a, b]) {
      s.remove(id);
      expect(value(s)).toBe(PICKED_SCAN_NOT_OPEN);
    }
  });
});

describe('two scans that share no frame, one of them removed', () => {
  it('a distance across a scan with a system and one without names the systems first, then the scan that is not open', () => {
    const s = scanScene();
    const a = s.open(tile('a.las', 0, UTM)), b = s.open(tile('b.las', 1));
    s.tool('distance');
    s.click(a, [START]);
    s.click(b, [30]);
    expect(value(s)).toBe(CROSS_FRAME_MEASUREMENT);
    s.remove(a);
    expect(value(s)).toBe(PICKED_SCAN_NOT_OPEN);
  });

  it('a distance across two tiles, one given another system before it was removed, states no figure', () => {
    const s = scanScene();
    const [a, b] = ['a.las', 'b.las'].map((name, k) => { const id = s.open(tile(name, k)); s.setCrs(32633); return id; }) as [string, string];
    s.tool('distance');
    s.click(a, [START]);
    s.click(b, [30]);
    expect(value(s)).toContain('20.616 m');
    s.activate(a);
    s.setCrs(32631);
    expect(value(s)).toBe(CROSS_FRAME_MEASUREMENT);
    s.remove(a);
    expect(value(s)).toBe(PICKED_SCAN_NOT_OPEN);
  });
});
