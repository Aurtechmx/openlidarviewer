/**
 * datumToWgs84Oracle.test.ts: the datum transformation to WGS 84 that the KML
 * and GeoJSON exports apply, against PROJ 9.8.1.
 *
 * The references are committed, so this runs without PROJ. Regenerate them
 * with PROJ 9.8.1 on PATH:
 *
 *   node validation/external-oracles/datum-wgs84/run-oracle.mjs
 *
 * Checked: the operations OLV carries are those PROJ lists for each pair, with
 * the same code, name, accuracy, area of use and method; OLV picks the
 * operation PROJ's own trace names at each point; the longitude and latitude
 * OLV writes agree with cs2cs to 1 mm, for geographic and projected sources;
 * and every export note names the operation code and its published accuracy.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  WGS84_TRANSFORMATIONS,
  applyWgs84Transformation,
  geographicBaseEpsg,
  selectWgs84Transformation,
  type Wgs84Transformation,
} from '../src/geo/datumToWgs84';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

interface FixtureOp {
  id: string; epsg: number; inverse: boolean; name: string; sourceEpsg: number; targetEpsg: number;
  accuracyMetres: number; area: { south: number; west: number; north: number; east: number }; pipeline: string;
}
interface Fixture {
  proj: { versionOutput: string; network: string };
  sources: { sourceEpsg: number; operations: FixtureOp[] }[];
  geographic: { sourceEpsg: number; lon: number; lat: number; operationUsed: string | null; trace: string | null; wgs84: { lon: number; lat: number } }[];
  projected: {
    epsg: number; easting: number; northing: number; candidates: string[];
    operationUsed: string | null; trace: string | null; wgs84: { lon: number; lat: number };
  }[];
  bases: { epsg: number; baseEpsg: number }[];
}

const FIXTURE: Fixture = JSON.parse(readFileSync(
  resolve(__dirname, '../validation/external-oracles/datum-wgs84/references/datum-to-wgs84.json'), 'utf8',
));

const TOLERANCE_M = 0.001;
const R = 6_371_000;
/** Ground distance between two lon/lat pairs, metres (small-difference form). */
const metres = (lon1: number, lat1: number, lon2: number, lat2: number): number => {
  const dLon = ((((lon2 - lon1) % 360) + 540) % 360) - 180;
  return R * (Math.PI / 180) * Math.hypot(lat2 - lat1, dLon * Math.cos((lat1 * Math.PI) / 180));
};

const crs = (kind: 'geographic' | 'projected', epsg: number): ResolvedCrs => ({
  kind, name: `EPSG:${epsg}`, epsg, linearUnit: kind === 'geographic' ? 'unknown' : 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
});

const sourceOps = (src: number): FixtureOp[] => FIXTURE.sources.find((s) => s.sourceEpsg === src)?.operations ?? [];
const inArea = (a: FixtureOp['area'], lon: number, lat: number): boolean =>
  lat >= a.south && lat <= a.north && (a.west <= a.east ? lon >= a.west && lon <= a.east : lon >= a.west || lon <= a.east);

/**
 * The operation PROJ applies inside an area of use, by name, or null. A trace
 * line names it when the pair has more than one candidate; a pair with one
 * operation prints no line and PROJ applies that one. Outside every area PROJ
 * falls back to an operation or a ballpark offset; OLV then states that no
 * transformation was applied.
 */
function expectedOperation(src: number, lon: number, lat: number, trace: string | null, used: string | null): string | null {
  if (trace && /fallback/.test(trace)) return null;
  if (used) return used.replace(/^Inverse of .+? \+ /, '');
  if (trace) return null;
  const ops = sourceOps(src);
  return ops.length === 1 && inArea(ops[0].area, lon, lat) ? ops[0].name : null;
}

describe('the operations OLV carries are those PROJ 9.8.1 lists', () => {
  it('records PROJ 9.8.1 with network access off', () => {
    expect(FIXTURE.proj.versionOutput).toMatch(/^Rel\. 9\.8\.1/);
    expect(FIXTURE.proj.network).toBe('PROJ_NETWORK=OFF');
  });

  it('has the same code, name, accuracy, area and method, in PROJ order; a left-out one never wins', () => {
    expect(Object.keys(WGS84_TRANSFORMATIONS).map(Number).sort()).toEqual(FIXTURE.sources.map((s) => s.sourceEpsg).sort());
    for (const { sourceEpsg, operations } of FIXTURE.sources) {
      const ours = WGS84_TRANSFORMATIONS[sourceEpsg];
      const carried = operations.filter((f) => ours.some((o) => o.epsg === f.epsg && !f.inverse));
      expect(carried.map((f) => f.epsg), `EPSG:${sourceEpsg}`).toEqual(ours.map((o) => o.epsg));
      for (const f of carried) {
        const o = ours.find((x) => x.epsg === f.epsg)!;
        expect({ name: o.name, sourceEpsg: o.sourceEpsg, accuracyMetres: o.accuracyMetres, area: o.area })
          .toEqual({ name: f.name, sourceEpsg: f.sourceEpsg, accuracyMetres: f.accuracyMetres, area: f.area });
        expect(f.targetEpsg).toBe(4326);
        if (o.method === 'null') {
          expect(f.pipeline, `EPSG:${f.epsg}`).toBe('+proj=noop');
        } else {
          const [x, y, z] = o.translation;
          expect(f.pipeline).toContain(`+proj=cart +ellps=GRS80 +step +proj=helmert +x=${x} +y=${y} +z=${z} +step +inv +proj=cart +ellps=WGS84`);
        }
      }
      // A listed operation OLV leaves out has the area and accuracy of one before it.
      for (const f of operations.filter((x) => !carried.includes(x))) {
        const earlier = carried.find((c) => operations.indexOf(c) < operations.indexOf(f));
        expect(earlier, `${f.id} for EPSG:${sourceEpsg}`).toBeDefined();
        expect(earlier!.area).toEqual(f.area);
        expect(earlier!.accuracyMetres).toBeLessThanOrEqual(f.accuracyMetres);
      }
    }
  });

  it('maps every projected and compound code to the geographic CRS PROJ gives as its base', () => {
    for (const { epsg, baseEpsg } of FIXTURE.bases) expect(geographicBaseEpsg(epsg), `EPSG:${epsg}`).toBe(baseEpsg);
    for (const { sourceEpsg } of FIXTURE.sources) expect(geographicBaseEpsg(sourceEpsg)).toBe(sourceEpsg);
  });
});

describe('geographic sources against cs2cs', () => {
  it('picks the operation PROJ uses at each point and agrees to 1 mm', () => {
    let worst = 0;
    for (const p of FIXTURE.geographic) {
      const label = `EPSG:${p.sourceEpsg} (${p.lon}, ${p.lat})`;
      const t = selectWgs84Transformation(p.sourceEpsg, p.lon, p.lat);
      expect(t?.name ?? null, label).toBe(expectedOperation(p.sourceEpsg, p.lon, p.lat, p.trace, p.operationUsed));
      const [lon, lat] = t ? applyWgs84Transformation(t, p.lon, p.lat) : [p.lon, p.lat];
      const d = metres(lon, lat, p.wgs84.lon, p.wgs84.lat);
      worst = Math.max(worst, d);
      expect(d, label).toBeLessThan(TOLERANCE_M);
    }
    expect(worst).toBeLessThan(TOLERANCE_M);
  });

  it('the export mapper writes the same longitude and latitude and names the operation', () => {
    // EPSG:4765 (Slovenia 1996 geographic) is not a CRS OLV opens; EPSG:3794 covers it below.
    for (const p of FIXTURE.geographic.filter((g) => g.sourceEpsg !== 4765)) {
      const label = `EPSG:${p.sourceEpsg} (${p.lon}, ${p.lat})`;
      const r = resolveLocalToLonLat(crs('geographic', p.sourceEpsg), [p.lon, p.lat, 0]);
      expect(r.ok, label).toBe(true);
      if (!r.ok) continue;
      const [lon, lat] = r.map([0, 0, 0]);
      expect(metres(lon, lat, p.wgs84.lon, p.wgs84.lat), label).toBeLessThan(TOLERANCE_M);
      const t = selectWgs84Transformation(p.sourceEpsg, p.lon, p.lat);
      expectNote(r.datumCaveat, t, label);
    }
  });
});

describe('projected sources against cs2cs', () => {
  it('the export mapper agrees to 1 mm and names the operation PROJ uses', () => {
    let worst = 0;
    for (const p of FIXTURE.projected) {
      const label = `EPSG:${p.epsg} (${p.easting}, ${p.northing})`;
      const r = resolveLocalToLonLat(crs('projected', p.epsg), [p.easting, p.northing, 0]);
      expect(r.ok, label).toBe(true);
      if (!r.ok) continue;
      const [lon, lat] = r.map([0, 0, 0]);
      const d = metres(lon, lat, p.wgs84.lon, p.wgs84.lat);
      worst = Math.max(worst, d);
      expect(d, label).toBeLessThan(TOLERANCE_M);
      const base = geographicBaseEpsg(p.epsg)!;
      // One candidate for the pair: cs2cs prints no trace line and applies it.
      const single = p.candidates.length === 1 ? p.candidates[0].replace(/^Inverse of .+? \+ /, '') : null;
      const name = p.operationUsed?.replace(/^Inverse of .+? \+ /, '') ?? (p.trace ? null : single);
      expect(name, label).not.toBeNull();
      const t = WGS84_TRANSFORMATIONS[base].find((o) => o.name === name)!;
      expectNote(r.datumCaveat, t, label);
    }
    expect(worst).toBeLessThan(TOLERANCE_M);
  });
});

/** The note names the code and published accuracy when a transformation applies, and says none was applied otherwise. */
function expectNote(note: string | null, t: Wgs84Transformation | null, label: string): void {
  expect(note, label).not.toBeNull();
  if (t) {
    expect(note, label).toContain(`Datum transformation applied: ${t.name} (EPSG:${t.epsg})`);
    expect(note, label).toContain(`published accuracy of ${t.accuracyMetres} m`);
    expect(note, label).not.toMatch(/transformation was applied/);
  } else if (label.startsWith('EPSG:4269 ')) {
    // NAD83 has geocentric translations elsewhere, so the note says positions
    // at the origin are unchanged and names those translations.
    expect(note, label).toContain('No EPSG transformation to WGS 84 applies at the scan origin, so positions there are unchanged.');
    expect(note, label).not.toMatch(/transformation was applied/);
  } else {
    expect(note, label).toMatch(/no .* to WGS 84 transformation was applied/);
    expect(note, label).not.toMatch(/EPSG:\d+\)/);
  }
}
