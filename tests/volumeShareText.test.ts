/**
 * How a volume's footprint shares are printed. A share strictly between 0 and
 * 1 never reads as 0% or 100%, and the share outside the scan is printed
 * whenever it is saved, whatever other share the record carries. A restored
 * record saved with the excluded share alone reads the same in the panel
 * clauses, the PDF row and the findings report as one saved with all three.
 */
import { describe, expect, it } from 'vitest';
import { checkedVolumeRecord } from '../src/render/measure/volumeRecordCheck';
import { volumeCaveatClauses } from '../src/render/measure/format';
import { interpolatedPreviewReason, interpolationVerdict, sharePercent } from '../src/render/measure/volumeSupportRules';
import { measurementsToFindings } from '../src/export/measurementReport';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { parseSession, SESSION_VERSION } from '../src/io/session';
import { methodRef, methodTag } from '../src/science/methodRegistry';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import type { GeoExportContext } from '../src/app/reportExport';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Vec3, VolumeRecord } from '../src/render/measure/types';

const UP: Vec3 = [0, 0, 1];
const RING: Vec3[] = [[0, 0, 0], [4, 0, 0], [8, 6, 0], [0, 6, 0]];
const CUT_FILL = methodTag(methodRef('olv.volume.stockpile'));

const rec = (extra: Partial<VolumeRecord>): VolumeRecord => ({
  fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14,
  confidence: 'medium', method: CUT_FILL, ...extra,
});

describe('sharePercent', () => {
  it.each([
    [0, '0%'], [0.001, '<1%'], [0.004, '<1%'], [0.005, '1%'], [0.37, '37%'],
    [0.994, '99%'], [0.995, '>99%'], [0.996, '>99%'], [0.9999, '>99%'], [1, '100%'],
  ])('%s prints as %s', (x, want) => {
    expect(sharePercent(x)).toBe(want);
  });

  it('the preview and withheld reasons use it', () => {
    expect(interpolatedPreviewReason(0.004)).toBe('<1% interpolated, low confidence');
    expect(interpolationVerdict(0.998).reason).toBe('>99% of the footprint interpolated, above the 50% limit');
  });
});

describe('the outside-scan clause of the panel and PDF row', () => {
  it('a record saved with only 99.6% excluded stands and carries the clause', () => {
    const c = checkedVolumeRecord(rec({ excludedFraction: 0.996 }), RING, UP);
    expect(c.net).toBe(30);
    expect(volumeCaveatClauses(c)).toEqual(['>99% outside scan, left out']);
  });

  it('the same record with all three shares saved reads the same outside-scan clause', () => {
    const c = checkedVolumeRecord(rec({ coverageFraction: 0.004, interpolatedFraction: 0, excludedFraction: 0.996 }), RING, UP);
    expect(volumeCaveatClauses(c)).toEqual(['0% interpolated', '>99% outside scan, left out']);
  });

  it('a record saved with 30% observed and 70% excluded carries the clause', () => {
    expect(volumeCaveatClauses(rec({ coverageFraction: 0.3, excludedFraction: 0.7 }))).toContain('70% outside scan, left out');
  });

  it('a share below the shown threshold adds no clause, and a small interpolated share is not 0%', () => {
    expect(volumeCaveatClauses(rec({ excludedFraction: 0.004 }))).toEqual([]);
    expect(volumeCaveatClauses(rec({ coverageFraction: 0.996, interpolatedFraction: 0.004, excludedFraction: 0 }))).toEqual(['<1% interpolated']);
  });
});

describe('a restored record with the excluded share alone, in every output', () => {
  const session = parseSession(JSON.stringify({
    app: 'OpenLiDARViewer', kind: 'measurement-session', version: SESSION_VERSION, upAxis: 'z',
    origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [],
    measurements: [
      { id: 'excl-only', kind: 'volume', name: 'excl-only', closed: true, points: RING, volume: rec({ excludedFraction: 0.996 }) },
      { id: 'all-shares', kind: 'volume', name: 'all-shares', closed: true, points: RING, volume: rec({ coverageFraction: 0.004, interpolatedFraction: 0, excludedFraction: 0.996 }) },
      { id: 'two-shares', kind: 'volume', name: 'two-shares', closed: true, points: RING, volume: rec({ coverageFraction: 0.3, excludedFraction: 0.7 }) },
    ],
  }));
  const findings = measurementsToFindings(session.measurements, UP, 1);
  const caveats = (id: string): string => (findings.find((f) => f.label.startsWith(id))!.caveats ?? []).join(' ');
  const pdf = buildMeasurementRows(session.measurements, 'metric', 1, UP, 1);
  const row = (id: string): string => pdf.find((r) => r.name === id)!.value;
  const ctx: MeasurementExportContext = (() => {
    const crs: ResolvedCrs = {
      kind: 'projected', name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1,
      source: 'las-vlr', confidence: 'high', userConfirmed: false,
    };
    const origin: Vec3 = [500_000, 3_200_000, 100];
    const geo: GeoExportContext = { origin, crsName: crs.name, name: 'scan.las', crs };
    const r = geoJsonLonLat(geo, 'z');
    if ('refused' in r) throw new Error(r.refused);
    return {
      toOutput: (p) => [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]],
      up: UP, unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: true, geographic: false, crsName: crs.name, lonLat: r.lonLat,
    };
  })();

  it.each(['excl-only', 'all-shares'])('%s: the PDF row carries the outside-scan clause beside the figure', (id) => {
    expect(row(id)).toMatch(/net 30(\.0+)? m³ fill/);
    expect(row(id)).toContain('>99% outside scan, left out');
  });

  it('two-shares: the PDF row carries the outside-scan clause', () => {
    expect(row('two-shares')).toContain('70% outside scan, left out');
  });

  it('the findings report never says 100% outside or 0% measured beside a standing figure', () => {
    expect(caveats('excl-only')).toContain('>99% outside the scanned extent and left out');
    expect(caveats('all-shares')).toContain('<1% of the footprint measured from points');
    expect(caveats('all-shares')).toContain('>99% outside the scanned extent and left out');
    for (const id of ['excl-only', 'all-shares']) {
      expect(caveats(id)).not.toMatch(/\b100% outside|\b0% of the footprint measured/);
    }
  });

  it('the CSV and GeoJSON carry the saved share as a number', () => {
    expect(measurementsToCsv(session.measurements, ctx)).toMatch(/0\.996/);
    const features: { properties: Record<string, unknown> }[] = JSON.parse(measurementsToGeoJSON(session.measurements, ctx)).features;
    expect(features.find((f) => f.properties.id === 'excl-only')!.properties.excluded_fraction).toBe(0.996);
  });
});
