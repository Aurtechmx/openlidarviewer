/**
 * footprintCellSize.test.ts: the area of a building footprint candidate counts
 * whole grid cells. The line of a candidate and the accepted GeoJSON state the
 * side of a cell beside it. The scans are read from LAS bytes, resolved by the
 * CRS service and shown by the surface the Analyse panel mounts.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { lonLatMapContext } from '../src/export/lonLatMapper';
import { CrsService } from '../src/geo/CrsService';
import { resolvedHorizontalUnitToMetres } from '../src/geo/SpatialContext';
import { loadLas } from '../src/io/loadLas';
import { mountFeatureCandidates } from '../src/ui/featureCandidatesMount';
import { memoryPort } from './helpers/crsTestKit';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { placedLas, type GeoKeyList } from './helpers/placedLas';

const written = vi.hoisted(() => [] as Blob[]);
vi.mock('../src/io/download', async (orig) => ({ ...(await orig<object>()), triggerDownload: (blob: Blob) => { written.push(blob); } }));

beforeAll(() => { installLiveFakeDom(); });
beforeEach(() => { written.length = 0; });

const keys = (epsg: number, unit: number): GeoKeyList => [[1024, 1], [3072, epsg], [3076, unit]];

/** The points of square roofs, one every half unit, from the corners given. */
function roofs(corners: readonly (readonly [number, number])[], side: number): [number, number, number][] {
  const n = side * 2 + 1;
  return corners.flatMap(([x, y]) => Array.from({ length: n * n }, (_, i): [number, number, number] => [x + (i % n) * 0.5, y + Math.floor(i / n) * 0.5, 1505.25]));
}
/**
 * 25 roofs of 12 by 12, 40 apart: 15,625 points over 172 by 172, so a mean
 * spacing of 1.376 and cells of 6.88. A roof touches 2 or 3 cells each way.
 */
const houses = (x: number, y: number) => roofs(Array.from({ length: 25 }, (_, i) => [x + (i % 5) * 40, y + Math.floor(i / 5) * 40] as const), 12);

/** Extract, accept and export the candidates of a scan whose points are all of class 6. */
async function reviewed(points: readonly [number, number, number][], record: GeoKeyList) {
  const bytes = placedLas(points, { keys: record });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Point format 3 holds the class at byte 15 of a record.
  for (let i = 0; i < points.length; i++) bytes[view.getUint32(96, true) + i * view.getUint16(105, true) + 15] = 6;
  const cloud = await loadLas(bytes.buffer as ArrayBuffer, 'las', 'houses.las');
  const service = new CrsService(memoryPort());
  service.resolveForScan({ name: 'houses.las', detected: cloud.metadata?.crs ?? undefined, source: 'las-vlr' });
  const map = lonLatMapContext(service.current(), cloud.origin);
  const [launcherHost, reviewHost] = [new FakeEl('div'), new FakeEl('div')];
  mountFeatureCandidates({
    cloud,
    unitToMetres: resolvedHorizontalUnitToMetres(service.context(), null),
    crsLabel: service.current()!.name, upAxis: 'z', toLonLat: map.localToLonLat ?? null, lonLatRefusal: map.lonLatRefusal ?? null,
    launcherHost: launcherHost as unknown as HTMLElement, reviewHost: reviewHost as unknown as HTMLElement, onLaunch: () => {},
  });
  const press = (root: FakeEl, label: string): void => { for (const e of root.findAll((x) => x.tagName === 'button' && x.ownText === label)) e.fire('click'); };
  press(launcherHost, 'Extract candidates');
  press(reviewHost, 'Accept');
  press(reviewHost, 'Export accepted (GeoJSON)');
  const file = written.length ? JSON.parse(await written[0]!.text()) as { metadata: { note: string }; features: { properties: Record<string, unknown> }[] } : null;
  return { file, text: reviewHost.textContent, lines: reviewHost.findAll((e) => e.hasClass('olv-feature-measure')).map((e) => e.ownText) };
}

const tally = (values: readonly string[]): Record<string, number> => values.reduce<Record<string, number>>((t, v) => ({ ...t, [v]: (t[v] ?? 0) + 1 }), {});
const COUNTS = 'The area counts whole grid cells, so it can be far from the true area when a region is only a few cells wide.';
const NOTE_CELLS = 'An area counts whole grid cells, so it can be far from the true area when a footprint is only a few cells wide; '
  + 'cellSizeSource is the side of a cell in source units and cellSizeM, where the unit is known, in metres.';

describe('the area of a footprint candidate and the cells it counts', () => {
  it('metres: the line and the file give the side of a cell', async () => {
    const { file, lines, text } = await reviewed(houses(457_632, 4_483_374), keys(32612, 9001));
    expect(tally(lines)).toEqual({ 'Area 426.01 m² in 9 cells of 6.88 m': 16, 'Area 284.01 m² in 6 cells of 6.88 m': 8, 'Area 189.34 m² in 4 cells of 6.88 m': 1 });
    expect(text).toContain(COUNTS);
    expect(file!.features).toHaveLength(25);
    expect(file!.features[0]!.properties).toMatchObject({ areaSource: 426.01, areaM2: 426.01 });
    for (const f of file!.features) expect(f.properties).toMatchObject({ cellSizeSource: 6.88, cellSizeM: 6.88 });
    expect(file!.metadata.note).toContain(NOTE_CELLS);
  });

  it('US survey feet: the line gives metres', async () => {
    const { lines } = await reviewed(houses(1_500_000, 7_400_000), keys(3566, 9003));
    expect(tally(lines)).toEqual({ 'Area 39.58 m² in 9 cells of 2.10 m': 16, 'Area 26.39 m² in 6 cells of 2.10 m': 8, 'Area 17.59 m² in 4 cells of 2.10 m': 1 });
  });

  it('a grid whose metres are not ground metres: the line and the file give source units', async () => {
    const { file, lines } = await reviewed(houses(-12_412_000, 4_938_000), keys(3857, 9001));
    expect(lines[0]).toBe('Area 426.01 (square source units) in 9 cells of 6.88 (source units)');
    expect(file!.features[0]!.properties).toMatchObject({ areaSource: 426.01, cellSizeSource: 6.88 });
    expect(file!.features[0]!.properties).not.toHaveProperty('areaM2');
    expect(file!.features[0]!.properties).not.toHaveProperty('cellSizeM');
    expect(file!.metadata.note).toContain(NOTE_CELLS);
  });

  it('a candidate of one cell reads as one cell', async () => {
    const { lines } = await reviewed([...roofs([[457_632, 4_483_374]], 12), [457_732.5, 4_483_474.5, 1505]], keys(32612, 9001));
    expect(lines.at(-1)).toBe('Area 403.36 m² in 1 cell of 20.08 m');
  });
});
