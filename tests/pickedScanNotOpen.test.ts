/**
 * Work picked across two scans, one of which is closed afterwards.
 *
 * a.las and b.las are tiles of EPSG:32633 with one vertical datum, so both are
 * placed in one frame. After one is removed, the rows, the labels, the cards
 * and a total name the closed scan as the reason. They do not say that the
 * scans have no common coordinate system, or that a layer has no up axis.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import { chainUnitFrame } from '../src/app/measureLayerUnits';
import { CROSS_FRAME_MEASUREMENT, UNRESOLVED_UNIT_FRAME, UP_AXIS_CONFLICT, crossFrameRefusalText, ownerNotOpen, pickedUnitFrame, type Measurement, type MeasureUnitFrame } from '../src/render/measure/types';
import { at, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const NOT_OPEN = 'Not available: a scan this was picked on is not open. Open it again.';
const TOTAL_NOT_OPEN = 'not combined: a selected measurement was taken on a scan that is not open';

beforeAll(installPage);

const tileA = () => gridTile('a.las', [500_000, 4_500_000, 100], UTM33);
const tileB = (crs = UTM33) => gridTile('b.las', [501_000, 4_500_500, 250], crs);

function tiles(crsB = UTM33) {
  const s = openMixedScene();
  const a = s.open(tileA());
  const b = s.open(tileB(crsB));
  return { s, a, b };
}

const total = (s: MixedScene, ms: readonly Measurement[]) => chainUnitFrame(ms.map((m) => s.measure.unitFrameOf(m)));

describe('a scan the points were picked on is closed', () => {
  it.each(['a.las', 'b.las'])('%s closed: the row, the label, the card and the copied text name the closed scan', (closed) => {
    const { s, a, b } = tiles();
    const distance = s.draw('distance', [[a, at(0, 10)], [b, at(0, 10)]])!;
    const height = s.draw('height', [[a, at(0, 10)], [b, at(0, 10)]])!;
    expect(s.value(distance.id)).toBe('1.1281 km · 063° grid · 063° true · true N 0.00° from grid');
    expect(s.value(height.id)).toBe('150.00 m');
    s.remove(closed === 'a.las' ? a : b);
    const rows = s.rows();
    [distance, height].forEach((m, i) => {
      expect(s.value(m.id)).toBe(NOT_OPEN);
      expect(rows[i]).toContain(NOT_OPEN);
      expect(rows[i]).not.toContain('frame resolved');
      expect(s.card(m.id).value).toBe(NOT_OPEN);
      expect(s.card(m.id).copyText).toContain(NOT_OPEN);
      expect(s.card(m.id).copyText).not.toContain('frame resolved');
    });
    expect(s.labels().map((l) => l.text)).toEqual([NOT_OPEN, NOT_OPEN]);
  });

  it('the figure returns when the scan is opened again', () => {
    const { s, a, b } = tiles();
    const height = s.draw('height', [[a, at(0, 10)], [b, at(0, 10)]])!;
    s.remove(b);
    expect(s.value(height.id)).toBe(NOT_OPEN);
    s.open(tileB());
    expect(s.value(height.id)).toBe('150.00 m');
  });

  it('both scans closed beside a third one: the same reason, and no figure', () => {
    const { s, a, b } = tiles();
    s.open(gridTile('c.las', [500_100, 4_500_100, 120], UTM33));
    const distance = s.draw('distance', [[a, at(0, 10)], [b, at(0, 10)]])!;
    s.remove(a);
    s.remove(b);
    expect(s.value(distance.id)).toBe(NOT_OPEN);
  });

  it('two scans in two systems: their systems are the reason until one is closed', () => {
    const { s, a, b } = tiles(UTM31);
    const distance = s.draw('distance', [[a, at(0, 10)], [b, at(20, 10)]])!;
    expect(s.value(distance.id)).toBe(CROSS_FRAME_MEASUREMENT);
    s.remove(b);
    expect(s.value(distance.id)).toBe(NOT_OPEN);
  });

  it('a total names the closed scan, for work across two scans and for work on the closed one', () => {
    const { s, a, b } = tiles();
    const across = s.draw('distance', [[a, at(0, 10)], [b, at(0, 10)]])!;
    const onA = s.draw('distance', [[a, at(0, 10)], [a, at(20, 10)]])!;
    const onB = s.draw('distance', [[b, at(0, 10)], [b, at(20, 10)]])!;
    expect(total(s, [across, onA, onB])).toHaveProperty('frame.unitToMetres', 1);
    s.remove(b);
    expect(total(s, [across, onA])).toEqual({ refusal: TOTAL_NOT_OPEN });
    expect(total(s, [onA, onB])).toEqual({ refusal: TOTAL_NOT_OPEN });
    expect(total(s, [onA])).toHaveProperty('frame.unitToMetres', 1);
  });

  it('nothing is read again from the scan that stays open', () => {
    const { s, a, b } = tiles();
    const cuts: number[] = [];
    s.measure.setProfileSampler((p, q) => { cuts.push(Math.hypot(q[0] - p[0], q[1] - p[1])); return { samples: [{ distance: 0, height: 1 }, { distance: 10, height: 2 }], residentOnly: false }; });
    const profile = s.draw('profile', [[a, at(0, 10)], [b, at(0, 10)]])!;
    expect(cuts).toHaveLength(1);
    s.remove(b);
    s.measure.resampleProfilesInPlace();
    expect(s.measure.resampleProfile(profile.id, { corridorWidthM: 2 })).toBe(false);
    expect(cuts).toHaveLength(1);
  });

  it('work on the closed scan alone reads as before', () => {
    const { s, a, b } = tiles();
    const onB = s.draw('distance', [[b, at(0, 10)], [b, at(20, 10)]])!;
    s.remove(b);
    expect(s.value(onB.id)).toBe('20.1 (unit unverified)');
    expect(s.viewer.clouds()).toEqual([a]);
  });
});

describe('the order of the reasons', () => {
  const frame = (more: Partial<MeasureUnitFrame>): MeasureUnitFrame => ({
    unitToMetres: 1, verticalUnitToMetres: null, verticalUnitKnown: true, verticalUnitInvalid: false, crsKnown: true, geographic: false,
    verticalRefused: false, projected: true, up: [0, 0, 1], ...more,
  });

  it('a closed scan comes before another system and before another up axis', () => {
    const other = pickedUnitFrame([frame({ horizontalIdentity: 'epsg:32633' }), UNRESOLVED_UNIT_FRAME], true, [0, 0, 1]);
    expect(ownerNotOpen(other)).toBe(true);
    expect(other.crossFrameRefusal).toBe(true);
    expect(crossFrameRefusalText('height', other.upRefusal!)).toBe(NOT_OPEN);
    expect(crossFrameRefusalText('distance', other.upRefusal!)).toBe(NOT_OPEN);
    const yUp = pickedUnitFrame([frame({ up: [0, 1, 0] }), UNRESOLVED_UNIT_FRAME], true, [0, 0, 1]);
    expect(ownerNotOpen(yUp)).toBe(true);
    expect(yUp.upConflict).toBeUndefined();
    // Two open scans keep their own reasons.
    const systems = pickedUnitFrame([frame({ horizontalIdentity: 'epsg:32633' }), frame({ horizontalIdentity: 'epsg:32631', up: [0, 1, 0] })], true, [0, 0, 1]);
    expect(ownerNotOpen(systems)).toBe(false);
    expect(crossFrameRefusalText('distance', systems.upRefusal!)).toBe(CROSS_FRAME_MEASUREMENT);
    expect(crossFrameRefusalText('height', UP_AXIS_CONFLICT)).toBe(UP_AXIS_CONFLICT);
  });

  it('a total: the closed scan first', () => {
    const cross = pickedUnitFrame([frame({ horizontalIdentity: 'epsg:32633' }), frame({ horizontalIdentity: 'epsg:32631' })], true, [0, 0, 1]);
    expect(chainUnitFrame([cross, UNRESOLVED_UNIT_FRAME])).toEqual({ refusal: TOTAL_NOT_OPEN });
    expect(chainUnitFrame([frame({}), frame({ up: [0, 1, 0] }), UNRESOLVED_UNIT_FRAME])).toEqual({ refusal: TOTAL_NOT_OPEN });
    expect(chainUnitFrame([cross, frame({})])).toEqual({ refusal: CROSS_FRAME_MEASUREMENT });
    expect(chainUnitFrame([frame({}), frame({ up: [0, 1, 0] })])).toEqual({ refusal: 'not combined: the selected measurements sit on layers with different up axes' });
  });
});
