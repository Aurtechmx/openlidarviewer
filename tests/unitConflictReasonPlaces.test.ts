/**
 * unitConflictReasonPlaces.test.ts: every button and message that says why a
 * scan has no longitude and latitude gives the whole reason for a scan whose
 * file states another unit than the definition of its EPSG code, and writes no
 * file. The scans are read from LAS bytes and resolved by the CRS service.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawnSearchAreas } from '../src/app/drawnSearchAreas';
import { exportScanFootprintKml, exportSiteKml, scanFootprintStatus, siteKmlStatus, type KmlActionDeps } from '../src/app/kmlActions';
import { exportMeasurementsFile, measurementGeoJsonStatus, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import { lonLatMapContext } from '../src/export/lonLatMapper';
import { loadKmlExport, loadMeasurementExport } from '../src/lazyChunks';
import type { Measurement } from '../src/render/measure/types';
import { lonLatRefusedFor } from '../src/ui/AnalysePanel';
import { contourStudioRefusals } from '../src/ui/contourStudioMount';
import { mountFeatureCandidates } from '../src/ui/featureCandidatesMount';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { WKT1_2227 } from './helpers/wkt2227';
import { METRE, opened, SF_FT, SF_M, terrainOf, US_FOOT, utm10, type CrsRecord, type Scan, type XY } from './support/unitConflictScans';

const hoisted = vi.hoisted(() => ({ files: [] as string[] }));
vi.mock('../src/io/download', async (original) => ({ ...(await original<object>()), triggerDownload: (_blob: Blob, name: string) => { hoisted.files.push(name); } }));

beforeAll(installLiveFakeDom);
beforeEach(() => { hoisted.files.length = 0; });

const AREA = { id: 'm1', kind: 'area', name: 'Pad', closed: true, points: [[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0]] } as unknown as Measurement;

/** Press each export of longitude and latitude, and read its button and its message. */
async function everyPlace(scan: Scan): Promise<{ readonly said: Record<string, string>; readonly files: readonly string[] }> {
  const { cloud, service } = scan;
  const crs = () => service.current()!;
  const { files } = hoisted;
  const said: Record<string, string> = {};
  let message = '';
  const heard = (): string => { const m = message; message = ''; return m; };
  const { min, max } = cloud.bounds();
  const kml: KmlActionDeps = {
    hasViewer: () => true, geo: () => ({ origin: cloud.origin, crsName: crs().name, name: 'site.las' }), crsCurrent: crs, upAxis: () => 'z',
    annotations: () => [], measurements: () => [AREA], viewpoints: () => [], worldUp: () => [0, 0, 1], unitToMetres: () => 1,
    scanExtent: () => ({ extent: { minX: min[0], minY: min[1], maxX: max[0], maxY: max[1] }, basis: 'the resident points', upAxis: 'z' }),
    scanHullPositions: () => null, baseName: () => 'site', downloadText: (name) => { files.push(name); }, setError: (m) => { message = m; }, loadKmlExport,
  };
  said['Site KML button'] = siteKmlStatus(kml).reason;
  await exportSiteKml(kml);
  said['Site KML'] = heard();
  said['Scan area button'] = scanFootprintStatus(kml).reason;
  await exportScanFootprintKml(kml);
  said['Scan area'] = heard();

  const measurements = {
    measure: { getMeasurements: () => [AREA], worldUp: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, crsKnown: true, geographicCrs: false },
    geo: () => ({ origin: cloud.origin, crsName: crs().name, name: 'site.las', crs: crs() }), upAxis: () => 'z', baseName: () => 'site', appVersion: '0', activeClassificationEpoch: () => 0, now: () => '2026-01-02T03:04:05.000Z',
    downloadText: (name: string) => { files.push(name); }, loadMeasurementExport, refuse: (m: string) => { message = m; }, notify: (m: string) => { message = m; },
  } as unknown as MeasurementExportActionDeps;
  said['Measurements GeoJSON button'] = measurementGeoJsonStatus(measurements).reason;
  await exportMeasurementsFile('geojson', measurements);
  said['Measurements GeoJSON'] = heard();

  said['Survey search by a drawn area'] = drawnSearchAreas({ ...kml, onDrawnFrame: () => () => {} }).refusals.map((r) => r.refusal).join(' ');

  const { result, context } = terrainOf(scan);
  said['Contour Studio GeoJSON button'] = contourStudioRefusals(result, lonLatRefusedFor(context())).geojson ?? '';

  // A roof of 20 by 20 units with a point every unit.
  const positions = new Float32Array(400 * 3);
  for (let i = 0; i < 400; i++) positions.set([i % 20, Math.floor(i / 20), 5], i * 3);
  const map = lonLatMapContext(crs(), cloud.origin);
  const [launcherHost, reviewHost] = [new FakeEl('div'), new FakeEl('div')];
  mountFeatureCandidates({
    cloud: { positions, classification: new Uint8Array(400).fill(6), classificationIsDerived: false, derivedClassificationFrameInvalid: false, sourceFormat: 'las', metadata: {} } as never,
    unitToMetres: 1, crsLabel: crs().name, upAxis: 'z', toLonLat: map.localToLonLat ?? null, lonLatRefusal: map.lonLatRefusal ?? null,
    launcherHost: launcherHost as unknown as HTMLElement, reviewHost: reviewHost as unknown as HTMLElement, onLaunch: () => {},
  });
  const press = (root: FakeEl, label: string): void => root.find((e) => e.tagName === 'button' && e.ownText === label)!.fire('click');
  press(launcherHost, 'Extract candidates');
  press(reviewHost, 'Accept');
  press(reviewHost, 'Export accepted (GeoJSON)');
  said['Footprints GeoJSON'] = reviewHost.find((e) => e.hasClass('olv-feature-export-status'))!.ownText;
  return { said, files };
}

const ELSEWHERE = 'reproject the scan to WGS 84 with PROJ, GDAL or PDAL, then open the result.';
const FEET = (way: string): string =>
  `EPSG:26910 is defined in metres, but the source gives its coordinates in US survey feet. If the code is right, export with ${way} and open that file. If the unit is right, ${ELSEWHERE}`;
const METRES = (way: string): string =>
  `EPSG:2227 is defined in US survey feet, but the source gives its coordinates in metres. If the code is right, export with ${way}, reproject that file to WGS 84 with PROJ, GDAL or PDAL, then open the result. If the unit is right, set the coordinate system the points are in, in the Inspector. If it is not listed there, reproject the scan from that system with PROJ, GDAL or PDAL.`;

const CONFLICTS: readonly (readonly [string, CrsRecord, XY, string])[] = [
  ['a LAS 1.2 with GeoKeys in feet under a code in metres', { keys: [[1024, 1], [3072, 26910], [3076, 9003]] }, SF_FT, FEET('Keep as LAS 1.2')],
  ['a LAS 1.4 with a WKT in feet under a code in metres', { wkt: utm10(US_FOOT) }, SF_FT, FEET('Assign EPSG:26910')],
  ['a LAS 1.2 with GeoKeys in metres under a code in feet', { keys: [[1024, 1], [3072, 2227], [3076, 9001]] }, SF_M, METRES('Keep as LAS 1.2')],
  ['a LAS 1.4 with a WKT in metres under a code in feet', { wkt: WKT1_2227.replace(/UNIT\["US survey foot"[^\]]*\]\]/, METRE) }, SF_M, METRES('Assign EPSG:2227')],
];

describe('every export of longitude and latitude gives the whole reason', () => {
  it.each(CONFLICTS)('for %s', async (_name, record, at, reason) => {
    const { said, files } = await everyPlace(await opened(record, at));
    expect(said).toEqual({
      'Site KML button': reason,
      'Site KML': `KML export stopped. ${reason}`,
      'Scan area button': reason,
      'Scan area': `Scan area export stopped. ${reason}`,
      'Measurements GeoJSON button': reason,
      'Measurements GeoJSON': `GeoJSON export refused. ${reason} GeoJSON is WGS 84 longitude/latitude by definition (RFC 7946); export CSV instead for the measured values.`,
      'Survey search by a drawn area': reason,
      'Contour Studio GeoJSON button': `${reason} Complete (ZIP) holds the contours as GeoJSON in the coordinates of the source.`,
      'Footprints GeoJSON': reason,
    });
    expect(files).toEqual([]);
  });

  it('and each writes its file for a scan whose unit is that of the code', async () => {
    const { said, files } = await everyPlace(await opened({ keys: [[1024, 1], [3072, 26910], [3076, 9001]] }, SF_M));
    expect(said).toMatchObject({ 'Site KML button': '', 'Site KML': '', 'Scan area button': '', 'Scan area': '', 'Measurements GeoJSON button': '', 'Survey search by a drawn area': '', 'Contour Studio GeoJSON button': '' });
    expect(files).toEqual(['site.kml', 'site-scan-area.kml', 'site-measurements.geojson', 'building-footprint-candidates.geojson']);
  });
});
