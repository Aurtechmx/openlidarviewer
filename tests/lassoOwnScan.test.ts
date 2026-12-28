/**
 * lassoOwnScan.test.ts
 *
 * A lasso volume is work on the active scan. Beside a scan that shares no
 * frame with it, that scan is read alone and converted by its own units, and
 * the saved volume stays on it whichever scan is active when it is saved.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import { PointCloud } from '../src/model/PointCloud';
import type { Measurement } from '../src/render/measure/types';
import { AT, COLORADO_FEET, csvRecords, DEGREES, gridScan, installOwnScanDom, ownScanScene, pileScan, UTM31, UTM33, UTM33_NO_DATUM, UTM34, type OwnScanScene } from './support/ownScanScene';

beforeAll(installOwnScanDom);

const survey = () => gridScan('survey.las', AT.utm33, UTM33);
const feetGrid = () => gridScan('feet.las', AT.colorado, COLORADO_FEET);
const pile = (crs: object = UTM34) => pileScan('pile.las', AT.utm34, crs);
const metresPile = () => pileScan('metres.las', AT.utm33, UTM33);
/** What a lasso on one scan says beside the same scan alone. */
const beside = (alone: string, scan: string): string => alone.replace(' points', ` points · from ${scan} only`);
const last = (s: OwnScanScene): Measurement => s.measure.getMeasurements().at(-1)!;
/** The figures of a lasso around the pile, in metres. */
const VALUE = '196.00 m² · +117.67 m³ fill';

/** A flat streamed field at height 7, over the ground of the pile. */
const field = (): Float32Array => {
  const out: number[] = [];
  for (let x = 0; x <= 40; x++) for (let y = 0; y <= 40; y++) out.push(x / 2 + 0.1, y / 2 + 0.1, 7);
  return Float32Array.from(out);
};

/** What a lasso says with `cloud` alone in the scene. */
function aloneText(cloud: Parameters<OwnScanScene['open']>[0]): string {
  const s = ownScanScene();
  return s.lasso(s.open(cloud)).text;
}

describe('a lasso on the active scan', () => {
  it('gives the volume the scan gives alone, and names the scan', () => {
    const alone = aloneText(pile());
    expect(alone).toContain('784 points');
    const s = ownScanScene();
    s.open(survey());
    const p = s.open(pile());
    expect(s.lasso(p)).toEqual({ text: beside(alone, 'pile.las'), actions: ['Save to session', 'Details', 'Measure again'] });
  });

  it('reads a scan in a site grid from its own points, and refuses a volume on one with no coordinate system', () => {
    const inGrid = () => pileScan('pile.las', AT.local, { ...UTM33, epsg: undefined, name: 'Site grid' });
    const alone = aloneText(inGrid());
    const s = ownScanScene();
    s.open(survey());
    expect(s.lasso(s.open(inGrid())).text).toBe(beside(alone, 'pile.las'));
    expect(s.lasso(s.open(pileScan('plain.las', AT.local))).text).toMatch(/^Volume can't be claimed in this CRS: No CRS metadata was detected for this scan\./);
  });

  it('is left as it is on a scan of the shared frame, and names it beside a shown scan outside the frame', () => {
    const alone = aloneText(survey());
    const s = ownScanScene();
    const a = s.open(survey());
    s.open(pile());
    s.activate(a);
    expect(s.lasso(a).text).toBe(beside(alone, 'survey.las'));
  });
});

describe('a lasso while the active scan is hidden or locked', () => {
  it('reads the scan that is shown and converts with its units', () => {
    const alone = aloneText(survey());
    for (const shut of ['show', 'lock'] as const) {
      const s = ownScanScene();
      const a = s.open(survey());
      const f = s.open(feetGrid());
      s[shut](f, shut === 'lock');
      expect(s.active()).toBe(f);
      expect(s.lasso(a).text).toBe(alone);
      expect(s.saveLasso()).toBe('Saved to Measurements list.');
      expect(last(s)).toMatchObject({ pickLayers: [s.stableIdFor(a)], owner: { layerId: s.stableIdFor(a), frame: 'project' } });
    }
  });

  it('claims or refuses a volume by the coordinate system of the scan that is read', () => {
    const s = ownScanScene();
    const a = s.open(survey());
    const d = s.open(gridScan('degrees.las', AT.degrees, DEGREES));
    s.show(d, false);
    expect(s.lasso(a).text).toBe(aloneText(survey()));
    s.show(d, true);
    s.activate(a);
    s.show(a, false);
    const refused = s.lasso(d).text;
    expect(refused).toMatch(/^Volume can't be claimed in the CRS of degrees\.las: /);
    expect(refused.replace('the CRS of degrees.las', 'this CRS')).toBe(aloneText(gridScan('degrees.las', AT.degrees, DEGREES)));
    expect(s.saveLasso()).toBe('');
  });

  it('says that the visible scans are not in one frame when none is read', () => {
    const s = ownScanScene();
    s.open(gridScan('a.las', AT.utm33, UTM33_NO_DATUM));
    const b = s.open(gridScan('b.las', [500_030, 4_500_000, 103], UTM33_NO_DATUM));
    s.show(s.open(pile()), false);
    expect(s.lasso(b)).toEqual({ text: 'No volume: the visible scans are not in one frame. In Data, click the scan to measure, then draw the shape again.', actions: [] });
    s.activate(b);
    expect(s.lasso(b).text).toContain(' points · from b.las only');
  });
});

describe('a lasso over a scan that is left out', () => {
  it('says how to measure that scan', () => {
    const s = ownScanScene();
    const wide = s.open(gridScan('survey.las', AT.utm33, UTM33, { n: 61, slope: 0 }));
    s.open(pile());
    // The shape lies on survey.las, 30 east of the pile.
    const ring = [[33, 3], [47, 3], [47, 17], [33, 17]] as const;
    expect(s.lasso(wide, ring).text).toBe('Fewer than 3 points of the measured scan inside the shape. To measure another visible scan, click it in Data, then draw the shape again.');
    s.activate(wide);
    expect(s.lasso(wide, ring).text).toContain('196 points · from survey.las only');
  });
});

describe('a lasso beside a streamed scan', () => {
  it('converts the loaded scan with its own units, not with those of the stream', () => {
    const alone = aloneText(pile());
    const s = ownScanScene();
    const p = s.open(pile());
    const own = s.crs.current();
    s.stream(AT.colorado, field(), COLORADO_FEET);
    expect([own?.epsg, s.crs.current()]).toEqual([32634, own]);
    expect(s.lasso(p).text).toBe(beside(alone, 'pile.las'));
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    expect(last(s).pickLayers).toEqual([s.stableIdFor(p)]);
    expect(last(s).owner).toBeUndefined();
  });

  it('reads the stream in its own units while the loaded scan is hidden', () => {
    const lone = ownScanScene();
    lone.stream(AT.colorado, field(), COLORADO_FEET);
    const alone = lone.lasso(null).text;
    expect(alone).toContain('streamed points not highlighted');
    const s = ownScanScene();
    const p = s.open(pile());
    s.stream(AT.colorado, field(), COLORADO_FEET);
    s.activate(p);
    s.show(p, false);
    expect(s.lasso(null).text).toBe(alone);
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    expect(last(s)).toMatchObject({ pickLayers: ['stream'], volumeResidentOnly: true });
  });
});

describe('saving a lasso result', () => {
  /** metres.las and feet.las open, metres.las active and measured. */
  const two = () => {
    const s = ownScanScene();
    const f = s.open(feetGrid());
    const m = s.open(metresPile());
    s.lasso(m);
    return { s, f, m };
  };

  it('keeps it on the scan it was measured on after another scan was made active', async () => {
    const { s, f, m } = two();
    s.activate(f);
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    const v = last(s), on = s.stableIdFor(m);
    expect(v).toMatchObject({ pickLayers: [on], owner: { layerId: on, frame: 'project' } });
    expect(v.volume).toMatchObject({ pointsInPolygon: 784 });
    expect(s.rows()[0]).toContain(VALUE);
    // The report on feet.las leaves it out; the report on its own scan lists it.
    expect((await s.report()).measurements).toEqual([]);
    s.activate(m);
    expect((await s.report()).measurementValues.get(v.id)).toContain(VALUE);
  });

  it('keeps it on the scan it was measured on after another scan was opened', () => {
    const s = ownScanScene();
    const m = s.open(metresPile());
    s.lasso(m);
    s.open(feetGrid());
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    expect(last(s)).toMatchObject({ pickLayers: [s.stableIdFor(m)], owner: { layerId: s.stableIdFor(m) } });
    expect(s.rows()[0]).toContain(VALUE);
  });

  it('writes it to the CSV and the GeoJSON with its scan, saved at once or later', async () => {
    for (const later of [false, true]) {
      const { s, f } = two();
      if (later) s.activate(f);
      s.saveLasso();
      const csv = await s.file('csv');
      expect(csv.said).toEqual([]);
      const [record] = csvRecords(csv.text!);
      expect(record).toMatchObject({ kind: 'volume', source: 'metres' });
      expect(Number(record!.fill_m3)).toBeCloseTo(117.67, 1);
      const geojson = await s.file('geojson');
      expect(geojson.said).toEqual([]);
      expect(JSON.parse(geojson.text!).features).toHaveLength(1);
    }
  });

  it('refuses it when its scan was closed or given another coordinate system', () => {
    const closed = two();
    closed.s.remove(closed.m);
    expect(closed.s.saveLasso()).toBe('Lasso volume not saved: metres.las was closed since it was measured. Draw the shape again.');
    expect(closed.s.measure.getMeasurements()).toEqual([]);
    const other = two();
    other.s.override({ epsg: 6430, kind: 'projected' });
    expect(other.s.saveLasso()).toBe('Lasso volume not saved: metres.las was given another coordinate system since it was measured. Draw the shape again.');
    expect(other.s.measure.getMeasurements()).toEqual([]);
  });

  it('refuses it when its scan was moved', () => {
    // A streamed file opens on its preview first. The finished index can be drawn from another origin.
    const s = ownScanScene();
    s.stream([400_000, 4_600_000, 80], field(), UTM31);
    s.lasso(null);
    s.stream([400_010, 4_600_000, 80], field(), UTM31);
    expect(s.saveLasso()).toBe('Lasso volume not saved: stream.las was moved since it was measured. Draw the shape again.');
    expect(s.measure.getMeasurements()).toEqual([]);
    s.lasso(null);
    s.stream([400_010, 4_600_000, 80], field(), UTM31);
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    expect(last(s)).not.toHaveProperty('pickLayers');
  });

  it('keeps the up axis and the figures it was measured with when a Y-up mesh was made active', () => {
    const s = ownScanScene();
    const mesh = s.open(new PointCloud({ positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), origin: [0, 0, 0], sourceFormat: 'glb', name: 'mesh.glb' }));
    const m = s.open(metresPile());
    // `main.ts` turns the scene to the scan that is made active.
    const makeActive = (id: string): void => { s.activate(id); s.viewer.alignUpToLayer(id); };
    makeActive(m);
    s.lasso(m);
    makeActive(mesh);
    expect(s.measure.worldUp).toEqual([0, 1, 0]);
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    const v = last(s), measured = { ...v.volume! };
    expect(v.derivedUpAxis).toBe('z');
    s.units.onCrsChange();
    expect(v.volume).toEqual(measured);
    expect(s.rows()[0]).toContain(VALUE);
  });

  it('checks the coordinate system of its own scan', () => {
    // The active scan is in degrees: the volume is on the other one.
    const s = ownScanScene();
    const d = s.open(gridScan('degrees.las', AT.degrees, DEGREES));
    const m = s.open(metresPile());
    s.lasso(m);
    s.activate(d);
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    // Its own scan is set to degrees, and another scan is active.
    const { s: t, f } = two();
    t.override({ epsg: 4326, kind: 'geographic' });
    t.activate(f);
    expect(t.saveLasso()).toMatch(/^Can't save volume: /);
    expect(t.measure.getMeasurements()).toEqual([]);
  });
});

describe('scenes with one frame', () => {
  it('one scan names no scan, in the result or in the saved volume, and follows its coordinate system', () => {
    const s = ownScanScene();
    const m = s.open(metresPile());
    const text = s.lasso(m).text;
    expect(text).not.toContain(' only');
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    expect(last(s)).not.toHaveProperty('pickLayers');
    expect(last(s)).not.toHaveProperty('owner');
    expect(s.rows()[0]).toContain(VALUE);
    s.lasso(m);
    s.override({ epsg: 6430, kind: 'projected' });
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    expect(s.rows()[1]).toContain('+10.932 m³ fill');
  });

  it('two tiles of one system are read together, and the volume is recorded on the active scan', async () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33));
    const b = s.open(gridScan('b.las', [500_010, 4_500_000, 100], UTM33));
    const both = s.lasso(a).text;
    expect(both).not.toContain(' only');
    // Every return of a.las inside the shape and those of the overlapping half of b.las.
    expect(both).toContain(`${196 + 7 * 14} points`);
    s.saveLasso();
    expect(last(s).owner).toEqual({ layerId: s.stableIdFor(b), frame: 'project' });
    expect((await s.report()).measurements).toHaveLength(1);
    const [record] = csvRecords((await s.file('csv')).text!);
    expect(record!.source).toBe('b');
  });

  it('a volume over two tiles is not saved once one of them was closed', () => {
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, UTM33));
    s.open(gridScan('b.las', [500_010, 4_500_000, 100], UTM33));
    s.lasso(a);
    s.remove(a);
    expect(s.saveLasso()).toBe('Lasso volume not saved: a.las was closed since it was measured. Draw the shape again.');
    expect(s.measure.getMeasurements()).toEqual([]);
  });

  it('a volume that is refused while the active scan is hidden is refused in the words of a scan alone', () => {
    const grid = { ...UTM33, epsg: 3857, name: 'WGS 84 / Pseudo-Mercator' };
    const alone = aloneText(gridScan('a.las', AT.utm33, grid));
    expect(alone).toMatch(/^Volume can't be claimed in this CRS: Web Mercator/);
    const s = ownScanScene();
    const a = s.open(gridScan('a.las', AT.utm33, grid)), b = s.open(gridScan('b.las', AT.utm33, grid));
    expect(s.entry(b)).toMatchObject({ compatibility: 'verified', mounted: true });
    s.show(b, false);
    expect(s.lasso(a).text).toBe(alone);
  });

  /** metres.las and far.las 300 east and north of it, far.las active and metres.las measured. */
  const overOther = () => {
    const s = ownScanScene();
    const m = s.open(metresPile());
    const far = s.open(gridScan('far.las', [500_300, 4_500_300, 100], UTM33));
    expect(s.entry(far)).toMatchObject({ compatibility: 'verified', mounted: true });
    expect(s.lasso(m).text).toContain('784 points');
    return { s, m, far };
  };

  it('a volume is saved after the active scan, which gave none of its points, was closed', () => {
    const { s, far } = overOther();
    s.remove(far);
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    expect(s.rows()).toHaveLength(1);
    expect(s.rows()[0]).toContain(VALUE);
  });

  it('a volume keeps its figures when the active scan, which gave none of its points, is given another coordinate system', async () => {
    const { s, m } = overOther();
    expect(s.saveLasso()).toBe('Saved to Measurements list.');
    s.override({ epsg: 6430, kind: 'projected' });
    expect(s.rows()[0]).toContain(VALUE);
    const [record] = csvRecords((await s.file('csv')).text!);
    expect(record).toMatchObject({ source: 'metres', area_m2: '196', fill_m3: '117.674' });
    expect(last(s)).toMatchObject({ pickLayers: [s.stableIdFor(m)], owner: { layerId: s.stableIdFor(m), frame: 'project' } });
  });
});

describe('main.ts', () => {
  it('measures and saves a lasso on the scan it was read from', () => {
    const text = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const commit = text.slice(text.indexOf('  onCommit: async (lasso, basis) => {'), text.indexOf('  onCancel: () => {'));
    expect(commit).toMatch(/const on = lassoFrame\(lassoScans\(\)\), ctx = on\.crs \? spatialContextFrom\(on\.crs\) : crsService\.context\(\), lin = ctx\.linearUnitToMetres;/);
    expect(commit).toMatch(/viewer\.computeLassoVolume\([^\n]*\(r\) => \{ empty = r; \}, scans\.activeId\);/);
    expect(commit).toMatch(/from = on\.sourceOf\(out\); pendingLassoSave = save && \{ \.\.\.save, \.\.\.from \};/);
    expect(commit).toMatch(/const budgetCaption = [^\n]* \+ from\.clause;/);
    expect(commit).toMatch(/const crsVerdict = on\.verdict, volumeRefused = volumeClaimRefusal\(ctx, crsVerdict\);/);
    expect(commit).toContain('`Volume can\'t be claimed in ${on.crsName}: ${volumeRefused}`');
    expect(commit).toMatch(/lassoUnresolved\(out\.polygon3D, stock\?\.record \?\? ps, from\.scans\[0\]\?\.layer\)/);
    const save = text.slice(text.indexOf('function saveLassoVolumeIfPending(): void {'), text.indexOf('let lassoButton'));
    expect(save).toMatch(/const \{ layer, refusal \} = lassoSaveTarget\(lassoScans\(\), pendingLassoSave\);\n\s*if \(refusal\) \{\n\s*pendingLassoSave = null;\n\s*showLassoToast\(refusal\);\n\s*return;/);
    expect(save).toMatch(/residentOnly: payload\.residentOnly, stream: viewer\.streamingCloud, layer, up: payload\.up,/);
    expect(text).toMatch(/const lassoScans = \(\): LassoScans => \(\{ viewer, crs: crsService, activeId: scans\.activeId, stableIdFor: runtime\.layerIdentity\.stableIdFor \}\);/);
  });
});
