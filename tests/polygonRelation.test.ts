/**
 * The exact relation of two polygons, against pairs whose relation was worked
 * out in fractions by another method (tests/fixtures/polygon-relation).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { MAX_POLYGON_VERTICES, planePolygon, relatePolygons, type PlanePolygon, type PlaneRing, type PolygonRelation } from '../src/geo/polygonRelation';

interface Case { readonly name: string; readonly a: PlaneRing[]; readonly b: PlaneRing[]; readonly relation: PolygonRelation }
const CASES = JSON.parse(readFileSync(new URL('./fixtures/polygon-relation/cases.json', import.meta.url), 'utf8')) as Case[];

const poly = (rings: readonly PlaneRing[]): PlanePolygon => {
  const p = planePolygon(rings);
  if ('problem' in p) throw new Error(p.problem);
  return p;
};
const problem = (rings: readonly PlaneRing[]): string | null => {
  const p = planePolygon(rings);
  return 'problem' in p ? p.problem : null;
};
const sq = (x0: number, y0: number, x1: number, y1: number): PlaneRing => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const reversed = (rings: readonly PlaneRing[]): PlaneRing[] => rings.map((r) => [...r].reverse());

describe('relatePolygons', () => {
  test('the reference holds every kind of answer', () => {
    expect(CASES).toHaveLength(544);
    for (const kind of ['overlap', 'touch', 'apart']) expect(CASES.filter((c) => c.relation === kind).length).toBeGreaterThan(50);
  });

  test('agrees with the reference on every pair, in either order and direction', () => {
    const wrong: string[] = [];
    for (const c of CASES) {
      const answers = [
        relatePolygons(poly(c.a), poly(c.b)), relatePolygons(poly(c.b), poly(c.a)),
        relatePolygons(poly(reversed(c.a)), poly(c.b)), relatePolygons(poly(c.a), poly(reversed(c.b))),
      ];
      if (answers.some((r) => r !== c.relation)) wrong.push(`${c.name}: ${answers.join(', ')}; expected ${c.relation}`);
    }
    expect(wrong).toEqual([]);
  });

  test('a repeated closing vertex changes nothing', () => {
    const closed = (r: PlaneRing): PlaneRing => [...r, r[0]!];
    for (const c of CASES.slice(0, 24)) expect(relatePolygons(poly(c.a.map(closed)), poly(c.b.map(closed))), c.name).toBe(c.relation);
  });

  test('a polygon crossed by a much finer one is compared at the finer places', () => {
    expect(relatePolygons(poly([sq(0, 0, 1, 1)]), poly([sq(1, 0, 1 + 2 ** -50, 1)]))).toBe('touch');
    expect(relatePolygons(poly([sq(0, 0, 1, 1)]), poly([sq(1 - 2 ** -50, 0, 2, 1)]))).toBe('overlap');
  });
});

describe('planePolygon', () => {
  test('refuses what is no simple polygon, with the reason', () => {
    expect(problem([])).toMatch(/fewer than three/);
    expect(problem([[[0, 0], [1, 1]]])).toMatch(/fewer than three/);
    expect(problem([[[0, 0], [1, 1], [1, 1], [0, 0]]])).toMatch(/fewer than three/);
    expect(problem([[[0, 0], [1, 1], [2, 2]]])).toMatch(/encloses no area/);
    expect(problem([[[0, 0], [4, 4], [4, 0], [0, 3]]])).toMatch(/crosses or touches itself/);
    expect(problem([[[0, 0], [4, 0], [2, 0], [2, 3]]])).toMatch(/runs back/);
    expect(problem([[[0, 0], [NaN, 0], [2, 3]]])).toMatch(/out of range/);
    expect(problem([[[0, 0], [2e9, 0], [2, 3]]])).toMatch(/out of range/);
    expect(problem([[[1e-300, 0], [2, 0], [2, 3]]])).toMatch(/too close to zero/);
  });

  test('refuses holes that leave the outline, meet its edge along a line, or overlap', () => {
    const outer = sq(0, 0, 10, 10);
    expect(problem([outer, sq(8, 8, 12, 12)])).toMatch(/rings cross/);
    expect(problem([outer, sq(20, 20, 22, 22)])).toMatch(/not inside/);
    expect(problem([outer, sq(0, 2, 3, 4)])).toMatch(/not inside/);
    expect(problem([outer, sq(2, 2, 8, 8), sq(4, 4, 6, 6)])).toMatch(/overlap/);
    expect(problem([outer, sq(2, 2, 4, 4), sq(2, 2, 4, 4)])).toMatch(/overlap/);
  });

  test('takes holes that meet the outline or each other at a point', () => {
    expect(problem([sq(0, 0, 10, 10), [[0, 5], [3, 4], [3, 6]]])).toBeNull();
    expect(problem([sq(0, 0, 10, 10), sq(2, 2, 4, 4), sq(4, 4, 6, 6)])).toBeNull();
  });

  test('takes up to its vertex limit and no more', () => {
    const ring = (n: number): PlaneRing => Array.from({ length: n }, (_, i) => [Math.cos((2 * Math.PI * i) / n), Math.sin((2 * Math.PI * i) / n)] as const);
    expect(problem([ring(MAX_POLYGON_VERTICES + 1)])).toMatch(/more than 10,000 vertices/);
    const big = poly([ring(MAX_POLYGON_VERTICES)]);
    expect(relatePolygons(big, poly([sq(-0.1, -0.1, 0.1, 0.1)]))).toBe('overlap');
  });
});
