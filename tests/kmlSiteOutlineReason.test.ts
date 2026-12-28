/**
 * kmlSiteOutlineReason.test.ts: the site KML holds the outline of the scan only
 * where that can be placed. When it cannot be and nothing else is placed, the
 * button is off with the reason. With other work the file is written, and the
 * file and a message say that the outline is left out and why.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom } from './support/measurePanelDom';
import { gridScan, scanOf, scanScene, UTM31, UTM33, type ScanScene } from './support/scanScene';
import { siteKml } from './support/siteKml';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window = {
    addEventListener: () => {}, removeEventListener: () => {}, setTimeout: () => 0, clearTimeout: () => {}, innerWidth: 1000, innerHeight: 1000,
  };
});

/** Points 100 m by 100 m around 500050 east, 4400050 north, under a first row of zeros. EPSG:32612 is picked for it. */
async function withRowOfZeros(s: ScanScene): Promise<Vec3> {
  const rows = Array.from({ length: 121 }, (_, i) => `${500_000 + (i % 11) * 10} ${4_400_000 + Math.floor(i / 11) * 10} ${1500 + (i % 7)}`);
  s.open(await loadXyz(new TextEncoder().encode(`0 0 0\n${rows.join('\n')}\n`).buffer as ArrayBuffer, 'site.xyz'));
  s.setCrs(32612);
  return [500_050, 4_400_050, 1500];
}
/** A scan 500 m wide at 180 E 17 S, Taveuni, in the UTM zone on each side. */
const over180 = (epsg: number, east: number) => async (s: ScanScene): Promise<Vec3> => {
  s.open(gridScan('taveuni.las', [east - 250, 8_117_972, 10], { ...UTM33, epsg, name: `EPSG:${epsg}` }, 25));
  return [100, 100, 10];
};
/** A wall along the easting. */
const wall = async (s: ScanScene): Promise<Vec3> => {
  s.open(scanOf('wall.las', Array.from({ length: 60 }, (_, i): Vec3 => [500_000 + (i % 20), 4_500_000, 100 + Math.floor(i / 20)]), UTM33));
  return [5, 0, 1];
};

const SCANS = [
  ['a row of zeros', withRowOfZeros, 'A corner of the scan could not be placed in longitude and latitude. Easting 0, northing 0 is outside the UTM grid range', 'a corner of the scan could not be placed in longitude and latitude'],
  ['a place on 180 degrees in zone 60S', over180(32760, 819_460), 'its corners run from -179.99764° to 179.99774° longitude', 'the scan crosses 180 degrees of longitude'],
  ['a place on 180 degrees in zone 1S', over180(32701, 180_540), 'its corners run from -179.99774° to 179.99765° longitude', 'the scan crosses 180 degrees of longitude'],
  ['points on one line in plan', wall, 'The scan covers no area on the horizontal plane', 'the scan covers no area on the horizontal plane'],
] as const;

describe.each(SCANS)('the site KML of a scan with %s', (_, open, reason, brief) => {
  const left = `Scan outline left out of the KML: ${brief}.`;

  it('is off with the reason when nothing else is placed, and a press writes no file', async () => {
    const s = scanScene();
    await open(s);
    const kml = await siteKml(s, {}, true);
    expect(kml.status).toEqual({ ready: false, reason: expect.stringContaining(reason) });
    expect(kml.file).toBeUndefined();
    expect(kml.refused).toEqual([`KML export stopped. ${kml.status.reason}`]);
    expect(kml.said).toEqual([]);
  });

  it.each([
    ['a saved view', (s: ScanScene, [x, y, z]: Vec3) => { s.saveView([x, y, z + 60], [x, y, z]); }, 'View 1'],
    ['a note', (s: ScanScene, [x, y, z]: Vec3) => { s.annotate.add({ title: 'Crack', type: 'issue', localPosition: { x, y, z } }); }, 'Crack'],
    ['a distance', (s: ScanScene, [x, y, z]: Vec3) => { s.tool('distance'); s.measure.addPoint([x, y, z]); s.measure.addPoint([x + 3, y, z]); }, 'Distance 1'],
  ] as const)('is written with %s, and the file and a message say that the outline is left out', async (_name, place, name) => {
    const s = scanScene();
    place(s, await open(s));
    const kml = await siteKml(s);
    expect(kml.status).toEqual({ ready: true, reason: '' });
    expect(kml.names).toEqual([name]);
    expect(kml.about).toContain(left);
    expect(kml.said).toEqual([left]);
    expect(kml.refused).toEqual([]);
  });

  it('is off with the reason when the only saved view was made on another scan, and names both beside a note', async () => {
    const s = scanScene();
    const a = s.open(gridScan('zone31.las', [400_000, 4_600_000, 80], UTM31));
    s.saveView([5, 5, 60], [5, 5, 2]);
    const [x, y, z] = await open(s);
    s.remove(a);
    expect((await siteKml(s)).status).toEqual({ ready: false, reason: expect.stringContaining(reason) });
    s.annotate.add({ title: 'Crack', type: 'issue', localPosition: { x, y, z } });
    const kml = await siteKml(s);
    expect(kml.names).toEqual(['Crack']);
    expect(kml.said).toEqual([`1 saved view left out of the KML: made on another scan; open that scan alone to export it. ${left}`]);
  });
});

describe('the site KML of a scan whose outline has a place', () => {
  it('holds it and says nothing about it', async () => {
    const s = scanScene();
    s.open(gridScan('first.las', [500_000, 4_500_000, 100], UTM33));
    const kml = await siteKml(s);
    expect(kml).toMatchObject({ status: { ready: true, reason: '' }, names: ['Scan bounding rectangle'], said: [], refused: [] });
    expect(kml.about).not.toContain('left out');
  });

  it('gives the reasons of the extent, the coordinate system and the up axis before that of the outline', async () => {
    const s = scanScene();
    await withRowOfZeros(s);
    const reasonWith = async (over: Parameters<typeof siteKml>[1]) => (await siteKml(s, over)).status.reason;
    expect(await reasonWith({ crsCurrent: () => null, scanExtent: () => null })).toBe('The scan has no measured extent to place yet.');
    expect(await reasonWith({ crsCurrent: () => null })).toBe('KML needs a georeferenced scan (it places features on a lat/lon map).');
    const extent = { minX: 0, minY: 0, maxX: 9, maxY: 9 };
    expect(await reasonWith({ upAxis: () => 'y', scanExtent: () => ({ extent, basis: 'the resident points', upAxis: 'y' }) })).toContain('using its height as a northing');
  });
});
