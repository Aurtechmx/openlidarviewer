/**
 * Work picked across two scans of one map grid whose heights share no frame.
 *
 * Two tiles in EPSG:32633 that name no vertical datum, or two different ones,
 * are placed beside each other in x and y, and each keeps its own height
 * origin. a.las starts at 100 m and b.las at 250 m, so a return at the foot of
 * each is drawn at one height while the files put them 150 m apart. Lengths and
 * areas on the map hold. A height, a slope, a profile, a box, a volume and an
 * angle do not, and say so with the reason the CSV and the GeoJSON give.
 *
 * Two datums are apart by an unknown amount also when both tiles start in the
 * same whole metre, so the names of the datums decide there.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import { chainUnitFrame } from '../src/app/measureLayerUnits';
import { measurementFigure } from '../src/app/measurementExportActions';
import type { CrsInfo } from '../src/io/crs';
import { CROSS_FRAME_MEASUREMENT, pickedUnitFrame, type Measurement, type MeasurementKind, type MeasureUnitFrame } from '../src/render/measure/types';
import { at, csvRows, gridTile, installPage, openMixedScene, UTM33, UTM33_NO_DATUM, type MixedScene } from './support/mixedScene';

const HEIGHTS = 'Not available: the points are on scans whose heights are not in one frame. Measure on one scan.';
/** Every kind that reads a height, with the returns it is clicked on: `a` and `b` are the two scans. */
const REFUSED: readonly (readonly [MeasurementKind, readonly (readonly ['a' | 'b', number])[]])[] = [
  ['height', [['a', at(0, 0)], ['b', at(20, 0)]]],
  ['slope', [['a', at(0, 0)], ['b', at(20, 0)]]],
  ['profile', [['a', at(0, 0)], ['b', at(20, 0)]]],
  ['box', [['a', at(0, 0)], ['b', at(20, 20)]]],
  ['volume', [['a', at(0, 0)], ['b', at(10, 0)], ['b', at(10, 20)], ['a', at(0, 20)]]],
  ['angle', [['a', at(0, 0)], ['b', at(0, 0)], ['b', at(20, 20)]]],
];

beforeAll(installPage);

/** The two tiles 30 m apart, b.las 150 m higher unless `lowB` says otherwise. The ground of each rises 2 m over its 20 m. */
function tiles(crsA: CrsInfo = UTM33_NO_DATUM, crsB: CrsInfo = UTM33_NO_DATUM, lowB = 250) {
  const s = openMixedScene();
  const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], crsA));
  const b = s.open(gridTile('b.las', [500_030, 4_500_000, lowB], crsB));
  const pick = (kind: MeasurementKind, picks: readonly (readonly ['a' | 'b', number])[]): Measurement =>
    s.draw(kind, picks.map(([scan, i]) => [scan === 'a' ? a : b, i] as const))!;
  return { s, a, b, pick };
}

const totalOf = (s: MixedScene, ms: readonly Measurement[]) => chainUnitFrame(ms.map((m) => s.measure.unitFrameOf(m)));

describe('two scans on one map grid with no common height frame', () => {
  it.each([['neither names a vertical datum', UTM33_NO_DATUM, UTM33_NO_DATUM], ['each names another one', UTM33, { ...UTM33, verticalDatum: 'NAVD88' }]] as const)(
    'no figure that reads a height is given: %s', (_, crsA, crsB) => {
      for (const [kind, picks] of REFUSED) {
        const { s, pick } = tiles(crsA, crsB);
        expect(s.states().map((l) => [l.compatibility, l.offset])).toEqual([['horizontal-only', null], ['horizontal-only', [30, 0, 0]]]);
        const m = pick(kind, picks);
        expect([kind, s.value(m.id)]).toEqual([kind, HEIGHTS]);
        const [row] = s.rows();
        expect(row).toContain(HEIGHTS);
        expect(row).not.toContain('Supported');
        expect(s.labels().map((l) => l.text)).toEqual([HEIGHTS]);
        expect(s.card(m.id).value).toBe(HEIGHTS);
        expect(s.card(m.id).copyText).toContain(HEIGHTS);
      }
    });

  it('a distance gives its horizontal length, says so, and keeps its bearing', () => {
    const { s, pick } = tiles();
    // 50 m on the map. The drawn heights differ by 2 m, the heights in the files by 152 m.
    const m = pick('distance', [['a', at(0, 0)], ['b', at(20, 0)]]);
    expect(s.value(m.id)).toBe('50.000 m horizontal · 090° grid');
    expect(s.labels().map((l) => l.text)).toEqual([expect.stringMatching(/^50\.000 m horizontal( \[|$)/)]);
    const [row] = s.rows();
    expect(row).toContain('50.000 m horizontal · 090° grid');
    expect(row).toContain('Run 50.000 m');
    expect(row).not.toMatch(/Rise|Grade/);
    expect(s.card(m.id).value).toBe('50.000 m horizontal · 090° grid');
    expect(s.card(m.id).copyText).toContain('50.000 m horizontal');
  });

  it('a polyline gives the horizontal length of each leg and of the whole line', () => {
    const { s, pick } = tiles();
    const m = pick('polyline', [['a', at(0, 0)], ['b', at(0, 0)], ['b', at(20, 0)]]);
    expect(s.value(m.id)).toBe('50.000 m horizontal');
    const labels = s.labels();
    expect(labels.filter((l) => !l.primary).map((l) => l.text)).toEqual(['30.000 m horizontal', '20.000 m horizontal']);
    expect(labels.find((l) => l.primary)!.text).toMatch(/^50\.000 m horizontal/);
  });

  it('an area gives its horizontal area alone', () => {
    const { s, pick } = tiles();
    const m = pick('area', [['a', at(0, 0)], ['b', at(10, 0)], ['b', at(10, 20)], ['a', at(0, 20)]]);
    expect(s.value(m.id)).toBe('800.00 m² horizontal');
    const [label] = s.labels();
    expect(label!.text).toMatch(/^800\.00 m² horizontal/);
    expect(label!.text).not.toContain('plane');
    const [row] = s.rows();
    expect(row).toContain('Horizontal 800.00 m²');
    expect(row).toContain('4 vertices');
    expect(row).not.toMatch(/Perimeter|Plane/);
  });

  it('the live label of an open shape reads as the click will', () => {
    const { s, a, b } = tiles();
    s.draw('polyline', [[a, at(0, 0)], [b, at(0, 0)]], false);
    s.hover(b, at(20, 0));
    expect(s.labels().map((l) => l.text)).toEqual(['50.000 m horizontal']);
    // One click so far, on a.las: the scan under the pointer decides.
    s.measure.setKind('height');
    s.draw('height', [[a, at(0, 0)]], false);
    s.hover(b, at(20, 0));
    expect(s.labels().filter((l) => l.primary).at(-1)!.text).toBe(HEIGHTS);
    s.hover(a, at(20, 0));
    expect(s.labels().filter((l) => l.primary).at(-1)!.text).toBe('2.0000 m');
  });

  it('a stored chart and a stored volume record are not shown', () => {
    const { s, a, b } = tiles();
    const pickLayers = ['layer-a.las', 'layer-b.las'];
    const pts = [s.drawn(a, at(0, 0)), s.drawn(b, at(20, 0)), s.drawn(b, at(20, 20))];
    s.measure.loadMeasurements([
      { id: 'p', name: 'Profile 1', kind: 'profile', points: pts.slice(0, 2), pickLayers, profileChart: [{ distance: 0, height: 0.25, gap: false }, { distance: 50, height: 2.25, gap: false }] },
      { id: 'v', name: 'Volume 1', kind: 'volume', points: pts, closed: true, pickLayers, volume: { fill: 10, cut: 2, net: 8, area: 500, referenceZ: 0.25, sampleCount: 100, density: 1 } },
    ] as unknown as Measurement[]);
    expect(s.summary('p').value).toBe(HEIGHTS);
    expect(s.summary('p').profileChart).toBeUndefined();
    expect(s.card('p').canWorkbench).toBe(false);
    expect(s.summary('v').value).toBe(HEIGHTS);
    expect(s.summary('v').volumeBaseLevel).toBeUndefined();
  });

  it('a volume record saved with the units of its scans keeps its figures', () => {
    const feetUp = { ...UTM33_NO_DATUM, verticalUnitToMetres: 0.3048 };
    const { s, a, b } = tiles(feetUp, feetUp);
    s.measure.loadMeasurements([{
      id: 'v', name: 'Volume 1', kind: 'volume', closed: true, points: [s.drawn(a, at(0, 0)), s.drawn(b, at(20, 0)), s.drawn(b, at(20, 20))], pickLayers: ['layer-a.las', 'layer-b.las'],
      volume: { fill: 10, cut: 2, net: 8, footprintArea: 500, referenceZ: 0.25, pointsInPolygon: 100, densityNative: 1, confidence: 'medium', horizontalUnitToMetres: 1, verticalUnitToMetres: 0.3048 },
    } as unknown as Measurement]);
    s.measure.refreshUnitFrames();
    expect(s.measure.getMeasurements()[0]!.volume).toMatchObject({ fill: 10, cut: 2, net: 8 });
  });

  it('a total refuses such work and says why, and the sum of single-scan work stays', () => {
    const { s, pick } = tiles();
    const across = pick('distance', [['a', at(0, 0)], ['b', at(0, 0)]]);
    const onA = pick('distance', [['a', at(0, 0)], ['a', at(0, 20)]]);
    const onA2 = pick('distance', [['a', at(0, 0)], ['a', at(20, 0)]]);
    expect(totalOf(s, [onA, across])).toEqual({ refusal: 'not combined: a selected measurement has points on scans whose heights are not in one frame' });
    expect(totalOf(s, [onA, onA2])).toHaveProperty('frame.unitToMetres', 1);
  });

  it('the CSV and the GeoJSON refuse it, and so does the figure of a review package', async () => {
    const { s, pick } = tiles();
    const m = pick('distance', [['a', at(0, 0)], ['b', at(20, 0)]]);
    for (const out of [await s.csv(), await s.geojson()]) {
      expect(out.files).toEqual([]);
      expect(out.said.join(' ')).toContain('has points on scans whose heights are not in one frame');
    }
    const why: string[] = [];
    expect(await measurementFigure(s.exportDeps, m.id, (w) => { why.push(w); })).toEqual([]);
    expect(why).toEqual(['its points are on scans whose heights are not in one frame']);
  });

  it('a clip region prints its two sides, which read no height', () => {
    const { s, a, b } = tiles();
    s.measure.boxFootprint = true;
    const m = s.draw('box', [[a, at(0, 0)], [b, at(20, 20)]])!;
    expect(m.clipRegion).toBe(true);
    expect(s.value(m.id)).toBe('50.000 m × 20.000 m  · clip region: full scan height');
  });
});

describe('a shape that stands upright between two such scans', () => {
  const WALL = 'The outline has no area on the map, and the points are on scans whose heights are not in one frame. Measure on one scan.';
  /** The two tiles above each other. a.las rises 10 m over its 20 m and b.las is flat, so at(20, 3) of one is drawn 10 m above that of the other. */
  function stacked(crs: CrsInfo = UTM33_NO_DATUM) {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], crs, { slope: 0.5 }));
    const b = s.open(gridTile('b.las', [500_000, 4_500_000, 250], crs, { slope: 0 }));
    return { s, a, b, bar: (): string => s.measure.hint.textContent! };
  }

  it('an angle with an upright arm is saved, and gives the reason as every angle does', () => {
    const { s, a, b, bar } = stacked();
    const m = s.draw('angle', [[a, at(9, 3)], [a, at(20, 3)], [b, at(20, 3)]])!;
    expect(m?.kind).toBe('angle');
    expect(s.value(m.id)).toBe(HEIGHTS);
    expect(s.measure.draftPointCount).toBe(0);
    expect(bar()).not.toContain('Click the third point');
  });

  it('an area on a wall is not saved, and the bar names the heights as the reason', () => {
    const { s, a, b, bar } = stacked();
    s.draw('area', [[a, at(0, 3)], [a, at(20, 3)], [b, at(20, 3)]]);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(s.measure.draftPointCount).toBe(3);
    expect(bar()).toContain(`${WALL} Undo a vertex or adjust it, then finish.`);
    s.measure.setActive(false);
    expect(bar()).toContain(`Area polygon not saved. ${WALL}`);
  });

  it('an area on a wall that was saved in one frame gives the reason once the heights are apart', () => {
    const { s, a, b } = stacked(UTM33);
    const m = s.draw('area', [[a, at(0, 3)], [a, at(20, 3)], [b, at(20, 3)]])!;
    expect(s.value(m.id)).toMatch(/ m²$/);
    const apart = stacked().s;
    apart.measure.loadMeasurements([m]);
    expect(apart.value(m.id)).toBe(`no area: ${WALL}`);
  });

  it('an outline along one line in space keeps its own reason', () => {
    const { s, a, b, bar } = stacked();
    s.draw('area', [[a, at(0, 3)], [b, at(10, 3)], [b, at(20, 3)]]);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(bar()).toContain('Polygon collapses to a line: pick non-collinear points.');
    expect(bar()).not.toContain('heights');
  });

  it('on one scan both have their figures', () => {
    const { s, a } = stacked();
    const on = (kind: MeasurementKind, points: readonly [number, number, number][]): Measurement => {
      s.measure.setActive(true);
      s.measure.setKind(kind);
      for (const p of points) s.measure.addPoint(p, s.viewer.getCloud(a));
      s.measure.finishCurrent();
      return s.measure.getMeasurements().at(-1)!;
    };
    expect(s.value(on('angle', [[9, 3, 1], [3, 3, 1], [3, 3, 13]]).id)).toBe('90.0°');
    expect(s.value(on('area', [[3, 3, 1], [11, 3, 1], [11, 3, 7], [3, 3, 7]]).id)).toBe('48.000 m²');
  });
});

describe('two vertical datums whose tiles start in the same whole metre', () => {
  // The lowest returns are at 100.25 m and 100.65 m, so both files get the height origin 100.
  const NAVD88: CrsInfo = { ...UTM33, verticalDatum: 'NAVD88 height', verticalEpsg: 5703 };
  const NGVD29: CrsInfo = { ...UTM33, verticalDatum: 'NGVD29 height', verticalEpsg: 7968 };
  const PAIRS: readonly (readonly [string, CrsInfo, CrsInfo])[] = [
    ['NAVD88 beside NGVD29', NAVD88, NGVD29], ['NAVD88 beside no datum', NAVD88, UTM33_NO_DATUM], ['no datum beside NAVD88', UTM33_NO_DATUM, NAVD88],
    ['two names no code is known for', { ...UTM33, verticalDatum: 'Site datum A' }, { ...UTM33, verticalDatum: 'Site datum B' }],
  ];

  it.each(PAIRS)('no figure that reads a height is given: %s', (_, crsA, crsB) => {
    for (const [kind, picks] of REFUSED) {
      const { s, pick } = tiles(crsA, crsB, 100.4);
      expect(s.states().map((l) => [l.compatibility, l.offset])).toEqual([['horizontal-only', null], ['horizontal-only', [30, 0, 0]]]);
      const m = pick(kind, picks);
      expect([kind, s.value(m.id)]).toEqual([kind, HEIGHTS]);
      expect(s.rows()[0]).not.toContain('Supported');
      expect(s.labels().map((l) => l.text)).toEqual([HEIGHTS]);
      expect(s.card(m.id).copyText).toContain(HEIGHTS);
    }
  });

  it.each(PAIRS)('a length and an area are read on the map, and a total and both files refuse: %s', async (_, crsA, crsB) => {
    const { s, pick } = tiles(crsA, crsB, 100.4);
    const distance = pick('distance', [['a', at(0, 0)], ['b', at(20, 0)]]);
    const line = pick('polyline', [['a', at(0, 0)], ['b', at(0, 0)], ['b', at(20, 0)]]);
    const area = pick('area', [['a', at(0, 0)], ['b', at(10, 0)], ['b', at(10, 20)], ['a', at(0, 20)]]);
    expect([distance, line, area].map((m) => s.value(m.id))).toEqual(['50.000 m horizontal · 090° grid · 090° true · true N 0.00° from grid', '50.000 m horizontal', '800.00 m² horizontal']);
    expect(s.rows()[0]).toContain('Run 50.000 m');
    expect(s.rows()[0]).not.toMatch(/Rise|Grade/);
    expect(totalOf(s, [distance])).toEqual({ refusal: 'not combined: a selected measurement has points on scans whose heights are not in one frame' });
    expect([(await s.csv()).files, (await s.geojson()).files]).toEqual([[], []]);
  });

  it('two tiles that both name no datum, and one datum spelled two ways, read as before', async () => {
    const plain = tiles(UTM33_NO_DATUM, UTM33_NO_DATUM, 100.4);
    const height = plain.pick('height', [['a', at(0, 0)], ['b', at(0, 0)]]);
    expect(plain.s.value(height.id)).toBe('40.000 cm');
    expect((await plain.s.csv()).files).not.toEqual([]);
    // The code and the name stand for one datum, so the two are in one frame.
    const spelled = tiles(NAVD88, { ...UTM33, verticalDatum: 'NAVD88' }, 100.4);
    expect(spelled.s.states().map((l) => l.compatibility)).toEqual(['verified', 'verified']);
    expect(spelled.s.value(spelled.pick('height', [['a', at(0, 0)], ['b', at(0, 0)]]).id)).toBe('40.000 cm');
    expect(spelled.s.value(spelled.pick('distance', [['a', at(0, 0)], ['b', at(0, 0)]]).id)).toMatch(/^30\.003 m · 090° grid/);
  });
});

describe('scans that share a frame, and single-scan work, read as before', () => {
  it('two tiles with one vertical datum', async () => {
    const { s, pick } = tiles(UTM33, UTM33);
    expect(s.states().map((l) => [l.compatibility, l.offset])).toEqual([['verified', null], ['verified', [30, 0, 150]]]);
    const distance = pick('distance', [['a', at(0, 0)], ['b', at(20, 0)]]);
    const height = pick('height', [['a', at(0, 0)], ['b', at(20, 0)]]);
    // 50 m across and 152 m up.
    expect(s.value(distance.id)).toBe('160.01 m · 090° grid · 090° true · true N 0.00° from grid');
    expect(s.value(height.id)).toBe('152.00 m');
    expect(s.summary(distance.id).lineMetrics?.verticalM).toBeCloseTo(152, 3);
    expect(s.rows()[0]).toMatch(/Run 50\.000 m · Rise 152\.00 m/);
    const [row] = csvRows((await s.csv()).files[0]!.text);
    expect(Number(row!.length_m)).toBeCloseTo(Math.hypot(50, 152), 2);
  });

  it('work on one scan beside a scan whose heights are not in its frame', () => {
    const { s, pick } = tiles();
    const on = pick('distance', [['b', at(0, 0)], ['b', at(20, 0)]]);
    expect(s.value(on.id)).toBe('20.100 m · 090° grid · 090° true · true N 0.00° from grid');
    expect(s.value(pick('height', [['b', at(0, 0)], ['b', at(20, 0)]]).id)).toBe('2.0000 m');
    expect(s.value(pick('slope', [['b', at(0, 0)], ['b', at(20, 0)]]).id)).toBe('10.00% · 5.7°');
    expect(s.summary(on.id).lineMetrics?.verticalM).toBeCloseTo(2, 4);
  });
});

describe('the frame of work across two scans, from the places of its scans', () => {
  const frame = (base: [number, number, number], more: Partial<MeasureUnitFrame> = {}): MeasureUnitFrame => ({
    horizontalIdentity: 'horizontal:EPSG:32633', base, unitToMetres: 1, verticalUnitToMetres: null, verticalUnitKnown: true, verticalUnitInvalid: false,
    crsKnown: true, geographic: false, verticalRefused: false, projected: true, projectedEpsg: 32633, up: [0, 0, 1], ...more,
  });
  const A: [number, number, number] = [500_000, 4_500_000, 100];

  it('one place gives one frame, and the places are not part of it', () => {
    const f = pickedUnitFrame([frame(A), frame([...A])], true, [0, 0, 1]);
    expect(f.heightRefusal).toBeUndefined();
    expect(f.crossFrameRefusal).toBeUndefined();
    expect(f).not.toHaveProperty('base');
    expect(pickedUnitFrame([frame(A)], false, [0, 0, 1])).not.toHaveProperty('base');
  });

  it('another place along the up axis withholds the heights alone', () => {
    const f = pickedUnitFrame([frame(A), frame([500_000, 4_500_000, 250])], true, [0, 0, 1]);
    expect(f.heightRefusal).toBe(HEIGHTS);
    expect(f).toMatchObject({ unitToMetres: 1, crsKnown: true, projected: true, projectedEpsg: 32633 });
    expect(f.crossFrameRefusal).toBeUndefined();
    // Y-up scans: the axis is the scans' own.
    const y = { up: [0, 1, 0] as [number, number, number] };
    expect(pickedUnitFrame([frame(A, y), frame([500_000, 4_500_150, 100], y)], true, [0, 0, 1]).heightRefusal).toBe(HEIGHTS);
    expect(pickedUnitFrame([frame(A, y), frame([500_000, 4_500_000, 250], y)], true, [0, 0, 1]).crossFrameRefusal).toBe(true);
  });

  it('another vertical datum in one place withholds the heights, also when only one scan names one', () => {
    for (const [one, other] of [['epsg:5703', 'epsg:7968'], ['epsg:5703', null], [null, 'epsg:5703'], ['epsg:5703', undefined]] as const) {
      const f = pickedUnitFrame([frame(A, { verticalIdentity: one }), frame([...A], { verticalIdentity: other })], true, [0, 0, 1]);
      expect(f.heightRefusal).toBe(HEIGHTS);
      expect(f.crossFrameRefusal).toBeUndefined();
      expect(f).not.toHaveProperty('verticalIdentity');
    }
    for (const same of ['epsg:5703', null, undefined]) {
      const f = pickedUnitFrame([frame(A, { verticalIdentity: same }), frame([...A], { verticalIdentity: same })], true, [0, 0, 1]);
      expect([f.heightRefusal, f.crossFrameRefusal]).toEqual([undefined, undefined]);
      expect(f).not.toHaveProperty('verticalIdentity');
    }
    // Work on one scan has nothing to compare.
    expect(pickedUnitFrame([frame(A, { verticalIdentity: 'epsg:5703' })], false, [0, 0, 1]).heightRefusal).toBeUndefined();
  });

  it('another vertical datum with no up axis in common withholds every figure', () => {
    const y = { up: [0, 1, 0] as [number, number, number] };
    const f = pickedUnitFrame([frame(A, { verticalIdentity: 'epsg:5703' }), frame([...A], { verticalIdentity: null, ...y })], true, [0, 0, 1]);
    expect(f).toMatchObject({ crossFrameRefusal: true, upConflict: true });
    expect(f.heightRefusal).toBeUndefined();
    // Without a second datum the up axes alone decide.
    expect(pickedUnitFrame([frame(A), frame([...A], y)], true, [0, 0, 1])).toMatchObject({ upConflict: true });
    expect(pickedUnitFrame([frame(A), frame([...A], y)], true, [0, 0, 1]).crossFrameRefusal).toBeUndefined();
  });

  it('another place in x or y withholds every figure', () => {
    for (const b of [[500_010, 4_500_000, 100], [500_000, 4_500_010, 250]] as [number, number, number][]) {
      const f = pickedUnitFrame([frame(A), frame(b)], true, [0, 0, 1]);
      expect(f.crossFrameRefusal).toBe(true);
      expect(f.upRefusal).toBe(CROSS_FRAME_MEASUREMENT);
      expect(f.heightRefusal).toBeUndefined();
    }
  });

  it('the vertical units of the scans do not reach a horizontal figure', () => {
    // Heights in metres on one scan and in feet, or in an unreadable unit, on the other.
    for (const more of [{ verticalUnitToMetres: 0.3048 }, { verticalUnitInvalid: true, verticalUnitKnown: false }] as Partial<MeasureUnitFrame>[]) {
      const both = [frame(A), frame([500_000, 4_500_000, 250], more)];
      for (const own of [both, [...both].reverse()]) {
        expect(pickedUnitFrame(own, true, [0, 0, 1])).toMatchObject({ heightRefusal: HEIGHTS, unitToMetres: 1, crsKnown: true, verticalUnitToMetres: null, verticalUnitInvalid: false });
      }
    }
  });
});
