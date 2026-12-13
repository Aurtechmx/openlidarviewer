/**
 * A Volume restored from a session file keeps its cut, fill and net only when
 * they can be a cut-fill result over a simple plan footprint.
 *
 * A file can carry a net that is not fill minus cut, a negative fill, a share
 * outside 0..1, or a footprint that crosses itself. Each such record keeps the
 * measurement and its reference height, but its figures are withheld with the
 * reason: CSV, GeoJSON, KML, the findings report and a re-saved session all
 * agree. The saved numbers stay under `withheldFigures` for recovery only. A
 * valid record is restored and exported exactly as before.
 */

import { describe, it, expect } from 'vitest';
import { parseSession, serializeSession, SESSION_VERSION } from '../src/io/session';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { measurementsToFindings } from '../src/export/measurementReport';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { GeoExportContext } from '../src/app/reportExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

const UTM13: ResolvedCrs = {
  kind: 'projected', name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};
const ORIGIN: Vec3 = [500_120, 4_400_000, 1600];
const mapper = (() => {
  const r = resolveLocalToLonLat(UTM13, ORIGIN);
  if (!r.ok) throw new Error(r.reason);
  return r.map;
})();

const onTerrain = (plan: [number, number][]): Vec3[] => plan.map(([x, y], i) => [x, y, [0, 3.5, 1, 4.5][i % 4]]);
const SQUARE: [number, number][] = [[0, 0], [6, 0], [6, 6], [0, 6]];
const BOW_TIE: [number, number][] = [[0, 0], [6, 6], [6, 0], [0, 6]];

const GRID = 'olv.volume.stockpile-area-grid@4';
const base = {
  referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14, confidence: 'medium',
};
const gridRecord = (fig: { fill: number; cut: number; net: number }, extra: Record<string, unknown> = {}) => ({
  ...fig, ...base, method: GRID, gridAuthority: 'measured', gridAuthorityReason: '',
  crossCheck: { fill: 41, cut: 11, net: 30, method: 'olv.volume.stockpile@3' },
  coverageFraction: 1, interpolatedFraction: 0, excludedFraction: 0, ...extra,
});

const RAW: Record<string, { plan: [number, number][]; volume: Record<string, unknown> }> = {
  'bad-net': { plan: SQUARE, volume: gridRecord({ fill: 40, cut: 10, net: -300 }) },
  'neg-fill': { plan: SQUARE, volume: { fill: -40, cut: 10, net: -50, ...base, method: 'olv.volume.stockpile@3' } },
  'bad-share': { plan: SQUARE, volume: gridRecord({ fill: 40, cut: 10, net: 30 }, { coverageFraction: 1.5 }) },
  'crossed': { plan: BOW_TIE, volume: gridRecord({ fill: 40, cut: 10, net: 30 }) },
  'valid': { plan: SQUARE, volume: gridRecord({ fill: 40, cut: 10, net: 30 }) },
};
const BAD = ['bad-net', 'neg-fill', 'bad-share', 'crossed'] as const;
const REASON: Record<(typeof BAD)[number], RegExp> = {
  'bad-net': /saved net is not fill minus cut/,
  'neg-fill': /saved fill is below zero/,
  'bad-share': /saved covered share is outside 0 to 1/,
  'crossed': /footprint crosses itself/,
};

function sessionText(): string {
  return JSON.stringify({
    app: 'OpenLiDARViewer', kind: 'measurement-session', version: SESSION_VERSION, upAxis: 'z',
    origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [],
    measurements: Object.entries(RAW).map(([id, r]) => ({ id, kind: 'volume', name: id, points: onTerrain(r.plan), volume: r.volume })),
  });
}

const restored = parseSession(sessionText());
const byId = (id: string): Measurement => restored.measurements.find((m) => m.id === id)!;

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

/** Minimal RFC 4180 reader: quoted fields may hold commas and doubled quotes. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

describe('restoring a volume record', () => {
  it.each(BAD)('%s: keeps the measurement and its reference height, withholds the figures with the reason', (id) => {
    const m = byId(id);
    expect(m.points).toHaveLength(4);
    const v = m.volume!;
    expect(v.referenceZ).toBe(0);
    expect(v.gridAuthority).toBe('withheld');
    expect(v.gridAuthorityReason).toMatch(REASON[id]);
    expect(v.fill).toBeUndefined();
    expect(v.cut).toBeUndefined();
    expect(v.net).toBeUndefined();
    expect(v.crossCheck).toBeUndefined();
    expect(v.coverageFraction).toBeUndefined();
    expect(v.confidence).toBe('low');
  });

  it('keeps the saved figures under withheldFigures, as saved', () => {
    expect(byId('bad-net').volume!.withheldFigures).toMatchObject({ fill: 40, cut: 10, net: -300, gridAuthority: 'measured', coverageFraction: 1 });
    expect(byId('neg-fill').volume!.withheldFigures).toEqual({ fill: -40, cut: 10, net: -50 });
    expect(byId('bad-share').volume!.withheldFigures).toMatchObject({ coverageFraction: 1.5 });
    expect(byId('crossed').volume!.withheldFigures).toMatchObject({ fill: 40, cut: 10, net: 30, crossCheck: { net: 30 } });
  });

  it('a valid record is restored exactly as saved', () => {
    expect(byId('valid').volume).toEqual(RAW.valid.volume);
  });

  it('a lasso record withheld by the app itself is restored unchanged', () => {
    const own = { ...base, confidence: 'low', method: GRID, gridAuthority: 'withheld', gridAuthorityReason: 'too much of the footprint interpolated', coverageFraction: 0.3, interpolatedFraction: 0.6, excludedFraction: 0.1 };
    const text = JSON.stringify({ ...JSON.parse(sessionText()), measurements: [{ id: 'own', kind: 'volume', name: 'own', points: onTerrain(SQUARE), volume: own }] });
    expect(parseSession(text).measurements[0].volume).toEqual(own);
  });
});

describe('a re-saved session', () => {
  const resaved = JSON.parse(serializeSession(restored)) as { measurements: { id: string; volume: Record<string, unknown> }[] };
  const vol = (id: string) => resaved.measurements.find((m) => m.id === id)!.volume;

  it.each(BAD)('%s: authority is withheld, no cut/fill/net, the reason and the saved figures are written', (id) => {
    const v = vol(id);
    expect(v.gridAuthority).toBe('withheld');
    expect(v.gridAuthorityReason).toMatch(REASON[id]);
    for (const k of ['fill', 'cut', 'net', 'crossCheck', 'coverageFraction']) expect(v, k).not.toHaveProperty(k);
    expect(v.withheldFigures).toBeDefined();
  });

  it.each(BAD)('%s: reopening the re-saved file keeps it withheld with the same saved figures', (id) => {
    const again = parseSession(serializeSession(restored)).measurements.find((m) => m.id === id)!;
    expect(again.volume).toEqual(byId(id).volume);
  });

  it('the valid record is written back with the same values, and a second round trip is byte for byte', () => {
    expect(vol('valid')).toEqual(RAW.valid.volume);
    const valid = (text: string) => JSON.stringify((JSON.parse(text) as typeof resaved).measurements.find((m) => m.id === 'valid'));
    const once = serializeSession(restored);
    expect(valid(serializeSession(parseSession(once)))).toBe(valid(once));
  });
});

describe('exports of the restored session', () => {
  const rows = parseCsv(measurementsToCsv(restored.measurements, ctx()));
  const row = (id: string) => rows.find((r) => r.id === id)!;
  type Feature = { geometry: unknown; properties: Record<string, unknown> };
  const features: Feature[] = JSON.parse(measurementsToGeoJSON(restored.measurements, ctx())).features;
  const feature = (id: string) => features.find((f) => f.properties.id === id)!;
  const kml = buildKml({
    annotations: [], measurements: restored.measurements, viewpoints: [], crsName: UTM13.name, unitLabel: 'm', up: [0, 0, 1],
    unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum: null, toLonLat: mapper, notSurveyGradeNote: 'Estimates only.',
  } as KmlExportInput);
  const placemark = (name: string): string =>
    [...kml.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)].map((m) => m[1]).find((x) => x.includes(`<name>${name}</name>`))!;
  const findings = measurementsToFindings(restored.measurements, [0, 0, 1], 1);

  it.each(BAD)('%s CSV: empty cut/fill/net, cross-check and shares; grid_authority withheld; the reason in evidence', (id) => {
    const r = row(id);
    for (const k of ['cut_m3', 'fill_m3', 'net_m3', 'pointsample_cut_m3', 'pointsample_fill_m3', 'pointsample_net_m3', 'coverage_fraction', 'interpolated_fraction', 'excluded_fraction']) {
      expect(r[k], k).toBe('');
    }
    expect(r.grid_authority).not.toBe('exploratory_full_coverage');
    if (id !== 'neg-fill') expect(r.grid_authority).toBe('withheld');
    expect(r.evidence).toMatch(/Volume withheld: /);
    expect(r.evidence).toMatch(REASON[id]);
  });

  it.each(BAD)('%s GeoJSON: no cut/fill/net, cross-check or shares; withheld authority and reason', (id) => {
    const p = feature(id).properties;
    for (const k of ['cut_m3', 'fill_m3', 'net_m3', 'pointsample_net_m3', 'coverage_fraction']) expect(p, k).not.toHaveProperty(k);
    expect(p.grid_authority).toBe('withheld');
    expect(String(p.volume_withheld)).toMatch(REASON[id]);
  });

  it('crossed footprint: GeoJSON geometry null and no area; CSV area empty', () => {
    expect(feature('crossed').geometry).toBeNull();
    expect(feature('crossed').properties).not.toHaveProperty('area_m2');
    expect(row('crossed').area_m2).toBe('');
  });

  it.each(BAD)('%s KML: no volume figure, the reason is stated', (id) => {
    const b = placemark(id);
    expect(b).not.toMatch(/(cut|fill|net)_m3=/);
    expect(b).toMatch(/Volume withheld: /);
    expect(b).toMatch(REASON[id]);
  });

  it.each(BAD)('%s findings report: no value, labelled withheld, the reason stated', (id) => {
    const f = findings.find((x) => x.label.startsWith(id))!;
    expect(f.value).toBeNull();
    expect(f.label).toBe(`${id} (volume withheld)`);
    expect((f.caveats ?? []).join(' ')).toMatch(REASON[id]);
  });

  it.each(BAD)('%s report table: the row states the reason and no figure', (id) => {
    const rowsT = buildMeasurementRows(restored.measurements, 'metric');
    const cell = rowsT[restored.measurements.findIndex((m) => m.id === id)].value;
    expect(cell).toMatch(REASON[id]);
    expect(cell).not.toMatch(/fill ·|net [\d.]+/);
  });

  it('valid control: CSV, GeoJSON and KML match an export of the same in-memory record', () => {
    const direct: Measurement = { id: 'valid', kind: 'volume', name: 'valid', points: onTerrain(SQUARE), volume: RAW.valid.volume as never };
    expect(measurementsToCsv([byId('valid')], ctx())).toBe(measurementsToCsv([direct], ctx()));
    expect(measurementsToGeoJSON([byId('valid')], ctx())).toBe(measurementsToGeoJSON([direct], ctx()));
    const r = row('valid');
    expect([Number(r.fill_m3), Number(r.cut_m3), Number(r.net_m3), Number(r.coverage_fraction)]).toEqual([40, 10, 30, 1]);
    expect(r.grid_authority).toBe('exploratory_full_coverage');
    expect(r.evidence).not.toMatch(/Volume withheld/);
    expect(placemark('valid')).toMatch(/net_m3=30/);
    expect(findings.find((x) => x.label === 'valid')!.value).toBe(30);
  });
});
