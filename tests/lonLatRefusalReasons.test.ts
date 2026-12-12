/**
 * The longitude and latitude refusal names the real cause: no coordinate
 * system (no CRS record, or the user's Local coordinates choice), a declared
 * local frame with no tie to the Earth, or a scan placed in a project frame
 * shared with other loaded scans. Each CRS is resolved the way the app
 * resolves it, through CrsService.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { CrsService, type CrsOverridePort } from '../src/geo/CrsService';
import { formatSpecificationCrs } from '../src/geo/CoordinateTypes';
import { crsFromWkt } from '../src/io/crs';
import {
  LONLAT_LOCAL_FRAME,
  LONLAT_NO_CRS,
  LONLAT_SHARED_FRAME,
  LONLAT_UNSUPPORTED_CRS,
  lonLatMapContext,
  resolveLocalToLonLat,
} from '../src/export/lonLatMapper';
import { contourStudioRefusals } from '../src/ui/contourStudioMount';
import { lonLatRefusedFor } from '../src/ui/AnalysePanel';
import { geoJsonLonLat } from '../src/app/measurementExportActions';

function memoryPort(): CrsOverridePort {
  const m = new Map<string, unknown>();
  return {
    get: (k) => m.get(k) as ReturnType<CrsOverridePort['get']>,
    set: (k, v) => void m.set(k, v),
    clear: (k) => void m.delete(k),
  };
}

const withLines = { model: { features: [{}] } } as unknown as AnalyseContoursResult;
const ORIGIN = [500000, 4100000, 0] as const;

function studioTitle(crs: ReturnType<CrsService['resolveForScan']>, sharedFrame = false): string | undefined {
  const ctx = lonLatMapContext(crs, sharedFrame ? null : [...ORIGIN], { sharedFrame });
  return contourStudioRefusals(withLines, lonLatRefusedFor(ctx)).geojson;
}

describe('No coordinate system', () => {
  it('a file with no CRS record resolves to unknown and gets the no-coordinate-system sentence with no pointer', () => {
    const svc = new CrsService(memoryPort());
    const crs = svc.resolveForScan({ name: 'unclassified-ramp.pcd', detected: undefined, source: 'las-vlr' });
    expect(crs.kind).toBe('unknown');
    expect(resolveLocalToLonLat(crs, ORIGIN)).toEqual({ ok: false, reason: LONLAT_NO_CRS });
    expect(studioTitle(crs)).toBe('This scan has no coordinate system, so it cannot be converted to longitude and latitude.');
    const m = geoJsonLonLat({ origin: ORIGIN, crsName: crs.name, name: 'ramp', crs }, 'z');
    expect('refused' in m && m.refused).toContain(LONLAT_NO_CRS);
    expect('refused' in m && m.refused).not.toContain("isn't supported");
  });

  it("the user's Local coordinates choice gets the same sentence", () => {
    const svc = new CrsService(memoryPort());
    svc.resolveForScan({ name: 'hill.las', detected: undefined, source: 'las-vlr' });
    const crs = svc.setOverride({ override: { epsg: null, kind: 'local' }, detected: undefined, source: 'las-vlr' })!;
    expect(crs.kind).toBe('local');
    expect(studioTitle(crs)).toBe(LONLAT_NO_CRS);
  });
});

describe('Declared local frame', () => {
  it('a WKT LOCAL_CS keeps its frame and the pointer to the GeoJSON in that frame', () => {
    const svc = new CrsService(memoryPort());
    const detected = crsFromWkt('LOCAL_CS["Site grid 7",LOCAL_DATUM["Site",0],UNIT["metre",1]]');
    const crs = svc.resolveForScan({ name: 'site.las', detected, source: 'las-vlr' });
    expect(crs.kind).toBe('local');
    expect(resolveLocalToLonLat(crs, ORIGIN)).toEqual({ ok: false, reason: LONLAT_LOCAL_FRAME });
    expect(studioTitle(crs)).toBe(
      "This scan's coordinate system is a local frame with no tie to the Earth, so it cannot be converted to longitude and latitude. "
      + "Complete (ZIP) holds the contours as GeoJSON in the scan's local frame.",
    );
  });

  it('an ENGCRS and a format frame read the same way', () => {
    const svc = new CrsService(memoryPort());
    const eng = svc.resolveForScan({
      name: 'plant.las',
      detected: crsFromWkt('ENGCRS["Plant A",EDATUM["A"],CS[Cartesian,2],AXIS["x",east],AXIS["y",north],LENGTHUNIT["metre",1]]'),
      source: 'las-vlr',
    });
    expect(resolveLocalToLonLat(eng, ORIGIN)).toEqual({ ok: false, reason: LONLAT_LOCAL_FRAME });
    const e57 = new CrsService(memoryPort()).resolveForScan({ name: 'room.e57', detected: formatSpecificationCrs('E57'), source: 'e57-header' });
    expect(resolveLocalToLonLat(e57, ORIGIN)).toEqual({ ok: false, reason: LONLAT_LOCAL_FRAME });
  });
});

describe('Shared project frame', () => {
  it('a projected scan whose origin is withheld names the shared frame and the step, not the CRS', () => {
    const svc = new CrsService(memoryPort());
    const crs = svc.resolveForScan({ name: 'east.las', detected: crsFromWkt('PROJCS["NAD83(2011) / UTM zone 17N",GEOGCS["NAD83(2011)",DATUM["NAD83_National_Spatial_Reference_System_2011",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-81],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","6346"]]'), source: 'las-vlr' });
    expect(crs.kind).toBe('projected');
    expect(lonLatMapContext(crs, [...ORIGIN]).worldToLonLat).toBeDefined();
    const title = studioTitle(crs, true);
    expect(title).toBe(LONLAT_SHARED_FRAME);
    expect(title).toContain('Open the scan on its own');
    expect(title).not.toMatch(/CRS|source CRS/);
  });

  it('a NAD27 scan in a shared frame gets the datum reason, since opening it alone would not export lon/lat either', () => {
    const crs = { kind: 'projected', name: 'NAD27 / UTM zone 17N', epsg: 26717, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;
    const alone = resolveLocalToLonLat(crs, ORIGIN);
    expect(alone.ok).toBe(false);
    const shared = lonLatMapContext(crs, null, { sharedFrame: true }).lonLatRefusal;
    expect(shared).toBe(!alone.ok ? alone.reason : '');
    expect(shared).toContain('NAD27');
    expect(shared).not.toContain('Open the scan on its own');
  });

  it('a projected CRS with no definition in a shared frame gets the unsupported reason, not the shared-frame step', () => {
    const crs = { kind: 'projected', name: 'NAD83 / California zone 5 (ftUS)', epsg: 2229, linearUnit: 'US survey foot', linearUnitToMetres: 0.3048006096, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;
    expect(resolveLocalToLonLat(crs, ORIGIN)).toEqual({ ok: false, reason: LONLAT_UNSUPPORTED_CRS });
    expect(lonLatMapContext(crs, null, { sharedFrame: true })).toEqual({ lonLatRefusal: LONLAT_UNSUPPORTED_CRS });
  });

  it('a scan with no coordinate system in a shared frame still says it has none', () => {
    const crs = new CrsService(memoryPort()).resolveForScan({ name: 'a.ply', detected: undefined, source: 'las-vlr' });
    expect(lonLatMapContext(crs, null, { sharedFrame: true })).toEqual({ lonLatRefusal: LONLAT_NO_CRS });
  });

  it('the map context passes the shared frame when the layers disagree on the origin', () => {
    expect(readFileSync('src/main.ts', 'utf8')).toContain('lonLatMapContext(cur ?? null, origin ?? null, anchor),');
  });

  it('a single-origin scan with no origin yet stays empty', () => {
    const crs = new CrsService(memoryPort()).resolveForScan({ name: 'a.ply', detected: undefined, source: 'las-vlr' });
    expect(lonLatMapContext(crs, null)).toEqual({});
  });
});

describe('Unsupported declared CRS', () => {
  it('a geocentric CRS keeps the unsupported sentence and the source-CRS pointer', () => {
    const crs = { kind: 'geocentric', name: 'WGS 84 geocentric', epsg: 4978, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;
    expect(resolveLocalToLonLat(crs, ORIGIN)).toEqual({ ok: false, reason: LONLAT_UNSUPPORTED_CRS });
    expect(studioTitle(crs)).toBe(`${LONLAT_UNSUPPORTED_CRS} Complete (ZIP) holds the contours as GeoJSON in the source CRS.`);
  });
});
