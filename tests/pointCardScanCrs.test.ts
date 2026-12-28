/**
 * pointCardScanCrs.test.ts: the Point card, its copied text, the probe and the
 * corner readout give a point in the coordinate system, the unit and the origin
 * of the scan it is on, whichever scan is active.
 *
 * The scans are open in the app's own viewer. A click and a hover run the ray,
 * the pick over the drawn points, the point record and the readouts.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';
import { COLORADO_FT, gridScan, scanScene, UTM31, UTM33, WGS84, type ScanScene, type StoredSystems } from './support/scanScene';

const copied: string[] = [];
beforeAll(() => {
  installFakeDom({ ns: true, textarea: true });
  (globalThis as { window?: unknown }).window = {
    addEventListener: () => {}, removeEventListener: () => {}, setTimeout: () => 0, clearTimeout: () => {}, innerWidth: 1000, innerHeight: 1000,
  };
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t: string) => { copied.push(t); } } }, configurable: true });
});
beforeEach(() => { copied.length = 0; });

/** A return past the edge of metres.las, so no other scan has a point under the click. */
const FAR = 21 * 20 + 20;
const feet = (): PointCloud => gridScan('feet.las', [3_000_000, 1_500_000, 5000], COLORADO_FT);
const degrees = (): PointCloud => gridScan('degrees.las', [15, 40.6, 100], WGS84, 0.00001);
const zone31 = (): PointCloud => gridScan('zone31.las', [400_000, 4_600_000, 80], UTM31);
const unnamed = (): PointCloud => gridScan('unnamed.las', [700, 800, 10]);
const metres = (): PointCloud => gridScan('metres.las', [500_000, 4_500_000, 100], UTM33, 1, 15);

/** Press Copy on the open card and give the copied text back. */
async function copyText(s: ScanScene): Promise<string> {
  (s.inspect.card as unknown as FakeEl).querySelector('.olv-inspect-copy')!.click();
  await new Promise((r) => setTimeout(r, 0));
  return copied.at(-1)!;
}
/** Everything the app says of the return `i` of the scan `id`: on the card, copied, beside the cursor, in the corner and on an exported picture. */
async function readings(s: ScanScene, id: string, i: number) {
  s.inspectAt(s.drawn(id, i));
  const card = s.card();
  const text = await copyText(s);
  const picture = s.inspect.selectionForExport()!;
  s.hoverAt(s.drawn(id, i));
  const probed = s.probe.activeProbeForExport()!;
  return {
    card, text, probe: s.probeText(), corner: s.cornerText(),
    exported: { labels: picture.labels, distance: picture.distanceText, probe: probed.labels },
  };
}

describe('a point of a scan that is not the active one', () => {
  const expected: Record<string, { groups: string[]; rows: Record<string, string>; probe: string; corner: string }> = {
    'feet.las': {
      groups: ['World (NAD83(2011) / Colorado North (ftUS))', 'Attributes'],
      rows: { Easting: '3000020.25 ft', Northing: '1500020.25 ft', Elevation: '5002.25 ft', X: '20.250 ft', Y: '20.250 ft', Z: '2.250 ft' },
      probe: 'Easting 3000020.250 ft Northing 1500020.250 ft Elevation 5002.250 ft',
      corner: 'Easting 3,000,020.25 ft Northing 1,500,020.25 ft Elevation 5,002.25 ft EPSG:6430 georeferenced',
    },
    'degrees.las': {
      groups: ['World (geographic)', 'UTM (zone 33N)', 'Attributes'],
      rows: {
        Longitude: '15.2502°', Latitude: '40.8502°', 'Height (datum unknown)': '100.25 m',
        Easting: '521089.781 m', Northing: '4522158.177 m', X: '0.2502000°', Y: '0.8502000°', Z: '0.250 m',
      },
      probe: 'Longitude 15.2502000° Latitude 40.8502000° Height (datum unknown) 100.250 m',
      corner: 'Longitude 15.250200° Latitude 40.850200° Height (datum unknown) 100.25 m EPSG:4326 georeferenced',
    },
    'zone31.las': {
      groups: ['World (WGS 84 / UTM zone 31N)', 'Geographic (WGS 84)', 'Attributes'],
      rows: {
        Easting: '400020.25 m', Northing: '4600020.25 m', 'Height (datum unknown)': '82.25 m',
        Latitude: '41.5455986°', Longitude: '1.8012731°', X: '20.250 m', Y: '20.250 m', Z: '2.250 m',
      },
      probe: 'Easting 400020.250 m Northing 4600020.250 m Height (datum unknown) 82.250 m',
      corner: 'Easting 400,020.25 m Northing 4,600,020.25 m Height (datum unknown) 82.25 m EPSG:32631 georeferenced',
    },
    'unnamed.las': {
      groups: ['World', 'Attributes'],
      rows: { X: '20.250', Y: '20.250', Z: '2.250' },
      probe: 'X 720.250 Y 820.250 Z 12.250',
      corner: 'X 720.25 Y 820.25 Z 12.25 CRS unknown frame unresolved',
    },
  };

  it.each([feet, degrees, zone31, unnamed])('reads as it does with its scan open alone: %o', async (make) => {
    const s = scanScene();
    const cloud = make();
    const id = s.open(cloud);
    const alone = await readings(s, id, FAR);
    const want = expected[cloud.name]!;
    expect(alone.card).toMatchObject({ title: `Point · ${cloud.name}`, groups: want.groups, rows: want.rows });
    expect([alone.probe, alone.corner]).toEqual([want.probe, want.corner]);

    s.open(metres());
    expect(await readings(s, id, FAR)).toEqual(alone);
    s.activate(id);
    expect(await readings(s, id, FAR)).toEqual(alone);
  });

  it('reads in metres on a metre scan while a scan in feet is active', async () => {
    const s = scanScene();
    const m = s.open(metres());
    const alone = await readings(s, m, 15 * 10 + 10);
    expect(alone.card!.rows).toMatchObject({ Easting: '500010.25 m', Northing: '4500010.25 m', 'Height (datum unknown)': '101.25 m', X: '10.250 m', Distance: '3 m' });
    s.open(feet());
    expect(await readings(s, m, 15 * 10 + 10)).toEqual(alone);
  });

  it('is copied with the system and the units of its scan', async () => {
    const s = scanScene();
    const f = s.open(feet());
    s.open(metres());
    s.inspectAt(s.drawn(f, FAR));
    expect((await copyText(s)).split('\n').slice(1, 7)).toEqual([
      'Layer: feet.las', `Index: ${FAR}`, 'CRS: NAD83(2011) / Colorado North (ftUS) (EPSG:6430)',
      'Easting: 3000020.25 ft', 'Northing: 1500020.25 ft', 'Elevation: 5002.25 ft',
    ]);
  });

  it('reads the same when a click pins the probed point', () => {
    const s = scanScene();
    const f = s.open(feet());
    s.open(metres());
    s.hoverAt(s.drawn(f, FAR));
    s.pressAt(s.drawn(f, FAR));
    expect(s.viewer.inspectMode).toBe(true);
    expect(s.card()).toMatchObject({ title: 'Point · feet.las', groups: expected['feet.las']!.groups, rows: expected['feet.las']!.rows });
  });

  it('reads its height along the up axis of its scan', () => {
    // A glTF file is Y-up: Y is the height, and X and Z lie flat.
    const mesh = new PointCloud({ positions: Float32Array.from([40.5, 7.5, 60.5]), origin: [0, 0, 0], sourceFormat: 'glb', name: 'model.glb' });
    const s = scanScene();
    const id = s.open(mesh);
    s.hoverAt(s.drawn(id, 0));
    const alone = s.cornerText();
    expect(alone).toBe('X 40.50 Z 60.50 Y 7.50 CRS unknown frame unresolved');
    s.open(metres());
    s.hoverAt(s.drawn(id, 0));
    expect(s.cornerText()).toBe(alone);
  });
});

describe('a scan streamed from disk beside a loaded one', () => {
  const ORIGIN: Vec3 = [3_000_000, 1_500_000, 5000];
  const POINT: Vec3 = [60.5, 70.5, 8.5];

  it('leaves a point of the loaded scan in its own system', async () => {
    const s = scanScene();
    const m = s.open(metres());
    const alone = await readings(s, m, 16 * 5);
    s.stream(ORIGIN, COLORADO_FT, [POINT]);
    expect(s.crs.current()?.epsg).toBe(32633);
    expect(await readings(s, m, 16 * 5)).toEqual(alone);
  });

  it('gives a streamed point in the system and from the origin of the stream', () => {
    const s = scanScene();
    s.open(feet());
    const m = s.open(metres());
    s.stream(ORIGIN, COLORADO_FT, [POINT]);
    const read = (): unknown => {
      s.inspectAt(POINT);
      const card = s.card();
      s.hoverAt(POINT);
      return { card, probe: s.probeText(), corner: s.cornerText() };
    };
    const streamed = read();
    expect(streamed).toMatchObject({
      card: {
        title: 'Point · stream.las', groups: ['World (NAD83(2011) / Colorado North (ftUS))', 'Attributes'],
        rows: { Easting: '3000060.5 ft', Northing: '1500070.5 ft', Elevation: '5008.5 ft', X: '60.500 ft', Y: '70.500 ft', Z: '8.500 ft' },
      },
      probe: 'Easting 3000060.500 ft Northing 1500070.500 ft Elevation 5008.500 ft',
      corner: 'Easting 3,000,060.50 ft Northing 1,500,070.50 ft Elevation 5,008.50 ft EPSG:6430 georeferenced',
    });
    s.activate(m);
    expect(s.crs.current()?.epsg).toBe(32633);
    expect(read()).toEqual(streamed);
  });

  it('gives a point streamed in degrees seven decimals beside a scan in metres', () => {
    const s = scanScene();
    const m = s.open(metres());
    const at: Vec3 = [0.2502134, 0.8502468, 0.25];
    s.stream([15, 40.6, 100], WGS84, [at]);
    s.activate(m);
    s.inspectAt(at);
    expect(s.card()).toMatchObject({ title: 'Point · stream.las', rows: { Longitude: '15.2502134°', Latitude: '41.4502468°' } });
  });
});

describe('an open card', () => {
  /** The systems of a browser where unnamed.las was given EPSG:32633 before. */
  function stored(): StoredSystems {
    const kept: StoredSystems = new Map();
    const s = scanScene(kept);
    s.checksum(s.open(unnamed()), 'd');
    s.setCrs(32633);
    return kept;
  }

  it('closes when its scan gets another system, and the next click shows that system', () => {
    const s = scanScene(stored());
    const u = s.open(unnamed());
    const m = s.open(metres());
    s.checksum(m, 'a');
    s.inspectAt(s.drawn(u, FAR));
    expect(s.card()).toMatchObject({ groups: ['World', 'Attributes'], rows: { X: '20.250' } });
    s.checksum(u, 'd');
    expect(s.active()).toBe(m);
    expect(s.card()).toBeNull();
    s.inspectAt(s.drawn(u, FAR));
    expect(s.card()).toMatchObject({ title: 'Point · unnamed.las', rows: { Easting: '720.25 m', Northing: '820.25 m', X: '20.250 m' } });
  });

  it('stays open when another scan gets another system', () => {
    const s = scanScene(stored());
    const u = s.open(unnamed());
    const m = s.open(gridScan('between.las', [500_000.5, 4_500_000.5, 100], UTM33));
    s.checksum(m, 'a');
    s.inspectAt(s.drawn(m, FAR));
    const card = s.card();
    expect(card!.title).toBe('Point · between.las');
    s.checksum(u, 'd');
    expect(s.card()).toEqual(card);
  });

  it('closes when the system of the one open scan is picked', () => {
    const s = scanScene();
    const u = s.open(unnamed());
    s.inspectAt(s.drawn(u, FAR));
    expect(s.card()).toMatchObject({ groups: ['World', 'Attributes'], rows: { X: '20.250', Y: '20.250', Z: '2.250', Distance: '3 render units' } });
    s.setCrs(32633);
    expect(s.card()).toBeNull();
    s.inspectAt(s.drawn(u, FAR));
    expect(s.card()).toMatchObject({ groups: ['World (EPSG:32633)', 'Attributes'], rows: { Easting: '720.25 m', Distance: '3 m' } });
  });

  it('closes when another scan is made active', () => {
    const s = scanScene();
    const f = s.open(feet());
    const m = s.open(metres());
    s.inspectAt(s.drawn(f, FAR));
    expect(s.card()).not.toBeNull();
    s.activate(f);
    expect(s.card()).toBeNull();
    s.activate(m);
    s.inspectAt(s.drawn(f, FAR));
    expect(s.card()!.groups[0]).toBe('World (NAD83(2011) / Colorado North (ftUS))');
  });
});

describe('two tiles in one frame', () => {
  const { verticalDatum: _datum, ...NO_DATUM } = UTM33;
  /** The second one 1000 m east and 500 m north. Without a vertical datum it keeps its own heights. */
  const tiles = [['verified', { ...UTM33, verticalEpsg: 5773 }, [1000, 500, 150]], ['horizontal-only', NO_DATUM, [1000, 500, 0]]] as const;

  it.each(tiles)('give a point the same coordinates, and local ones where it is drawn, whichever tile is active: %s', async (verdict, crs, offset) => {
    const s = scanScene();
    const a = s.open(gridScan('a.las', [500_000, 4_500_000, 100], crs));
    const b = s.open(gridScan('b.las', [501_000, 4_500_500, 250], crs));
    expect([s.viewer.cloudCompatibility(b), s.viewer.layerProjectOffset(b)]).toEqual([verdict, offset]);
    const placeOf = (id: string): Record<string, string> => Object.fromEntries(s.drawn(id, FAR).map((c, k) => ['XYZ'[k]!, `${c.toFixed(3)} m`]));
    expect(placeOf(b)).toEqual({ X: '1020.250 m', Y: '520.250 m', Z: verdict === 'verified' ? '152.250 m' : '2.250 m' });
    const whileB = [await readings(s, a, FAR), await readings(s, b, FAR)];
    expect(whileB.map((r) => r.card!.rows)).toMatchObject([
      { Easting: '500020.25 m', Northing: '4500020.25 m', ...placeOf(a) },
      { Easting: '501020.25 m', Northing: '4500520.25 m', ...placeOf(b) },
    ]);
    s.activate(a);
    expect([await readings(s, a, FAR), await readings(s, b, FAR)]).toEqual(whileB);
    // The tile that is left stays where it is drawn.
    s.activate(b);
    s.remove(a);
    expect(await readings(s, b, FAR)).toEqual(whileB[1]);
  });
});

describe('the cursor over a scan', () => {
  it('reads the system of the scan once, until a system changes', () => {
    const s = scanScene();
    const f = s.open(feet());
    s.open(metres());
    s.stream([3_000_000, 1_500_000, 5000], COLORADO_FT, [[60.5, 70.5, 8.5]]);
    const resolve = vi.spyOn(s.crs, 'resolveFor');
    for (let k = 0; k < 5; k++) { s.hoverAt(s.drawn(f, FAR)); s.hoverAt([60.5, 70.5, 8.5]); }
    expect(resolve.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('gives the changed system of a scan that is not active at the next move', () => {
    const kept: StoredSystems = new Map();
    const first = scanScene(kept);
    first.checksum(first.open(unnamed()), 'd');
    first.setCrs(32633);
    const s = scanScene(kept);
    const u = s.open(unnamed());
    s.checksum(s.open(metres()), 'a');
    const read = (): string => { s.hoverAt(s.drawn(u, FAR)); return s.probeText(); };
    expect(read()).toBe('X 720.250 Y 820.250 Z 12.250');
    s.checksum(u, 'd');
    expect(read()).toBe('Easting 720.250 m Northing 820.250 m Height (datum unknown) 12.250 m');
  });

  it('gives the system picked for a streamed scan at the next move', () => {
    const s = scanScene();
    s.stream([3_000_000, 1_500_000, 5000], null, [[60.5, 70.5, 8.5]]);
    const read = (): string => { s.hoverAt([60.5, 70.5, 8.5]); return s.probeText(); };
    expect(read()).toBe('X 3000060.500 Y 1500070.500 Z 5008.500');
    s.setCrs(6430);
    expect(read()).toBe('Easting 3000060.500 ft Northing 1500070.500 ft Height (datum unknown) 5008.500 ft');
  });
});

it('the app hands the viewer the frame of each scan', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  expect(main).toContain('viewer.setPickFrames(makePickFrames(viewer, crsService));');
});
