/**
 * unitsUsSurveyFoot.test.ts
 *
 * Unit handling on a scan held in US survey feet, or with horizontal and
 * vertical units that differ:
 *   - the measurement CSV and GeoJSON write a polygon volume's base level in
 *     metres, as `base_level_m`, like every other figure column;
 *   - the QA median point spacing converts the heights with the vertical
 *     factor before the 3-D nearest-neighbour probe;
 *   - the imperial profile CSV says which foot it uses;
 *   - reports name the unit ("US survey foot"), never the internal code.
 * Expected figures computed independently (python3): 100 US survey ft =
 * 30.480061 m; a 1 US-ft grid rising 0.1 m per step has a nearest-neighbour
 * distance of sqrt((1200/3937)^2 + 0.1^2) = 0.320786 m.
 */
import { describe, it, expect } from 'vitest';
import type { Measurement, Vec3, VolumeRecord } from '../src/render/measure/types';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { signalsFromLive, type LiveScanAccessors } from '../src/app/processStudioMount';
import type { CrsInfo } from '../src/io/crs';
import { buildProfileCsv, computeProfileSummary, profileSummaryRows } from '../src/render/measure/profileSummary';
import { crsMetadataRows } from '../src/app/reportExport';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { buildDatasetSummary, type MetadataInputs } from '../src/report/ReportMetadataSection';
import { buildInspectionSummary } from '../src/report/ReportFindings';
import { linearUnitName } from '../src/units/units';
import type { SpatialUpAxis } from '../src/geo/SpatialContext';
import type { SourceFormat } from '../src/io/sniffFormat';
import { resolveLayerUpFrame, spatialUpAxisOf } from '../src/geo/frame/layerUpFrame';

const US_FT = 1200 / 3937;

function csvRow(csv: string): Record<string, string> {
  const [head, line] = csv.trim().split('\n');
  const keys = head!.split(',');
  const cells = line!.split(',');
  return Object.fromEntries(keys.map((k, i) => [k, cells[i] ?? '']));
}

describe('volume base level in the measurement exports', () => {
  const RING: Vec3[] = [[0, 0, 0], [8, 0, 0], [8, 8, 0], [0, 8, 0]];
  const vol = {
    id: 'v1', kind: 'volume', name: 'Volume 1', closed: true,
    points: RING.map((p) => [...p] as Vec3),
    volume: { referenceZ: 0, fill: 1, cut: 0, net: 1, footprintArea: 64, pointsInPolygon: 50, densityNative: 1, confidence: 'medium' } as unknown as VolumeRecord,
  } as Measurement;
  // Local heights + origin 100 give a base level of 100 source units.
  const ftCtx: MeasurementExportContext = {
    toOutput: (p) => [p[0], p[1], p[2] + 100], up: [0, 0, 1], unitToMetres: US_FT, verticalUnitToMetres: US_FT,
  };

  it('writes the CSV base level in metres on a US survey foot scan', () => {
    const r = csvRow(measurementsToCsv([vol], ftCtx));
    expect(r.base_level).toBeUndefined();
    expect(r.base_level_m).toBe('30.48');
  });

  it('keeps metres on a metre scan', () => {
    const r = csvRow(measurementsToCsv([vol], { ...ftCtx, unitToMetres: 1, verticalUnitToMetres: 1 }));
    expect(r.base_level_m).toBe('100');
  });

  it('names the source unit when the scale is not verified', () => {
    const r = csvRow(measurementsToCsv([vol], { ...ftCtx, unitToMetres: 1, verticalUnitToMetres: 1, unitsVerified: false }));
    expect(r.base_level_source).toBe('100');
  });

  it('writes the GeoJSON base level in metres too', () => {
    const geo = JSON.parse(measurementsToGeoJSON([vol], {
      ...ftCtx,
      lonLat: { map: (p) => [-118 + p[0] * 1e-6, 34 + p[1] * 1e-6, p[2]], withAltitude: false, altitudeNote: '', datumCaveat: null },
    }));
    const props = geo.features[0].properties;
    expect(props.base_level).toBeUndefined();
    expect(props.base_level_m).toBeCloseTo(30.48, 2);
  });
});

describe('median point spacing with horizontal and vertical units that differ', () => {
  /** 10 x 10 grid at 1 US survey ft, heights rising 0.1 m per step in x and y. */
  function sloped(): Float32Array {
    const out = new Float32Array(300);
    let k = 0;
    for (let gy = 0; gy < 10; gy++) for (let gx = 0; gx < 10; gx++) {
      out[k++] = gx; out[k++] = gy; out[k++] = 0.1 * (gx + gy);
    }
    return out;
  }
  const crs = {
    source: 'epsg', name: 'NAD83 / California zone 5 (ftUS)', epsg: 2229, linearUnit: 'us-survey-foot',
    linearUnitToMetres: US_FT, isGeographic: false, verticalEpsg: 5703, verticalDatum: 'NAVD88', verticalUnitToMetres: 1,
  } as CrsInfo;
  const scan = (c: CrsInfo, upAxis: SpatialUpAxis = 'z'): LiveScanAccessors => ({
    hasStreamingSource: () => false, getStreamingPointCount: () => null, getActivePointCount: () => 100,
    getResolvedCrs: () => c, getPresentClassCodes: () => [], getClassificationDerived: () => false,
    getActiveCloudData: () => ({ positions: sloped(), upAxis }),
  });

  it('converts the heights to the horizontal unit before the probe', () => {
    expect(signalsFromLive(scan(crs))!.medianSpacing).toBeCloseTo(0.320786, 5);
  });

  it('is unchanged when both axes share a unit', () => {
    const same = { ...crs, verticalUnitToMetres: US_FT } as CrsInfo;
    // sqrt(1 + 0.1^2) US ft, all one unit.
    expect(signalsFromLive(scan(same))!.medianSpacing).toBeCloseTo(Math.hypot(1, 0.1) * US_FT, 5);
  });

  it('rescales no axis when the layer has no resolved Z up', () => {
    // A glTF under a CRS has no resolved up axis, so the third coordinate may
    // not be height: the probe runs on the coordinates as read.
    expect(signalsFromLive(scan(crs, 'unknown'))!.medianSpacing).toBeCloseTo(Math.hypot(1, 0.1) * US_FT, 5);
  });

  it('reads the up axis from the layer format and CRS', () => {
    const up = (format: SourceFormat) => spatialUpAxisOf(resolveLayerUpFrame({ format, crs }));
    expect(up('las')).toBe('z');
    expect(up('ply')).toBe('z');
    expect(up('glb')).toBe('unknown');
  });
});

describe('imperial profile CSV', () => {
  it('states that its feet are international feet', () => {
    const csv = buildProfileCsv([{ distance: 0, height: 605.06, count: 3 }, { distance: 1, height: 605.1, count: 3 }], 'imperial', 'orthometric');
    const lines = csv.trimEnd().split('\n');
    expect(lines[0]).toBe('# Imperial values are in international feet (1 ft = 0.3048 m).');
    expect(lines[1]).toBe('station,chainage_ft,elevation_ft,points,grade_to_next_pct');
  });

  it('adds a Feet row to the imperial panel summary only', () => {
    const samples = [{ distance: 0, height: 605.06, count: 3 }, { distance: 1, height: 605.1, count: 3 }];
    const feet = profileSummaryRows(computeProfileSummary(samples), 'imperial', 'orthometric').find((r) => r.label === 'Feet');
    expect(feet?.value).toBe('international (1 ft = 0.3048 m)');
    expect(profileSummaryRows(computeProfileSummary(samples), 'metric', 'orthometric').some((r) => r.label === 'Feet')).toBe(false);
  });

  it('adds no line to a metric CSV', () => {
    const csv = buildProfileCsv([{ distance: 0, height: 1, count: 1 }], 'metric', 'orthometric');
    expect(csv.startsWith('station,')).toBe(true);
  });
});

describe('report unit names', () => {
  const inputs: MetadataInputs = {
    fileName: 'scan.las', format: 'LAS', sourcePointCount: 100, width: 10, depth: 10, height: 2, density: 1,
    hasRgb: false, hasIntensity: false, hasClassification: false,
    crsName: 'NAD83 / California zone 5 (ftUS) (EPSG:2229)', crsUnit: 'us-survey-foot',
  };

  it('names each unit code in words', () => {
    expect(linearUnitName('us-survey-foot')).toBe('US survey foot (1200/3937 m)');
    expect(linearUnitName('foot')).toBe('international foot (0.3048 m)');
    expect(linearUnitName('metre')).toBe('metre');
    expect(linearUnitName('unknown')).toBe('unknown');
  });

  it('names the heights unit when it differs from the grid unit', () => {
    const mixed = { ...inputs, crsVerticalUnit: 'metre' };
    expect(buildDatasetSummary(mixed).find((r) => r.label === 'Units')?.value)
      .toBe('US survey foot (1200/3937 m); heights in metres');
    expect(buildInspectionSummary(mixed).findings.find((f) => f.label === 'Georeference')?.detail)
      .toBe('Linear unit: US survey foot (1200/3937 m); heights in metres.');
  });

  it('sets the heights unit from the resolved CRS only when it differs', () => {
    const resolved = (verticalUnitToMetres: number) => ({
      kind: 'projected', name: 'NAD83 / California zone 5 (ftUS)', epsg: 2229, linearUnit: 'us-survey-foot',
      linearUnitToMetres: US_FT, verticalUnitToMetres,
    }) as unknown as ResolvedCrs;
    expect(crsMetadataRows(resolved(1), 'EPSG:2229')).toEqual({ crsName: 'EPSG:2229', crsUnit: 'us-survey-foot', crsVerticalUnit: 'metre' });
    expect(crsMetadataRows(resolved(US_FT), 'EPSG:2229')).toEqual({ crsName: 'EPSG:2229', crsUnit: 'us-survey-foot' });
    expect(crsMetadataRows(resolved(1), undefined)).toEqual({});
  });

  it('prints the readable name in the Units row and the Georeference line', () => {
    const units = buildDatasetSummary(inputs).find((r) => r.label === 'Units');
    expect(units?.value).toBe('US survey foot (1200/3937 m)');
    const geo = buildInspectionSummary(inputs).findings.find((f) => f.label === 'Georeference');
    expect(geo?.detail).toBe('Linear unit: US survey foot (1200/3937 m).');
  });
});
