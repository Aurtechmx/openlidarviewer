/**
 * ownScanFigures.test.ts
 *
 * A volume, a profile and the section behind it are worked out from the scan
 * they were drawn on. Beside a scan that shares no frame with it, that scan is
 * read alone; when it cannot be read, the row says why.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import { buildResultModel, measurementRowText } from '../src/app/measureResultModel';
import { ownershipViewOf } from '../src/app/measurementOwnership';
import { emptySectionStatus, prepareWorkbenchSection } from '../src/app/profileWorkbenchSection';
import { sheetMeasurements } from '../src/app/sheetMeasurements';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { HEIGHTS_NOT_IN_ONE_FRAME, type Measurement } from '../src/render/measure/types';
import type { ProfileSectionResult } from '../src/render/measure/profileSectionSeam';
import type { Vec3 } from '../src/render/navMath';
import { AT, COLORADO_FEET, DEGREES, gridScan, installOwnScanDom, ownScanScene, PILE_LINE, PILE_RING, pileAt, pileScan, UTM31, UTM33, UTM33_NO_DATUM, UTM34, type OwnScanScene } from './support/ownScanScene';

beforeAll(installOwnScanDom);

const survey = () => gridScan('survey.las', AT.utm33, UTM33);
const pile = () => pileScan('pile.las', AT.colorado, COLORADO_FEET);
/** The four corners of a 21 by 21 grid scan. */
const CORNERS = [0, 21 * 20, 21 * 20 + 20, 20];
const GRID_LINE = [10, 21 * 20 + 10];

const volumeOf = (m: Measurement) => ({ fill: m.volume?.fill, cut: m.volume?.cut, points: m.volume?.pointsInPolygon });
const heightsOf = (m: Measurement): number[] => (m.profileChart ?? []).map((s) => s.height).filter((h): h is number => typeof h === 'number' && Number.isFinite(h));
const sourcesOf = (m: Measurement): string[] => (m.profileProvenance?.sources ?? []).map((s) => s.displayName);
const row = (s: OwnScanScene, m: Measurement): string => s.rows()[s.measure.getMeasurements().findIndex((x) => x.id === m.id)]!;
const section = (s: OwnScanScene, m: Measurement, on?: readonly string[]): ProfileSectionResult =>
  s.seam.section({ a: m.points[0]!, b: m.points[1]!, ...(on ? { on } : {}) })!;

/** Drag corner `vi` of a measurement and let it go on return `i` of scan `id`, the one it is on: an edit that keeps the outline. */
const edit = (s: OwnScanScene, m: Measurement, vi: number, id: string, i: number): void => s.drag(m, vi, s.drawn(id, i), id);

/** A volume or a profile picked on returns of several scans. */
function across(s: OwnScanScene, kind: 'volume' | 'profile', picks: readonly (readonly [string, number])[]): Measurement {
  s.measure.setActive(true);
  s.measure.setKind(kind);
  for (const [id, i] of picks) s.measure.addPoint(s.drawn(id, i), s.viewer.getCloud(id));
  s.measure.finishCurrent();
  return s.measure.getMeasurements().at(-1)!;
}

/** pile.las measured with nothing else open. */
function pileAlone(cloud = pile()) {
  const s = ownScanScene();
  const p = s.open(cloud);
  return { s, p, volume: s.draw(p, 'volume', PILE_RING), profile: s.draw(p, 'profile', PILE_LINE) };
}

describe('a scan beside another in another coordinate system', () => {
  it('gives the volume it gives alone', () => {
    const alone = pileAlone();
    expect(alone.volume.volume!.pointsInPolygon).toBe(784);
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    expect(volumeOf(s.draw(p, 'volume', PILE_RING))).toEqual(volumeOf(alone.volume));
  });

  it('gives the profile it gives alone', () => {
    const alone = pileAlone();
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    const m = s.draw(p, 'profile', PILE_LINE);
    expect(sourcesOf(m)).toEqual(['pile.las']);
    expect(m.profileChart).toEqual(alone.profile.profileChart);
    expect(Math.max(...heightsOf(m))).toBeCloseTo(4.75, 2);
  });

  it('keeps both when the other scan is opened after the line and the outline are drawn, and when the profile is resampled', () => {
    const { s, p, volume, profile } = pileAlone();
    const chart = profile.profileChart;
    s.open(survey());
    s.measure.resampleProfile(profile.id, { corridorWidthM: null, groundPercentile: null, sampleCount: null });
    expect(sourcesOf(profile)).toEqual(['pile.las']);
    expect(profile.profileChart).toEqual(chart);
    expect(volumeOf(s.draw(p, 'volume', PILE_RING))).toEqual(volumeOf(volume));
  });

  it('keeps the profile when more of a stream is loaded and when an end is dragged away and back', () => {
    const { s, p, profile } = pileAlone();
    const chart = profile.profileChart;
    s.open(survey());
    s.measure.resampleProfilesInPlace();
    expect(sourcesOf(profile)).toEqual(['pile.las']);
    expect(profile.profileChart).toEqual(chart);
    s.drag(profile, 1, s.drawn(p, pileAt(16, 10)), p);
    expect(sourcesOf(profile)).toEqual(['pile.las']);
    expect(profile.profileChart).not.toEqual(chart);
    s.drag(profile, 1, s.drawn(p, PILE_LINE[1]!), p);
    expect(profile.profileChart).toEqual(chart);
  });

  it('gives a scan with no coordinate system its own volume', () => {
    const alone = pileAlone(pileScan('pile.las', AT.local));
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pileScan('pile.las', AT.local));
    expect(volumeOf(s.draw(p, 'volume', PILE_RING))).toEqual(volumeOf(alone.volume));
  });

  it('leaves the scan of another zone out of a volume on the reference scan', () => {
    const alone = ownScanScene();
    const a0 = alone.open(gridScan('a.las', AT.utm33, UTM33));
    const want = volumeOf(alone.draw(a0, 'volume', CORNERS));
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33));
    s.open(gridScan('b.las', AT.utm31, UTM31, { slope: -0.5 }));
    s.activate(a);
    expect(volumeOf(s.draw(a, 'volume', CORNERS))).toEqual(want);
  });
});

describe('the raw section of a profile', () => {
  it('reads the scan the profile was drawn on, as the chart does', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    const m = s.draw(p, 'profile', PILE_LINE);
    const got = section(s, m, [s.stableIdFor(p)]);
    expect(got.sources.map((x) => x.name)).toEqual(['pile.las']);
    expect(got.leftOutScans).toBe(1);
    expect(got.points.count).toBeGreaterThan(0);
    // A return of that scan is followed back to it, one of the other scan is not.
    const out = new Float64Array(3);
    expect(s.seam.locateReturn({ kind: 'static', id: s.stableIdFor(p), pointIndex: PILE_LINE[0]! }, out, [s.stableIdFor(p)])).toBe('linked');
    expect([...out]).toEqual(s.drawn(p, PILE_LINE[0]!));
    expect(s.seam.returnReaders([s.stableIdFor(p)])('static', 'layer-survey.las')).toBe('unavailable');
  });

  it('has a key of its own for each scan the work is drawn on', () => {
    const s = ownScanScene();
    const a = s.open(survey());
    const p = s.open(pile());
    const key = (id: string) => s.seam.sourcesKey([s.stableIdFor(id)]);
    expect(key(p)).not.toBe(key(a));
    expect(key(p)).not.toBe(s.seam.sourcesKey());
    const before = key(p);
    s.show(p, false);
    expect(key(p)).not.toBe(before);
    // Nothing is read in the states below, and each has a key of its own.
    const hidden = key(p);
    s.show(p, true);
    s.lock(p, true);
    expect(key(p)).not.toBe(hidden);
    const [on, other] = [[a, p], [a, s.open(pileScan('third.las', AT.utm34, UTM34))]].map((ids) => ids.map(s.stableIdFor));
    expect(section(s, { points: [[0, 0, 0], [10, 0, 0]] as Vec3[] } as Measurement, on).sources).toEqual([]);
    expect(s.seam.sourcesKey(on)).not.toBe(s.seam.sourcesKey(other));
  });

  it('says why there is nothing to show', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    const m = s.draw(p, 'profile', PILE_LINE);
    const status = (): string => prepareWorkbenchSection({ section: section(s, m, [s.stableIdFor(p)]), canvas: { width: 0, height: 0, clientWidth: 300, clientHeight: 100, getContext: () => null } as never, devicePixelRatio: 1 } as never).view.status;
    s.show(p, false);
    expect(status()).toBe('No returns to show: a scan this profile was drawn on is hidden. Show it in Data to section it.');
    s.show(p, true);
    s.lock(p, true);
    expect(status()).toBe('No returns to show: a scan this profile was drawn on is locked. Unlock it in Data to section it.');
    s.lock(p, false);
    // The scan is read and the corridor crosses no return of it: the scan left out is not the reason.
    const beyond = section(s, { points: [[200, 200, 0], [210, 200, 0]] as Vec3[] } as Measurement, [s.stableIdFor(p)]);
    expect(beyond.leftOutScans).toBe(1);
    expect(prepareWorkbenchSection({ section: beyond, canvas: { width: 0, height: 0, clientWidth: 300, clientHeight: 100, getContext: () => null } as never, devicePixelRatio: 1 } as never).view.status).toBe(emptySectionStatus(0));
  });
});

/** Two tiles in one zone, 30 apart, with no vertical datum. */
function two() {
  const s = ownScanScene();
  const a = s.open(gridScan('a.las', AT.utm33, UTM33_NO_DATUM));
  const b = s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM33_NO_DATUM));
  return { s, a, b };
}

const APART = {
  volume: 'No cut and fill: its points are on scans whose heights are not in one frame. Draw the volume on one scan.',
  profile: 'No chart: its points are on scans whose heights are not in one frame. Draw the profile on one scan.',
} as const;

const HIDDEN = {
  volume: 'No cut and fill: a scan this volume is drawn on was hidden. Show it in Data, then draw the volume again.',
  profile: 'No chart: a scan this profile is drawn on was hidden. Show it in Data, then draw the profile again.',
} as const;

describe('work that cannot be read says why', () => {
  it('two tiles with no common vertical datum: work on one is read from that one', () => {
    const { s, a } = two();
    const alone = ownScanScene();
    const want = volumeOf(alone.draw(alone.open(gridScan('a.las', AT.utm33, UTM33_NO_DATUM)), 'volume', CORNERS));
    const v = s.draw(a, 'volume', CORNERS);
    expect(volumeOf(v)).toEqual(want);
    expect(sourcesOf(s.draw(a, 'profile', GRID_LINE))).toEqual(['a.las']);
  });

  it('two tiles with no common vertical datum: work across both is read from neither', () => {
    const { s, a, b } = two();
    const v = across(s, 'volume', [[a, 0], [b, 21 * 20], [b, 21 * 20 + 20], [a, 20]]);
    const p = across(s, 'profile', [[a, 10], [b, 21 * 20 + 10]]);
    expect(v.volume).toBeUndefined();
    expect(p.profileChart).toBeUndefined();
    // The reason stands under a headline that states a figure, and not under one that is a refusal.
    const states = (m: Measurement): boolean => /\d m/.test(s.measure.getSummaries().find((x) => x.id === m.id)!.value);
    expect(row(s, v).includes(APART.volume)).toBe(states(v));
    expect(row(s, p).includes(APART.profile)).toBe(states(p));
  });

  it('not under a headline that is itself a refusal', () => {
    const s = ownScanScene();
    s.open(survey());
    const d = s.open(gridScan('degrees.las', AT.degrees, DEGREES));
    s.show(d, false);
    const v = s.draw(d, 'volume', CORNERS);
    expect(v.volume).toBeUndefined();
    expect(row(s, v)).toMatch(/^not available: horizontal CRS units are not ground distances/);
    expect(row(s, v)).not.toContain('No cut and fill');
  });

  it('a hidden or locked own scan is not replaced by another scan', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    const v = s.draw(p, 'volume', PILE_RING);
    // A draft finished after its scan was hidden, then after it was locked.
    const finishAfter = (kind: 'volume' | 'profile', picks: readonly number[], change: () => void): Measurement => {
      s.measure.setActive(true);
      s.measure.setKind(kind);
      const n = s.measure.getMeasurements().length;
      for (const i of picks.slice(0, -1)) s.measure.addPoint(s.drawn(p, i), s.viewer.getCloud(p));
      change();
      s.measure.addPoint(s.drawn(p, picks.at(-1)!), s.viewer.getCloud(p));
      s.measure.finishCurrent();
      expect(s.measure.getMeasurements()).toHaveLength(n + 1);
      return s.measure.getMeasurements().at(-1)!;
    };
    expect(v.volume!.pointsInPolygon).toBe(784);
    const hiddenV = finishAfter('volume', PILE_RING, () => s.show(p, false));
    expect(hiddenV.volume).toBeUndefined();
    expect(row(s, hiddenV)).toContain('No cut and fill: a scan this volume is drawn on was hidden. Show it in Data, then draw the volume again.');
    const hiddenP = finishAfter('profile', PILE_LINE, () => s.show(p, false));
    expect(hiddenP.profileChart).toBeUndefined();
    expect(row(s, hiddenP)).toContain('No chart: a scan this profile is drawn on was hidden. Show it in Data, then draw the profile again.');
    s.show(p, true);
    const lockedV = finishAfter('volume', PILE_RING, () => s.lock(p, true));
    expect(lockedV.volume).toBeUndefined();
    expect(row(s, lockedV)).toContain('No cut and fill: a scan this volume is drawn on was locked. Unlock it in Data, then draw the volume again.');
    const lockedP = finishAfter('profile', PILE_LINE, () => s.lock(p, true));
    expect(row(s, lockedP)).toContain('No chart: a scan this profile is drawn on was locked. Unlock it in Data, then draw the profile again.');
  });

  /** A volume and a profile on pile.las, hidden beside a scan of another zone. */
  const hiddenWork = () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pileScan('pile.las', AT.utm34, UTM34));
    s.show(p, false);
    return { s, p, work: [s.draw(p, 'volume', PILE_RING), s.draw(p, 'profile', PILE_LINE)] };
  };
  const copied = (s: OwnScanScene, m: Measurement): string =>
    buildResultModel(s.measure.getSummaries().find((x) => x.id === m.id)!, { datumResolved: true, layersProven: true, verticalReferenceKnown: true } as never).copyText!;

  it('in the copied text and in the report as in the row', async () => {
    const { s, work } = hiddenWork();
    const values = (await s.report()).measurementValues;
    for (const m of work) {
      const why = HIDDEN[m.kind as keyof typeof HIDDEN];
      expect(row(s, m).split(why), m.kind).toHaveLength(2);
      expect(copied(s, m), m.kind).toContain(` · ${why}`);
      expect(values.get(m.id), m.kind).toContain(` · ${why}`);
    }
  });

  it('in the files of the measurements', async () => {
    const { s } = hiddenWork();
    const [, volume, profile] = (await s.file('csv')).text!.split('\n');
    expect(volume).toContain(`; ${HIDDEN.volume}`);
    expect(profile).toContain(`; ${HIDDEN.profile}`);
    const { features } = JSON.parse((await s.file('geojson')).text!) as { features: { properties: Record<string, unknown> }[] };
    expect(features.map((f) => [f.properties.volume_withheld, f.properties.chart_withheld])).toEqual([[HIDDEN.volume, undefined], [undefined, HIDDEN.profile]]);
    const { findings } = JSON.parse((await s.file('json')).text!) as { findings: { caveats?: string[] }[] };
    expect(findings.map((f) => f.caveats?.[0])).toEqual([HIDDEN.volume, HIDDEN.profile]);
  });

  it('beside the volume on a map sheet, in each language of the sheet', () => {
    const { s, p, work } = hiddenWork();
    s.show(p, true);
    s.lock(p, true);
    s.draw(p, 'volume', PILE_RING);
    const listed = sheetMeasurements(s.viewer, ownershipViewOf(s.viewer, s.stableIdFor, p));
    expect(listed.map((m) => [m.kind, ...m.notes])).toEqual([['volume', HIDDEN.volume], ['profile'], ['volume', HIDDEN.volume.replace('hidden. Show', 'locked. Unlock')]]);
    expect(work).toHaveLength(2);
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      const missed: string[] = [];
      const words = mapSheetWords({ lang, numberStyle: 'point' }, (t) => missed.push(t));
      for (const m of listed) for (const note of m.notes) expect(words.translate(note), lang).not.toBe(note);
      expect(missed, lang).toEqual([]);
    }
  });

  it('until its figure is read', () => {
    const s = ownScanScene();
    const a = s.open(survey());
    const p = s.open(pile());
    s.show(p, false);
    const v = s.draw(p, 'volume', PILE_RING);
    expect(row(s, v)).toContain('was hidden');
    s.show(p, true);
    s.drag(v, 0, s.drawn(p, pileAt(2, 2)), p);
    expect(v.volume!.pointsInPolygon).toBeGreaterThan(784);
    expect(row(s, v)).not.toContain('was hidden');
    const removed = s.measure.removeMeasurement(v.id)!;
    expect(removed.chartWithheld).toBeUndefined();
    s.measure.restoreMeasurement(removed);
    // Edited once more with its scan closed, it has no figure for another reason.
    s.remove(p);
    expect(s.active()).toBe(a);
    s.drag(v, 0, [4, 4, 0.25]);
    expect(v.volume).toBeUndefined();
    expect(row(s, v)).not.toContain('was hidden');
  });
});

describe('the reason work has no figure', () => {
  /** A volume and a profile across two scans whose heights are not in one frame. */
  const apart = (s: OwnScanScene, a: string, b: string) =>
    [across(s, 'volume', [[a, 0], [b, 21 * 20], [b, 21 * 20 + 20], [a, 20]]), across(s, 'profile', [[a, 10], [b, 21 * 20 + 10]])] as const;
  /** The measurements as a session keeps and loads them (`sessionIo.ts`). */
  const reopen = (s: OwnScanScene): readonly Measurement[] => {
    s.measure.loadMeasurements(JSON.parse(JSON.stringify(s.measure.getMeasurements().map((m) => s.measure.loadedProfile(m)))) as Measurement[]);
    expect(s.measure.recutDerived()).toEqual({ recut: 0, withheld: 0 });
    return s.measure.getMeasurements();
  };
  const says = (s: OwnScanScene): (string | undefined)[] => s.measure.getSummaries().map((x) => x.unread);

  it('is there when the session is opened again', () => {
    const { s, a, b } = two();
    apart(s, a, b);
    // Scans whose heights are not in one frame are the headline of work across them.
    const headlines = (): string[] => s.measure.getSummaries().map((x) => x.value);
    expect(headlines()).toEqual([HEIGHTS_NOT_IN_ONE_FRAME, HEIGHTS_NOT_IN_ONE_FRAME]);
    const [v, p] = reopen(s);
    expect(headlines()).toEqual([HEIGHTS_NOT_IN_ONE_FRAME, HEIGHTS_NOT_IN_ONE_FRAME]);
    expect(row(s, v!)).toContain(HEIGHTS_NOT_IN_ONE_FRAME);
    expect(row(s, p!)).toContain(HEIGHTS_NOT_IN_ONE_FRAME);
  });

  it('is there when the session is opened before the scan it names is shown', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    s.show(p, false);
    s.draw(p, 'volume', PILE_RING);
    const [v] = reopen(s);
    expect(row(s, v!)).toContain('No cut and fill: a scan this volume is drawn on was hidden.');
  });

  it('stays when the work of another scan moves with it', () => {
    const s = ownScanScene();
    s.open(survey());
    const n = s.open(gridScan('n.las', [500_100, 4_500_100, 105], undefined));
    const d = s.draw(n, 'distance', [0, 20]);
    const p = s.open(pileScan('pile.las', AT.utm34, UTM34));
    s.show(p, false);
    const v = s.draw(p, 'volume', PILE_RING), line = s.draw(p, 'profile', PILE_LINE);
    const before = d.points[0]![0];
    s.activate(n);
    s.override({ epsg: 32633, kind: 'projected' });
    // The scan is placed in the frame of the survey, and the list is a new one with its work moved.
    expect(s.measure.getMeasurements()[0]!.points[0]![0]).toBeCloseTo(before + 100, 6);
    expect(says(s)).toEqual([undefined, HIDDEN.volume, HIDDEN.profile]);
    expect(row(s, v)).toContain(HIDDEN.volume);
    expect(row(s, line)).toContain(HIDDEN.profile);
  });

  it('goes with the frames, and the figure is worked out from every scan it is on', () => {
    const s = ownScanScene();
    // Both files start at one corner, so neither is drawn at another place once they share the frame.
    const a = s.open(gridScan('a.las', AT.utm33, UTM33)), b = s.open(gridScan('b.las', AT.utm33, UTM31, { slope: 0.5 }));
    const [v, p] = apart(s, a, b);
    expect([v.volume, p.profileChart]).toEqual([undefined, undefined]);
    s.activate(a);
    s.override({ epsg: 32631, kind: 'projected' });
    expect([a, b].map((id) => s.entry(id).compatibility)).toEqual(['verified', 'verified']);
    expect(says(s)).toEqual([undefined, undefined]);
    const [again, line] = apart(s, a, b);
    expect(again.volume!.pointsInPolygon).toBeGreaterThan(441);
    expect(volumeOf(v)).toEqual(volumeOf(again));
    expect(sourcesOf(p)).toEqual(['a.las', 'b.las']);
    expect(p.profileChart).toEqual(line.profileChart);
    expect(row(s, v)).toBe(row(s, again).replace(again.name, v.name));
    expect(row(s, p)).toBe(row(s, line).replace(line.name, p.name));
  });

  it('is that its scans were apart, once one of them is drawn at another place in the frame they share', () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33)), b = s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM31));
    const x = s.draw(a, 'distance', [0, 20]).points[0]![0];
    const [v] = apart(s, a, b);
    const at = v.points.map((q) => [...q]);
    s.activate(a);
    s.override({ epsg: 32631, kind: 'projected' });
    const work = s.measure.getMeasurements();
    // The work on a.las moves with it. The outline and the line are on both scans and stay, with a message.
    expect(work[0]!.points[0]![0]).toBeCloseTo(x - 30, 6);
    expect(work[1]!.points).toEqual(at);
    expect(s.toasts.at(-1)).toContain('2 measurements name another scan too, so they did not move. Check them, or measure again.');
    expect([work[1]!.volume, work[2]!.profileChart]).toEqual([undefined, undefined]);
    const DRAWN_APART = [
      'No cut and fill: its scans were not in one frame when it was drawn. Draw the volume again.',
      'No chart: its scans were not in one frame when it was drawn. Draw the profile again.',
    ];
    expect(says(s)).toEqual([undefined, ...DRAWN_APART]);
    expect(row(s, work[1]!)).toContain(DRAWN_APART[0]);
    // It stays so while one of the scans is hidden and shown again.
    for (const on of [false, true]) {
      s.show(b, on);
      s.activate(b);
      expect(work[1]!.volume).toBeUndefined();
    }
    expect(says(s)).toEqual([undefined, ...DRAWN_APART]);
  });

  it('goes at the next refresh once the scan it names is shown again', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    s.show(p, false);
    const v = s.draw(p, 'volume', PILE_RING), line = s.draw(p, 'profile', PILE_LINE);
    s.show(p, true);
    s.activate(p);
    const alone = pileAlone();
    expect(volumeOf(v)).toEqual(volumeOf(alone.volume));
    expect(line.profileChart).toEqual(alone.profile.profileChart);
    expect([v, line].map((m) => m.derivedUpAxis)).toEqual(['z', 'z']);
    expect(says(s)).toEqual([undefined, undefined]);
  });

  it('leaves the figures that were read alone, and a volume withheld after an edit is counted when it is cut again', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    const v = s.draw(p, 'volume', PILE_RING), line = s.draw(p, 'profile', PILE_LINE), edited = s.draw(p, 'volume', PILE_RING);
    s.measure.resampleProfile(line.id, { corridorWidthM: null, groundPercentile: null, sampleCount: 200 });
    const { volume } = v, { profileChart } = line;
    s.show(p, false);
    edit(s, edited, 0, p, PILE_RING[0]!);
    expect(says(s).map((why) => why !== undefined)).toEqual([false, false, true]);
    s.activate(p);
    expect(says(s).map((why) => why !== undefined)).toEqual([false, false, true]);
    s.show(p, true);
    expect(s.measure.recutDerived()).toEqual({ recut: 1, withheld: 0 });
    expect(edited.volume).toEqual(volume);
    expect(v.volume).toBe(volume);
    expect(line.profileChart).toBe(profileChart);
    expect(says(s)).toEqual([undefined, undefined, undefined]);
  });

  it('goes with a list that brings the figure', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    const v = s.draw(p, 'volume', PILE_RING), saved = JSON.stringify([v]);
    s.show(p, false);
    edit(s, v, 0, p, PILE_RING[0]!);
    s.measure.loadMeasurements(JSON.parse(saved) as Measurement[]);
    expect(says(s)).toEqual([undefined]);
    expect(s.measure.removeMeasurement(v.id)!.chartWithheld).toBeUndefined();
  });

  it('goes when the profile is resampled once its scan is shown', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    s.show(p, false);
    const line = s.draw(p, 'profile', PILE_LINE);
    expect(row(s, line)).toContain('was hidden');
    s.show(p, true);
    expect(s.measure.resampleProfile(line.id, { corridorWidthM: null, groundPercentile: null, sampleCount: null })).toBe(true);
    expect(line.profileChart).toEqual(pileAlone().profile.profileChart);
    expect(row(s, line)).not.toContain('was hidden');
    expect(s.measure.getSummaries()[0]!.profileChartWithheld).toBeUndefined();
    expect(says(s)).toEqual([undefined]);
  });

  it('goes with the corridor the profile had when it was edited while its scan was hidden', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    const line = s.draw(p, 'profile', PILE_LINE), other = s.draw(p, 'profile', PILE_LINE);
    s.measure.resampleProfile(line.id, { corridorWidthM: 1, groundPercentile: 50, sampleCount: null });
    // The settings a new profile starts from are the automatic ones again.
    s.measure.resampleProfile(other.id, { corridorWidthM: null, groundPercentile: null, sampleCount: null });
    const { profileCorridorWidth: width, profileChart: chart } = line;
    expect(width).not.toBe(other.profileCorridorWidth);
    s.show(p, false);
    edit(s, line, 0, p, PILE_LINE[0]!);
    expect(row(s, line)).toContain('No chart: a scan this profile is drawn on was hidden.');
    s.show(p, true);
    s.activate(p);
    expect(line).toMatchObject({ profileCorridorWidth: width, profileGroundPercentile: 50 });
    expect(line.profileChart).toEqual(chart);
  });

  it('stays with work that names no scan, which is not read from the one that is left', () => {
    const { s, a, b } = two();
    s.measure.setActive(true);
    s.measure.setKind('volume');
    s.measure.setOwnerProvider(null);
    for (const i of CORNERS) s.measure.addPoint(s.drawn(a, i));
    s.measure.finishCurrent();
    const v = s.measure.getMeasurements().at(-1)!;
    const why = 'No cut and fill: the visible scans have no proven shared vertical datum. Hide all but one, then draw the volume again.';
    expect([v.pickLayers, v.owner]).toEqual([undefined, undefined]);
    expect(says(s)).toEqual([why]);
    s.show(a, false);
    s.activate(b);
    expect(says(s)).toEqual([why]);
    expect(v.volume).toBeUndefined();
  });

  it('follows the scan from hidden to locked', () => {
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    s.show(p, false);
    const v = s.draw(p, 'volume', PILE_RING);
    s.show(p, true);
    s.lock(p, true);
    s.activate(p);
    expect(row(s, v)).toContain('No cut and fill: a scan this volume is drawn on was locked. Unlock it in Data, then draw the volume again.');
    expect(row(s, v)).not.toContain('was hidden');
  });
});

describe('a figure while another scan opens', () => {
  const own = () => pileScan('own.las', AT.utm33, UTM33);
  /** A volume on own.las, withheld because it was edited while that scan was hidden. */
  const withheld = () => {
    const s = ownScanScene();
    const p = s.open(own());
    const v = s.draw(p, 'volume', PILE_RING);
    const drawn = volumeOf(v);
    expect(drawn.points).toBe(784);
    s.show(p, false);
    edit(s, v, 0, p, PILE_RING[0]!);
    expect(v.volume).toBeUndefined();
    expect(v.derivedWithheld).toBeDefined();
    return { s, p, v, drawn };
  };

  it('a withheld volume takes no points of a scan in another system', () => {
    const hidden = withheld();
    hidden.s.open(gridScan('feet.las', AT.colorado, COLORADO_FEET));
    expect(hidden.v.volume).toBeUndefined();
    expect(hidden.v.derivedWithheld).toBeDefined();
    const shown = withheld();
    shown.s.show(shown.p, true);
    shown.s.open(gridScan('feet.las', AT.colorado, COLORADO_FEET));
    expect(volumeOf(shown.v)).toEqual(shown.drawn);
    expect(shown.v.derivedWithheld).toBeUndefined();
  });

  it('a withheld volume reads a scan of the same system where it is placed', () => {
    const { s, p, v } = withheld();
    s.show(p, true);
    // The western half of east.las lies over the eastern half of the field of own.las.
    const e = s.open(gridScan('east.las', [500_010, 4_500_000, 100], UTM33));
    expect(s.viewer.layerProjectOffset(e)).toEqual([10, 0, 0]);
    expect(volumeOf(v)).toEqual(volumeOf(s.draw(p, 'volume', PILE_RING)));
    expect(v.volume!.pointsInPolygon).toBeGreaterThan(784);
  });

  it('a withheld volume is read from its own scan where that is placed when it opens again', () => {
    const s = ownScanScene();
    const a = s.open(survey());
    const far = () => pileScan('far.las', [501_000, 4_500_500, 250], UTM33);
    const b = s.open(far());
    const v = s.draw(b, 'volume', PILE_RING);
    const drawn = volumeOf(v);
    expect(drawn.points).toBe(784);
    for (const id of [a, b]) s.show(id, false);
    edit(s, v, 0, b, PILE_RING[0]!);
    expect(v.volume).toBeUndefined();
    s.remove(b);
    expect(s.viewer.layerProjectOffset(s.open(far()))).toEqual([1000, 500, 150]);
    expect(volumeOf(v)).toEqual(drawn);
  });

  it('work that had no figure is read from its own scan where that is placed when it opens again', () => {
    const s = ownScanScene();
    const a = s.open(survey());
    const far = () => pileScan('far.las', [501_000, 4_500_500, 250], UTM33);
    const b = s.open(far());
    const drawn = [s.draw(b, 'volume', PILE_RING), s.draw(b, 'profile', PILE_LINE)] as const;
    // Beside a stream, work on hidden scans says that they are hidden.
    s.stream([400_000, 4_600_000, 80], Float32Array.from([0, 0, 0]), UTM31);
    for (const id of [a, b]) s.show(id, false);
    const [v, line] = [s.draw(b, 'volume', PILE_RING), s.draw(b, 'profile', PILE_LINE)];
    expect(row(s, v)).toContain('was hidden');
    expect(row(s, line)).toContain('was hidden');
    s.remove(b);
    expect(s.viewer.layerProjectOffset(s.open(far()))).toEqual([1000, 500, 150]);
    expect(volumeOf(v)).toEqual(volumeOf(drawn[0]));
    expect(line.profileChart).toEqual(drawn[1].profileChart);
  });

  it('a volume and a profile finished before the new scan is placed are read without it', () => {
    const s = ownScanScene();
    const p = s.open(own());
    const alone = [s.draw(p, 'volume', PILE_RING), s.draw(p, 'profile', PILE_LINE)] as const;
    const meanwhile: Measurement[] = [];
    // east.las is drawn over own.las until it has its place 10 east of it.
    s.open(gridScan('east.las', [500_010, 4_500_000, 100], UTM33), { pause: () => { meanwhile.push(s.draw(p, 'volume', PILE_RING), s.draw(p, 'profile', PILE_LINE)); } });
    expect(volumeOf(meanwhile[0]!)).toEqual(volumeOf(alone[0]));
    expect(sourcesOf(meanwhile[1]!)).toEqual(['own.las']);
    expect(meanwhile[1]!.profileChart).toEqual(alone[1].profileChart);
  });
});

describe('a streamed scan beside a static one', () => {
  /** A flat streamed field at height 7, over the ground of pile.las. */
  const field = (): Float32Array => {
    const out: number[] = [];
    for (let x = 0; x <= 40; x++) for (let y = 0; y <= 40; y++) out.push(x / 2, y / 2, 7);
    return Float32Array.from(out);
  };

  it('is not read for work on the static scan, shown or hidden', () => {
    const alone = pileAlone();
    const s = ownScanScene();
    const p = s.open(pile());
    s.stream([400_000, 4_600_000, 80], field(), UTM31);
    expect(volumeOf(s.draw(p, 'volume', PILE_RING))).toEqual(volumeOf(alone.volume));
    s.show(p, false);
    const v = s.draw(p, 'volume', PILE_RING);
    expect(v.volume).toBeUndefined();
    expect(row(s, v)).toContain('No cut and fill: a scan this volume is drawn on was hidden.');
  });

  it('gives no return that was read from its file to the work on a static scan that is closed', () => {
    const s = ownScanScene();
    const p = s.open(pile());
    s.stream([400_000, 4_600_000, 80], field(), UTM31);
    const m = s.draw(p, 'profile', PILE_LINE);
    const on = [s.stableIdFor(p)], [a, b] = m.points as [Vec3, Vec3];
    s.remove(p);
    // The returns along the same line are held for a profile on the stream.
    s.seam.holdFileRead({
      a, b, up: [0, 0, 1], halfWidth: 1, current: () => true, nodes: [{ key: '1-0-0-0', positions: field(), channels: null }],
      record: { readAt: '2026-12-27T00:00:00.000Z', sourceName: 'stream.las', nodes: 1, tested: 1681, inCorridor: 1681, withheld: 0 },
    } as never);
    const read = (of: readonly string[]) => s.seam.section({ a, b, up: [0, 0, 1], corridorWidth: 1, on: of })!.sources.map((x) => x.id);
    expect(read(['stream'])).toEqual(['1-0-0-0']);
    expect(read(on)).toEqual([]);
    expect(s.seam.sampleSeries(a, b, { corridorWidth: 1, on })).toBeNull();
  });

  it('calls a return evicted only for work that reads the stream', () => {
    const s = ownScanScene();
    const p = s.open(pile());
    s.stream([400_000, 4_600_000, 80], field(), UTM31);
    s.show(p, false);
    const find = (on: string, node: string) => s.seam.returnReaders([on])('resident', node);
    expect(typeof find('stream', '0-0-0-0')).toBe('function');
    expect(find('stream', '1-1-1-1')).toBe('evicted');
    expect(find(s.stableIdFor(p), '0-0-0-0')).toBe('unavailable');
    expect(find(s.stableIdFor(p), '1-1-1-1')).toBe('unavailable');
  });

  it('is read alone for work on the stream', () => {
    const s = ownScanScene();
    s.open(pile());
    const stream = s.stream([400_000, 4_600_000, 80], field(), UTM31);
    s.measure.setActive(true);
    s.measure.setKind('profile');
    s.measure.addPoint([3, 10, 7], stream);
    s.measure.addPoint([17, 10, 7], stream);
    s.measure.finishCurrent();
    const m = s.measure.getMeasurements().at(-1)!;
    expect(m.pickLayers).toEqual(['stream']);
    expect(new Set(heightsOf(m))).toEqual(new Set([7]));
    expect(m.profileProvenance!.sources).toHaveLength(1);
  });
});

describe('scenes with one frame', () => {
  it('one scan, and two tiles proven to share a frame, read as the shared rule reads them', () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33));
    const lone = s.draw(a, 'volume', CORNERS);
    expect(lone.owner).toBeUndefined();
    expect(lone.pickLayers).toBeUndefined();
    s.open(gridScan('b.las', [500_010, 4_500_000, 100], UTM33));
    const both = s.draw(a, 'volume', CORNERS);
    // The half of b.las over the outline joins the read.
    expect(both.volume!.pointsInPolygon).toBeGreaterThan(lone.volume!.pointsInPolygon);
    s.show(a, false);
    const hidden = s.draw(a, 'volume', CORNERS);
    expect(hidden.volume!.pointsInPolygon).toBe(both.volume!.pointsInPolygon - lone.volume!.pointsInPolygon);
    expect(row(s, hidden)).not.toContain('No cut and fill');
  });

  it('a chart withheld because an endpoint moved while the one open scan was hidden says so in the row alone', async () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33));
    const m = s.draw(a, 'profile', GRID_LINE);
    s.show(a, false);
    s.drag(m, 1, [12, 12, 1]);
    expect(m.profileChart).toBeUndefined();
    expect(row(s, m)).toContain('Profile chart withheld: an endpoint moved');
    const summary = s.measure.getSummaries()[0]!;
    expect(measurementRowText(summary)).toBe(summary.value);
    for (const format of ['csv', 'geojson', 'json'] as const) expect((await s.file(format)).text, format).not.toMatch(/withheld: an endpoint|chart_withheld|No chart/);
  });

  it('a chart withheld because an endpoint moved stays so until the profile is resampled, and a list loaded from a file does not take the sentence over', () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33));
    const m = s.draw(a, 'profile', GRID_LINE);
    const both = [a, s.open(gridScan('b.las', [500_010, 4_500_000, 100], UTM33))];
    for (const id of both) s.show(id, false);
    edit(s, m, 1, a, GRID_LINE[1]!);
    for (const on of [false, true]) {
      for (const id of both) s.show(id, on);
      s.activate(a);
      expect(row(s, m)).toContain('Profile chart withheld: an endpoint moved');
      expect(m.profileChart).toBeUndefined();
    }
    s.measure.loadMeasurements(JSON.parse(JSON.stringify(s.measure.getMeasurements())) as Measurement[]);
    expect(s.rows()[0]).not.toContain('Profile chart withheld');
  });

  it('a chart withheld because an endpoint moved says so on a scan in degrees too', () => {
    const s = ownScanScene();
    const d = s.open(gridScan('degrees.las', AT.degrees, DEGREES));
    const m = s.draw(d, 'profile', GRID_LINE);
    s.show(d, false);
    edit(s, m, 1, d, GRID_LINE[1]!);
    expect(row(s, m)).toMatch(/^not available: .*Profile chart withheld: an endpoint moved/);
  });

  it('every scan hidden in one shared frame keeps the row without a sentence', () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33));
    const b = s.open(gridScan('b.las', [500_010, 4_500_000, 100], UTM33));
    s.show(a, false);
    s.show(b, false);
    const v = s.draw(a, 'volume', CORNERS);
    expect(v.volume).toBeUndefined();
    expect(row(s, v)).not.toContain('No cut and fill');
    for (const id of [a, b]) {
      s.show(id, true);
      s.activate(id);
      expect(v.volume).toBeUndefined();
    }
  });
});

describe('the viewer', () => {
  it('hands the samplers and the refusals the scans a measurement was drawn on', () => {
    const text = readFileSync(new URL('../src/render/Viewer.ts', import.meta.url), 'utf8');
    const sampler = text.slice(text.indexOf('this._measure.setVolumeSampler('), text.indexOf('samplePolygonVolume(buffers'));
    expect(sampler).toMatch(/\(polygon, referenceZ, up: Vec3 = this\._measure\.worldUp, on\)/);
    expect(sampler).toMatch(/this\._workReads\(on\)/);
    expect(text).toMatch(/setProfileSampler\(\(a, b, opts\) => this\.profileSeam\.sampleSeries\(a, b, opts\)\)/);
    expect(text).toMatch(/profileChartRefusal = \(on, apart\) => this\._workRefusal\('profile', on, apart\); this\._measure\.volumeRefusal = \(on, apart\) => this\._workRefusal\('volume', on, apart\);/);
    expect(text).toMatch(/streamingLayerId: \(\) => streamIdOf\(this\._streaming\?\.cloud\)/);
    expect(text).toMatch(/this\._measure\.scanUnplaced = \(\) => \[\.\.\.this\._clouds\.values\(\)\]\.some\(awaitsPlace\);/);
  });
});
