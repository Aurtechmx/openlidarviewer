/**
 * A saved Volume reports a footprint area only when its footprint is a simple
 * plan ring.
 *
 * A Volume restored from a session reaches the exporters without passing the
 * live lasso tool. A footprint that crosses itself, or repeats a corner, has
 * no single plan area, so CSV, GeoJSON and KML withhold `area_m2` and state
 * the boundary reason. With no area there is nothing to integrate over, so
 * the stored cut/fill/net figures are withheld too, with the reason; the id
 * and the vertices are kept. Valid square, convex and concave footprints still report
 * 36 m2. Footprint vertices sit at different heights, as a lasso on terrain
 * does: a plan ring is not judged on planarity.
 */

import { describe, it, expect } from 'vitest';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { GeoExportContext } from '../src/app/reportExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { measurementsToFindings } from '../src/export/measurementReport';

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

/** Plan corners lifted to terrain heights that vary by several metres. */
const onTerrain = (plan: [number, number][]): Vec3[] => plan.map(([x, y], i) => [x, y, [0, 3.5, 1, 4.5, 2, 5][i % 6]]);

const volume = (id: string, plan: [number, number][]): Measurement => ({
  id, kind: 'volume', name: id, points: onTerrain(plan),
  volume: { fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14, confidence: 'medium' },
} as Measurement);

const CROSSED: [number, number][] = [[0, 0], [6, 6], [6, 0], [0, 2]];
const BOW_TIE: [number, number][] = [[0, 0], [6, 6], [6, 0], [0, 6]];
const REPEATED_CORNER: [number, number][] = [[0, 0], [4, 0], [4, 3], [8, 3], [8, 6], [4, 6], [4, 3], [0, 3]];
const SQUARE: [number, number][] = [[0, 0], [6, 0], [6, 6], [0, 6]];
const CONVEX: [number, number][] = [[0, 0], [8, 0], [8, 3], [4, 6], [0, 3]];
const CONCAVE: [number, number][] = [[0, 0], [9, 0], [9, 3], [3, 3], [3, 6], [0, 6]];

const INVALID = ['crossed', 'crossed-rev', 'bow-tie', 'repeated-corner'];
const VALID = ['square', 'convex', 'concave'];

const ALL: Measurement[] = [
  volume('crossed', CROSSED),
  volume('crossed-rev', CROSSED.slice().reverse()),
  volume('bow-tie', BOW_TIE),
  volume('repeated-corner', REPEATED_CORNER),
  volume('square', SQUARE),
  volume('convex', CONVEX),
  volume('concave', CONCAVE),
];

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
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((v) => v !== ''));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

describe('Volume footprint validity in CSV', () => {
  const rows = parseCsv(measurementsToCsv(ALL, ctx()));
  const byId = (id: string) => rows.find((r) => r.id === id)!;

  it.each(INVALID)('%s: area_m2 is empty, the row states the boundary reason, cut/fill/net are withheld', (id) => {
    const r = byId(id);
    expect(r.area_m2).toBe('');
    expect(r.evidence).toMatch(/Footprint area withheld: Polygon crosses itself/);
    expect(r.evidence).toMatch(/Volume withheld: footprint crosses itself/);
    expect(r.fill_m3).toBe('');
    expect(r.cut_m3).toBe('');
    expect(r.net_m3).toBe('');
    expect(r.grid_authority).toBe('withheld');
    expect(r.kind).toBe('volume');
  });

  it.each(VALID)('%s: area_m2 is 36 and no footprint reason is written', (id) => {
    const r = byId(id);
    expect(Number(r.area_m2)).toBeCloseTo(36, 6);
    expect(r.evidence).not.toMatch(/Footprint area withheld/);
    expect(Number(r.net_m3)).toBe(30);
  });
});

describe('Volume footprint validity in GeoJSON', () => {
  type Feature = { geometry: { type: string; coordinates: number[][][] } | null; properties: Record<string, unknown> };
  const features: Feature[] = JSON.parse(measurementsToGeoJSON(ALL, ctx())).features;
  const byId = (id: string): Feature => features.find((f) => f.properties.id === id)!;

  it.each(INVALID)('%s: no area_m2, no geometry, the reason is stated; cut/fill/net are withheld', (id) => {
    const f = byId(id);
    expect(f.properties.area_m2).toBeUndefined();
    expect(f.properties.area_withheld).toMatch(/^Footprint area withheld: Polygon crosses itself/);
    expect(f.geometry).toBeNull();
    expect(typeof f.properties.geometry_withheld).toBe('string');
    expect(f.properties).toMatchObject({ kind: 'volume', grid_authority: 'withheld' });
    for (const k of ['fill_m3', 'cut_m3', 'net_m3']) expect(f.properties).not.toHaveProperty(k);
    expect(f.properties.volume_withheld).toMatch(/^Volume withheld: footprint crosses itself/);
  });

  it('a crossing footprint names the crossing as the geometry reason', () => {
    for (const id of ['crossed', 'crossed-rev', 'repeated-corner']) {
      expect(byId(id).properties.geometry_withheld, id).toMatch(/crosses itself/);
    }
  });

  it.each(VALID)('%s: area_m2 is 36 and a Polygon is written', (id) => {
    const f = byId(id);
    expect(f.properties.area_m2).toBeCloseTo(36, 6);
    expect(f.properties.area_withheld).toBeUndefined();
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(f.geometry?.type).toBe('Polygon');
  });
});

describe.each([['clamped to ground', null], ['with absolute altitude', 'EPSG:5773']] as const)('Volume footprint validity in KML, %s', (_label, verticalDatum) => {
  const input: KmlExportInput = {
    annotations: [], measurements: ALL, viewpoints: [], crsName: UTM13.name, unitLabel: 'm', up: [0, 0, 1],
    unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum, toLonLat: mapper, notSurveyGradeNote: 'Estimates only.',
  };
  const text = buildKml(input);
  const placemark = (name: string): string => {
    const b = [...text.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)].map((m) => m[1]).find((x) => x.includes(`<name>${name}</name>`));
    if (!b) throw new Error(`no placemark ${name}`);
    return b;
  };

  it.each(INVALID)('%s: no polygon, the reasons are stated, no area or volume figure', (name) => {
    const b = placemark(name);
    expect(b).not.toContain('<Polygon>');
    expect(b).toMatch(/Footprint area withheld: Polygon crosses itself/);
    expect(b).toMatch(/Volume withheld: footprint crosses itself/);
    expect(b).not.toMatch(/area_m2=/);
    expect(b).not.toMatch(/(fill|cut|net)_m3=/);
  });

  it.each(VALID)('%s: a polygon and area_m2=36', (name) => {
    const b = placemark(name);
    expect(b).toContain('<Polygon>');
    expect(b).toMatch(/area_m2=36(?![\d.])/);
    expect(b).not.toMatch(/Footprint area withheld/);
  });
});

describe('Volume footprint validity in the report table', () => {
  const rows = buildMeasurementRows(ALL, 'metric');
  const valueOf = (id: string): string => rows[ALL.findIndex((m) => m.id === id)].value;

  it.each(INVALID)('%s: the cell states the footprint reason and withholds the cut/fill figures', (id) => {
    expect(valueOf(id)).toMatch(/^Footprint area withheld: Polygon crosses itself/);
    expect(valueOf(id)).toMatch(/volume withheld \(footprint crosses itself/);
    expect(valueOf(id)).not.toMatch(/fill ·|cut ·/);
  });

  it.each(VALID)('%s: the cell starts with the footprint area', (id) => {
    expect(valueOf(id)).toMatch(/^36(\.0+)? m²/);
  });
});

describe('Volume footprint validity in the findings report', () => {
  const gridVolume = (id: string, plan: [number, number][]): Measurement => ({
    id, kind: 'volume', name: id, points: onTerrain(plan),
    volume: {
      fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14, confidence: 'medium',
      method: 'olv.volume.stockpile-area-grid@5', gridAuthority: 'measured', gridAuthorityReason: '',
    },
  } as Measurement);
  const records = [...ALL, ...ALL.map((m) => gridVolume(`grid-${m.id}`, (m.points as Vec3[]).map((p) => [p[0], p[1]] as [number, number])))];
  const findings = measurementsToFindings(records, [0, 0, 1], 1);
  const byLabel = (label: string) => findings.find((f) => f.label === label)!;

  it.each([...INVALID, ...INVALID.map((id) => `grid-${id}`)])('%s: states the footprint reason, quotes no footprint area, reports no volume', (id) => {
    const f = byLabel(`${id} (volume withheld)`);
    const text = (f.caveats ?? []).join(' ');
    expect(text).toMatch(/Footprint area withheld: Polygon crosses itself/);
    expect(text).toMatch(/footprint crosses itself, so it has no area/);
    expect(text).not.toMatch(/36\.00 m² footprint/);
    expect(text).not.toMatch(/ over (the )?[\d.]+ m² footprint/);
    expect(f.value).toBeNull();
  });

  it.each([...VALID, ...VALID.map((id) => `grid-${id}`)])('%s: quotes the stored footprint and states no footprint reason', (id) => {
    const f = byLabel(id);
    const text = (f.caveats ?? []).join(' ');
    expect(text).toMatch(/36\.00 m² footprint/);
    expect(f.value).toBe(30);
    expect(text).not.toMatch(/Footprint area withheld/);
  });
});
