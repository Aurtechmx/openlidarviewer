/**
 * The drawing of a searched area and its tiles as numbers and paths: holes and
 * parts, tiles known only by their extent, where no tile lies, a bound on what
 * is drawn, and a hit test that reads the outlines as stated.
 */
import { describe, expect, test } from 'vitest';
import { surveyArea, type SurveyArea, type SurveyMatch } from '../src/io/catalog/surveyAreaSearch';
import { drawingText, MAX_DRAWN_TILES, MAX_DRAWN_VERTICES, surveyDrawing, type SurveyDrawing } from '../src/io/catalog/surveyDrawing';

type P = readonly [number, number];
const rect = (w: number, s: number, e: number, n: number): P[] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
/** A square of 0.1 degrees on the equator, so a degree is as long both ways. */
const area = (ring: readonly P[] = rect(0, 0, 0.1, 0.1).slice(0, 4)): SurveyArea => surveyArea('Field', ring) as SurveyArea;
function tile(id: string, footprint: P[][][] | null, bbox?: [number, number, number, number], relation?: SurveyMatch['relation']): SurveyMatch {
  const all = (footprint ?? []).flat(2);
  const box = bbox ?? [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
  return {
    item: { id, source: 'copc', assetUrl: 'https://x.test/a', bbox: box as [number, number, number, number], ...(footprint ? { footprint } : {}) },
    relation: relation ?? (footprint ? 'meets' : 'unconfirmed'), why: null, acquired: { kind: 'absent' },
  } as SurveyMatch;
}
/** The rings of a path, as numbers. */
const rings = (d: string): number[][][] => d.split('Z').filter(Boolean).map((r) => r.replace('M', '').split('L').map((p) => p.split(' ').map(Number)));
/** Where a place in degrees falls in the drawing. */
const at = (d: SurveyDrawing, lon: number, lat: number): readonly number[] => d.at(...d.place(lon, lat));

describe('what is drawn', () => {
  test('the area with north up, and one shape per tile in the order of the list', () => {
    const d = surveyDrawing(area(), [tile('a', [[rect(0, 0, 0.05, 0.1)]]), tile('b', [[rect(0.05, 0, 0.1, 0.1)]])]);
    const [outline] = rings(d.outline);
    const ys = outline!.map((p) => p[1]!), xs = outline!.map((p) => p[0]!);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(Math.max(...ys) - Math.min(...ys), 0);
    expect(d.place(0, 0.1)[1]).toBeLessThan(d.place(0, 0)[1]);
    expect(d.tiles).toHaveLength(2);
    expect(d.place(0.02, 0.05)[0]).toBeLessThan(d.place(0.08, 0.05)[0]);
    expect(d.tiles.map((t) => t.extentOnly)).toEqual([false, false]);
  });

  test('a degree of longitude is drawn shorter away from the equator', () => {
    const d = surveyDrawing(area([[0, 60], [0.1, 60], [0.1, 60.1], [0, 60.1]]), []);
    const [x0, y0] = d.place(0, 60), [x1, y1] = d.place(0.1, 60.1);
    expect((x1 - x0) / (y0 - y1)).toBeCloseTo(0.5, 2);
  });

  test('a hole is a ring of the same path, and each part is a path of its own', () => {
    const holed = [rect(0, 0, 0.1, 0.1), rect(0.03, 0.03, 0.06, 0.06)];
    const d = surveyDrawing(area(), [tile('holed', [holed]), tile('parts', [[rect(0, 0, 0.02, 0.02)], [rect(0.08, 0.08, 0.1, 0.1)]])]);
    expect(d.tiles[0]!.paths).toHaveLength(1);
    expect(rings(d.tiles[0]!.paths[0]!)).toHaveLength(2);
    expect(d.tiles[1]!.paths).toHaveLength(2);
    expect(at(d, 0.045, 0.045)).toEqual([]);
    expect(at(d, 0.02, 0.05)).toEqual([0]);
    expect(at(d, 0.09, 0.09)).toEqual([0, 1]);
  });

  test('a tile without a usable outline is drawn by its extent and marked so', () => {
    const crossing = [rect(0, 0, 0.1, 0.1).map(([x, y], i) => (i === 1 ? [0.05, 0.2] : [x, y]) as P)];
    const d = surveyDrawing(area(), [
      tile('none', null, [0, 0, 0.05, 0.05]), tile('bad', [crossing], [0, 0, 0.1, 0.2], 'unconfirmed'), tile('wraps', null, [179, 0, 0.05, 0.05]),
    ]);
    expect(d.tiles.map((t) => t.extentOnly)).toEqual([true, true, true]);
    expect(rings(d.tiles[0]!.paths[0]!)[0]).toHaveLength(4);
    expect(at(d, 0.02, 0.02)).toEqual([0, 1, 2]);
    expect(at(d, 0.08, 0.02)).toEqual([1]);
  });

  test('a tile far larger than the area keeps the drawing on the area', () => {
    const d = surveyDrawing(area(), [tile('state', [[rect(-40, -40, 40, 40), rect(0.02, 0.02, 0.05, 0.05)]])]);
    const [x0] = d.place(0, 0), [x1] = d.place(0.1, 0);
    expect(x1 - x0).toBeGreaterThan(d.width / 4);
    for (const p of rings(d.tiles[0]!.paths[0]!).flat(2)) expect(Math.abs(p)).toBeLessThan(5000);
    // Its hole is where the area has no tile.
    expect(d.gaps).toEqual(['west', 'middle', 'south-west', 'south']);
    expect(at(d, 0.03, 0.03)).toEqual([]);
    expect(at(d, 0.08, 0.08)).toEqual([0]);
  });
});

describe('where no listed tile lies', () => {
  test('is named by its place in the area', () => {
    const d = surveyDrawing(area(), [tile('west', [[rect(-0.01, -0.01, 0.067, 0.11)]])]);
    expect(d.gaps).toEqual(['north-east', 'east', 'south-east']);
    expect(d.unsure).toEqual([]);
    expect(surveyDrawing(area(), [tile('ring', [[rect(0, 0, 0.1, 0.1), rect(0.04, 0.04, 0.06, 0.06)]])]).gaps).toEqual(['middle']);
  });

  test('is not reported when the tiles cover the area, with a shared edge or an overlap', () => {
    const slope = (x: number, i: number): P => [0.05 + 0.01 * Math.sin(i), x];
    const edge = Array.from({ length: 60 }, (_, i) => slope(-0.01 + (i * 0.12) / 59, i));
    const west: P[] = [[-0.01, 0.11], [-0.01, -0.01], ...edge, [-0.01, 0.11]];
    const east: P[] = [...edge, [0.11, 0.11], [0.11, -0.01], edge[0]!];
    const d = surveyDrawing(area(), [tile('w', [[west]]), tile('e', [[east]])]);
    expect(d.gaps).toEqual([]);
    expect(d.checked).toBeGreaterThan(200);
  });

  test('is reported beside a sliver of a tile, which is drawn as a line', () => {
    const d = surveyDrawing(area(), [tile('sliver', [[[[0, 0], [0.1, 0.1], [0.1, 0.10002], [0, 0.00002], [0, 0]]]])]);
    expect(rings(d.tiles[0]!.paths[0]!)[0]).toHaveLength(2);
    expect(d.gaps).toEqual(expect.arrayContaining(['north-west', 'south-east']));
  });

  test('is not reported where a part too small to draw lies', () => {
    // One tile of many specks, each about a drawing unit wide, that together cover the middle of the area.
    const specks: P[][][] = [];
    for (let i = 0; i < 160; i++) for (let j = 0; j < 160; j++) specks.push([rect(0.04 + i * 0.000125, 0.04 + j * 0.000125, 0.04 + (i + 1) * 0.000125, 0.04 + (j + 1) * 0.000125)]);
    const d = surveyDrawing(area(), [tile('specks', specks, [0.04, 0.04, 0.06, 0.06]), tile('ring', [[rect(0, 0, 0.1, 0.1), rect(0.04, 0.04, 0.06, 0.06)]])]);
    expect(d.simplified).toBe(true);
    expect(d.gaps).toEqual([]);
  });

  test('is reported between detailed outlines that are drawn coarser', () => {
    // Two tiles 0.004 degrees apart, a twenty-fifth of the area, beside tiles whose detail makes every outline coarse.
    const side = (x: number): P[] => Array.from({ length: 2000 }, (_, i): P => [x + (i % 2) * 1e-7, -0.001 + (0.102 * i) / 1999]);
    const strip = (x: number, far: number): P[] => { const s = side(x); return [...s, [far, 0.101], [far, -0.001], s[0]!]; };
    const round = Array.from({ length: 2000 }, (_, i): P => { const t = (i / 2000) * 2 * Math.PI, r = i % 2 ? 0.019 : 0.015; return [0.02 + r * Math.cos(t), 0.05 + r * Math.sin(t)]; });
    const detailed = Array.from({ length: 12 }, (_, i) => tile(`r${i}`, [[[...round, round[0]!]]]));
    const apart = (gap: number): SurveyDrawing => surveyDrawing(area(), [tile('w', [[strip(0.05 - gap / 2, -0.01)]]), tile('e', [[strip(0.05 + gap / 2, 0.11)]]), ...detailed]);
    const d = apart(0.004);
    expect(d.step).toBeGreaterThan(1);
    expect(d.gaps).toEqual(['north', 'middle', 'south']);
    expect(drawingText(d, true)).toContain('Detailed outlines are drawn with fewer vertices, so the hatching can leave out a narrow gap.');
    expect(apart(0).gaps).toEqual([]);
  });

  test('is reported for each part that holds a gap, however many tile edges run through it', () => {
    // A comb of tiles: every tooth and every space is 0.0033 degrees wide.
    const comb = Array.from({ length: 16 }, (_, i) => tile(`c${i}`, [[rect(i * 0.0066, -0.01, i * 0.0066 + 0.0033, 0.11)]]));
    expect(surveyDrawing(area(), comb).gaps).toEqual(['north-west', 'north', 'north-east', 'west', 'middle', 'east', 'south-west', 'south', 'south-east']);
    const narrow = surveyDrawing(area(), [tile('w', [[rect(-0.01, -0.01, 0.05140625, 0.11)]]), tile('e', [[rect(0.05171875, -0.01, 0.11, 0.11)]])]);
    expect(narrow.gaps).toEqual(['north', 'middle', 'south']);
  });

  test('keeps places that only an extent reaches apart', () => {
    const d = surveyDrawing(area(), [tile('west', [[rect(0, 0, 0.05, 0.1)]]), tile('east', null, [0.05, 0, 0.1, 0.05])]);
    expect(d.unsure).toContain('south-east');
    expect(d.gaps).toContain('north-east');
    expect(d.gaps).not.toContain('south-east');
  });

  test('a corridor is checked at enough places', () => {
    const thin: P[] = [[0, 0], [0.1, 0.1], [0.1, 0.103], [0, 0.003]];
    const d = surveyDrawing(area(thin), [tile('low', [[rect(0, 0, 0.1, 0.05)]])]);
    expect(d.checked).toBeGreaterThan(100);
    expect(d.gaps).toContain('north-east');
    expect(d.gaps).not.toContain('south-west');
  });
});

describe('many tiles and very detailed outlines', () => {
  /** A ring of `n` vertices round a centre, with a small wave. */
  const wavy = (n: number, cx: number, cy: number, r: number): P[] => {
    const ring = Array.from({ length: n }, (_, i): P => {
      const t = (i / n) * 2 * Math.PI, w = r * (1 + 0.02 * Math.sin(i));
      return [cx + w * Math.cos(t), cy + w * Math.sin(t)];
    });
    return [...ring, ring[0]!];
  };

  test('are drawn with a bounded number of vertices, and hit by their stated outlines', () => {
    const many = Array.from({ length: 400 }, (_, i) => tile(`t${i}`, [[wavy(2000, (i % 20) * 0.005, Math.floor(i / 20) * 0.005, 0.004)]]));
    const start = performance.now();
    const d = surveyDrawing(area(), many);
    expect(performance.now() - start).toBeLessThan(5000);
    const drawn = d.tiles.flatMap((t) => t.paths.flatMap((p) => rings(p).flat())).length;
    expect(drawn).toBeLessThanOrEqual(MAX_DRAWN_VERTICES);
    expect(drawn).toBeGreaterThan(400 * 3);
    expect(d.simplified).toBe(true);
    // Just inside and just outside the first tile's stated outline, closer than the drawing can show.
    const [x, y] = many[21]!.item.footprint![0]![0]![250]!;
    const c = [0.005, 0.005] as const;
    const along = (f: number): readonly number[] => at(d, c[0] + (x - c[0]) * f, c[1] + (y - c[1]) * f);
    expect(along(0.9999)).toContain(21);
    expect(along(1.0001)).not.toContain(21);
  });

  test('past the number of tiles drawn, the rest are counted and no gap is claimed', () => {
    const many = Array.from({ length: MAX_DRAWN_TILES + 5 }, (_, i) => tile(`t${i}`, [[rect(0, 0, 0.01, 0.01)]]));
    const d = surveyDrawing(area(), many);
    expect(d.tiles).toHaveLength(MAX_DRAWN_TILES);
    expect(d.left).toBe(5);
    expect(d.gaps).toEqual([]);
    expect(drawingText(d, true)).toContain('5 more tiles are listed and not drawn, so places without a tile are not marked.');
  });

  test('few plain tiles are drawn as they are', () => {
    const d = surveyDrawing(area(), [tile('a', [[rect(0, 0, 0.05, 0.1)]])]);
    expect(d.simplified).toBe(false);
    expect(d.left).toBe(0);
    expect(rings(d.tiles[0]!.paths[0]!)[0]).toHaveLength(4);
  });
});

describe('the description', () => {
  const west = tile('west', [[rect(0, 0, 0.05, 0.1)]]);
  test('says where no tile lies, what an extent is worth, and nothing about points', () => {
    const text = drawingText(surveyDrawing(area(), [west, tile('east', null, [0.05, 0, 0.1, 0.05])]), true);
    expect(text).toMatch(/^The searched area and 2 listed tiles, north up\./);
    expect(text).toMatch(/No listed tile lies over parts of the area: .*north-east/);
    expect(text).toMatch(/Only the extent of a tile reaches parts of the area: .*south-east.*, and a tile can be smaller than its extent\./);
    expect(text).toContain('Outlines do not show where a tile has points.');
    expect(text).not.toMatch(/did not finish|%/);
  });
  test('without a gap found, says how many places were checked', () => {
    const text = drawingText(surveyDrawing(area(), [tile('all', [[rect(0, 0, 0.1, 0.1)]])]), true);
    expect(text).toMatch(/^The searched area and 1 listed tile, north up\. No gap between the tiles was found at [\d,]+ places checked in the area\. A smaller gap can be missed\./);
  });
  test('after an incomplete search, says a tile can be missing', () => {
    expect(drawingText(surveyDrawing(area(), [west]), false)).toContain('The search did not finish, so a tile can be missing from the drawing.');
  });
});
