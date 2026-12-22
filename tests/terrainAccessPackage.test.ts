/**
 * terrainAccessPackage.test.ts: the Terrain Access deliverable, and its
 * reproduction. Mirrors `flowPulsePackage.test.ts`'s two properties:
 *
 *   re-running the package's own reproducible config over the same terrain
 *   reproduces the same resultDigest — the whole point of shipping a config
 *   rather than only a result;
 *
 *   the README never crosses into the §22 forbidden language — "safe",
 *   "drivable", "passable" — as a positive claim, because a package is read
 *   outside the app, where nothing else stops an overclaim from standing
 *   unchallenged.
 */
import { describe, expect, it } from 'vitest';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';

import { buildTerrainAccessConfig, buildTerrainAccessPackage } from '../src/export/terrainAccessPackage';
import { runTerrainAccess, TERRAIN_ACCESS_DEFAULTS, type TerrainAccessParams } from '../src/simulation/terrainAccess/terrainAccessRunner';
import { verifyScientificArtifactPassport } from '../src/science/scientificArtifactPassport';
import { sourceInterpretationOf } from '../src/science/sourceInterpretation';
import { verifyProcessingManifest } from '../src/science/processingManifest';
import type { HorizontalScale } from '../src/simulation/terrainAccess/dtmTerrainAccessGrid';
import type { TerrainAccessProfile } from '../src/simulation/terrainAccess/terrainAccessTypes';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';

const RESOLVED: HorizontalScale = { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true };

const identity = {
  layerId: 'layer-a', filename: 'site', sourceDigest: 'aaaa', analysisInputDigest: 'bbbb',
  build: '0.7.0-alpha.1', id: 'run-1', generatedAt: '2026-09-23T00:00:00.000Z', processingManifestHead: null,
};

const PROFILE: TerrainAccessProfile = Object.freeze({
  name: 'test profile',
  maxLongitudinalGrade: 1,
  maxCrossSlope: 1,
  maxStepHeight: 5,
  maxRuggedness: null,
  vehicleWidth: 0,
  vehicleLength: null,
  minimumTerrainConfidence: 0,
  unknownPolicy: 'block',
  obstacleHeightThreshold: null,
});

function dtmOf(rows: readonly (readonly number[])[]): DtmGrid {
  const h = rows.length, w = rows[0].length, n = w * h;
  const z = new Float32Array(n);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) z[r * w + c] = rows[r][c];
  return {
    z, coverage: new Uint8Array(n).fill(2), confidence: new Float32Array(n).fill(100),
    counts: new Uint32Array(n).fill(1), interpDistanceCells: new Float32Array(n),
    cols: w, rows: h, cellSizeM: 1, originH1: 0, originH2: 0,
    crs: 'EPSG:32610', horizontalEpsg: 32610, verticalDatum: null, verticalEpsg: null,
    verticalUnitToMetres: 1, coverageMode: 'full', sourcePointCount: n,
    analyzedPointCount: n, withheldExcluded: true, meanConfidence: 100, warnings: [],
  } as DtmGrid;
}

const bowlDtm = () => dtmOf([
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
]);

function runOf(overrides: Partial<TerrainAccessParams> = {}) {
  const result = runTerrainAccess(
    bowlDtm(), RESOLVED, PROFILE, 0, 24, { ...TERRAIN_ACCESS_DEFAULTS, ...overrides }, identity,
  );
  if (!result.ok) throw new Error(`fixture run refused: ${result.code}`);
  return result;
}

/** Re-run a parsed/rebuilt `*.olv-field-sim.json` config over the same terrain and basis. */
function reRunFromConfig(original: ReturnType<typeof runOf>, config: Record<string, unknown>) {
  return runTerrainAccess(
    bowlDtm(), RESOLVED, config.profile as TerrainAccessProfile,
    config.startIndex as number, config.endIndex as number,
    {
      interpolated: config.interpolated as TerrainAccessParams['interpolated'],
      maxCells: config.maxCells as number,
      withheldExcluded: original.basis.withheldExcluded,
      weights: config.weights as TerrainAccessParams['weights'],
    },
    identity,
  );
}

/** Extract a stored entry's bytes from the store-only ZIP. */
function extractEntry(zip: Uint8Array, name: string): Uint8Array {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const wantName = new TextEncoder().encode(name);
  let p = 0;
  while (p + 30 <= zip.length && dv.getUint32(p, true) === 0x04034b50) {
    const compSize = dv.getUint32(p + 18, true);
    const nameLen = dv.getUint16(p + 26, true);
    const extraLen = dv.getUint16(p + 28, true);
    const nameBytes = zip.subarray(p + 30, p + 30 + nameLen);
    const dataStart = p + 30 + nameLen + extraLen;
    let match = nameBytes.length === wantName.length;
    for (let j = 0; match && j < wantName.length; j++) {
      if (nameBytes[j] !== wantName[j]) match = false;
    }
    if (match) return zip.subarray(dataStart, dataStart + compSize);
    p = dataStart + compSize;
  }
  throw new Error(`entry not found: ${name}`);
}

function textOf(zip: Uint8Array, name: string): string {
  return new TextDecoder().decode(extractEntry(zip, name));
}

function jsonOf<T>(zip: Uint8Array, name: string): T {
  return JSON.parse(textOf(zip, name)) as T;
}

describe('the package carries every required file', () => {
  it('gives route grades in degrees first, the tangent second, as the form asks for them', () => {
    const readme = textOf(buildTerrainAccessPackage(runOf(), { basename: 'ta' }), 'ta-README.txt');
    expect(readme).toMatch(/  Max longitudinal grade \d+\.\d° \(tangent \d\.\d{3}\)\n/);
    expect(readme).toMatch(/  Max cross slope        \d+\.\d° \(tangent \d\.\d{3}\)\n/);
  });

  it('describes the processing manifest as a self-consistency check, not tamper-evidence', () => {
    const readme = textOf(buildTerrainAccessPackage(runOf(), { basename: 'ta' }), 'ta-README.txt');
    expect(readme).toContain('hash-chained (a self-consistency check, not a signature)');
    expect(readme).not.toContain('tamper-evident processing steps');
  });

  it('includes the route, raster, diagnostics, run record, config, manifest, passport and README', () => {
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta' });
    for (const name of [
      'ta-route.geojson', 'ta-traversability.asc', 'ta-diagnostics.csv',
      'ta-simulation-run.json', 'ta.olv-field-sim.json', 'ta-processing-manifest.json',
      'ta-scientific-artifact-passport.json', 'ta-README.txt', 'SHA256SUMS.txt',
    ]) {
      expect(() => extractEntry(zip, name)).not.toThrow();
    }
  });

  it('the route GeoJSON declares an explicit local coordinate frame, not lon/lat', () => {
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta' });
    const geojson = jsonOf<{ coordinateFrame: string }>(zip, 'ta-route.geojson');
    expect(geojson.coordinateFrame).toBe('local-planar-metres');
  });

  it('the passport and manifest verify against their own bytes', () => {
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta' });
    const manifest = jsonOf(zip, 'ta-processing-manifest.json');
    expect(verifyProcessingManifest(manifest as never).ok).toBe(true);
    const passport = jsonOf(zip, 'ta-scientific-artifact-passport.json');
    expect(verifyScientificArtifactPassport(passport as never)).toBe('VERIFIED');
  });

  it('the passport states the vertical datum the README names, or unknown without one', () => {
    const crsOrigin = { source: 'las-vlr', name: 'NAD83(2011) / UTM zone 17N', epsg: 'EPSG:6346', verticalDatum: 'EPSG:5703', verticalSource: 'las-vlr' };
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta', sourceInterpretation: { ...sourceInterpretationOf(undefined, undefined), crsOrigin } });
    const readme = textOf(zip, 'ta-README.txt');
    expect(readme).toContain('vertical datum NAVD88 (EPSG:5703)');
    const passport = jsonOf<{ analysis: { crs: { verticalDatum: string } } }>(zip, 'ta-scientific-artifact-passport.json');
    expect(passport.analysis.crs.verticalDatum).toBe('NAVD88 (EPSG:5703)');
    expect(verifyScientificArtifactPassport(passport as never)).toBe('VERIFIED');
    const bare = jsonOf<{ analysis: { crs: { verticalDatum: string } } }>(buildTerrainAccessPackage(runOf(), { basename: 'ta' }), 'ta-scientific-artifact-passport.json');
    expect(bare.analysis.crs.verticalDatum).toBe('unknown');
  });
});

describe('the config reproduces the result digest', () => {
  it('re-running the exported config over the same terrain gives the same resultDigest', () => {
    const original = runOf();
    const zip = buildTerrainAccessPackage(original, { basename: 'ta' });
    const config = jsonOf<Record<string, unknown>>(zip, 'ta.olv-field-sim.json');

    expect(config.kind).toBe('terrain-access');
    const reRun = reRunFromConfig(original, config);
    expect(reRun.ok).toBe(true);
    if (!reRun.ok) return;
    expect(reRun.record.result.resultDigest).toBe(original.record.result.resultDigest);
  });

  it('using buildTerrainAccessConfig directly reproduces the digest too', () => {
    const original = runOf();
    const config = buildTerrainAccessConfig(original);
    const reRun = reRunFromConfig(original, config);
    expect(reRun.ok).toBe(true);
    if (!reRun.ok) return;
    expect(reRun.record.result.resultDigest).toBe(original.record.result.resultDigest);
  });

  it('a config that changes the profile is a real finding, not silently swallowed', () => {
    // A low ridge down column 2 (rows 1-4), with row 0 left flat as the only
    // gap: a loose step tolerance crosses the ridge directly (shorter,
    // diagonal route); a near-zero step tolerance cannot cross it anywhere
    // except the flat row-0 gap, forcing a longer detour — a different route,
    // and so a different resultDigest, from the SAME endpoints and terrain.
    const ridged = dtmOf([
      [0, 0, 0, 0, 0],
      [0, 0, 0.3, 0, 0],
      [0, 0, 0.3, 0, 0],
      [0, 0, 0.3, 0, 0],
      [0, 0, 0.3, 0, 0],
    ]);
    const loose = runTerrainAccess(ridged, RESOLVED, PROFILE, 0, 24, TERRAIN_ACCESS_DEFAULTS, identity);
    const tight = runTerrainAccess(
      ridged, RESOLVED, { ...PROFILE, maxStepHeight: 0.01 }, 0, 24, TERRAIN_ACCESS_DEFAULTS, identity,
    );
    expect(loose.ok).toBe(true);
    if (tight.ok && loose.ok) {
      expect(tight.record.result.resultDigest).not.toBe(loose.record.result.resultDigest);
    } else {
      expect(tight.ok).toBe(false);
    }
  });
});

describe('the README never crosses into §22 forbidden language', () => {
  it('states the geometry-screening disclaimer and never claims safe/drivable/passable', () => {
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta' });
    const readme = textOf(zip, 'ta-README.txt');
    expect(readme).toMatch(/geometry-based traversability screening/i);
    expect(readme).toMatch(/NOT a safety assessment, a guaranteed-passable route/i);
    // The forbidden words must never appear as a positive claim — every
    // sentence carrying one (line breaks collapsed first) is a "not"/"never"
    // sentence.
    const flat = readme.replace(/\s+/g, ' ');
    const sentences = flat.split(/(?<=[.!?])\s+/);
    const dangerous = /\b(safe|drivable|passable)\b/i;
    for (const sentence of sentences) {
      if (dangerous.test(sentence)) {
        expect(sentence).toMatch(/\b(not|never|no|n't)\b/i);
      }
    }
  });
});

// The route GeoJSON and the traversability raster must carry the REAL
// world coordinates in the dataset CRS, not a fixed local (0, 0) — and a
// `.prj` sidecar when the CRS resolves. Origin picked in the ~400000,
// 3600000 range to match a real far-mount UTM placement, so a truncation
// bug would show up as metres of drift rather than being masked by a
// small/zero origin.
describe('georeferenced export', () => {
  it('writes the real lower-left corner on the raster when a world origin is supplied', () => {
    const zip = buildTerrainAccessPackage(runOf(), {
      basename: 'ta',
      worldOrigin: { x: 400123.5, y: 3600456.25 },
      gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 },
    });
    const asc = textOf(zip, 'ta-traversability.asc');
    expect(asc).toMatch(/xllcorner 400123\.5/);
    expect(asc).toMatch(/yllcorner 3600456\.25/);
  });

  it('offsets the route GeoJSON coordinates by the same world origin', () => {
    const zip = buildTerrainAccessPackage(runOf(), {
      basename: 'ta',
      worldOrigin: { x: 400123.5, y: 3600456.25 },
      gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 },
    });
    const geojson = jsonOf<{ features: { geometry: { coordinates: [number, number][] } }[] }>(zip, 'ta-route.geojson');
    const [x0, y0] = geojson.features[0].geometry.coordinates[0];
    // Cell 0's centre: half a 1 m cell in from the corner.
    expect(x0).toBeCloseTo(400124, 6);
    expect(y0).toBeCloseTo(3600456.75, 6);
  });

  it('writes a local (0, 0) origin and no .prj when no world origin/CRS is supplied', () => {
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta' });
    const asc = textOf(zip, 'ta-traversability.asc');
    expect(asc).toMatch(/xllcorner 0\n/);
    expect(asc).toMatch(/yllcorner 0\n/);
    expect(() => extractEntry(zip, 'ta.prj')).toThrow();
  });

  it('pairs the traversability grid with the horizontal projection only', () => {
    const horizontal = wktForEpsg(32610)!;
    const opts = {
      basename: 'ta', wkt: compoundWkt(horizontal, 5703),
      worldOrigin: { x: 600000, y: 4000000 }, gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 },
    };
    const zip = buildTerrainAccessPackage(runOf(), opts);
    expect(textOf(zip, 'ta-traversability.prj')).toBe(horizontal);
    expect(() => extractEntry(buildTerrainAccessPackage(runOf(), { ...opts, worldOrigin: null }), 'ta-traversability.prj')).toThrow();
  });

  it('writes a .prj sidecar with the supplied WKT when the CRS resolves', () => {
    const wkt = 'PROJCS["NAD83(2011) / UTM zone 13N",...]';
    const zip = buildTerrainAccessPackage(runOf(), {
      basename: 'ta',
      worldOrigin: { x: 400123.5, y: 3600456.25 },
      gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 },
      wkt,
    });
    expect(textOf(zip, 'ta.prj')).toBe(wkt);
    expect(textOf(zip, 'ta-README.txt')).toContain('ta.prj');
  });

  // Two open layers whose origins disagree give the package a WKT and a CRS
  // name but no world origin. The raster is then in local metres, and a .prj
  // beside it would make a GIS place it at the CRS origin.
  it('writes no .prj when the export is not placed, and says the CRS is not applied', () => {
    const wkt = 'PROJCS["NAD83(2011) / UTM zone 13N",...]';
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta', crsName: 'UTM zone 13N', wkt, worldOrigin: null });
    expect(() => extractEntry(zip, 'ta.prj')).toThrow();
    const readme = textOf(zip, 'ta-README.txt');
    expect(readme).not.toContain('ta.prj');
    expect(readme).toContain('UTM zone 13N (not applied: local metres)');
    expect(jsonOf<{ coordinateFrame: string }>(zip, 'ta-route.geojson').coordinateFrame).toBe('local-planar-metres');
  });

  it('a placed raster with a WKT but no CRS name says the .prj carries the CRS', () => {
    const zip = buildTerrainAccessPackage(runOf(), { basename: 'ta', wkt: wktForEpsg(32610),
      worldOrigin: { x: 600000, y: 4000000 }, gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 } });
    const readme = textOf(zip, 'ta-README.txt');
    expect(readme).toContain('the .prj carries the source CRS definition');
    expect(textOf(zip, 'ta.prj')).toBe(wktForEpsg(32610));
  });

  it('builds the .prj from the EPSG code when the source has no WKT', () => {
    const zip = buildTerrainAccessPackage(runOf(), {
      basename: 'ta', crsName: 'EPSG:32610',
      worldOrigin: { x: 600000, y: 4000000 }, gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 },
    });
    expect(textOf(zip, 'ta.prj')).toBe(wktForEpsg(32610));
    expect(textOf(zip, 'ta-traversability.prj')).toBe(wktForEpsg(32610));
    expect(() => extractEntry(buildTerrainAccessPackage(runOf(), { basename: 'ta', crsName: 'EPSG:32610', worldOrigin: null }), 'ta.prj')).toThrow();
  });

  it('writes no .prj from a code whose unit the scan contradicts, and says why', () => {
    const opts = { basename: 'ta', crsName: 'EPSG:2229',
      worldOrigin: { x: 6500000, y: 1900000 }, gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 } };
    const zip = buildTerrainAccessPackage(runOf(), { ...opts, linearUnit: 'unknown' });
    expect(() => extractEntry(zip, 'ta.prj')).toThrow();
    expect(() => extractEntry(zip, 'ta-traversability.prj')).toThrow();
    expect(textOf(zip, 'ta-README.txt')).toContain('.prj           not written. EPSG:2229 is defined in US survey feet, but the source does not confirm that unit');
    const agreed = buildTerrainAccessPackage(runOf(), { ...opts, linearUnit: 'us-survey-foot' });
    expect(textOf(agreed, 'ta.prj')).toBe(wktForEpsg(2229));
    expect(textOf(agreed, 'ta-README.txt')).not.toContain('not written. EPSG');
  });

  it('states the raster cell size with its unit', () => {
    const placed = textOf(buildTerrainAccessPackage(runOf(), {
      basename: 'ta', worldOrigin: { x: 400123.5, y: 3600456.25 }, gridPlacement: { originH1: 0, originH2: 0, cellSize: 1 },
      crsName: 'UTM zone 13N',
    }), 'ta-README.txt');
    expect(placed).toContain('Raster cell size   1 (CRS units, as written in the .asc file)');
    const local = textOf(buildTerrainAccessPackage(runOf(), { basename: 'ta' }), 'ta-README.txt');
    expect(local).toContain('Raster cell size   1 m (local metres, as written in the .asc file)');
  });
});
