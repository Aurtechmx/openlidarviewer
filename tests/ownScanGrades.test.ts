/**
 * ownScanGrades.test.ts
 *
 * The support grade of a measurement comes from the points of its own scan and
 * of the scans that share a frame with it. It is worked out again after the
 * scans are placed, and work of a scan that is not open has none.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import { supportLayers, type IntegrableEntry } from '../src/render/integrableClouds';
import type { Vec3 } from '../src/render/navMath';
import { AT, COLORADO_FEET, csvRecords, gridScan, installOwnScanDom, ownScanScene, UTM31, UTM33, UTM34, type OwnScanScene } from './support/ownScanScene';

beforeAll(installOwnScanDom);

const feet = () => gridScan('feet.las', AT.colorado, COLORADO_FEET);
const wide = () => gridScan('wide.las', AT.utm31, UTM31, { n: 101 });
const tile = () => gridScan('a.las', AT.utm33, UTM33);
/** A return in the middle of a 21 by 21 grid, and one in its corner. */
const MIDDLE = 21 * 10 + 10, CORNER = 0;
/** What the badge of each measurement says; null for one without a grade. */
const grades = (s: OwnScanScene) => s.measure.getMeasurements().map((m) => (m.trust ? [m.trust.grade, m.trust.caption, ...m.trust.reasons] : null));
const colours = (s: OwnScanScene) => grades(s).map((g) => g?.[0] ?? null);

describe('the support grade beside a scan in another coordinate system', () => {
  /** 60 ft past the edge of feet.las. */
  const OUTSIDE: Vec3 = [80.25, 0.25, 8.25];

  it('is the grade the scan gives alone, in the panel and in the CSV', async () => {
    const s = ownScanScene();
    const f = s.open(feet());
    s.draw(f, 'distance', [CORNER, 21 * 20]);
    s.draw(f, 'distance', [CORNER, OUTSIDE]);
    const alone = grades(s);
    expect(colours(s)).toEqual(['yellow', 'red']);
    s.open(wide());
    expect(grades(s)).toEqual(alone);
    expect(csvRecords((await s.file('csv')).text!).map((r) => r.support_grade)).toEqual(['yellow', 'red']);
    s.activate(f);
    s.draw(f, 'distance', [CORNER, OUTSIDE]);
    s.drag(s.measure.getMeasurements()[0]!, 1, OUTSIDE, f);
    expect(grades(s)).toEqual([alone[1], alone[1], alone[1]]);
  });

  it('is absent while the own scan is hidden or locked, as with the scan alone', () => {
    for (const beside of [false, true]) for (const shut of ['show', 'lock'] as const) {
      const s = ownScanScene();
      const f = s.open(feet());
      s.draw(f, 'distance', [CORNER, 21 * 20]);
      if (beside) s.open(wide());
      s[shut](f, shut === 'lock');
      s.units.onCrsChange();
      expect(grades(s)).toEqual([null]);
      s[shut](f, shut === 'show');
      s.units.onCrsChange();
      expect(colours(s)).toEqual(['yellow']);
    }
  });

  it('counts the points of both scans for work across them, and none of a third', () => {
    const s = ownScanScene();
    const f = s.open(feet());
    // The return in the far corner of a.las lies 10 above feet.las.
    const a = s.open(gridScan('a.las', AT.utm33, UTM33, { slope: 0.6 }));
    for (const to of [s.drawn(a, 21 * 20), OUTSIDE]) {
      s.measure.setActive(true);
      s.measure.setKind('distance');
      s.measure.addPoint(s.drawn(f, CORNER), s.viewer.getCloud(f));
      s.measure.addPoint(to, s.viewer.getCloud(a));
      expect(s.measure.getMeasurements().at(-1)!.pickLayers).toEqual([s.stableIdFor(f), s.stableIdFor(a)]);
    }
    const two = grades(s);
    expect(colours(s)).toEqual(['yellow', 'red']);
    s.open(gridScan('wide.las', AT.utm34, UTM34, { n: 101 }));
    expect(grades(s)).toEqual(two);
  });
});

describe('the support grade in one shared frame', () => {
  it('counts the points of every scan of the frame, and of no other', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    // b.las lies 30 east of a.las. The far end of the distance is a return of b.las.
    const b = s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM33));
    const far = s.drawn(b, MIDDLE);
    s.draw(a, 'distance', [MIDDLE, far]);
    expect(colours(s)).toEqual(['green']);
    s.show(b, false);
    s.units.onCrsChange();
    expect(colours(s)).toEqual(['red']);
    // wide.las has points at the same drawn place and shares no frame with it.
    s.open(wide());
    expect(colours(s)).toEqual(['red']);
    s.show(b, true);
    s.units.onCrsChange();
    expect(colours(s)).toEqual(['green']);
  });

  it('stays while the own scan is hidden or locked, when an Undo puts the work back and when another scan closes', () => {
    for (const shut of ['show', 'lock'] as const) {
      const s = ownScanScene();
      const a = s.open(tile());
      const c = s.open(gridScan('c.las', [500_300, 4_500_300, 100], UTM33));
      s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM33));
      const m = s.draw(a, 'distance', [MIDDLE, 21 * 8 + 8]);
      const before = grades(s);
      expect(colours(s), shut).toEqual(['green']);
      s.drag(m, 1, [150.25, 0.25, 8.25], a);
      expect(colours(s), shut).toEqual(['red']);
      s[shut](a, shut === 'lock');
      s.measure.undoLastPoint();
      expect(grades(s), shut).toEqual(before);
      expect(s.measure.restoreMeasurement(s.measure.removeMeasurement(m.id)!)).toBe(true);
      expect(grades(s), shut).toEqual(before);
      s.remove(c);
      expect(grades(s), shut).toEqual(before);
      // Offered again, its points are counted again.
      s[shut](a, shut === 'show');
      expect(s.measure.restoreMeasurement(s.measure.removeMeasurement(m.id)!)).toBe(true);
      expect(grades(s), shut).toEqual(before);
    }
  });

  it('is after an Undo the grade the work would have in the list', () => {
    const s = ownScanScene();
    let a = s.open(tile());
    // b.las goes on past the corner of a.las the distances start in.
    const b = s.open(gridScan('b.las', [499_990, 4_499_990, 100], UTM33));
    s.draw(a, 'distance', [CORNER, MIDDLE]);
    const m = s.draw(a, 'distance', [CORNER, MIDDLE]);
    /** Delete `m` and move its point, each with an Undo after `meanwhile`, and give the grade beside that of the distance left alone. */
    const undone = (meanwhile: () => void = () => {}): unknown[] => {
      const removed = s.measure.removeMeasurement(m.id)!;
      meanwhile();
      expect(s.measure.restoreMeasurement(removed)).toBe(true);
      const deleted = colours(s);
      expect(grades(s)[1]).toEqual(grades(s)[0]);
      s.drag(m, 0, [80.25, 0.25, 8.25], a);
      meanwhile();
      s.measure.undoLastPoint();
      expect(m.points[0]![0]).toBe(0.25);
      expect(grades(s)[1]).toEqual(grades(s)[0]);
      expect(colours(s)).toEqual(deleted);
      return colours(s);
    };
    const refresh = (): void => s.units.onCrsChange();
    expect(undone()).toEqual(['green', 'green']);
    s.show(b, false);
    expect(undone()).toEqual(['green', 'green']);
    expect(undone(refresh)).toEqual(['yellow', 'yellow']);
    s.show(b, true);
    expect(undone()).toEqual(['yellow', 'yellow']);
    expect(undone(refresh)).toEqual(['green', 'green']);
    expect(undone(() => { s.remove(a); a = s.open(tile()); })).toEqual(['green', 'green']);
    const removed = s.measure.removeMeasurement(m.id)!;
    s.remove(a);
    expect(s.measure.restoreMeasurement(removed)).toBe(true);
    expect(colours(s)).toEqual([null, null]);
  });

  it('names the layers that support a piece of work', () => {
    const layer = (over: Partial<IntegrableEntry> = {}): IntegrableEntry => ({ mesh: { visible: true }, compatibility: 'verified', mounted: true, ...over });
    const a = layer(), b = layer({ mesh: { visible: false } }), out = layer({ compatibility: 'incompatible', mounted: false }), level = layer({ compatibility: 'horizontal-only' });
    const open = new Map([['v1', a], ['v2', b], ['v3', out], ['v4', level]]);
    const names = new Map<IntegrableEntry, string | null>([[a, 'a'], [b, 'b'], [out, 'out'], [level, null]]);
    const of = (...on: string[]): string[] | null => { const set = supportLayers(open, on, (e) => names.get(e)!); return set && [...set]; };
    expect(of()).toBeNull();
    expect(of('a')).toEqual(['v1', 'v2']);
    expect(of('a', 'b')).toEqual(['v1', 'v2']);
    expect(of('out')).toEqual(['v3']);
    expect(of('a', 'out')).toEqual(['v1', 'v3']);
    expect(of('closed')).toEqual([]);
  });
});

describe('the support grade after the scans are placed', () => {
  const second = () => gridScan('b.las', [501_000, 4_500_500, 250], UTM33, { n: 81 });

  it('of work on an open scan stays as it was when a scan 1.1 km away opens', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    s.draw(a, 'area', [0, 420, 440, 20]);
    s.draw(a, 'distance', [10, [40.25, 10.25, 4.25]]);
    const alone = grades(s);
    expect(colours(s)).toEqual(['yellow', 'red']);
    const b = s.open(second(), { settled: false });
    expect(s.viewer.layerProjectOffset(b)).toEqual([1000, 500, 150]);
    expect(grades(s)).toEqual(alone);
    s.activate(a);
    expect(grades(s)).toEqual(alone);
  });

  it('of work on a scan that is opened again is the one it had', () => {
    const s = ownScanScene();
    s.open(tile());
    const b = s.open(second());
    s.draw(b, 'distance', [81 * 10 + 10, 81 * 30 + 10]);
    const before = grades(s);
    expect(colours(s)).toEqual(['green']);
    s.remove(b);
    expect(grades(s)).toEqual([null]);
    s.open(second(), { settled: false });
    expect(grades(s)).toEqual(before);
  });

  it('follows a scan that leaves the frame when its coordinate system is set by hand', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const b = s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM33));
    s.draw(a, 'distance', [MIDDLE, s.drawn(b, MIDDLE)]);
    expect(colours(s)).toEqual(['green']);
    s.override({ epsg: 32634, kind: 'projected' });
    expect(s.entry(b).compatibility).toBe('incompatible');
    expect(colours(s)).toEqual(['red']);
  });
});

describe('the support grade of work whose scan is not open', () => {
  /** a.las with a distance and a height on it, and c.las in another system, active. */
  const two = () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33, { step: 0.5, n: 41 }));
    const c = s.open(gridScan('c.las', AT.utm31, UTM31, { step: 0.5, n: 41 }));
    s.draw(a, 'distance', [0, 41 * 40]);
    s.draw(a, 'height', [0, 41 * 40]);
    expect(colours(s)).toEqual(['green', 'green']);
    return { s, a, c };
  };
  const BADGE = /Supported|measured return/;

  it('goes when the scan is removed, active or not', () => {
    for (const active of [false, true]) {
      const { s, a } = two();
      if (active) s.activate(a);
      s.remove(a);
      expect(grades(s)).toEqual([null, null]);
      for (const row of s.rows()) expect(row).not.toMatch(BADGE);
    }
  });

  it('goes as soon as the viewer has removed the scan', () => {
    const { s, a } = two();
    let told = 0;
    s.measure.setOnChange(() => { told++; });
    s.viewer.removeCloud(a);
    expect(grades(s)).toEqual([null, null]);
    expect(told).toBeGreaterThan(0);
  });

  it('does not come back when an Undo restores a deleted measurement', () => {
    const { s, a } = two();
    const removed = s.measure.removeMeasurement(s.measure.getMeasurements()[0]!.id)!;
    s.remove(a);
    expect(s.measure.restoreMeasurement(removed)).toBe(true);
    expect(grades(s)).toEqual([null, null]);
    expect(s.rows()[0]).not.toMatch(BADGE);
  });

  it('does not come back when an Undo restores a moved point', () => {
    const { s, a } = two();
    const m = s.measure.getMeasurements()[0]!;
    s.drag(m, 1, s.drawn(a, 41 * 20), a);
    s.remove(a);
    s.measure.undoLastPoint();
    expect(m.points[1]![0]).toBeCloseTo(20.25, 6);
    expect(grades(s)).toEqual([null, null]);
    expect(s.rows()[0]).not.toMatch(BADGE);
  });
});

describe('the support grade an Undo restores with the scan open', () => {
  it('is the one it had, also while the scan is hidden', () => {
    for (const hidden of [false, true]) {
      const s = ownScanScene();
      const a = s.open(tile());
      const m = s.draw(a, 'distance', [MIDDLE, CORNER]);
      const before = grades(s);
      expect(colours(s)).toEqual(['yellow']);
      s.drag(m, 1, [80.25, 0.25, 8.25], a);
      expect(colours(s)).toEqual(['red']);
      if (hidden) s.show(a, false);
      s.measure.undoLastPoint();
      expect(grades(s)).toEqual(before);
      const removed = s.measure.removeMeasurement(m.id)!;
      expect(s.measure.restoreMeasurement(removed)).toBe(true);
      expect(grades(s)).toEqual(before);
    }
  });

  it('follows a coordinate system that was set since', () => {
    const s = ownScanScene();
    const a = s.open(gridScan('plain.las', AT.local, undefined, { step: 0.5, n: 41 }));
    const m = s.draw(a, 'distance', [41 * 10 + 10, 41 * 30 + 10]);
    expect(colours(s)).toEqual(['yellow']);
    const removed = s.measure.removeMeasurement(m.id)!;
    s.override({ epsg: 32633, kind: 'projected' });
    expect(s.measure.restoreMeasurement(removed)).toBe(true);
    expect(colours(s)).toEqual(['green']);
  });
});

describe('the support grade of work that was graded while its scan was hidden', () => {
  /** The eye of scan `id` in the layer list. */
  const eye = (s: OwnScanScene, id: string, on: boolean): void => s.service.setVisible(id, on);
  /** Grade all work again, as a coordinate system that is set does. */
  const again = (s: OwnScanScene): void => s.units.onCrsChange();
  const inCsv = async (s: OwnScanScene) => csvRecords((await s.file('csv')).text!).map((r) => r.support_grade);

  it('comes when the scan is shown, alone and beside another scan', async () => {
    for (const beside of [false, true]) {
      const s = ownScanScene();
      const f = s.open(feet());
      if (beside) s.open(wide());
      s.draw(f, 'distance', [CORNER, 21 * 20]);
      s.draw(f, 'distance', [CORNER, [80.25, 0.25, 8.25]]);
      const drawn = grades(s);
      expect(colours(s)).toEqual(['yellow', 'red']);
      eye(s, f, false);
      expect(grades(s)).toEqual(drawn);
      again(s);
      expect(grades(s)).toEqual([null, null]);
      expect(await inCsv(s)).toEqual(['not graded', 'not graded']);
      eye(s, f, true);
      expect(grades(s)).toEqual(drawn);
      expect(await inCsv(s)).toEqual(['yellow', 'red']);
    }
  });

  it('comes when the isolation of another scan ends', () => {
    const s = ownScanScene();
    const f = s.open(feet());
    const w = s.open(wide());
    s.draw(f, 'distance', [CORNER, 21 * 20]);
    const drawn = grades(s);
    s.service.toggleSolo(w);
    again(s);
    expect(grades(s)).toEqual([null]);
    s.service.toggleSolo(w);
    expect(grades(s)).toEqual(drawn);
  });

  it('comes without taking the grade of work on a scan that stays hidden', () => {
    const s = ownScanScene();
    const f = s.open(feet());
    const w = s.open(wide());
    s.draw(f, 'distance', [CORNER, 21 * 20]);
    s.draw(w, 'distance', [CORNER, 101 * 20]);
    const drawn = grades(s);
    eye(s, w, false);
    again(s);
    expect(grades(s)).toEqual([drawn[0], null]);
    eye(s, f, false);
    eye(s, w, true);
    expect(s.viewer.isCloudVisible(f)).toBe(false);
    expect(grades(s)).toEqual(drawn);
  });

  it('waits until every scan the work is on is shown and unlocked', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const b = s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM33));
    s.draw(a, 'distance', [MIDDLE, 21 * 8 + 8]);
    s.measure.setActive(true);
    s.measure.setKind('distance');
    for (const on of [a, b]) s.measure.addPoint(s.drawn(on, MIDDLE), s.viewer.getCloud(on));
    const drawn = grades(s);
    expect(colours(s)).toEqual(['green', 'green']);
    for (const id of [a, b]) eye(s, id, false);
    again(s);
    expect(grades(s)).toEqual([null, null]);
    // The points of b.las lie in the same frame. They are not the scan the first distance is on.
    eye(s, b, true);
    expect(grades(s)).toEqual([null, null]);
    s.lock(a, true);
    eye(s, a, true);
    expect(grades(s)).toEqual([null, null]);
    s.lock(a, false);
    eye(s, b, false);
    eye(s, b, true);
    expect(grades(s)).toEqual(drawn);
  });

  it('comes alone: no chart and no volume is worked out, on the shown scan or on one that stays hidden', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    // The same ground surveyed again, in one frame with a.las.
    const b = s.open(gridScan('again.las', [500_000, 4_500_000, 101], UTM33, { slope: 0.3 }));
    const volume = s.draw(a, 'volume', [21 * 4 + 4, 21 * 4 + 16, 21 * 16 + 16, 21 * 16 + 4]);
    const profile = s.draw(a, 'profile', [MIDDLE - 8, MIDDLE + 8]);
    s.draw(b, 'distance', [CORNER, MIDDLE]);
    const drawn = grades(s);
    for (const id of [a, b]) eye(s, id, false);
    s.drag(volume, 2, s.drawn(a, 21 * 15 + 15), a);
    // Cut along Y, as in a file saved before the scan had its up axis.
    profile.derivedUpAxis = 'y';
    again(s);
    expect(grades(s)).toEqual([null, null, null]);
    const figures = () => [volume.volume, volume.derivedWithheld, profile.profileChart, profile.derivedWithheld, ...s.measure.getSummaries().map((row) => row.unread)];
    const withheld = figures();
    expect(withheld.slice(0, 4)).toEqual([undefined, expect.stringMatching(/^Cut and fill withheld: /), undefined, expect.stringMatching(/^Profile chart withheld: /)]);
    eye(s, b, true);
    expect(figures()).toEqual(withheld);
    expect(grades(s)).toEqual([null, null, drawn[2]]);
    eye(s, a, true);
    expect(figures()).toEqual(withheld);
    // The grade of work whose figure is withheld says so.
    expect(grades(s)).toEqual([expect.arrayContaining(['yellow', volume.derivedWithheld]), expect.arrayContaining(['yellow', profile.derivedWithheld]), drawn[2]]);
    again(s);
    expect(figures().slice(0, 4)).toEqual([expect.anything(), undefined, expect.anything(), undefined]);
    expect(grades(s)).toEqual(drawn);
  });

  it('comes to work that names no scan, as in an old session file', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const m = s.draw(a, 'distance', [MIDDLE, CORNER]);
    const drawn = grades(s);
    delete m.owner;
    delete m.pickLayers;
    eye(s, a, false);
    again(s);
    expect(grades(s)).toEqual([null]);
    eye(s, a, true);
    expect(grades(s)).toEqual(drawn);
  });

  it('is not looked for on a scan that is closed, nor beside a streamed scan', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const f = s.open(feet());
    s.draw(a, 'distance', [MIDDLE, CORNER]);
    s.remove(a);
    const g = s.open(wide());
    expect(grades(s)).toEqual([null]);
    let told = 0;
    s.measure.setOnChange(() => { told++; });
    const offAndOn = (id: string): number => { told = 0; eye(s, id, false); eye(s, id, true); return told; };
    expect(offAndOn(f)).toBe(0);
    s.draw(g, 'distance', [CORNER, 101 * 20]);
    s.stream([500_000, 4_500_000, 0], new Float32Array([1, 1, 1]), UTM33);
    s.measure.invalidateSnap();
    again(s);
    expect(grades(s)).toEqual([null, null]);
    expect(offAndOn(g)).toBe(0);
    expect(grades(s)).toEqual([null, null]);
  });

  it('comes to a deleted measurement too, for an Undo', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const m = s.draw(a, 'distance', [MIDDLE, CORNER]);
    const drawn = grades(s);
    const removed = s.measure.removeMeasurement(m.id)!;
    eye(s, a, false);
    again(s);
    eye(s, a, true);
    expect(s.measure.restoreMeasurement(removed)).toBe(true);
    expect(grades(s)).toEqual(drawn);
  });

  it('is told once, and nothing is told when every measurement has its grade', () => {
    const s = ownScanScene();
    const f = s.open(feet());
    s.draw(f, 'distance', [CORNER, 21 * 20]);
    const told: unknown[] = [];
    s.measure.setOnChange(() => { told.push(colours(s)); });
    eye(s, f, false);
    eye(s, f, true);
    expect(told).toEqual([]);
    eye(s, f, false);
    again(s);
    told.length = 0;
    eye(s, f, true);
    expect(told).toEqual([['yellow']]);
  });

  it('comes when the page around an embedded viewer shows the scan', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main.split('onToggleLayer: (id, visible) => { viewer.setCloudVisible(id, visible); if (visible) layerService.gradeShown(); ')).toHaveLength(2);
    const s = ownScanScene();
    const f = s.open(feet());
    s.draw(f, 'distance', [CORNER, 21 * 20]);
    s.viewer.setCloudVisible(f, false);
    again(s);
    s.viewer.setCloudVisible(f, true);
    s.service.gradeShown();
    expect(colours(s)).toEqual(['yellow']);
  });
});

describe('the line in the measure bar', () => {
  const hint = (s: OwnScanScene): string => (s.measure as unknown as { _hintEl: { textContent: string } })._hintEl.textContent;

  it('says what an Undo did, also after another scan is closed', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const c = s.open(gridScan('c.las', AT.utm31, UTM31));
    s.activate(a);
    const m = s.draw(a, 'distance', [MIDDLE, CORNER]);
    s.drag(m, 1, s.drawn(a, 21 * 5), a);
    s.measure.undoLastPoint();
    const said = hint(s);
    expect(said).toMatch(/^Vertex move undone\. /);
    s.remove(c);
    expect(hint(s)).toBe(said);
  });

  it('gives the next step again once a coordinate system is set', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const m = s.draw(a, 'distance', [MIDDLE, CORNER]);
    s.drag(m, 1, s.drawn(a, 21 * 5), a);
    const before = hint(s);
    s.measure.undoLastPoint();
    expect(hint(s)).toBe(`Vertex move undone. ${before}`);
    s.override({ epsg: 32633, kind: 'projected' });
    expect(hint(s)).toBe(before);
  });

  it('says what an Undo did while a scan was opening, also after that scan is placed', () => {
    const s = ownScanScene();
    const a = s.open(tile());
    const m = s.draw(a, 'distance', [MIDDLE, CORNER]);
    s.drag(m, 1, s.drawn(a, 21 * 5), a);
    let said = '';
    const b = s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM33), { pause: () => { s.measure.undoLastPoint(); said = hint(s); } });
    expect(said).toMatch(/^Vertex move undone\. /);
    expect(s.entry(b).mounted).toBe(true);
    expect(hint(s)).toBe(said);
  });
});

describe('the viewer', () => {
  it('names the layers that support a measurement', () => {
    const text = readFileSync(new URL('../src/render/Viewer.ts', import.meta.url), 'utf8');
    expect(text).toMatch(/setSnapLayers\(\(\) => this\._clouds, \(\) => !!this\._streaming, \(on\) => supportLayers\(this\._clouds, on, \(e\) => this\.layerSourceId\?\.\(e\.cloud\) \?\? e\.cloud\.name\)\);/);
  });
});
