/**
 * contourCrossings.test.ts: which lines of a contour layer cross or touch.
 * The grid search is compared with a test of every segment pair.
 */
import { describe, it, expect } from 'vitest';
import { findContourContacts } from '../src/terrain/contour/contourCrossings';
import type { ContourPolyline } from '../src/terrain/contour/stitchContours';

const line = (xy: Array<[number, number]>, closed = false): ContourPolyline => ({
  value: 1,
  closed,
  vertices: xy.map(([x, y]) => ({ x, y, confidence: 90, grade: 'solid', provBits: 1 })),
});
const contacts = (lines: ContourPolyline[]) => [...findContourContacts(lines).values()];

describe('findContourContacts', () => {
  it('finds one crossing between two lines, and none between lines that pass', () => {
    const a = line([[0, 0], [10, 10]]);
    expect(contacts([a, line([[0, 10], [10, 0]])])).toEqual([{ a: 0, b: 1, crossings: 1, touches: 0 }]);
    expect(contacts([a, line([[0, 1], [10, 11]])])).toEqual([]);
  });

  it('finds a line that crosses itself, open or closed', () => {
    const bow: Array<[number, number]> = [[0, 0], [4, 4], [4, 0], [0, 4]];
    expect(contacts([line(bow)])).toEqual([{ a: 0, b: 0, crossings: 1, touches: 0 }]);
    expect(contacts([line(bow, true)])).toEqual([{ a: 0, b: 0, crossings: 1, touches: 0 }]);
  });

  it('takes a simple ring and a repeated point as no contact', () => {
    expect(contacts([line([[0, 0], [4, 0], [4, 4], [0, 4]], true)])).toEqual([]);
    expect(contacts([line([[0, 0], [2, 1], [2, 1], [4, 0]])])).toEqual([]);
    expect(contacts([line([[0, 0], [3, 0], [0, 2]], true)])).toEqual([]);
  });

  it('counts a shared vertex once, however many segments meet there', () => {
    const v = line([[0, 4], [2, 2], [4, 4]]);
    const w = line([[0, 0], [2, 2], [4, 0]]);
    expect(contacts([v, w])).toEqual([{ a: 0, b: 1, crossings: 0, touches: 1 }]);
  });

  it('counts a line that doubles back on itself as touching itself', () => {
    expect(contacts([line([[0, 0], [4, 0], [1, 0]])])).toEqual([{ a: 0, b: 0, crossings: 0, touches: 1 }]);
    expect(contacts([line([[0, 0], [4, 1]], true)])[0]?.touches).toBeGreaterThan(0);
  });

  it('skips a segment with a coordinate that is not finite', () => {
    const a = line([[0, 0], [Number.NaN, 3], [5, 5], [9, 9]]);
    expect(contacts([a, line([[5, 9], [9, 5]])])).toEqual([{ a: 0, b: 1, crossings: 1, touches: 0 }]);
    expect(contacts([])).toEqual([]);
  });

  it('reports only the contacts of the flagged lines when asked', () => {
    const lines = [line([[0, 0], [2, 2]]), line([[0, 2], [2, 0]]), line([[5, 0], [7, 2]]), line([[5, 2], [7, 0]])];
    const only = findContourContacts(lines, Uint8Array.of(0, 0, 0, 1));
    expect([...only.values()]).toEqual([{ a: 2, b: 3, crossings: 1, touches: 0 }]);
  });

  it('finds the same crossings as a test of every segment pair', () => {
    let s = 12345;
    const rand = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    // Short steps, long jumps, axis-aligned runs and world-size coordinates.
    for (const [spread, step, ox] of [[40, 1.5, 0], [40, 30, 0], [6, 1, 549240], [200, 1, -1e6]] as const) {
      const lines = Array.from({ length: 40 }, (_, k) => {
        let x = ox + rand() * spread;
        let y = rand() * spread;
        const xy: Array<[number, number]> = [];
        for (let i = 0; i < 12; i++) {
          xy.push([x, y]);
          const dx = (rand() - 0.5) * 2 * step;
          const dy = (rand() - 0.5) * 2 * step;
          if (k % 5 !== 0 || i % 2 === 0) x += dx;
          if (k % 5 !== 0 || i % 2 === 1) y += dy;
        }
        return line(xy, k % 3 === 0);
      });
      const segs = lines.flatMap((l, li) => l.vertices.flatMap((p, i) => {
        if (i === l.vertices.length - 1 && !l.closed) return [];
        return [{ li, p, q: l.vertices[(i + 1) % l.vertices.length] }];
      }));
      const expected = new Map<string, number>();
      const side = (p: { x: number; y: number }, q: typeof p, r: typeof p) =>
        Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
      for (let i = 0; i < segs.length; i++) {
        for (let j = i + 1; j < segs.length; j++) {
          const a = segs[i], b = segs[j];
          if (side(a.p, a.q, b.p) * side(a.p, a.q, b.q) < 0 && side(b.p, b.q, a.p) * side(b.p, b.q, a.q) < 0) {
            const k = `${a.li}-${b.li}`;
            expected.set(k, (expected.get(k) ?? 0) + 1);
          }
        }
      }
      const found = new Map(contacts(lines).filter((c) => c.crossings > 0).map((c) => [`${c.a}-${c.b}`, c.crossings]));
      expect(expected.size).toBeGreaterThan(10);
      expect([...found].sort()).toEqual([...expected].sort());
    }
  });
});
