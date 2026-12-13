import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { extractEntry } from './helpers/zipReader';
import { describe, it, expect } from 'vitest';
import { writeAsciiGrid } from '../src/terrain/export/demAsciiGrid';
import { writeGeoTiff, verticalUnitGeoKeyCode } from '../src/terrain/export/demGeoTiff';
import { buildDemPackage, parseEpsg } from '../src/terrain/export/demPackage';
import { buildDtmGrid } from '../src/terrain/ground/cellConfidence';
import { sha256Hex } from '../src/terrain/export/sha256';
import {
  buildContourDeliverableFromResult,
  buildContourDeliverableFromResultAsync,
  deliverableGridLabel,
} from '../src/terrain/export/contourDeliverableBuild';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';

/** A small Gaussian hill — dense, all-ground — that yields real contour rings. */
function hillPoints(n = 32, amp = 6): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  const c = (n - 1) / 2;
  const s = (n - 1) / 3;
  const twoS2 = 2 * s * s;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      pts.push({ x: i, y: j, z: amp * Math.exp(-(((i - c) ** 2 + (j - c) ** 2) / twoS2)) });
    }
  }
  return pts;
}

// A 2×2 grid, row-major (row 0 = south). Values rise to the north-east.
//   row1 (north): 30 40
//   row0 (south): 10 20
const COLS = 2;
const ROWS = 2;
const Z = new Float32Array([10, 20, 30, 40]);
const COV = new Uint8Array([2, 2, 1, 0]); // last cell empty

describe('deliverableGridLabel', () => {
  it('labels the grid in the horizontal unit, never a hard-coded metre', () => {
    const dtm = { cols: 40, rows: 30, cellSizeM: 1 } as unknown as AnalyseContoursResult['dtm'];
    // Foot / geographic frames must NOT be stamped as metres (the vertical-unit
    // bug's twin — the grid spacing is in the horizontal unit, not always m).
    expect(deliverableGridLabel(dtm, 'ft', false)).toBe('40x30 @ 1 ft');
    expect(deliverableGridLabel(dtm, 'm', false)).toBe('40x30 @ 1 m');
    expect(deliverableGridLabel(dtm, 'm', true)).toBe('40x30 @ 1 degrees');
    expect(deliverableGridLabel(null, 'ft', false)).toBe('unknown');
  });
});

describe('writeAsciiGrid (Esri ASCII Grid / AAIGrid)', () => {
  it('writes a correct header and emits north-row-first with NODATA', () => {
    const txt = writeAsciiGrid({
      values: Z, coverage: COV, cols: COLS, rows: ROWS,
      cellSize: 1, xllCorner: 500, yllCorner: 4000, noData: -9999, precision: 1,
    });
    const lines = txt.trimEnd().split('\n');
    expect(lines[0]).toBe('ncols 2');
    expect(lines[1]).toBe('nrows 2');
    expect(lines[2]).toBe('xllcorner 500');
    expect(lines[3]).toBe('yllcorner 4000');
    expect(lines[4]).toBe('cellsize 1');
    expect(lines[5]).toBe('NODATA_value -9999');
    // North row (row 1) first: 30, 40 — but cell (1,1) is empty → NODATA.
    expect(lines[6]).toBe('30.0 -9999');
    // South row (row 0): 10, 20.
    expect(lines[7]).toBe('10.0 20.0');
  });
});

/** Read a classic little-endian TIFF's IFD into a tag→value map (count-1 tags). */
function readTiffTags(bytes: Uint8Array): Map<number, number> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(dv.getUint8(0)).toBe(0x49); // 'I'
  expect(dv.getUint8(1)).toBe(0x49); // 'I'
  expect(dv.getUint16(2, true)).toBe(42);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  const tags = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + i * 12;
    const tag = dv.getUint16(p, true);
    const type = dv.getUint16(p + 2, true);
    const value = type === 3 ? dv.getUint16(p + 8, true) : dv.getUint32(p + 8, true);
    tags.set(tag, value);
  }
  return tags;
}

/**
 * Read the GeoKeyDirectory (tag 34735) of a classic little-endian TIFF and
 * return the CRS EPSG carried by it: ProjectedCSTypeGeoKey (3072) for a
 * projected CRS, or GeographicTypeGeoKey (2048) for a geographic one. null when
 * no CRS key is present.
 */
function readTiffCrsEpsg(bytes: Uint8Array): number | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  let geoDirOffset = -1;
  let geoDirCount = 0;
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + i * 12;
    if (dv.getUint16(p, true) === 34735) {
      geoDirCount = dv.getUint32(p + 4, true);
      geoDirOffset = dv.getUint32(p + 8, true); // SHORT array > 2 entries → offset
      break;
    }
  }
  if (geoDirOffset < 0) return null;
  // Header is 4 shorts; keys follow as [keyId, tagLoc, count, value].
  for (let i = 4; i + 4 <= geoDirCount; i += 4) {
    const keyId = dv.getUint16(geoDirOffset + i * 2, true);
    const value = dv.getUint16(geoDirOffset + (i + 3) * 2, true);
    if (keyId === 3072 || keyId === 2048) return value;
  }
  return null;
}

/** Read an arbitrary GeoKey from a TIFF's GeoKeyDirectory, or null. */
function readTiffGeoKey(bytes: Uint8Array, wantKey: number): number | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  let geoDirOffset = -1;
  let geoDirCount = 0;
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + i * 12;
    if (dv.getUint16(p, true) === 34735) {
      geoDirCount = dv.getUint32(p + 4, true);
      geoDirOffset = dv.getUint32(p + 8, true);
      break;
    }
  }
  if (geoDirOffset < 0) return null;
  for (let i = 4; i + 4 <= geoDirCount; i += 4) {
    const keyId = dv.getUint16(geoDirOffset + i * 2, true);
    const value = dv.getUint16(geoDirOffset + (i + 3) * 2, true);
    if (keyId === wantKey) return value;
  }
  return null;
}

/** Read VerticalCSTypeGeoKey (4096), the original narrow helper. */
function readTiffVerticalEpsg(bytes: Uint8Array): number | null {
  return readTiffGeoKey(bytes, 4096);
}

describe('writeGeoTiff (Float32 GeoTIFF)', () => {
  it('produces a valid TIFF with the expected raster + geo tags', () => {
    const tif = writeGeoTiff({
      values: Z, coverage: COV, cols: COLS, rows: ROWS,
      cellSize: 1, xllCorner: 500, yllCorner: 4000, noData: -9999,
      epsg: 32610, isGeographic: false, verticalEpsg: 5703,
    });
    const tags = readTiffTags(tif);
    expect(tags.get(256)).toBe(COLS); // ImageWidth
    expect(tags.get(257)).toBe(ROWS); // ImageLength
    expect(tags.get(258)).toBe(32); // BitsPerSample
    expect(tags.get(339)).toBe(3); // SampleFormat = IEEE float
    expect(tags.get(277)).toBe(1); // SamplesPerPixel
    expect(tags.has(33550)).toBe(true); // ModelPixelScale
    expect(tags.has(33922)).toBe(true); // ModelTiepoint
    expect(tags.has(34735)).toBe(true); // GeoKeyDirectory
    expect(tags.has(42113)).toBe(true); // GDAL_NODATA
    // Strip byte count = cols*rows*4.
    expect(tags.get(279)).toBe(COLS * ROWS * 4);
  });

  it('writes the north row first and NODATA for empty cells', () => {
    const tif = writeGeoTiff({
      values: Z, coverage: COV, cols: COLS, rows: ROWS,
      cellSize: 1, xllCorner: 0, yllCorner: 0, noData: -9999, epsg: 32610,
    });
    const tags = readTiffTags(tif);
    const strip = tags.get(273)!;
    const dv = new DataView(tif.buffer, tif.byteOffset, tif.byteLength);
    // First pixel = north-west = grid (row1,col0) = 30.
    expect(dv.getFloat32(strip, true)).toBeCloseTo(30, 4);
    // Second pixel = north-east = empty → NODATA.
    expect(dv.getFloat32(strip + 4, true)).toBeCloseTo(-9999, 4);
    // Third = south-west = 10, fourth = south-east = 20.
    expect(dv.getFloat32(strip + 8, true)).toBeCloseTo(10, 4);
    expect(dv.getFloat32(strip + 12, true)).toBeCloseTo(20, 4);
  });
});

describe('parseEpsg', () => {
  it('parses EPSG identifiers and rejects junk', () => {
    expect(parseEpsg('EPSG:32610')).toBe(32610);
    expect(parseEpsg('epsg:4326')).toBe(4326);
    expect(parseEpsg('32610')).toBe(32610);
    expect(parseEpsg(null)).toBeNull();
    expect(parseEpsg('local')).toBeNull();
  });
});

describe('buildDemPackage', () => {
  /** Run `fn` with the clock counted, and report how many times it was read. */
  function countingClock(fn: () => void): number {
    const RealDate = Date;
    let reads = 0;
    globalThis.Date = new Proxy(RealDate, {
      construct(target, args) {
        if (args.length === 0) reads += 1;
        return Reflect.construct(target, args);
      },
      get(target, prop, receiver) {
        if (prop === 'now') {
          return () => {
            reads += 1;
            return RealDate.now();
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as DateConstructor;
    try {
      fn();
    } finally {
      globalThis.Date = RealDate;
    }
    return reads;
  }

  // Two clocks read a millisecond apart would stamp the README and the passport
  // differently, so the same inputs would not rebuild to the same bytes and
  // neither file would look wrong on its own. Counted rather than compared,
  // because a second reading inside the same millisecond would pass a
  // comparison while leaving the race in place.
  it('reads the clock once when no generation time is given', () => {
    expect(countingClock(() => buildDemPackage(fixtureResult(), { basename: 'terrain' }))).toBe(1);
  });

  it('reads no clock at all when a generation time is given', () => {
    const reads = countingClock(() =>
      buildDemPackage(fixtureResult(), {
        basename: 'terrain',
        generationDateIso: '2026-01-01T00:00:00.000Z',
      }),
    );
    expect(reads).toBe(0);
  });

  function fixtureResult(): AnalyseContoursResult {
    return {
      dtm: {
        z: Z, coverage: COV, cols: COLS, rows: ROWS, cellSizeM: 1,
        originH1: 10, originH2: 20, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703',
        coverageMode: 'full', meanConfidence: 80,
      },
      intervalM: 1,
      surface: { canopy: { heightM: new Float32Array([0, 5, NaN, NaN]) } },
      accuracyStandards: {
        rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, pointDensityPerM2: 4.2,
        densityReferenceFloorsMet: ['QL2'], densityReferenceNote: 'ref',
      },
      quality: {
        readiness: 'ready', exportReadiness: 'available',
        crsKnown: true, datumKnown: true, coverageMode: 'full', reasons: [], exportReasons: [],
      },
      qualityScore: { score: 85 },
      cellMetrics: { meanDensity: 4.2, boundaryMeasuredRatio: 0.02 },
      cellStatusTally: { measured: 90, interpolated: 5, lowConfidence: 0, edgeRisk: 0, empty: 5, total: 100 },
      generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
      warnings: [],
    } as unknown as AnalyseContoursResult;
  }

  function hasName(zip: Uint8Array, name: string): boolean {
    const needle = new TextEncoder().encode(name);
    outer: for (let i = 0; i + needle.length <= zip.length; i++) {
      for (let j = 0; j < needle.length; j++) if (zip[i + j] !== needle[j]) continue outer;
      return true;
    }
    return false;
  }


  it('bundles DTM/DSM/CHM as .asc + .tif, a .prj, and a README', () => {
    const zip = buildDemPackage(fixtureResult(), {
      worldOrigin: { x: 600000, y: 4000000 }, basename: 'site', wkt: 'PROJCS["x"]',
    });
    for (const key of ['dtm', 'dsm', 'chm']) {
      expect(hasName(zip, `site-${key}.asc`)).toBe(true);
      expect(hasName(zip, `site-${key}.tif`)).toBe(true);
    }
    expect(hasName(zip, 'site.prj')).toBe(true);
    expect(hasName(zip, 'site-README.txt')).toBe(true);
  });

  it('adds worldOrigin.z back to DTM/DSM elevations but never to CHM (source-height restore)', () => {
    // A recentred scan carries a nonzero vertical origin. Adding it back turns the
    // recentred-local DTM into real source heights; CHM (DSM−DTM, a height
    // difference) must stay invariant. Covered-cell-only shift never touches NODATA.
    const dec = (u: Uint8Array | null): string => new TextDecoder().decode(u!);
    const base = buildDemPackage(fixtureResult(), { worldOrigin: { x: 600000, y: 4000000 }, basename: 'site' });
    const shifted = buildDemPackage(fixtureResult(), { worldOrigin: { x: 600000, y: 4000000, z: 100 }, basename: 'site' });

    const dtm0 = dec(extractEntry(base, 'site-dtm.asc'));
    const dtm1 = dec(extractEntry(shifted, 'site-dtm.asc'));
    expect(dtm0).toContain('10.000 20.000'); // covered ground row, local frame
    expect(dtm1).toContain('110.000 120.000'); // same row, +100 source height
    expect(dtm1).toContain('130.000 -9999'); // covered cell +100; empty cell stays NODATA
    expect(dtm1).not.toContain('10.000 20.000');

    // CHM is a height DIFFERENCE — byte-identical regardless of the vertical origin.
    expect(dec(extractEntry(shifted, 'site-chm.asc'))).toBe(dec(extractEntry(base, 'site-chm.asc')));
  });

  it('builds the complete deliverable ZIP: DTM + provenance + README + verifying SHA256SUMS', () => {
    const zip = buildContourDeliverableFromResult(fixtureResult(), {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-12T00:00:00.000Z'),
      exportPermit: null,
    });
    // The curated bundle: DTM raster, provenance JSON, README, checksums. (The
    // model-less DEM fixture has no contours, so the GeoJSON is honestly omitted.)
    expect(extractEntry(zip, 'site_DTM.tif')).not.toBeNull();
    expect(extractEntry(zip, 'site_Provenance.json')).not.toBeNull();
    expect(extractEntry(zip, 'site_README.txt')).not.toBeNull();
    const sums = extractEntry(zip, 'SHA256SUMS');
    expect(sums).not.toBeNull();
    // Every listed digest re-verifies against the named file (a `shasum -c` pass).
    for (const line of new TextDecoder().decode(sums!).trimEnd().split('\n')) {
      const [hex, name] = line.split('  ');
      expect(name).not.toBe('SHA256SUMS');
      const bytes = extractEntry(zip, name);
      expect(bytes, `deliverable manifest lists missing ${name}`).not.toBeNull();
      expect(sha256Hex(bytes!)).toBe(hex);
    }
    // The provenance JSON parses and carries the software identity.
    const prov = JSON.parse(new TextDecoder().decode(extractEntry(zip, 'site_Provenance.json')!));
    expect(prov.software).toBe('OpenLiDARViewer');
  });

  it('emits Support.tif: a uint8 coverage map matching dtm.coverage, on the DTM grid, with README percentages', () => {
    const zip = buildContourDeliverableFromResult(fixtureResult(), {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-12T00:00:00.000Z'),
      exportPermit: null,
    });

    const support = extractEntry(zip, 'site_Support.tif');
    expect(support, 'Support.tif must be in the package').not.toBeNull();
    const stags = readTiffTags(support!);
    // Single-band uint8 raster.
    expect(stags.get(258)).toBe(8); // BitsPerSample
    expect(stags.get(339)).toBe(1); // SampleFormat = unsigned integer
    expect(stags.get(277)).toBe(1); // SamplesPerPixel
    expect(stags.get(279)).toBe(COLS * ROWS * 1); // StripByteCounts = cols*rows bytes

    // The byte at each pixel is the CellCoverage code — north row first, exactly
    // as dtm.coverage records it. COV=[2,2,1,0] (row0=south) ⇒ north-first [1,0,2,2].
    const strip = stags.get(273)!;
    const cells = Array.from(support!.subarray(strip, strip + COLS * ROWS));
    expect(cells).toEqual([1, 0, 2, 2]);
    for (const v of cells) expect([0, 1, 2]).toContain(v);

    // Grid + CRS match the DTM: same dimensions, same CRS, byte-identical
    // ModelPixelScale (cell size) and ModelTiepoint (origin) as DTM.tif.
    const dtmTif = extractEntry(zip, 'site_DTM.tif')!;
    const dtags = readTiffTags(dtmTif);
    expect(stags.get(256)).toBe(dtags.get(256)); // ImageWidth
    expect(stags.get(257)).toBe(dtags.get(257)); // ImageLength
    expect(readTiffCrsEpsg(support!)).toBe(readTiffCrsEpsg(dtmTif));
    const geom = (bytes: Uint8Array, tags: Map<number, number>): string => {
      const scale = Array.from(bytes.subarray(tags.get(33550)!, tags.get(33550)! + 24));
      const tie = Array.from(bytes.subarray(tags.get(33922)!, tags.get(33922)! + 48));
      return JSON.stringify([scale, tie]);
    };
    expect(geom(support!, stags)).toBe(geom(dtmTif, dtags));

    // README reports the coverage split, and the three percentages sum to ~100.
    const readme = new TextDecoder().decode(extractEntry(zip, 'site_README.txt')!);
    expect(readme).toMatch(/Surface support/);
    const pcts = [...readme.matchAll(/(Measured|Interpolated|Unsupported):\s+([\d.]+)%/g)];
    expect(pcts.length).toBe(3);
    const sum = pcts.reduce((a, m) => a + Number(m[2]), 0);
    expect(sum).toBeCloseTo(100, 1);
    // For this fixture (COV=[2,2,1,0]) the no-data cell reaches the grid
    // border, so it lies outside the surveyed area and the shares are of the
    // other three cells: 66.7 / 33.3 / 0.
    expect(readme).toMatch(/Measured:\s+66\.7%/);
    expect(readme).toMatch(/Interpolated:\s+33\.3%/);
    expect(readme).toMatch(/Unsupported:\s+0\.0%/);
  });

  it('the async builder produces a complete deliverable from a real analysed result', async () => {
    // buildContourDeliverableFromResultAsync is the streamed path the Contour
    // Studio UI uses; unlike the DEM-only fixture it reads the full ValidationReport
    // and renders the studio PDF, so drive it with a REAL analysed result from the
    // pipeline. The bundle must carry the DTM, provenance, README and a verifying
    // SHA256SUMS, exactly like the sync path.
    const core = computeTerrainCore(hillPoints(), { cellSizeM: 1, crs: 'EPSG:32610' });
    const result = contoursFromCore(core, { intervalM: 1, shapeStyle: 'generalized', generalizeToleranceCells: 1.0 });
    const zip = await buildContourDeliverableFromResultAsync(result, {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-12T00:00:00.000Z'),
      exportPermit: null,
    });
    expect(extractEntry(zip, 'site_DTM.tif')).not.toBeNull();
    expect(extractEntry(zip, 'site_Provenance.json')).not.toBeNull();
    const sums = extractEntry(zip, 'SHA256SUMS');
    expect(sums).not.toBeNull();
    for (const line of new TextDecoder().decode(sums!).trimEnd().split('\n')) {
      const [hex, name] = line.split('  ');
      expect(name).not.toBe('SHA256SUMS'); // the manifest never lists itself
      const bytes = extractEntry(zip, name);
      expect(bytes, `async deliverable manifest lists missing ${name}`).not.toBeNull();
      expect(sha256Hex(bytes!)).toBe(hex);
    }
  });

  it('never copies the horizontal unit onto the vertical: an undeclared elevation unit reads "unknown"', () => {
    const zip = buildContourDeliverableFromResult(fixtureResult(), {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      linearUnit: 'foot', // horizontal CRS is feet…
      // …but no verticalUnitToMetres ⇒ the elevation unit is genuinely undeclared.
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-12T00:00:00.000Z'),
      exportPermit: null,
    });
    const readme = new TextDecoder().decode(extractEntry(zip, 'site_README.txt')!);
    expect(readme).toMatch(/Horizontal unit: ft/);
    // The bug this pins: vertical was asserted equal to horizontal ('ft'). An
    // undeclared elevation unit must read 'unknown', never inherit the plan unit.
    expect(readme).toMatch(/Vertical unit: unknown/);
    expect(readme).not.toMatch(/Vertical unit: ft/);
  });

  it('reports a declared vertical unit that differs from the horizontal unit', () => {
    const zip = buildContourDeliverableFromResult(fixtureResult(), {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      linearUnit: 'foot', // horizontal feet…
      verticalUnitToMetres: 1, // …but a declared metre vertical axis.
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-12T00:00:00.000Z'),
      exportPermit: null,
    });
    const readme = new TextDecoder().decode(extractEntry(zip, 'site_README.txt')!);
    expect(readme).toMatch(/Horizontal unit: ft/);
    expect(readme).toMatch(/Vertical unit: m/);
  });

  const toLonLat = (p: readonly [number, number, number]): [number, number, number] => [-123 + p[0] / 1e6, 36 + p[1] / 1e8, p[2]];

  it('bundles the selected cartographic purpose geometry and stamps purpose + method + tolerance', () => {
    const core = computeTerrainCore(hillPoints(), { cellSizeM: 1, crs: 'EPSG:32610' });
    const cart = contoursFromCore(core, { intervalM: 1, shapeStyle: 'generalized', generalizeToleranceCells: 1.0 });
    const zip = buildContourDeliverableFromResult(cart, {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      toLonLat,
      contourMethod: 'olv.contour.generalize@1',
      deliverablePurpose: 'presentation-map',
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-14T00:00:00.000Z'),
      exportPermit: null,
    });
    // A cartographic purpose bundles the GENERALIZED geometry (not analytical).
    expect(extractEntry(zip, 'site_Contours_Cartographic.geojson')).not.toBeNull();
    expect(extractEntry(zip, 'site_Contours_Analytical.geojson')).toBeNull();
    // The cartographic line ships its CAD sibling and the two JSON products.
    const dxf = extractEntry(zip, 'site_Contours_Cartographic.dxf');
    expect(dxf).not.toBeNull();
    expect(new TextDecoder().decode(dxf!)).toContain('LWPOLYLINE');
    const val = JSON.parse(new TextDecoder().decode(extractEntry(zip, 'site_Validation.json')!));
    expect(val.independentCheckpoints).toBe(false);
    expect(String(val.scope)).toMatch(/internal hold-out/i);
    const studio = JSON.parse(new TextDecoder().decode(extractEntry(zip, 'site_ContourStudio.json')!));
    expect(studio.contourStyle).toBe('generalized');
    expect(studio.contourMethod).toBe('olv.contour.generalize@1');
    // …and the deliverable self-describes the purpose it was built for.
    const prov = JSON.parse(new TextDecoder().decode(extractEntry(zip, 'site_Provenance.json')!));
    expect(prov.deliverablePurpose).toBe('presentation-map');
    expect(prov.contourMethod).toBe('olv.contour.generalize@1');
    // The exact generalization tolerance is captured in the verifiable
    // processing manifest, so the bundle names the epsilon it used.
    expect(JSON.stringify(prov.processingManifest)).toContain('"generalizeToleranceCells":1');
  });

  it('Survey Review bundles the exact analytical geometry, stamped analytical', () => {
    const core = computeTerrainCore(hillPoints(), { cellSizeM: 1, crs: 'EPSG:32610' });
    const crisp = contoursFromCore(core, { intervalM: 1, shapeStyle: 'crisp' });
    const zip = buildContourDeliverableFromResult(crisp, {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      toLonLat,
      contourMethod: 'olv.contour.analytical@2',
      deliverablePurpose: 'survey-review',
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-14T00:00:00.000Z'),
      exportPermit: null,
    });
    expect(extractEntry(zip, 'site_Contours_Analytical.geojson')).not.toBeNull();
    expect(extractEntry(zip, 'site_Contours_Cartographic.geojson')).toBeNull();
    // An analytical export carries no cartographic line, so the DXF is omitted
    // (honestly, not fabricated) while the JSON products still ship.
    expect(extractEntry(zip, 'site_Contours_Cartographic.dxf')).toBeNull();
    expect(extractEntry(zip, 'site_Validation.json')).not.toBeNull();
    expect(extractEntry(zip, 'site_ContourStudio.json')).not.toBeNull();
    const readme = new TextDecoder().decode(extractEntry(zip, 'site_README.txt')!);
    expect(readme).toMatch(/Cartographic\.dxf: omitted\. Included only with a cartographic/);
    const prov = JSON.parse(new TextDecoder().decode(extractEntry(zip, 'site_Provenance.json')!));
    expect(prov.deliverablePurpose).toBe('survey-review');
    expect(prov.contourMethod).toBe('olv.contour.analytical@2');
  });

  it('includes a SHA256SUMS.txt whose digests verify every other file in the package', () => {
    const zip = buildDemPackage(fixtureResult(), {
      worldOrigin: { x: 600000, y: 4000000 }, basename: 'site', wkt: 'PROJCS["x"]',
    });
    const sums = extractEntry(zip, 'SHA256SUMS.txt');
    expect(sums).not.toBeNull();
    const manifest = new TextDecoder().decode(sums!).trimEnd();
    const lines = manifest.split('\n');
    // Real deliverable integrity: every listed file must exist in the archive and
    // re-hash to exactly the digest the manifest claims (a `sha256sum -c` pass).
    expect(lines.length).toBeGreaterThanOrEqual(8); // 3×(asc+tif) + prj + README
    for (const line of lines) {
      const [hex, name] = line.split('  ');
      expect(name).not.toBe('SHA256SUMS.txt'); // never lists itself
      const bytes = extractEntry(zip, name);
      expect(bytes, `manifest lists missing file ${name}`).not.toBeNull();
      expect(sha256Hex(bytes!), `digest mismatch for ${name}`).toBe(hex);
    }
  });

  it('omits the .prj when no WKT is supplied', () => {
    const zip = buildDemPackage(fixtureResult(), { basename: 'site' });
    expect(hasName(zip, 'site.prj')).toBe(false);
    expect(hasName(zip, 'site-dtm.tif')).toBe(true);
  });

  it('propagates the CRS EPSG into every GeoTIFF and bundles the full file set', () => {
    const zip = buildDemPackage(fixtureResult(), {
      worldOrigin: { x: 600000, y: 4000000 }, basename: 'site', wkt: 'PROJCS["x"]',
    });
    // Expected entries: .asc + .tif for DTM/DSM/CHM, a .prj, and a README.
    for (const key of ['dtm', 'dsm', 'chm']) {
      expect(extractEntry(zip, `site-${key}.asc`)).not.toBeNull();
      const tif = extractEntry(zip, `site-${key}.tif`);
      expect(tif).not.toBeNull();
      // CRS must survive into each GeoTIFF's GeoKeyDirectory.
      expect(readTiffCrsEpsg(tif!)).toBe(32610);
    }
    expect(extractEntry(zip, 'site.prj')).not.toBeNull();
    expect(extractEntry(zip, 'site-README.txt')).not.toBeNull();
  });

  it('writes a README that documents coverage, the quality gate and provenance', () => {
    const zip = buildDemPackage(fixtureResult(), {
      basename: 'site', generationDateIso: '2026-06-05T00:00:00.000Z',
      softwareVersion: '9.9.9', metricVersion: 'v0.4.1',
    });
    const readme = new TextDecoder().decode(extractEntry(zip, 'site-README.txt')!);
    expect(readme).toMatch(/Coverage mode/i);
    expect(readme).toMatch(/Quality check/i);
    expect(readme).toContain('2026-06-05T00:00:00.000Z');
    expect(readme).toContain('v0.4.1');
    // The unified provenance block carries the same verdicts every export shows.
    expect(readme).toMatch(/Provenance/);
    expect(readme).toMatch(/Surface quality\s+Good/);
    expect(readme).toMatch(/Export readiness\s+Ready/);
    expect(readme).toMatch(/not survey-grade/i);
    // A full + ready result must NOT carry the preliminary caveat.
    expect(readme).not.toMatch(/PRELIMINARY/);
  });

  /**
   * CHM is DSM − DTM: a height ABOVE GROUND, not a coordinate in any absolute
   * vertical CRS. Stamping it with the same VerticalCSType as the DTM/DSM told
   * a GIS its canopy heights were NAVD88 elevations — a semantic lie a reader
   * acts on (geoid corrections, benchmark comparisons). The absolute grids
   * keep the stamp; the relative one must not carry it. The fixture's DTM
   * declares `verticalDatum: 'EPSG:5703'`, so the stamp path is the real one.
   */
  it('carries the numeric EPSG codes when the grid supplies them, ignoring the label', () => {
    // The label parse is the fallback only. A grid whose resolver supplied
    // codes must never have them second-guessed from prose — that path once
    // read CH1903+ / LV95 as EPSG:1903.
    const r = fixtureResult();
    const d = r.dtm as { crs: string | null; horizontalEpsg?: number | null; verticalEpsg?: number | null; verticalUnitToMetres?: number | null };
    // The label PARSES here (to a different code), so this test can tell the
    // preference order apart — a codeless label cannot.
    d.crs = 'EPSG:32612';
    d.horizontalEpsg = 2056;
    d.verticalEpsg = 5729;
    // A vertical CRS is written only with a height unit to check it against.
    d.verticalUnitToMetres = 1;
    const zip = buildDemPackage(r, { worldOrigin: { x: 600000, y: 4000000 }, basename: 'site' });
    expect(readTiffCrsEpsg(extractEntry(zip, 'site-dtm.tif')!)).toBe(2056);
    expect(readTiffVerticalEpsg(extractEntry(zip, 'site-dtm.tif')!)).toBe(5729);
  });

  it('writes the vertical UNIT key (4099) beside the vertical CRS when the factor is known', () => {
    const r = fixtureResult();
    const d = r.dtm as { verticalUnitToMetres?: number | null };
    d.verticalUnitToMetres = 1200 / 3937;
    const zip = buildDemPackage(r, { worldOrigin: { x: 600000, y: 4000000 }, basename: 'site' });
    const bytes = extractEntry(zip, 'site-dtm.tif')!;
    expect(readTiffGeoKey(bytes, 4099)).toBe(9003);
    // CHM carries neither the vertical CRS nor its unit — it is a height
    // difference, not a coordinate.
    expect(readTiffGeoKey(extractEntry(zip, 'site-chm.tif')!, 4099)).toBeNull();
  });

  it('carries the vertical unit from a REAL analysis grid into key 4099', () => {
    // The other 4099 test sets `verticalUnitToMetres` on a hand-written dtm
    // literal, so it proved the writer chain while the PRODUCER silently
    // dropped the field — a foot DTM shipped with no vertical unit declared
    // and a reader was entitled to read metres. Building the grid through
    // `buildDtmGrid` is what makes this fixture unable to lie.
    const grid = buildDtmGrid(
      {
        z: Float32Array.from([10, 20, 30, 40]),
        counts: Uint32Array.from([6, 6, 6, 6]),
        cols: 2, rows: 2, cellSizeM: 1, originH1: 10, originH2: 20,
        coverage: 'full', sourcePointCount: 24, analyzedPointCount: 24,
        filledCellCount: 4, warnings: [],
      },
      { crs: 'EPSG:32610', verticalEpsg: 5703, verticalUnitToMetres: 0.3048 },
    );
    const r = fixtureResult();
    (r as { dtm: unknown }).dtm = grid;
    const zip = buildDemPackage(r, { worldOrigin: { x: 600000, y: 4000000 }, basename: 'site' });
    expect(readTiffGeoKey(extractEntry(zip, 'site-dtm.tif')!, 4099)).toBe(9002);
  });

  it('README elevation and the GeoTIFF vertical unit agree on a metre-plan / foot-height CRS', () => {
    // The compound-CRS drift this fix pins: the README derived its elevation
    // label from the HORIZONTAL unit while the GeoTIFF stamped the vertical unit
    // from verticalUnitToMetres. A metre plan (cells 'm') over a foot vertical
    // axis (0.3048) must now read 'feet' in the README AND 9002 in GeoKey 4099 —
    // the same unit for the same grid in the same zip.
    const r = fixtureResult();
    (r.dtm as { verticalUnitToMetres?: number | null }).verticalUnitToMetres = 0.3048;
    const zip = buildDemPackage(r, { worldOrigin: { x: 600000, y: 4000000 }, basename: 'site' });
    const readme = new TextDecoder().decode(extractEntry(zip, 'site-README.txt')!);
    expect(readme).toMatch(/Cell size\s+1 m\b/); // metre plan
    expect(readme).toMatch(/Elevation unit feet/); // foot height, from the vertical factor
    expect(readme).not.toMatch(/Elevation unit metres/);
    expect(readTiffGeoKey(extractEntry(zip, 'site-dtm.tif')!, 4099)).toBe(9002);
  });

  it('maps a metres-per-unit factor to its GeoTIFF unit code, or to none', () => {
    // The shared derivation both products now go through. An unrecognised
    // factor must yield null so the writer omits key 4099 rather than
    // asserting a unit the data never declared.
    expect(verticalUnitGeoKeyCode(1)).toBe(9001); // metre
    expect(verticalUnitGeoKeyCode(0.3048)).toBe(9002); // international foot
    expect(verticalUnitGeoKeyCode(1200 / 3937)).toBe(9003); // US survey foot
    // The two foot definitions differ by ~2 ppm and must not collapse together.
    expect(verticalUnitGeoKeyCode(0.3048)).not.toBe(verticalUnitGeoKeyCode(1200 / 3937));
    for (const unknown of [null, undefined, 0, -1, 0.9144, Number.NaN, Infinity]) {
      expect(verticalUnitGeoKeyCode(unknown)).toBeNull();
    }
  });

  it('writes the same vertical unit key from the contour deliverable as from the DEM package', () => {
    // The same DTM raster leaves the app through two products. The deliverable
    // stamped the vertical CRS (4096) but not its unit (4099), so a foot-height
    // raster from Contour Studio was ambiguous between metres and feet while the
    // byte-identical grid from the DEM package was not.
    const grid = buildDtmGrid(
      {
        z: Float32Array.from([10, 20, 30, 40]),
        counts: Uint32Array.from([6, 6, 6, 6]),
        cols: 2, rows: 2, cellSizeM: 1, originH1: 10, originH2: 20,
        coverage: 'full', sourcePointCount: 24, analyzedPointCount: 24,
        filledCellCount: 4, warnings: [],
      },
      { crs: 'EPSG:32610', verticalEpsg: 5703, verticalUnitToMetres: 0.3048 },
    );
    const r = fixtureResult();
    (r as { dtm: unknown }).dtm = grid;
    const opts = { worldOrigin: { x: 600000, y: 4000000 }, basename: 'site' };
    const fromPackage = readTiffGeoKey(
      extractEntry(buildDemPackage(r, opts), 'site-dtm.tif')!, 4099,
    );
    const deliverable = buildContourDeliverableFromResult(r, {
      decision: validatedDecision(DTM_CLAIMS),
      basename: 'site',
      worldOrigin: { x: 600000, y: 4000000 },
      isGeographic: false,
      verticalUnitToMetres: 0.3048,
      softwareVersion: '0.5.9',
      metricVersion: 'v0.4.1',
      generatedAt: new Date('2026-07-26T00:00:00.000Z'),
      exportPermit: null,
    });
    const fromDeliverable = readTiffGeoKey(extractEntry(deliverable, 'site_DTM.tif')!, 4099);
    expect(fromPackage).toBe(9002);
    expect(fromDeliverable).toBe(9002);
    expect(fromDeliverable).toBe(fromPackage);
  });

  it('stamps the DTM and DSM with the vertical CRS but leaves the CHM unstamped', () => {
    const r = fixtureResult();
    (r.dtm as { verticalUnitToMetres?: number | null }).verticalUnitToMetres = 1;
    const zip = buildDemPackage(r, {
      worldOrigin: { x: 600000, y: 4000000 }, basename: 'site',
    });
    expect(readTiffVerticalEpsg(extractEntry(zip, 'site-dtm.tif')!)).toBe(5703);
    expect(readTiffVerticalEpsg(extractEntry(zip, 'site-dsm.tif')!)).toBe(5703);
    expect(readTiffVerticalEpsg(extractEntry(zip, 'site-chm.tif')!)).toBeNull();
  });

  it('writes no vertical CRS when the height unit is unknown, and says so', () => {
    const zip = buildDemPackage(fixtureResult(), {
      worldOrigin: { x: 600000, y: 4000000 }, basename: 'site',
    });
    expect(readTiffVerticalEpsg(extractEntry(zip, 'site-dtm.tif')!)).toBeNull();
    const readme = new TextDecoder().decode(extractEntry(zip, 'site-README.txt')!);
    expect(readme).toMatch(/Vertical CRS\s+not written/);
  });
});
