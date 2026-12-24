/**
 * What the tile index dialog says about a tile, and where it draws the
 * rectangles. The controls are driven in tests/e2e/tileIndex.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { tileBoxes, tileFacts } from '../src/ui/tileIndexDialog';
import type { TileHeader, TileRow } from '../src/io/vpcTiles';
import type { VpcDeclared, VpcTile } from '../src/io/vpc';

const NONE: VpcDeclared = { count: null, bounds: null, epsg: null, wkt: null, footprint: null, notes: [] };
const header = (min: TileHeader['min'], max: TileHeader['max']): TileHeader =>
  ({ count: 1200, min, max, scale: [0.01, 0.01, 0.001], compressed: true, versionMinor: 4, pointFormat: 6, crs: null, size: 1, lastModified: 1 });
const row = (id: string, h: TileHeader | null, over: Partial<TileRow<File>> = {}, tile: Partial<VpcTile> = {}): TileRow<File> => ({
  tile: { id, title: null, asset: { kind: 'path', path: `${id}.laz` }, declared: NONE, ...tile },
  status: h ? 'ready' : 'missing', file: null, linkedBy: null, header: h, frame: h ? 0 : null, notes: [], sameFileAs: null, ...over,
});

describe('tileFacts', () => {
  it('labels header figures and index figures apart', () => {
    const facts = tileFacts(row('a', header([1, 2, 3], [4, 5, 6]), { file: { name: 'a.laz' } as File, linkedBy: 'user', sameFileAs: 'b' }, {
      declared: { ...NONE, count: 1300, epsg: 32613, bounds: { min: [1, 2, null], max: [4, 5, null] }, footprint: [-105, 40, -104, 41] },
    }));
    expect(facts).toEqual([
      ['State', 'Ready'], ['Reference', 'a.laz'], ['File', 'a.laz (linked by hand)'],
      ['Points, header', '1,200'], ['Bounds, header', '1.00, 2.00, 3.000 to 4.00, 5.00, 6.000 (unit not named)'], ['Coordinate system, header', 'Not named'], ['Format', 'LAZ 1.4, point format 6'],
      ['Points, index', '1,300'], ['Bounds, index', '1.00, 2.00 to 4.00, 5.00 (metres)'], ['Coordinate system, index', 'EPSG:32613'],
      ['Map footprint, index', '-105.000000, 40.000000, -104.000000, 41.000000 (degrees; west, south, east, north; not compared with the header)'],
      ['Same file as', 'b; counted once'],
    ]);
  });

  it('shows both systems when the index gives a code and a definition', () => {
    const facts = tileFacts(row('a', null, {}, { declared: { ...NONE, epsg: 32618, wkt: 'PROJCRS["WGS 84 / UTM zone 17N",ID["EPSG",32617]]' } }));
    expect(facts.at(-1)).toEqual(['Coordinate system, index', 'EPSG:32618; definition: WGS 84 / UTM zone 17N']);
  });

  it('writes a coordinate too large for the ground in short form', () => {
    expect(Object.fromEntries(tileFacts(row('a', header([-1.2e308, 0, 0], [1.2e308, 1, 1]))))['Bounds, header']).toBe('-1.2e+308, 0.00, 0.000 to 1.2e+308, 1.00, 1.000 (unit not named)');
  });

  it('marks hidden characters in text from the index, and gives no refused reference', () => {
    const facts = tileFacts(row('a', null, { status: 'rejected' }, { title: 'north\u202egpj', asset: { kind: 'refused', code: 'x', detail: 'y' } }));
    expect(facts).toEqual([['State', 'Reference refused'], ['Title', 'north\ufffdgpj']]);
  });
});

describe('tileBoxes', () => {
  it('keeps proportions and puts north at the top', () => {
    const got = tileBoxes([row('south', header([0, 0, 0], [100, 100, 1])), row('north', header([0, 100, 0], [100, 200, 1]))]);
    expect([got.width, got.height, got.enlarged]).toEqual([500, 1000, false]);
    expect(got.boxes).toEqual([{ id: 'south', x: 0, y: 500, w: 500, h: 500 }, { id: 'north', x: 0, y: 0, w: 500, h: 500 }]);
  });

  it('draws small tiles above large ones, at a size that can be selected', () => {
    const got = tileBoxes([row('dot', header([50, 50, 0], [50, 50, 0])), row('all', header([0, 0, 0], [1000, 1000, 1]))]);
    expect(got.boxes.map((b) => b.id)).toEqual(['all', 'dot']);
    expect(got.boxes[1]).toEqual({ id: 'dot', x: 46, y: 946, w: 8, h: 8 });
    expect(got.enlarged).toBe(true);
  });

  it('draws every tile when one header states bounds past the range of a difference', () => {
    const near = header([0, 0, 0], [10, 10, 1]);
    for (const huge of [header([-1.2e308, 0, 0], [1.2e308, 10, 1]), header([0, -1.7e308, 0], [10, 1.7e308, 1]), header([-1.7e308, -1.7e308, 0], [1.7e308, 1.7e308, 1])]) {
      const got = tileBoxes([row('h', huge), row('n', near), row('m', near)]);
      expect(got.boxes.map((b) => b.id)).toEqual(['h', 'n', 'm']);
      for (const v of [got.width, got.height, ...got.boxes.flatMap((b) => [b.x, b.y, b.w, b.h])]) expect(Number.isFinite(v)).toBe(true);
      expect(Math.max(got.boxes[0]!.w, got.boxes[0]!.h)).toBeCloseTo(1000, 6);
      expect([got.boxes[1]!.w, got.boxes[1]!.h]).toEqual([8, 8]);
    }
  });

  it('draws one point, and nothing without a header', () => {
    const one = tileBoxes([row('p', header([5, 5, 5], [5, 5, 5]))]);
    expect(one.boxes).toHaveLength(1);
    for (const v of Object.values(one.boxes[0]!).slice(1)) expect(Number.isFinite(v)).toBe(true);
    expect(tileBoxes([row('gone', null)]).boxes).toEqual([]);
  });
});
