/**
 * A session whose Volume records claim support they cannot have is reopened
 * and exported: every unsupported record carries its reason in the re-saved
 * session, the measurement CSV, the GeoJSON and the KML, and none of them
 * reports cut, fill or net or the exploratory full-coverage tier. Coherent
 * records, sign controls and an explicitly withheld record come through as
 * before. The records mirror a saved-session fixture over a 36 m² ring.
 */
import { describe, it, expect } from 'vitest';
import { parseSession, serializeSession, SESSION_VERSION } from '../src/io/session';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { GeoExportContext } from '../src/app/reportExport';
import type { Vec3 } from '../src/render/measure/types';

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

const RING: Vec3[] = [[0, 0, 0], [4, 0, 0], [8, 6, 0], [0, 6, 0]];
const base = {
  fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14,
  confidence: 'medium', method: 'olv.volume.stockpile-area-grid@4', gridAuthority: 'measured',
};
const RAW: Record<string, { points?: Vec3[]; volume: Record<string, unknown> }> = {
  'coherent': { volume: { ...base, coverageFraction: 0.7, interpolatedFraction: 0.2, excludedFraction: 0.1 } },
  'half-interpolated': { volume: { ...base, coverageFraction: 0.5, interpolatedFraction: 0.5, excludedFraction: 0 } },
  'just-over-half': { volume: { ...base, coverageFraction: 0.499, interpolatedFraction: 0.501, excludedFraction: 0 } },
  'mostly-interpolated': { volume: { ...base, coverageFraction: 0.2, interpolatedFraction: 0.8, excludedFraction: 0 } },
  'all-excluded': { volume: { ...base, coverageFraction: 0, interpolatedFraction: 0, excludedFraction: 1 } },
  'overlapping-shares': { volume: { ...base, coverageFraction: 0.9, interpolatedFraction: 0.7, excludedFraction: 0.6 } },
  'stale-footprint-area': { volume: { ...base, footprintArea: 3600, coverageFraction: 1 } },
  'cleared-support': { volume: { ...base, pointsInPolygon: 0, densityNative: 0, coverageFraction: 0, excludedFraction: 1 } },
  'correct-withholding': { volume: { ...base, fill: undefined, cut: undefined, net: undefined, gridAuthority: 'withheld', coverageFraction: 1, gridAuthorityReason: 'outside observation support' } },
  'consistent-fill': { volume: { ...base, coverageFraction: 1 } },
  'consistent-cut': { volume: { ...base, fill: 10, cut: 40, net: -30, coverageFraction: 1 } },
  'reversed-ring': { points: [...RING].reverse(), volume: { ...base, coverageFraction: 1 } },
};
const BAD: Record<string, RegExp> = {
  'just-over-half': /50\.1% of the footprint interpolated, above the 50% limit/,
  'mostly-interpolated': /80% of the footprint interpolated, above the 50% limit/,
  'all-excluded': /No usable coverage/,
  'overlapping-shares': /shares add up to 220% of the footprint, not 100%/,
  'stale-footprint-area': /saved footprint area 3600 does not match the ring area 36/,
  'cleared-support': /No usable coverage/,
};
const BAD_IDS = Object.keys(BAD);
const STANDING: Record<string, number> = { 'coherent': 30, 'half-interpolated': 30, 'consistent-fill': 30, 'consistent-cut': -30, 'reversed-ring': 30 };

const text = JSON.stringify({
  app: 'OpenLiDARViewer', kind: 'measurement-session', version: SESSION_VERSION, upAxis: 'z',
  origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [],
  measurements: Object.entries(RAW).map(([id, r]) => ({ id, kind: 'volume', name: id, closed: true, points: r.points ?? RING, volume: r.volume })),
});
const restored = parseSession(text);

function ctx(): MeasurementExportContext {
  const geo: GeoExportContext = { origin: ORIGIN, crsName: UTM13.name, name: 'scan.las', crs: UTM13 };
  const r = geoJsonLonLat(geo, 'z');
  if ('refused' in r) throw new Error(r.refused);
  return {
    toOutput: (p) => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]],
    up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
    geographic: false, crsName: UTM13.name, lonLat: r.lonLat,
  };
}

/** Minimal RFC 4180 reader. */
function parseCsv(csv: string): Record<string, string>[] {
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

const resaved = JSON.parse(serializeSession(restored)) as { measurements: { id: string; volume: Record<string, unknown> }[] };
const savedVol = (id: string) => resaved.measurements.find((m) => m.id === id)!.volume;
const rows = parseCsv(measurementsToCsv(restored.measurements, ctx()));
const row = (id: string) => rows.find((r) => r.id === id)!;
const features: { properties: Record<string, unknown> }[] = JSON.parse(measurementsToGeoJSON(restored.measurements, ctx())).features;
const feature = (id: string) => features.find((f) => f.properties.id === id)!;
const kml = buildKml({
  annotations: [], measurements: restored.measurements, viewpoints: [], crsName: UTM13.name, unitLabel: 'm', up: [0, 0, 1],
  unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, toLonLat: mapper, notSurveyGradeNote: 'Estimates only.',
} as KmlExportInput);
const placemark = (name: string): string =>
  [...kml.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)].map((m) => m[1]).find((x) => x.includes(`<name>${name}</name>`))!;

describe('unsupported records carry the reason in all four outputs', () => {
  it.each(BAD_IDS)('%s: re-saved session is withheld with the reason and keeps the saved figures for recovery', (id) => {
    const v = savedVol(id);
    expect(v.gridAuthority).toBe('withheld');
    expect(String(v.gridAuthorityReason)).toMatch(BAD[id]);
    for (const k of ['fill', 'cut', 'net', 'coverageFraction', 'interpolatedFraction', 'excludedFraction']) expect(v, k).not.toHaveProperty(k);
    expect(v.withheldFigures).toMatchObject({ fill: 40, cut: 10, net: 30, gridAuthority: 'measured' });
  });

  it.each(BAD_IDS)('%s: reopening the re-saved session changes nothing', (id) => {
    const again = parseSession(serializeSession(restored)).measurements.find((m) => m.id === id)!;
    expect(again.volume).toEqual(restored.measurements.find((m) => m.id === id)!.volume);
  });

  it.each(BAD_IDS)('%s CSV: empty cut/fill/net, withheld authority, the reason in evidence', (id) => {
    const r = row(id);
    for (const k of ['cut_m3', 'fill_m3', 'net_m3', 'coverage_fraction', 'interpolated_fraction', 'excluded_fraction']) expect(r[k], k).toBe('');
    expect(r.grid_authority).toBe('withheld');
    expect(r.evidence).toMatch(/Volume withheld: /);
    expect(r.evidence).toMatch(BAD[id]);
  });

  it.each(BAD_IDS)('%s GeoJSON: no cut/fill/net, withheld authority and the reason', (id) => {
    const p = feature(id).properties;
    for (const k of ['cut_m3', 'fill_m3', 'net_m3', 'coverage_fraction']) expect(p, k).not.toHaveProperty(k);
    expect(p.grid_authority).toBe('withheld');
    expect(String(p.volume_withheld)).toMatch(BAD[id]);
  });

  it.each(BAD_IDS)('%s KML: no volume figure, the reason stated', (id) => {
    const b = placemark(id);
    expect(b).not.toMatch(/(cut|fill|net)_m3=/);
    expect(b).toMatch(/Volume withheld: /);
    expect(b).toMatch(BAD[id]);
  });

  it('stale area: the re-saved record carries the ring area, the saved 3,600 only under withheldFigures', () => {
    const v = savedVol('stale-footprint-area');
    expect(v.footprintArea).toBe(36);
    expect(v.withheldFigures).toMatchObject({ footprintArea: 3600 });
    expect(Number(row('stale-footprint-area').area_m2)).toBe(36);
  });
});

describe('records that stand', () => {
  it.each(Object.keys(STANDING))('%s: CSV, GeoJSON and KML carry its net', (id) => {
    expect(Number(row(id).net_m3)).toBe(STANDING[id]);
    expect(feature(id).properties.net_m3).toBe(STANDING[id]);
    expect(placemark(id)).toMatch(new RegExp(`net_m3=${STANDING[id]}`));
    expect(row(id).evidence).not.toMatch(/Volume withheld/);
  });

  it.each(['coherent', 'consistent-fill', 'consistent-cut', 'reversed-ring'])('%s: restored and re-saved exactly as saved', (id) => {
    expect(savedVol(id)).toEqual(RAW[id].volume);
    expect(row(id).grid_authority).toBe('exploratory_full_coverage');
  });

  it('exactly 50% interpolated keeps its figures as a low-confidence preview, as the live grid would', () => {
    const v = savedVol('half-interpolated');
    expect([v.fill, v.cut, v.net]).toEqual([40, 10, 30]);
    expect(v.gridAuthority).toBe('preview');
    expect(v.gridAuthorityReason).toBe('50% interpolated, low confidence');
    expect(v.confidence).toBe('low');
    expect(row('half-interpolated').grid_authority).toBe('preview');
  });

  it('an explicitly withheld record is unchanged and keeps its own reason', () => {
    const { fill: _f, cut: _c, net: _n, ...want } = RAW['correct-withholding'].volume;
    expect(savedVol('correct-withholding')).toEqual(want);
    expect(row('correct-withholding').evidence).toMatch(/outside observation support/);
  });
});
