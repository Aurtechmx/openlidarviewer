/**
 * scanAreaAt180.test.ts: the scan area of a scan that lies on both sides of the
 * 180° meridian. One ring in longitude and latitude cannot outline it, in any
 * coordinate system of the source, so no file is written and the message says
 * how to get one for each side: the clip box, an export of the points in it and
 * the scan area of that file. The test does these steps with the real clip,
 * converter, reader and CRS service.
 */
import { describe, expect, it } from 'vitest';
import { exportScanFootprintKml, type KmlActionDeps } from '../src/app/kmlActions';
import { convertCloud } from '../src/convert/convertCloud';
import { CrsService } from '../src/geo/CrsService';
import { crsFromEpsg } from '../src/io/crs';
import { loadLas } from '../src/io/loadLas';
import { loadKmlExport } from '../src/lazyChunks';
import { PointCloud } from '../src/model/PointCloud';
import { makeClipBox } from '../src/render/clip/clipBox';
import { prepareExportScope } from '../src/render/clip/clipExportScope';
import { memoryPort } from './helpers/crsTestKit';

/** 500 m by 500 m in EPSG:32760 across 180° E at 17° S, a point every 10 m. */
const WEST_EDGE = 819_210, SOUTH_EDGE = 8_117_972;
function scanAt180(): PointCloud {
  const xyz: number[] = [];
  for (let x = 0; x <= 500; x += 10) for (let y = 0; y <= 500; y += 10) xyz.push(x, y, (x + y) % 7);
  return new PointCloud({ positions: Float32Array.from(xyz), origin: [WEST_EDGE, SOUTH_EDGE, 10], sourceFormat: 'las', name: 'island.las', metadata: { crs: crsFromEpsg(32760) } });
}

/** The cloud exported as LAS and opened again. */
async function savedAndOpened(cloud: PointCloud, name: string, options: Partial<Parameters<typeof convertCloud>[1]> = {}): Promise<PointCloud> {
  const { file, report } = convertCloud(cloud, { format: 'las', crsMode: 'keep', ...options });
  expect(file, report.log.map((l) => l.message).join(' ')).not.toBeNull();
  return loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', name);
}

/** Exports the scan area of an open scan as the button does, and gives the file or the message. */
async function scanArea(cloud: PointCloud): Promise<{ readonly text: string | null; readonly message: string }> {
  const crs = new CrsService(memoryPort()).resolveForScan({ name: cloud.name, detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr' });
  const { min, max } = cloud.bounds();
  const out = { text: null as string | null, message: '' };
  await exportScanFootprintKml({
    hasViewer: () => true, geo: () => ({ origin: cloud.origin, crsName: crs.name, name: cloud.name }), crsCurrent: () => crs, upAxis: () => 'z',
    annotations: () => [], measurements: () => [], viewpoints: () => [], worldUp: () => [0, 0, 1], unitToMetres: () => 1,
    scanExtent: () => ({ extent: { minX: min[0], minY: min[1], maxX: max[0], maxY: max[1] }, basis: 'the resident points', upAxis: 'z' }),
    scanHullPositions: () => cloud.positions, baseName: (n) => n.replace(/\.[^.]+$/, ''),
    downloadText: (_name, text) => { out.text = text; }, setError: (m) => { out.message = m; }, loadKmlExport,
  } satisfies KmlActionDeps);
  return out;
}

/** The corners of the outline in a KML file, west to east and south to north. */
function outline(kml: string): { readonly lon: readonly [number, number]; readonly lat: readonly [number, number] } {
  const corners = /<coordinates>([^<]+)<\/coordinates>/.exec(kml)![1]!.trim().split(/\s+/).map((c) => c.split(',').map(Number));
  const lon = corners.map((c) => c[0]!), lat = corners.map((c) => c[1]!);
  return { lon: [Math.min(...lon), Math.max(...lon)], lat: [Math.min(...lat), Math.max(...lat)] };
}

describe('the scan area of a scan across the 180° meridian', () => {
  it('is refused with the way to a file, in every system it can be reprojected to', async () => {
    const scan = await savedAndOpened(scanAt180(), 'island.las');
    for (const targetEpsg of [null, 32701, 32759, 3857, 4326, 2193]) {
      const file = targetEpsg === null ? scan : await savedAndOpened(scan, 'island.las', { crsMode: 'reproject', targetEpsg });
      const { text, message } = await scanArea(file);
      expect(text, `EPSG:${targetEpsg}`).toBeNull();
      expect(message, `EPSG:${targetEpsg}`).toMatch(/^Scan area export stopped\. The scan crosses the ±180° antimeridian: /);
      expect(message, `EPSG:${targetEpsg}`).toMatch(/No outline is written\. For an outline of each side, keep the points on one side of 180° with the clip box, export them, open that file and export its scan area; then do the same for the other side\.$/);
      expect(message, `EPSG:${targetEpsg}`).not.toMatch(/reproject/i);
    }
  });

  it('is written for each side that the clip box keeps', async () => {
    const scan = await savedAndOpened(scanAt180(), 'island.las');
    // Easting 819450 is west of the meridian over the whole height of the scan, and 819460 is east of it.
    const side = async (minX: number, maxX: number) => {
      const clip = { ...makeClipBox({ min: [minX - scan.origin[0], -1e4, -1e4], max: [maxX - scan.origin[0], 1e4, 1e4] }), enabled: true };
      const { cloud } = prepareExportScope(scan, { clip, clipOffset: null, displayOrigin: scan.sourceOrigin });
      const { text, message } = await scanArea(await savedAndOpened(cloud, 'side.las'));
      expect(message).toBe('');
      return outline(text!);
    };
    // The corners at eastings 819210, 819450, 819460 and 819710 as PROJ 9.8.1 gives them (cs2cs EPSG:32760 EPSG:4326).
    const west = await side(WEST_EDGE - 1, 819_450.5), east = await side(819_459.5, 819_711);
    for (const [got, lon, lat] of [
      [west, [179.9976658, 179.9999892], [-17.0002698, -16.9957231]],
      [east, [-179.9999889, -179.9975716], [-17.0002353, -16.9956871]],
    ] as const) {
      for (const i of [0, 1] as const) {
        expect(Math.abs(got.lon[i] - lon[i])).toBeLessThan(2e-7);
        expect(Math.abs(got.lat[i] - lat[i])).toBeLessThan(2e-7);
      }
    }
  });
});
