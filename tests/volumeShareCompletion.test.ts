/**
 * A saved Volume record whose method partitions the footprint into observed,
 * interpolated and excluded shares is judged on the whole partition, even
 * when a share is missing. Two saved shares determine the third, so leaving
 * one out gives the same decision as saving it. One or no saved share leaves
 * the rest open: the record stands only if some split of the rest meets the
 * live limits, and a lasso figure is then a preview at most. A record whose
 * method has no partition is judged on the shares it carries, as before.
 */
import { describe, it, expect } from 'vitest';
import {
  checkedVolumeRecord,
  SHARES_INCOMPLETE_REASON,
  TIER_MISSING_REASON,
} from '../src/render/measure/volumeRecordCheck';
import { EXTENT_REFUSED_REASON, NO_USABLE_COVERAGE_REASON } from '../src/render/measure/volumeSupportRules';
import { methodRef, methodTag } from '../src/science/methodRegistry';
import { parseSession, serializeSession, SESSION_VERSION } from '../src/io/session';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { integrityReportFile, measurementsToFindings } from '../src/export/measurementReport';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import type { GeoExportContext } from '../src/app/reportExport';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Vec3, VolumeRecord } from '../src/render/measure/types';

const UP: Vec3 = [0, 0, 1];
const RING: Vec3[] = [[0, 0, 0], [4, 0, 0], [8, 6, 0], [0, 6, 0]];
const GRID = methodTag(methodRef('olv.volume.stockpile-area-grid'));
const CUT_FILL = methodTag(methodRef('olv.volume.stockpile'));

const rec = (extra: Partial<VolumeRecord> = {}): VolumeRecord => ({
  fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14,
  confidence: 'medium', method: GRID, gridAuthority: 'measured', ...extra,
});

type Share = 'coverageFraction' | 'interpolatedFraction' | 'excludedFraction';
const SHARE_KEYS: readonly Share[] = ['coverageFraction', 'interpolatedFraction', 'excludedFraction'];

/** The decision a checked record carries, without the shares it was judged on. */
function decision(r: VolumeRecord) {
  const c = checkedVolumeRecord(r, RING, UP);
  return {
    withheld: c.gridAuthority === 'withheld',
    net: c.net,
    gridAuthority: c.gridAuthority,
    gridAuthorityReason: c.gridAuthorityReason,
    confidence: c.confidence,
  };
}

const omit = (r: VolumeRecord, k: Share): VolumeRecord => {
  const { [k]: _gone, ...rest } = r;
  return rest;
};

/** Every three-way partition on a 5-point grid: 231 of them. */
const PARTITIONS: [number, number, number][] = [];
for (let a = 0; a <= 20; a++) for (let b = 0; b <= 20 - a; b++) PARTITIONS.push([a / 20, b / 20, (20 - a - b) / 20]);

const TIER_RANK = { withheld: 0, preview: 1, measured: 2 } as const;
const CONF_RANK = { low: 0, medium: 1, high: 2 } as const;

describe('omitting one share of a partition on a 5-point grid', () => {
  it('has 231 partitions and 693 single omissions', () => {
    expect(PARTITIONS.length).toBe(231);
    expect(PARTITIONS.length * SHARE_KEYS.length).toBe(693);
  });

  for (const [label, base] of [
    ['lasso grid saved as measured', {}],
    ['lasso grid saved as preview', { gridAuthority: 'preview', gridAuthorityReason: 'streaming source' }],
    ['polygon tool (cut-fill, no tier)', { method: CUT_FILL, gridAuthority: undefined }],
  ] as const) {
    it(`${label}: each omission gives the complete record's decision`, () => {
      let compared = 0;
      for (const [o, i, e] of PARTITIONS) {
        const full = rec({ ...base, coverageFraction: o, interpolatedFraction: i, excludedFraction: e } as Partial<VolumeRecord>);
        const want = decision(full);
        for (const k of SHARE_KEYS) {
          expect(decision(omit(full, k)), `${o}/${i}/${e} without ${k}`).toEqual(want);
          compared++;
        }
      }
      expect(compared).toBe(693);
    });
  }

  it('with one share saved: withheld exactly when every grid completion is, and never above the best one', () => {
    let compared = 0;
    for (const keep of SHARE_KEYS) {
      for (let a = 0; a <= 20; a++) {
        const value = a / 20;
        const completions = PARTITIONS
          .filter((p) => p[SHARE_KEYS.indexOf(keep)] === value)
          .map(([o, i, e]) => checkedVolumeRecord(rec({ coverageFraction: o, interpolatedFraction: i, excludedFraction: e }), RING, UP));
        const best = Math.max(...completions.map((c) => TIER_RANK[c.gridAuthority!]));
        const got = checkedVolumeRecord(rec({ [keep]: value }), RING, UP);
        const rank = TIER_RANK[got.gridAuthority!];
        expect(rank === 0, `${keep} ${value}`).toBe(best === 0);
        expect(rank, `${keep} ${value}`).toBeLessThanOrEqual(best);
        if (completions.length > 1) expect(got.gridAuthority, `${keep} ${value}`).not.toBe('measured');
        else expect(got.gridAuthority).toBe(completions[0].gridAuthority);
        if (rank > 0) {
          const bestConf = Math.max(...completions.filter((c) => c.gridAuthority !== 'withheld').map((c) => CONF_RANK[c.confidence]));
          expect(CONF_RANK[got.confidence], `${keep} ${value}`).toBeLessThanOrEqual(bestConf);
        }
        compared++;
      }
    }
    expect(compared).toBe(63);
  });
});

describe('rows of the saved-share table', () => {
  const rows: [string, Partial<VolumeRecord>, string, RegExp | string][] = [
    ['20 / 80 / 0', { coverageFraction: 0.2, interpolatedFraction: 0.8, excludedFraction: 0 }, 'withheld', /80% of the footprint interpolated/],
    ['20 / absent / 0', { coverageFraction: 0.2, excludedFraction: 0 }, 'withheld', /80% of the footprint interpolated/],
    ['30 / 0 / 70', { coverageFraction: 0.3, interpolatedFraction: 0, excludedFraction: 0.7 }, 'withheld', EXTENT_REFUSED_REASON],
    ['30 / 0 / absent', { coverageFraction: 0.3, interpolatedFraction: 0 }, 'withheld', EXTENT_REFUSED_REASON],
    ['60 / 40 / 0', { coverageFraction: 0.6, interpolatedFraction: 0.4, excludedFraction: 0 }, 'preview', '40% interpolated, low confidence'],
    ['60 / absent / 0', { coverageFraction: 0.6, excludedFraction: 0 }, 'preview', '40% interpolated, low confidence'],
    ['50 / 50 / 0', { coverageFraction: 0.5, interpolatedFraction: 0.5, excludedFraction: 0 }, 'preview', '50% interpolated, low confidence'],
    ['49.99 / 50.01 / 0', { coverageFraction: 0.4999, interpolatedFraction: 0.5001, excludedFraction: 0 }, 'withheld', /above the 50% limit/],
  ];
  it.each(rows)('%s', (_l, shares, tier, reason) => {
    const c = checkedVolumeRecord(rec(shares), RING, UP);
    expect(c.gridAuthority).toBe(tier);
    if (typeof reason === 'string') expect(c.gridAuthorityReason).toBe(reason);
    else expect(c.gridAuthorityReason).toMatch(reason);
    if (tier === 'withheld') expect(c.net).toBeUndefined();
    else expect(c.net).toBe(30);
  });
});

describe('one saved share', () => {
  it('5% observed alone: no split of the other 95% meets both limits, so withheld', () => {
    const c = checkedVolumeRecord(rec({ coverageFraction: 0.05 }), RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toBe('saved coverage shares incomplete: 5% observed leaves 95% of the footprint unaccounted for, more than the 50% interpolated and 40% outside the scan a figure may have');
    expect(c.net).toBeUndefined();
    expect(c.withheldFigures).toMatchObject({ net: 30, coverageFraction: 0.05 });
  });

  it('10% observed alone is the last that can stand: 50% interpolated and 40% outside', () => {
    expect(checkedVolumeRecord(rec({ coverageFraction: 0.1 }), RING, UP).gridAuthority).toBe('preview');
    expect(checkedVolumeRecord(rec({ coverageFraction: 0.09 }), RING, UP).gridAuthority).toBe('withheld');
  });

  it('30% observed alone stands only as a low-confidence preview, never measured', () => {
    const c = checkedVolumeRecord(rec({ coverageFraction: 0.3 }), RING, UP);
    expect(c.gridAuthority).toBe('preview');
    expect(c.gridAuthorityReason).toBe(SHARES_INCOMPLETE_REASON);
    expect(c.confidence).toBe('low');
    expect(c.net).toBe(30);
  });

  it('90% observed alone is a preview: the shares cannot show full coverage', () => {
    const c = checkedVolumeRecord(rec({ coverageFraction: 0.9 }), RING, UP);
    expect(c.gridAuthority).toBe('preview');
    expect(c.gridAuthorityReason).toBe(SHARES_INCOMPLETE_REASON);
    expect(c.confidence).toBe('medium');
  });

  it('100% observed alone determines the rest: measured, unchanged', () => {
    const r = rec({ coverageFraction: 1 });
    expect(checkedVolumeRecord(r, RING, UP)).toBe(r);
  });

  it('a saved preview reason is kept when the shares are incomplete', () => {
    const r = rec({ coverageFraction: 0.9, gridAuthority: 'preview', gridAuthorityReason: 'streaming source' });
    expect(checkedVolumeRecord(r, RING, UP)).toBe(r);
  });
});

describe('one saved share that leaves less than the sum tolerance', () => {
  it('a polygon record with 99.6% excluded alone stands on the 0.4% observed remainder, low confidence', () => {
    const r = rec({ method: CUT_FILL, gridAuthority: undefined, excludedFraction: 0.996 });
    const c = checkedVolumeRecord(r, RING, UP);
    expect(c.gridAuthority).toBeUndefined();
    expect(c.net).toBe(30);
    expect(c.confidence).toBe('low');
    expect(c).toEqual({ ...r, confidence: 'low' });
  });

  it('the same record with the remainder saved gets the same decision', () => {
    const saved = checkedVolumeRecord(rec({ method: CUT_FILL, gridAuthority: undefined, coverageFraction: 0.004, interpolatedFraction: 0, excludedFraction: 0.996 }), RING, UP);
    const inferred = checkedVolumeRecord(rec({ method: CUT_FILL, gridAuthority: undefined, excludedFraction: 0.996 }), RING, UP);
    expect({ net: inferred.net, tier: inferred.gridAuthority, confidence: inferred.confidence })
      .toEqual({ net: saved.net, tier: saved.gridAuthority, confidence: saved.confidence });
  });

  it('a lasso record with 99.6% excluded alone is refused for the scan extent, not for missing points', () => {
    const c = checkedVolumeRecord(rec({ excludedFraction: 0.996 }), RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toBe(EXTENT_REFUSED_REASON);
  });

  it('a record with the whole footprint excluded still has no usable coverage', () => {
    const c = checkedVolumeRecord(rec({ method: CUT_FILL, gridAuthority: undefined, excludedFraction: 1 }), RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toBe(NO_USABLE_COVERAGE_REASON);
  });
});

describe('restored confidence is capped by coverage as the live calculation caps it', () => {
  const poly = (extra: Partial<VolumeRecord>): VolumeRecord => rec({ method: CUT_FILL, gridAuthority: undefined, confidence: 'high', ...extra });

  it.each([
    ['30% observed, all shares saved', { coverageFraction: 0.3, interpolatedFraction: 0.2, excludedFraction: 0.5 }, 'low'],
    ['10% interpolated, 50% excluded, observed inferred as 40%', { interpolatedFraction: 0.1, excludedFraction: 0.5 }, 'low'],
    ['70% observed, all shares saved', { coverageFraction: 0.7, interpolatedFraction: 0.1, excludedFraction: 0.2 }, 'medium'],
    ['90% observed, 10% excluded', { coverageFraction: 0.9, interpolatedFraction: 0, excludedFraction: 0.1 }, 'high'],
    ['20% interpolated alone: some split observes 80%', { interpolatedFraction: 0.2 }, 'high'],
    ['25% interpolated alone: no split observes 80%', { interpolatedFraction: 0.25 }, 'medium'],
  ] as const)('%s reads back %s', (_l, shares, confidence) => {
    const c = checkedVolumeRecord(poly(shares), RING, UP);
    expect(c.net).toBe(30);
    expect(c.confidence).toBe(confidence);
  });

  it('only lowers: a saved low confidence stays low at full coverage', () => {
    const r = poly({ confidence: 'low', coverageFraction: 1, interpolatedFraction: 0, excludedFraction: 0 });
    expect(checkedVolumeRecord(r, RING, UP)).toBe(r);
  });

  it('a session record saved high at 30% observed reopens low', () => {
    const s = parseSession(JSON.stringify({
      app: 'OpenLiDARViewer', kind: 'measurement-session', version: SESSION_VERSION, upAxis: 'z',
      origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [],
      measurements: [{ id: 'v', kind: 'volume', name: 'v', closed: true, points: RING, volume: poly({ coverageFraction: 0.3, interpolatedFraction: 0.2, excludedFraction: 0.5 }) }],
    }));
    expect(s.measurements[0].volume?.confidence).toBe('low');
    expect(s.measurements[0].volume?.net).toBe(30);
  });
});

describe('grid method saved without its tier', () => {
  it('70% excluded with the tier removed is withheld, as with the tier', () => {
    const { gridAuthority: _g, ...noTier } = rec({ coverageFraction: 0.3, interpolatedFraction: 0, excludedFraction: 0.7 });
    const c = checkedVolumeRecord(noTier, RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toBe(EXTENT_REFUSED_REASON);
    expect(c.net).toBeUndefined();
  });

  it('full coverage with the tier removed is a preview with the reason, never measured', () => {
    const { gridAuthority: _g, ...noTier } = rec({ coverageFraction: 1, interpolatedFraction: 0, excludedFraction: 0 });
    const c = checkedVolumeRecord(noTier, RING, UP);
    expect(c.gridAuthority).toBe('preview');
    expect(c.gridAuthorityReason).toBe(TIER_MISSING_REASON);
    expect(c.net).toBe(30);
  });

  it('footprint gaps with the tier removed keep the live reason', () => {
    const { gridAuthority: _g, ...noTier } = rec({ coverageFraction: 0.8, interpolatedFraction: 0, excludedFraction: 0.2 });
    expect(checkedVolumeRecord(noTier, RING, UP).gridAuthorityReason).toBe('footprint gaps');
  });
});

describe('methods with no partition are judged as saved', () => {
  it.each([
    ['point-sample v1 (no shares)', { method: 'olv.volume.stockpile@1' }, 'medium'], // method-literal-ok: a record stored at an earlier version
    ['no method, 5% observed only', { method: undefined, coverageFraction: 0.05 }, 'low'],
    ['cut-fill v2, 20% observed only', { method: 'olv.volume.stockpile@2', coverageFraction: 0.2 }, 'low'], // method-literal-ok: a record stored at an earlier version
    ['grid v3, 30% observed only', { method: 'olv.volume.stockpile-area-grid@3', coverageFraction: 0.3, excludedFraction: 0 }, 'low'], // method-literal-ok: a record stored at an earlier version
    ['cut-fill v2, 70% observed only', { method: 'olv.volume.stockpile@2', coverageFraction: 0.7 }, 'medium'], // method-literal-ok: a record stored at an earlier version
  ] as const)('%s: figures and tier kept, confidence capped by the saved coverage', (_l, extra, confidence) => {
    const { gridAuthority: _g, ...legacy } = rec(extra as Partial<VolumeRecord>);
    if (extra.method === undefined) delete legacy.method;
    expect(checkedVolumeRecord(legacy, RING, UP)).toEqual({ ...legacy, confidence });
    const withTier = rec(extra as Partial<VolumeRecord>);
    if (extra.method === undefined) delete withTier.method;
    expect(checkedVolumeRecord(withTier, RING, UP)).toEqual({ ...withTier, confidence });
  });

  it('a no-partition record over 50% interpolated is still withheld', () => {
    const c = checkedVolumeRecord(rec({ method: 'olv.volume.stockpile@2', interpolatedFraction: 0.6 }), RING, UP); // method-literal-ok: a record stored at an earlier version
    expect(c.gridAuthority).toBe('withheld');
  });
});

// End to end: a session with sparse records is reopened, re-saved and exported.
const UTM13: ResolvedCrs = {
  kind: 'projected', name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};
const ORIGIN: Vec3 = [500_000, 3_200_000, 100];
const mapper = (() => {
  const r = resolveLocalToLonLat(UTM13, ORIGIN);
  if (!r.ok) throw new Error(r.reason);
  return r.map;
})();
const RAW_BASE = {
  fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14,
  confidence: 'medium', method: GRID, gridAuthority: 'measured',
};
const SPARSE: Record<string, { volume: Record<string, unknown>; reason: RegExp }> = {
  'no-interp': { volume: { ...RAW_BASE, coverageFraction: 0.2, excludedFraction: 0 }, reason: /80% of the footprint interpolated/ },
  'no-excl': { volume: { ...RAW_BASE, coverageFraction: 0.3, interpolatedFraction: 0 }, reason: /insufficient observations/ },
  'observed-only': { volume: { ...RAW_BASE, coverageFraction: 0.05 }, reason: /coverage shares incomplete/ },
  'no-tier': { volume: { ...RAW_BASE, gridAuthority: undefined, coverageFraction: 0.3, interpolatedFraction: 0, excludedFraction: 0.7 }, reason: /insufficient observations/ },
};
const IDS = Object.keys(SPARSE);
const restored = parseSession(JSON.stringify({
  app: 'OpenLiDARViewer', kind: 'measurement-session', version: SESSION_VERSION, upAxis: 'z',
  origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [],
  measurements: [
    ...Object.entries(SPARSE).map(([id, r]) => ({ id, kind: 'volume', name: id, closed: true, points: RING, volume: r.volume })),
    { id: 'preview-60', kind: 'volume', name: 'preview-60', closed: true, points: RING, volume: { ...RAW_BASE, coverageFraction: 0.6, excludedFraction: 0 } },
    { id: 'poly-sparse', kind: 'volume', name: 'poly-sparse', closed: true, points: RING, volume: { ...RAW_BASE, method: CUT_FILL, gridAuthority: undefined, coverageFraction: 0.9 } },
    { id: 'poly-no-cov', kind: 'volume', name: 'poly-no-cov', closed: true, points: RING, volume: { ...RAW_BASE, method: CUT_FILL, gridAuthority: undefined, interpolatedFraction: 0.1, excludedFraction: 0.2 } },
    { id: 'poly-v3-bare', kind: 'volume', name: 'poly-v3-bare', closed: true, points: RING, volume: { ...RAW_BASE, method: CUT_FILL, gridAuthority: undefined } },
    { id: 'poly-v2', kind: 'volume', name: 'poly-v2', closed: true, points: RING, volume: { ...RAW_BASE, method: 'olv.volume.stockpile@2', gridAuthority: undefined } }, // method-literal-ok: a record stored at an earlier version
    { id: 'measured-full', kind: 'volume', name: 'measured-full', closed: true, points: RING, volume: { ...RAW_BASE, coverageFraction: 1, interpolatedFraction: 0, excludedFraction: 0 } },
  ],
}));
const ctx: MeasurementExportContext = (() => {
  const geo: GeoExportContext = { origin: ORIGIN, crsName: UTM13.name, name: 'scan.las', crs: UTM13 };
  const r = geoJsonLonLat(geo, 'z');
  if ('refused' in r) throw new Error(r.refused);
  return {
    toOutput: (p) => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]],
    up: UP, unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true, geographic: false, crsName: UTM13.name, lonLat: r.lonLat,
  };
})();

function csvRows(csv: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

describe('a withheld sparse record carries empty figures and the reason in every output', () => {
  const resaved = JSON.parse(serializeSession(restored)) as { measurements: { id: string; volume: Record<string, unknown> }[] };
  const rows = csvRows(measurementsToCsv(restored.measurements, ctx));
  const features: { properties: Record<string, unknown> }[] = JSON.parse(measurementsToGeoJSON(restored.measurements, ctx)).features;
  const kml = buildKml({
    annotations: [], measurements: restored.measurements, viewpoints: [], crsName: UTM13.name, unitLabel: 'm', up: UP,
    unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, toLonLat: mapper, notSurveyGradeNote: 'Estimates only.',
  } as KmlExportInput);
  const placemark = (name: string): string =>
    [...kml.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)].map((m) => m[1]).find((x) => x.includes(`<name>${name}</name>`))!;
  const entries = measurementsToFindings(restored.measurements, UP, 1);
  const report = JSON.parse(integrityReportFile(restored.measurements, UP, 1, 1, 'scan', UTM13.name, '2026-01-01T00:00:00Z', 0).text) as { findings: { label: string; value: number | null; caveats?: string[] }[] };
  const pdfRows = buildMeasurementRows(restored.measurements, 'metric', 1, UP, 1);

  it.each(IDS)('%s: re-saved session withheld with the reason', (id) => {
    const v = resaved.measurements.find((m) => m.id === id)!.volume;
    expect(v.gridAuthority).toBe('withheld');
    expect(String(v.gridAuthorityReason)).toMatch(SPARSE[id].reason);
    for (const k of ['fill', 'cut', 'net']) expect(v, k).not.toHaveProperty(k);
  });

  it.each(IDS)('%s: CSV has empty cut, fill and net and the reason', (id) => {
    const r = rows.find((x) => x.id === id)!;
    for (const k of ['cut_m3', 'fill_m3', 'net_m3']) expect(r[k], k).toBe('');
    expect(r.grid_authority).toBe('withheld');
    expect(r.evidence).toMatch(SPARSE[id].reason);
  });

  it.each(IDS)('%s: GeoJSON has no figures and the reason', (id) => {
    const p = features.find((f) => f.properties.id === id)!.properties;
    for (const k of ['cut_m3', 'fill_m3', 'net_m3']) expect(p, k).not.toHaveProperty(k);
    expect(p.grid_authority).toBe('withheld');
    expect(String(p.volume_withheld)).toMatch(SPARSE[id].reason);
  });

  it.each(IDS)('%s: KML has no figures and the reason', (id) => {
    const b = placemark(id);
    expect(b).not.toMatch(/(cut|fill|net)_m3=/);
    expect(b).not.toMatch(/exploratory_full_coverage|authority[^<]*measured/i);
    expect(b).toMatch(SPARSE[id].reason);
  });

  it.each(IDS)('%s: measurement report and saved report entries carry a null value and the reason', (id) => {
    for (const list of [entries, report.findings]) {
      const f = list.find((x) => x.label.startsWith(id))!;
      expect(f.value).toBeNull();
      expect((f.caveats ?? []).join(' ')).toMatch(SPARSE[id].reason);
    }
  });

  it.each(IDS)('%s: technical PDF row prints no net', (id) => {
    const r = pdfRows.find((x) => x.name === id)!;
    expect(r.value).not.toMatch(/30(\.0+)?\s*m³/);
    expect(r.value).toMatch(/withheld/i);
  });

  it('a sparse record that stands is a preview in every output', () => {
    const v = resaved.measurements.find((m) => m.id === 'preview-60')!.volume;
    expect(v.gridAuthority).toBe('preview');
    expect(v.gridAuthorityReason).toBe('40% interpolated, low confidence');
    expect(rows.find((x) => x.id === 'preview-60')!.grid_authority).toBe('preview');
    expect(features.find((f) => f.properties.id === 'preview-60')!.properties.grid_authority).toBe('preview');
    expect(placemark('preview-60')).toMatch(/net_m3=30,[^<]*\. Volume preview: 40% interpolated, low confidence/);
  });

  it('a preview carries its reason in the CSV evidence and the GeoJSON volume_preview', () => {
    const want = 'Volume preview: 40% interpolated, low confidence';
    expect(rows.find((x) => x.id === 'preview-60')!.evidence).toContain(want);
    const p = features.find((f) => f.properties.id === 'preview-60')!.properties;
    expect(p.volume_preview).toBe(want);
    expect(p).not.toHaveProperty('volume_withheld');
  });

  it.each(['measured-full', 'poly-sparse'])('%s: a standing record without a preview tier adds no volume note', (id) => {
    expect(rows.find((x) => x.id === id)!.evidence).not.toMatch(/Volume (preview|withheld)/);
    const p = features.find((f) => f.properties.id === id)!.properties;
    expect(p).not.toHaveProperty('volume_preview');
    expect(p).not.toHaveProperty('volume_withheld');
  });

  it.each(IDS)('%s: a withheld record has no volume_preview', (id) => {
    expect(features.find((f) => f.properties.id === id)!.properties).not.toHaveProperty('volume_preview');
    expect(rows.find((x) => x.id === id)!.evidence).not.toMatch(/Volume preview/);
  });

  it('a v3 polygon record missing only its observed share is reported with the area-weighted wording', () => {
    const f = entries.find((x) => x.label.startsWith('poly-no-cov'))!;
    expect(f.value).toBe(30);
    const text = (f.caveats ?? []).join(' ');
    expect(text).toMatch(/measured share not recorded, 10% interpolated from neighbouring cells, 20% outside the scanned extent and left out\./);
    expect(text).not.toMatch(/method before/);
  });

  it('a v3 polygon record with no shares is not called a method before v3', () => {
    const text = (entries.find((x) => x.label.startsWith('poly-v3-bare'))!.caveats ?? []).join(' ');
    expect(text).toMatch(/measured share not recorded, interpolated share not recorded, share outside the scanned extent not recorded\./);
    expect(text).not.toMatch(/method before/);
  });

  it('a v2 polygon record with no shares keeps the point-sample wording', () => {
    const text = (entries.find((x) => x.label.startsWith('poly-v2'))!.caveats ?? []).join(' ');
    expect(text).toMatch(/Point-sample integration \(method before olv\.volume\.stockpile@3\)/);
  });

  it('a polygon-tool record with one share keeps its figure and the report names the missing shares', () => {
    const f = entries.find((x) => x.label.startsWith('poly-sparse'))!;
    expect(f.value).toBe(30);
    const text = (f.caveats ?? []).join(' ');
    expect(text).toMatch(/90% of the footprint measured from points, interpolated share not recorded, share outside the scanned extent not recorded\./);
    expect(text).not.toMatch(/0% interpolated/);
  });
});
