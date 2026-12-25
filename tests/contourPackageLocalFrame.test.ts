/**
 * contourPackageLocalFrame.test.ts: the Complete (ZIP) package of a run with no
 * world origin (two scans in one project frame whose origins differ) writes no
 * CRS onto its rasters and says the frame is local, with its cause, as the DEM
 * package does. The DEM README names the same cause.
 */
import { describe, expect, it } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { buildContourDeliverableFromResult, type DeliverableBuildOptions } from '../src/terrain/export/contourDeliverableBuild';
import { buildDemPackage, localFrameReasonFor } from '../src/terrain/export/demPackage';
import { LONLAT_ANCHOR_NOT_ANALYSED, LONLAT_SHARED_FRAME } from '../src/export/lonLatMapper';
import { exportDigests } from '../src/science/exportDigestRecord';

const DIGESTS = exportDigests(null, { source: 'las-vlr', name: 'NAD83(2011) / UTM zone 17N', epsg: 6346, verticalEpsg: 5703 });
import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { extractEntry } from './helpers/zipReader';
import { demResultFor, DEM_PKG_OPTS } from './helpers/demPackageFixture';

const REASON = 'The scan shares a project frame with another loaded layer, so this export is not placed in real coordinates. Open the scan on its own to export it placed.';

function points(): Float32Array {
  const p: number[] = [];
  for (let i = 0; i < 30; i += 0.5) for (let j = 0; j < 30; j += 0.5) {
    p.push(i, j, 4 * Math.exp(-((i - 15) ** 2 + (j - 15) ** 2) / 80));
  }
  return new Float32Array(p);
}

function placedResult() {
  return analyseContours(points(), {
    intervalM: 0.5, cellSizeM: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
    shapeStyle: 'generalized', crs: 'EPSG:6346', horizontalEpsg: 6346, verticalEpsg: 5703, verticalDatum: 'NAVD88 height (EPSG:5703)',
  } as Parameters<typeof analyseContours>[1]);
}

function build(worldOrigin: DeliverableBuildOptions['worldOrigin'], extra: Partial<DeliverableBuildOptions> = {}): (name: string) => Uint8Array | null {
  const result = analyseContours(points(), {
    intervalM: 0.5, cellSizeM: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
    shapeStyle: 'generalized', crs: 'EPSG:6346', horizontalEpsg: 6346, verticalEpsg: 5703, verticalDatum: 'NAVD88 height (EPSG:5703)',
  } as Parameters<typeof analyseContours>[1]);
  const zip = buildContourDeliverableFromResult(result, {
    decision: validatedDecision(DTM_CLAIMS), basename: 'east', worldOrigin, isGeographic: false,
    linearUnit: 'metre', verticalUnitToMetres: 1, softwareVersion: '0.7.2', metricVersion: 'v0.4.4',
    generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null, ...extra,
  } as DeliverableBuildOptions);
  return (name) => extractEntry(zip, name);
}

/** The value of GeoKey `want`, or null when the raster does not carry it. */
function geoKey(bytes: Uint8Array, want: number): number | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + i * 12;
    if (dv.getUint16(p, true) !== 34735) continue;
    const count = dv.getUint32(p + 4, true);
    const off = dv.getUint32(p + 8, true);
    for (let k = 4; k + 4 <= count; k += 4) {
      if (dv.getUint16(off + k * 2, true) === want) return dv.getUint16(off + (k + 3) * 2, true);
    }
  }
  return null;
}

const text = (b: Uint8Array | null): string => new TextDecoder().decode(b!);

describe('Complete (ZIP) with no world origin', () => {
  it('writes DTM.tif and Support.tif with no EPSG or vertical GeoKeys', () => {
    const get = build(null);
    for (const name of ['east_DTM.tif', 'east_Support.tif']) {
      expect(geoKey(get(name)!, 3072), name).toBeNull();
      expect(geoKey(get(name)!, 4096), name).toBeNull();
    }
  });

  it('states no height unit in DTM.tif when the scan has none', () => {
    const result = analyseContours(points(), { intervalM: 0.5, cellSizeM: 1, shapeStyle: 'generalized', verticalUnitToMetres: 1, verticalScaleKnown: false } as Parameters<typeof analyseContours>[1]);
    const zip = buildContourDeliverableFromResult(result, {
      decision: validatedDecision(DTM_CLAIMS), basename: 'plain', worldOrigin: { x: 0, y: 0, z: 0 }, isGeographic: false,
      softwareVersion: '0.7.3', metricVersion: 'v0.4.4', generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null,
    } as DeliverableBuildOptions);
    expect(geoKey(extractEntry(zip, 'plain_DTM.tif')!, 4099)).toBeNull();
  });

  it('keeps the CRS keys when the package is placed', () => {
    const get = build({ x: 548950, y: 4118490, z: 600 });
    expect(geoKey(get('east_DTM.tif')!, 3072)).toBe(6346);
    expect(geoKey(get('east_DTM.tif')!, 4096)).toBe(5703);
    expect(geoKey(get('east_Support.tif')!, 3072)).toBe(6346);
  });

  it('says in the README that the frame is local and why, and does not call the GeoJSON projected', () => {
    const get = build(null);
    const readme = text(get('east_README.txt'));
    expect(readme).toContain('Frame: local frame, not georeferenced; elevations recentred. No file in this package carries a CRS.');
    expect(readme).toContain(`Why: ${REASON}`);
    expect(readme).not.toContain('in the scan’s own projected CRS');
    expect(readme).toContain('east_Contours_SourceCRS.geojson: The contours in the local project frame');
    expect(readme).toContain(`east_Contours_Cartographic.geojson: omitted. ${REASON} The contours are in the local-frame GeoJSON.`);
    expect(readme).not.toContain('No conversion to WGS 84');
    expect(readme).not.toMatch(/^ {2}CRS: /m);
    const gj = JSON.parse(text(get('east_Contours_SourceCRS.geojson'))) as { crs?: unknown };
    expect(gj.crs).toBeUndefined();
  });

  it('documents the Support.tif codes', () => {
    const readme = text(build({ x: 548950, y: 4118490, z: 600 })('east_README.txt'));
    expect(readme).toContain('east_Support.tif: Per-cell support codes: 2 measured, 1 interpolated, 0 no surface. Cells outside the survey also carry 0');
    expect(readme).toContain('Support raster codes: 2 measured, 1 interpolated, 0 unsupported (no surface).');
    expect(readme).toContain('Cells outside the survey also carry code 0 in the raster and are left out of these shares.');
  });
});

describe('DEM (ZIP) with no world origin', () => {
  const grid = () => ({
    cols: 2, rows: 2, cellSizeM: 1, originH1: 10, originH2: 20,
    z: new Float32Array([1, 2, 3, 4]), coverage: new Uint8Array([2, 2, 2, 2]),
    confidence: new Float32Array(4).fill(90), counts: new Uint32Array(4).fill(1),
    interpDistanceCells: new Float32Array(4), meanConfidence: 90,
    supportCount: new Float32Array(4).fill(1), interpolationDistance: new Float32Array(4),
    nearestSupportDistance: new Float32Array(4), verticalDispersion: new Float32Array(4).fill(Number.NaN),
    edgeDistance: new Float32Array(4).fill(1),
  });

  it('names the cause of the local frame on the Frame line', () => {
    const zip = buildDemPackage(demResultFor(grid()), { basename: 'site', generationDateIso: DEM_PKG_OPTS.generationDateIso });
    const readme = text(extractEntry(zip, 'site-README.txt')).replace(/\s+/g, ' ');
    expect(readme).toContain(`Frame local frame, not georeferenced; elevations recentred. ${REASON}`);
    // The evidence note names the local frame, not an unresolved CRS the Provenance block contradicts.
    expect(readme).toContain('This package is in a local frame and carries no CRS, so every cell with a height has cell_state 6.');
    expect(readme).not.toContain('The vertical unit or CRS of this package is unresolved');
  });
});

describe('a local-frame package whose active scan was not the scan analysed', () => {
  it('maps only the anchor refusal to its own reason', () => {
    expect(localFrameReasonFor(LONLAT_ANCHOR_NOT_ANALYSED)).toBe(LONLAT_ANCHOR_NOT_ANALYSED);
    expect(localFrameReasonFor(LONLAT_SHARED_FRAME)).toBe(REASON);
    expect(localFrameReasonFor(undefined)).toBe(REASON);
  });

  it('the Complete README gives that reason, not the shared-frame one', () => {
    const readme = text(build(null, { lonLatRefusal: LONLAT_ANCHOR_NOT_ANALYSED, localFrameReason: LONLAT_ANCHOR_NOT_ANALYSED })('east_README.txt'));
    expect(readme).toContain(`Why: ${LONLAT_ANCHOR_NOT_ANALYSED}`);
    expect(readme).not.toContain('Open the scan on its own');
  });

  it('the DEM README Frame line gives that reason, and its Provenance names the source CRS as not placed', () => {
    const zip = buildDemPackage(placedResult(), {
      basename: 'east', generationDateIso: DEM_PKG_OPTS.generationDateIso, worldOrigin: null, localFrameReason: LONLAT_ANCHOR_NOT_ANALYSED, digests: DIGESTS,
    });
    const readme = text(extractEntry(zip, 'east-README.txt'));
    const flat = readme.replace(/\s+/g, ' ');
    expect(flat).toContain(`Frame local frame, not georeferenced; elevations recentred. ${LONLAT_ANCHOR_NOT_ANALYSED}`);
    expect(flat).not.toContain('Open the scan on its own');
    const horizontal = readme.split('\n').find((l) => l.trim().startsWith('Horizontal CRS'))!;
    const origin = readme.split('\n').find((l) => l.trim().startsWith('CRS origin'))!;
    expect(horizontal).toMatch(/source CRS .*EPSG:6346.*, not placed/);
    expect(origin).toMatch(/^\s*CRS origin\s+source CRS NAD83\(2011\) \/ UTM zone 17N \(EPSG:6346\).*, not placed/);
  });

  it('a placed DEM README keeps the plain Provenance CRS lines', () => {
    const zip = buildDemPackage(placedResult(), {
      basename: 'east', generationDateIso: DEM_PKG_OPTS.generationDateIso, worldOrigin: { x: 548950, y: 4118490, z: 600 }, digests: DIGESTS,
    });
    const readme = text(extractEntry(zip, 'east-README.txt'));
    const horizontal = readme.split('\n').find((l) => l.trim().startsWith('Horizontal CRS'))!;
    expect(horizontal).not.toContain('not placed');
    expect(horizontal).toContain('EPSG:6346');
    expect(readme.split('\n').find((l) => l.trim().startsWith('CRS origin'))).not.toContain('not placed');
  });
});
