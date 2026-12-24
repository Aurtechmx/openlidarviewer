/**
 * crsValidation.test.ts
 *
 * Pure contract tests for the CRS measurement-safety classifier. Each
 * `ResolvedCrs` kind is pinned to its verdict so a regression flips a
 * named case instead of a vague "wrong empty state".
 */

import { describe, it, expect } from 'vitest';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { spatialContextFrom, volumeClaimRefusal } from '../src/geo/SpatialContext';
import {
  crsCaveatLine,
  isWorldMapGrid,
  shouldBlockMetricHeadline,
  validateCrsForMeasurement,
} from '../src/geo/CrsValidation';

function make(overrides: Partial<ResolvedCrs> = {}): ResolvedCrs {
  return {
    kind: 'projected',
    name: 'EPSG:26918',
    epsg: 26918,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    source: 'las-vlr',
    confidence: 'high',
    userConfirmed: false,
    ...overrides,
  };
}

describe('validateCrsForMeasurement — projected CRS', () => {
  it('returns safe-metric for a standard UTM zone', () => {
    const r = validateCrsForMeasurement(make());
    expect(r.validity).toBe('safe-metric');
    expect(r.severity).toBe('ok');
    expect(r.canDisplayMetric).toBe(true);
    expect(r.canSaveMeasurement).toBe(true);
  });

  it('returns safe-metric even when units are US survey feet', () => {
    const r = validateCrsForMeasurement(
      make({ linearUnit: 'us-survey-foot', linearUnitToMetres: 0.304800609601 }),
    );
    expect(r.validity).toBe('safe-metric');
    expect(r.canDisplayMetric).toBe(true);
  });

  it('caveat is empty for safe-metric', () => {
    const r = validateCrsForMeasurement(make());
    expect(crsCaveatLine(r)).toBe('');
  });
});

describe('validateCrsForMeasurement — local coordinates', () => {
  it('returns safe-explicit-local for a phone-scan-style dataset', () => {
    const r = validateCrsForMeasurement(
      make({
        kind: 'local',
        name: 'Local coordinates (no CRS)',
        linearUnit: 'unknown',
        linearUnitToMetres: 1,
        confidence: 'high',
      }),
    );
    expect(r.validity).toBe('safe-explicit-local');
    expect(r.severity).toBe('warn');
    // No declared unit: metres would be an assumption, so none are shown or saved.
    expect(r.canDisplayMetric).toBe(false);
    expect(r.canSaveMeasurement).toBe(false);
  });

  it('says a local frame with no declared unit withholds metric measurements', () => {
    const r = validateCrsForMeasurement(
      make({ kind: 'local', linearUnit: 'unknown', linearUnitToMetres: 1 }),
    );
    expect(crsCaveatLine(r)).toBe('Local coordinates with no declared unit; metric measurements are withheld.');
  });
});

describe('validateCrsForMeasurement — geographic CRS', () => {
  it('returns requires-projection for a lat/lon CRS', () => {
    const r = validateCrsForMeasurement(
      make({ kind: 'geographic', name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1 }),
    );
    expect(r.validity).toBe('requires-projection');
    expect(r.severity).toBe('warn');
    expect(r.canDisplayMetric).toBe(false);
    expect(r.canSaveMeasurement).toBe(false);
  });

  it('blocks the metric headline for geographic', () => {
    const r = validateCrsForMeasurement(
      make({ kind: 'geographic', linearUnit: 'unknown' }),
    );
    expect(shouldBlockMetricHeadline(r)).toBe(true);
  });

  it('suggests projecting before measuring', () => {
    const r = validateCrsForMeasurement(make({ kind: 'geographic' }));
    expect(r.suggestion).toMatch(/projected CRS/i);
  });
});

describe('validateCrsForMeasurement, geocentric CRS', () => {
  it('names tools outside the app, since its own Reproject refuses a geocentric source', () => {
    const r = validateCrsForMeasurement(make({ kind: 'geocentric', name: 'WGS 84', epsg: 4978 }));
    expect(r.canSaveMeasurement).toBe(false);
    expect(r.suggestion).toBe('Reproject with PROJ, GDAL or PDAL to a projected CRS with a vertical datum, then open the result.');
  });
});

describe('validateCrsForMeasurement — unknown CRS', () => {
  it('returns unknown-needs-confirmation when kind is unknown', () => {
    const r = validateCrsForMeasurement(
      make({ kind: 'unknown', name: 'CRS unknown', confidence: 'none' }),
    );
    expect(r.validity).toBe('unknown-needs-confirmation');
    expect(r.canSaveMeasurement).toBe(false);
  });

  it('names both remedies: the scan\'s CRS, or a local frame in a known unit', () => {
    // A phone scan (glTF, PLY) opens with no CRS at all; its usual remedy is
    // the local-unit choice, not a projected CRS.
    const r = validateCrsForMeasurement(make({ kind: 'unknown', name: 'CRS unknown', confidence: 'none' }));
    expect(r.reason).toBe('No CRS metadata was detected for this scan.');
    expect(r.suggestion).toBe('Pick the scan\'s CRS in the Inspector, or, if its coordinates are local in a known unit, choose Local coordinates in metres or feet.');
    const ctx = spatialContextFrom(make({ kind: 'unknown', name: 'CRS unknown', confidence: 'none' }));
    expect(volumeClaimRefusal(ctx, r)).toBe('No CRS metadata was detected for this scan. Pick the scan\'s CRS in the Inspector, or, if its coordinates are local in a known unit, choose Local coordinates in metres or feet.');
  });

  it('returns unknown-needs-confirmation when crs is null', () => {
    const r = validateCrsForMeasurement(null);
    expect(r.validity).toBe('unknown-needs-confirmation');
  });

  it('returns unknown-needs-confirmation when crs is undefined', () => {
    const r = validateCrsForMeasurement(undefined);
    expect(r.validity).toBe('unknown-needs-confirmation');
  });
});

describe('validateCrsForMeasurement — non-finite unit ratio', () => {
  it('returns non-finite-unit for NaN ratio', () => {
    const r = validateCrsForMeasurement(make({ linearUnitToMetres: Number.NaN }));
    expect(r.validity).toBe('non-finite-unit');
    expect(r.severity).toBe('block');
  });

  it('returns non-finite-unit for zero ratio', () => {
    const r = validateCrsForMeasurement(make({ linearUnitToMetres: 0 }));
    expect(r.validity).toBe('non-finite-unit');
  });

  it('returns non-finite-unit for negative ratio', () => {
    const r = validateCrsForMeasurement(make({ linearUnitToMetres: -1 }));
    expect(r.validity).toBe('non-finite-unit');
  });

  it('returns non-finite-unit for Infinity ratio', () => {
    const r = validateCrsForMeasurement(
      make({ linearUnitToMetres: Number.POSITIVE_INFINITY }),
    );
    expect(r.validity).toBe('non-finite-unit');
  });
});

describe('shouldBlockMetricHeadline — convenience predicate', () => {
  it('returns false for a projected CRS', () => {
    expect(shouldBlockMetricHeadline(validateCrsForMeasurement(make()))).toBe(false);
  });

  it('returns true for an unknown CRS', () => {
    expect(
      shouldBlockMetricHeadline(validateCrsForMeasurement(make({ kind: 'unknown' }))),
    ).toBe(true);
  });

  it('returns true for a non-finite unit ratio', () => {
    expect(
      shouldBlockMetricHeadline(
        validateCrsForMeasurement(make({ linearUnitToMetres: 0 })),
      ),
    ).toBe(true);
  });
});

describe('isWorldMapGrid', () => {
  it.each([
    ['WGS 84 / Pseudo-Mercator', 3857],
    ['EPSG:3395', 3395],
    ['WGS 84 / World Equidistant Cylindrical', 4087],
    ['WGS 84 / Plate Carree', 32662],
    ['World_Mollweide', undefined],
  ])('is true for %s', (name, epsg) => {
    expect(isWorldMapGrid(make({ name, epsg }))).toBe(true);
  });

  it.each([3388, 3410, 3832, 3994, 4087, 6933, 3349, 3752, 3786, 3975, 4088, 8857, 8858, 8859, 32662, 32663])('is true for EPSG:%i by code alone', (epsg) => {
    expect(isWorldMapGrid(make({ name: `EPSG:${epsg}`, epsg }))).toBe(true);
  });

  const proj = (name: string, method: string, tail = ''): string => `PROJCS["${name}",GEOGCS["WGS 84"],PROJECTION["${method}"]${tail}]`;

  it.each([
    ['World_Robinson', undefined],
    ['Sphere_Robinson', undefined],
    ['WGS 84 / World Robinson', undefined],
    ['unnamed', proj('unnamed', 'Robinson')],
    ['unknown', 'PROJCRS["unknown",CONVERSION["unknown",METHOD["Robinson"]]]'],
    ['WGS_1984_EASE-Grid_2.0_Global', proj('WGS_1984_EASE-Grid_2.0_Global', 'Behrmann')],
    ['Pulkovo 1942 / Caspian Sea Mercator', undefined],
    ['unnamed', proj('unnamed', 'Mercator_1SP', ',PARAMETER["central_meridian",150]')],
  ])('is true for %s, %s', (name, wkt) => {
    expect(isWorldMapGrid(make({ name, epsg: undefined, wkt }))).toBe(true);
  });

  it('is false for the county named Robinson', () => {
    const wkt = proj('NAD_1983_(2011)_ICS_Robinson_(US_Feet)', 'Lambert_Conformal_Conic');
    expect(isWorldMapGrid(make({ name: 'NAD83(2011) / ICS83-Robinson (ftUS)', epsg: 23328 }))).toBe(false);
    expect(isWorldMapGrid(make({ name: 'NAD_1983_(2011)_ICS_Robinson_(US_Feet)', epsg: undefined, wkt }))).toBe(false);
  });

  it.each([
    [3000, 'Segara / NEIEZ'], [3001, 'Batavia / NEIEZ'], [3002, 'Makassar / NEIEZ'],
    [5329, 'Segara (Jakarta) / NEIEZ'], [5330, 'Batavia (Jakarta) / NEIEZ'], [5331, 'Makassar (Jakarta) / NEIEZ'],
    [5641, 'SIRGAS 2000 / Brazil Mercator'],
  ])('is false for EPSG:%i, by code, by name and by WKT', (epsg, name) => {
    const wkt = proj(name, 'Mercator_1SP', ',PARAMETER["central_meridian",110]');
    expect(isWorldMapGrid(make({ name: `EPSG:${epsg}`, epsg }))).toBe(false);
    expect(isWorldMapGrid(make({ name: `EPSG:${epsg}`, epsg, wkt }))).toBe(false);
    expect(isWorldMapGrid(make({ name, epsg: undefined, wkt }))).toBe(false);
  });

  it('is false for the Swiss grid, whose WKT1 method is oblique cylindrical', () => {
    expect(isWorldMapGrid(make({ name: 'CH1903+ / LV95', epsg: 2056, wkt: proj('CH1903+ / LV95', 'Swiss_Oblique_Cylindrical') }))).toBe(false);
  });

  it('is false for transverse and oblique Mercator grids and for a conic', () => {
    const wkt = 'PROJCS["WGS 84 / UTM zone 12N",GEOGCS["WGS 84",DATUM["World Geodetic System 1984"]],PROJECTION["Transverse_Mercator"]]';
    expect(isWorldMapGrid(make({ name: 'WGS 84 / UTM zone 12N', epsg: 32612, wkt }))).toBe(false);
    expect(isWorldMapGrid(make({ name: 'NAD83 / Michigan Oblique Mercator', epsg: 3078 }))).toBe(false);
    expect(isWorldMapGrid(make({ name: 'NAD83 / Conus Albers', epsg: 5070 }))).toBe(false);
  });
});
