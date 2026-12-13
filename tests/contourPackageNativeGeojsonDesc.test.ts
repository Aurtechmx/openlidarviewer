/**
 * contourPackageNativeGeojsonDesc.test.ts: the Complete (ZIP) README describes
 * the native GeoJSON as it is. On a scan with no coordinate system it is in the
 * file's own coordinates; on a scan that declares a local frame it is in that
 * frame. Neither is called a projected CRS or a survey grid, and the line does
 * not contradict the pointer under Not included.
 */
import { describe, expect, it } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import {
  buildContourDeliverableFromResult,
  NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC,
  type DeliverableBuildOptions,
} from '../src/terrain/export/contourDeliverableBuild';
import { LONLAT_LOCAL_FRAME, LONLAT_NO_CRS, LONLAT_UNSUPPORTED_CRS } from '../src/export/lonLatMapper';
import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { extractEntry } from './helpers/zipReader';

function points(): Float32Array {
  const p: number[] = [];
  for (let i = 0; i < 30; i += 0.5) for (let j = 0; j < 30; j += 0.5) p.push(i, j, 4 * Math.exp(-((i - 15) ** 2 + (j - 15) ** 2) / 80));
  return new Float32Array(p);
}

function zipFor(crs: Record<string, unknown>, extra: Partial<DeliverableBuildOptions>): Uint8Array {
  const result = analyseContours(points(), {
    intervalM: 0.5, cellSizeM: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, shapeStyle: 'generalized', ...crs,
  } as Parameters<typeof analyseContours>[1]);
  const zip = buildContourDeliverableFromResult(result, {
    decision: validatedDecision(DTM_CLAIMS), basename: 'hill', worldOrigin: { x: 0, y: 0, z: 0 }, isGeographic: false,
    linearUnit: 'metre', verticalUnitToMetres: 1, softwareVersion: '0.7.2', metricVersion: 'v0.4.4',
    generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null, ...extra,
  } as DeliverableBuildOptions);
  return zip;
}

function readme(crs: Record<string, unknown>, extra: Partial<DeliverableBuildOptions>): string {
  return new TextDecoder().decode(extractEntry(zipFor(crs, extra), 'hill_README.txt')!);
}

const line = (r: string): string => r.split('\n').find((l) => l.includes('hill_Contours_SourceCRS.geojson:'))!;

describe('the README line for the native GeoJSON', () => {
  it('on a scan with no coordinate system: the file\'s own coordinates, no CRS', () => {
    const r = readme({}, { lonLatRefusal: LONLAT_NO_CRS });
    expect(line(r)).toBe('  hill_Contours_SourceCRS.geojson: The contours in the file\'s own coordinates. The scan has no coordinate system, so no crs member is written. Not georeferenced; not RFC 7946.');
    expect(r).not.toContain('projected CRS');
    expect(r).not.toContain('survey grid');
  });

  it('on a scan that declares a local frame: the scan\'s local frame', () => {
    const r = readme({}, { lonLatRefusal: LONLAT_LOCAL_FRAME });
    expect(line(r)).toBe('  hill_Contours_SourceCRS.geojson: The contours in the scan\'s local frame, in the file\'s own coordinates. The frame has no tie to the Earth, so no crs member is written. Not RFC 7946.');
    expect(r).not.toContain('projected CRS');
    expect(r).not.toContain('The CRS is unknown');
  });

  it('on a CRS the app cannot resolve: no claim that the scan has none', () => {
    const r = readme({}, { lonLatRefusal: LONLAT_UNSUPPORTED_CRS });
    expect(line(r)).toBe('  hill_Contours_SourceCRS.geojson: The contours in the file\'s own coordinates. The CRS could not be identified, so no crs member is written. Not RFC 7946.');
    expect(r).not.toContain('no coordinate system');
    expect(r).not.toContain('projected CRS');
  });

  it('on a named CRS with no EPSG code: no crs member, and the line says so', () => {
    const zip = zipFor({ crs: 'Custom site TM' }, {});
    const r = new TextDecoder().decode(extractEntry(zip, 'hill_README.txt')!);
    expect(line(r)).toBe(`  hill_Contours_SourceCRS.geojson: ${NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC}`);
    const geo = JSON.parse(new TextDecoder().decode(extractEntry(zip, 'hill_Contours_SourceCRS.geojson')!)) as Record<string, unknown>;
    expect(geo).not.toHaveProperty('crs');
    expect(r).not.toContain('projected CRS');
  });

  it('on a projected scan: the scan\'s own projected CRS, as before', () => {
    const r = readme({ crs: 'EPSG:6346', horizontalEpsg: 6346, verticalEpsg: 5703, verticalDatum: 'NAVD88 height (EPSG:5703)' }, {});
    expect(line(r)).toContain('in the scan’s own projected CRS, declared with the pre-RFC crs member');
  });
});
