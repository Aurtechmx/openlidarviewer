/**
 * Measurement polygons in GeoJSON and Site KML are simple rings as written.
 *
 * What these tests would catch:
 *  - A simple parcel whose two notch sides, less than one written degree step
 *    apart, land on one line after rounding, so the file holds a ring that
 *    touches itself while the feature still reports an area.
 *  - A parcel whose measured ring crosses itself (its area is already
 *    withheld) still written as a Polygon because its plan area is not zero.
 *  - A balanced bow tie, simple controls or 1 mm / 10 mm notches changed by
 *    the new check.
 *
 * Every Polygon ring in both outputs is checked with the validator below,
 * which is exact on the written decimals.
 */

import { describe, it, expect } from 'vitest';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { GeoExportContext } from '../src/app/reportExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';

// ── An independent ring validator on the written decimals ──────────────────

/** Written degrees as integers on a 1e-10 grid (every written value has at most 10 decimals). */
const grid = (ring: number[][]): bigint[][] => ring.map((q) => [BigInt(Math.round(q[0] * 1e10)), BigInt(Math.round(q[1] * 1e10))]);

function cross(o: bigint[], a: bigint[], b: bigint[]): bigint {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}
const sgn = (v: bigint): number => (v > 0n ? 1 : v < 0n ? -1 : 0);
const lo = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const hi = (a: bigint, b: bigint): bigint => (a > b ? a : b);
function within(a: bigint[], b: bigint[], p: bigint[]): boolean {
  return lo(a[0], b[0]) <= p[0] && p[0] <= hi(a[0], b[0]) && lo(a[1], b[1]) <= p[1] && p[1] <= hi(a[1], b[1]);
}
function touch(a: bigint[], b: bigint[], c: bigint[], d: bigint[]): boolean {
  const d1 = sgn(cross(c, d, a));
  const d2 = sgn(cross(c, d, b));
  const d3 = sgn(cross(a, b, c));
  const d4 = sgn(cross(a, b, d));
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  return (d1 === 0 && within(c, d, a)) || (d2 === 0 && within(c, d, b)) || (d3 === 0 && within(a, b, c)) || (d4 === 0 && within(a, b, d));
}

/**
 * Why a closed ring (first position repeated last) is not simple, or null.
 * Non-adjacent edges may not meet at all; adjacent edges may meet only at
 * their shared vertex; no vertex repeats.
 */
function ringDefect(closed: number[][]): string | null {
  if (closed.length < 4) return 'fewer than 3 vertices';
  const f = closed[0];
  const l = closed[closed.length - 1];
  if (f[0] !== l[0] || f[1] !== l[1]) return 'not closed';
  const q = grid(closed.slice(0, -1));
  const n = q.length;
  const keys = new Set(q.map((p) => `${p[0]},${p[1]}`));
  if (keys.size !== n) return 'repeated vertex';
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = q[i], b = q[(i + 1) % n], c = q[j], d = q[(j + 1) % n];
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (!adjacent) {
        if (touch(a, b, c, d)) return `edges ${i} and ${j} meet`;
        continue;
      }
      // Adjacent: the far end of one may not lie on the other.
      const [farA, farB] = j === i + 1 ? [a, d] : [b, c];
      if (sgn(cross(a, b, farB)) === 0 && within(a, b, farB)) return `edges ${i} and ${j} overlap`;
      if (sgn(cross(c, d, farA)) === 0 && within(c, d, farA)) return `edges ${i} and ${j} overlap`;
    }
  }
  return null;
}

/** The most decimals any written degree in a ring carries. */
const decimalsOf = (ring: number[][]): number =>
  Math.max(...ring.flatMap((q) => q.slice(0, 2).map((v) => (String(v).split('.')[1] ?? '').length)));

// ── Fixtures: EPSG:32613 near its central meridian ──────────────────────────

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

const area = (id: string, points: Vec3[]): Measurement => ({ id, kind: 'area', name: id, closed: true, points });

/** An 8 x 6 m footprint with a 4 m slot from the top edge, `gap` metres wide, moved `dx` east. */
function notchPoints(gap: number, dx: number): Vec3[] {
  const p: [number, number][] = [[0, 0], [8, 0], [8, 6], [4 + gap, 6], [4 + gap, 2], [4, 2], [4, 6], [0, 6]];
  return p.map(([x, y]) => [x + dx, y, 0]);
}

/** The ring as the 8-decimal writer would round it, closed. */
function roundedAt8(points: Vec3[]): number[][] {
  const r = points.map((p) => {
    const [lon, lat] = mapper(p);
    return [Math.round(lon * 1e8) / 1e8, Math.round(lat * 1e8) / 1e8];
  });
  return [...r, r[0]];
}

/** The first eastward shift (0.01 mm steps) at which rounding to 8 decimals breaks the slot's ring. */
function collapsingShift(gap: number): number {
  for (let k = 0; k < 200; k++) {
    const dx = k * 1e-5;
    if (ringDefect(roundedAt8(notchPoints(gap, dx))) !== null) return dx;
  }
  throw new Error(`no shift collapses a ${gap} m slot`);
}

const NOTCH_02 = notchPoints(0.0002, collapsingShift(0.0002));
const NOTCH_04 = notchPoints(0.0004, collapsingShift(0.0004));
const NOTCH_1MM = notchPoints(0.001, 0);
const NOTCH_10MM = notchPoints(0.01, 0);

const CROSSED: Vec3[] = [[0, 0, 0], [10, 6, 0], [10, 0, 0], [0, 2, 0]];
const REPEATED_CORNER: Vec3[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [8, 4, 0], [8, 8, 0], [4, 8, 0], [4, 4, 0], [0, 4, 0]];
const BOW_TIE: Vec3[] = [[0, 0, 0], [4, 4, 0], [4, 0, 0], [0, 4, 0]];
const SQUARE: Vec3[] = [[0, 0, 0], [8, 0, 0], [8, 6, 0], [0, 6, 0]];
const L_SHAPE: Vec3[] = [[0, 0, 0], [8, 0, 0], [8, 3, 0], [3, 3, 0], [3, 6, 0], [0, 6, 0]];
const ARROW: Vec3[] = [[0, 0, 0], [4, 2, 0], [8, 0, 0], [4, 6, 0]];

const rev = (p: Vec3[]): Vec3[] => p.slice().reverse();

// ── Writers ──────────────────────────────────────────────────────────────────

type Feature = { geometry: { type: string; coordinates: number[][][] } | null; properties: Record<string, unknown> };

function geojson(ms: Measurement[]): Feature[] {
  const geo: GeoExportContext = { origin: ORIGIN, crsName: UTM13.name, name: 'scan.las', crs: UTM13 };
  const r = geoJsonLonLat(geo, 'z');
  if ('refused' in r) throw new Error(r.refused);
  const ctx: MeasurementExportContext = {
    toOutput: (p) => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]],
    up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
    geographic: false, crsName: UTM13.name, lonLat: r.lonLat,
  };
  return JSON.parse(measurementsToGeoJSON(ms, ctx)).features;
}

function kml(ms: Measurement[], verticalDatum: string | null): string {
  const input: KmlExportInput = {
    annotations: [], measurements: ms, viewpoints: [], crsName: UTM13.name, unitLabel: 'm', up: [0, 0, 1],
    unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum, toLonLat: mapper, notSurveyGradeNote: 'Estimates only.',
  };
  return buildKml(input);
}

/** Each measurement placemark: its name, its ring (or null) and its description. */
function placemarks(text: string): { name: string; ring: number[][] | null; desc: string }[] {
  return [...text.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)]
    .map((m) => m[1])
    .filter((b) => !b.includes('<name>Scan bounding rectangle</name>'))
    .map((b) => {
      const c = /<LinearRing>[\s\S]*?<coordinates>([^<]+)<\/coordinates>/.exec(b);
      return {
        name: /<name>([^<]*)<\/name>/.exec(b)![1],
        ring: c ? c[1].trim().split(/\s+/).map((t) => t.split(',').map(Number)) : null,
        desc: /<description>([\s\S]*?)<\/description>/.exec(b)?.[1] ?? '',
      };
    });
}

const ALL: Measurement[] = [
  area('notch-0.2mm', NOTCH_02), area('notch-0.2mm-rev', rev(NOTCH_02)),
  area('notch-0.4mm', NOTCH_04), area('notch-0.4mm-rev', rev(NOTCH_04)),
  area('notch-1mm', NOTCH_1MM), area('notch-10mm', NOTCH_10MM),
  area('crossed', CROSSED), area('crossed-rev', rev(CROSSED)), area('repeated-corner', REPEATED_CORNER),
  area('bow-tie', BOW_TIE), area('square', SQUARE), area('l-shape', L_SHAPE), area('arrow', ARROW),
];

// ── Tests ────────────────────────────────────────────────────────────────────

describe('the notch fixtures', () => {
  it('the validator rejects the 0.2 mm and 0.4 mm slots rounded to 8 decimals, in either direction', () => {
    for (const p of [NOTCH_02, rev(NOTCH_02), NOTCH_04, rev(NOTCH_04)]) expect(ringDefect(roundedAt8(p))).not.toBeNull();
  });
  it('the validator accepts the 1 mm and 10 mm slots rounded to 8 decimals', () => {
    expect(ringDefect(roundedAt8(NOTCH_1MM))).toBeNull();
    expect(ringDefect(roundedAt8(NOTCH_10MM))).toBeNull();
  });
});

describe('GeoJSON polygon rings', () => {
  const features = geojson(ALL);
  const byId = (id: string): Feature => features.find((f) => f.properties.id === id)!;

  it('writes no ring that is not simple', () => {
    for (const f of features) {
      if (!f.geometry) {
        expect(typeof f.properties.geometry_withheld, `${f.properties.id}`).toBe('string');
        continue;
      }
      expect(ringDefect(f.geometry.coordinates[0]), `${f.properties.id}`).toBeNull();
    }
  });

  it.each(['notch-0.2mm', 'notch-0.2mm-rev', 'notch-0.4mm', 'notch-0.4mm-rev'])(
    '%s: a valid ring at a finer step, or no geometry with a reason; the area is kept',
    (id) => {
      const f = byId(id);
      expect(f.properties.area_m2).toBeCloseTo(48 - 4 * Number(id.includes('0.2') ? 0.0002 : 0.0004), 3);
      expect(f.properties.perimeter_m).toBeGreaterThan(0);
      if (f.geometry) {
        expect(ringDefect(f.geometry.coordinates[0])).toBeNull();
        expect(decimalsOf(f.geometry.coordinates[0])).toBeGreaterThan(8);
        expect(f.geometry.coordinates[0]).toHaveLength(9);
      } else {
        expect(f.properties.geometry_withheld).toMatch(/crosses or touches itself/);
      }
    },
  );

  it.each(['notch-1mm', 'notch-10mm', 'square', 'l-shape', 'arrow'])('%s: written as before at 8 decimals', (id) => {
    const f = byId(id);
    expect(f.geometry?.type).toBe('Polygon');
    expect(f.properties.geometry_withheld).toBeUndefined();
    expect(decimalsOf(f.geometry!.coordinates[0])).toBeLessThanOrEqual(8);
    expect(typeof f.properties.area_m2).toBe('number');
  });

  it.each(['crossed', 'crossed-rev', 'repeated-corner'])('%s: no geometry; the record, perimeter and the reason are kept', (id) => {
    const f = byId(id);
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toMatch(/crosses itself/);
    expect(f.properties.area_withheld).toMatch(/crosses itself/);
    expect(f.properties.area_m2).toBeUndefined();
    expect(f.properties.perimeter_m).toBeGreaterThan(0);
  });

  it('a balanced bow tie keeps its no-plan-area reason', () => {
    const f = byId('bow-tie');
    expect(f.geometry).toBeNull();
    expect(f.properties.geometry_withheld).toMatch(/no plan area/);
  });

  it('the GeoJSON with 3D positions writes the same simple rings', () => {
    const geo: GeoExportContext = { origin: ORIGIN, crsName: UTM13.name, name: 'scan.las', crs: UTM13 };
    const r = geoJsonLonLat(geo, 'z');
    if ('refused' in r) throw new Error(r.refused);
    const ctx: MeasurementExportContext = {
      toOutput: (p) => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]],
      up: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true,
      geographic: false, crsName: UTM13.name, lonLat: { ...r.lonLat, withAltitude: true },
    };
    const fs: Feature[] = JSON.parse(measurementsToGeoJSON(ALL, ctx)).features;
    for (const f of fs) if (f.geometry) expect(ringDefect(f.geometry.coordinates[0]), `${f.properties.id}`).toBeNull();
    expect(fs.filter((f) => f.geometry).map((f) => f.properties.id)).toEqual(features.filter((f) => f.geometry).map((f) => f.properties.id));
  });
});

describe.each([['clamped to ground', null], ['with absolute altitude', 'EPSG:5773']] as const)('Site KML polygon rings, %s', (_label, datum) => {
  const text = kml(ALL, datum);
  const pms = placemarks(text);
  const byName = (n: string) => pms.find((p) => p.name === n)!;

  it('writes no ring that is not simple', () => {
    expect(pms).toHaveLength(ALL.length);
    for (const p of pms) if (p.ring) expect(ringDefect(p.ring), p.name).toBeNull();
  });

  it.each(['notch-0.2mm', 'notch-0.2mm-rev', 'notch-0.4mm', 'notch-0.4mm-rev'])('%s: valid at a finer step, or withheld with a reason', (n) => {
    const p = byName(n);
    if (p.ring) expect(decimalsOf(p.ring)).toBeGreaterThan(8);
    else expect(p.desc).toMatch(/crosses or touches itself/);
  });

  it.each(['notch-1mm', 'notch-10mm', 'square', 'l-shape', 'arrow'])('%s: written as before at 8 decimals', (n) => {
    const p = byName(n);
    expect(p.ring).not.toBeNull();
    expect(decimalsOf(p.ring!)).toBeLessThanOrEqual(8);
  });

  it.each(['crossed', 'crossed-rev', 'repeated-corner'])('%s: no geometry, the description says why', (n) => {
    const p = byName(n);
    expect(p.ring).toBeNull();
    expect(p.desc).toMatch(/crosses itself/);
    expect(p.desc).toMatch(/perimeter_m=/);
  });

  it('matches the GeoJSON rings where both write one', () => {
    if (datum !== null) return;
    const fs = geojson(ALL);
    for (const p of pms) {
      const f = fs.find((x) => x.properties.id === p.name)!;
      expect(p.ring === null, p.name).toBe(f.geometry === null);
      if (p.ring) expect(p.ring).toEqual(f.geometry!.coordinates[0]);
    }
  });
});

describe('a balanced bow tie in Site KML', () => {
  it('clamped to ground it keeps its no-plan-area reason', () => {
    const p = placemarks(kml([area('bow-tie', BOW_TIE)], null))[0];
    expect(p.ring).toBeNull();
    expect(p.desc).toMatch(/no plan area/);
  });
});
