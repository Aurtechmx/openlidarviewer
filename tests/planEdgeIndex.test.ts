/**
 * planEdgeIndex.test.ts
 *
 * The edge index answers as `ringSelects` and `boxReachesRing` do for every
 * point and box tried: on, beside and far from the edges, for rings of a few
 * and of 1,024 vertices, at an edge tolerance and at a margin.
 */
import { describe, it, expect } from 'vitest';
import { boxReachesRing, ringBox, ringSelects } from '../src/model/planRing';
import { boxReachesRingAmong, buildPlanEdgeIndex, edgesAcross, indexedRingSelects } from '../src/model/planEdgeIndex';

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}
const reverse = (r: Float64Array): Float64Array => {
  const out = new Float64Array(r.length);
  for (let i = 0; i < r.length; i += 2) { out[i] = r[r.length - 2 - i]!; out[i + 1] = r[r.length - 1 - i]!; }
  return out;
};
/** A star about the origin: `spike` 0 gives a circle, near 1 deep bays. */
function star(vertices: number, radius: number, spike: number, seed: number): Float64Array {
  const rnd = random(seed);
  return Float64Array.from({ length: vertices }, (_, i) => i).reduce((out, i) => {
    const r = radius * (1 - spike * rnd());
    out[i * 2] = r * Math.cos((2 * Math.PI * i) / vertices);
    out[i * 2 + 1] = r * Math.sin((2 * Math.PI * i) / vertices);
    return out;
  }, new Float64Array(vertices * 2));
}
/** A comb: long parallel teeth with horizontal and vertical edges only. */
function comb(teeth: number): Float64Array {
  const p: number[] = [];
  for (let i = 0; i < teeth; i++) p.push(i * 2, 0, i * 2, 50, i * 2 + 1, 50, i * 2 + 1, 0);
  p.push(teeth * 2, 0, teeth * 2, -5, 0, -5);
  return Float64Array.from(p);
}

const RINGS: Record<string, Float64Array> = {
  square: Float64Array.of(-10, -10, 10, -10, 10, 10, -10, 10),
  sliver: Float64Array.of(0, 0, 4000, 0.5, 4000, 0.6, 0, 0.1),
  'a circle of 1,024': star(1024, 80, 0, 1),
  'a star of 1,024': star(1024, 80, 0.8, 2),
  'a star of 9': star(9, 300, 0.7, 3),
  comb: comb(40),
  'level edges a hair apart': Float64Array.of(0, 0, 100, 1e-9, 100, 40, 50, 40 + 1e-9, 0, 40),
};

describe('the index answers as the full test does', () => {
  for (const [name, plain] of Object.entries(RINGS)) {
    for (const tolerance of [0.005, 0.7, 25]) {
      it(`${name} at ${tolerance}`, () => {
        const rnd = random(11);
        for (const ring of [plain, reverse(plain)]) {
          const index = buildPlanEdgeIndex(ring, tolerance);
          const [x0, y0, x1, y1] = ringBox(ring);
          const span = Math.max(x1 - x0, y1 - y0);
          const at: Array<[number, number]> = [];
          for (let i = 0; i < 4000; i++) at.push([x0 - span * 0.2 + rnd() * span * 1.4, y0 - span * 0.2 + rnd() * span * 1.4]);
          // Vertices, points along edges, and points one tolerance off them, give or take a rounding step.
          const n = ring.length / 2;
          for (let k = 0; k < 4000; k++) {
            const i = Math.floor(rnd() * n);
            const j = (i + 1) % n;
            const t = k % 5 === 0 ? 0 : rnd();
            const x = ring[i * 2]! + t * (ring[j * 2]! - ring[i * 2]!);
            const y = ring[i * 2 + 1]! + t * (ring[j * 2 + 1]! - ring[i * 2 + 1]!);
            const a = rnd() * 2 * Math.PI;
            const off = [0, tolerance, tolerance * (1 + 2 ** -50), tolerance * (1 - 2 ** -50), tolerance * 1.01][k % 5]!;
            at.push([x + off * Math.cos(a), y + off * Math.sin(a)], [x, y]);
          }
          // The corners of the index's own cells.
          for (let c = 0; c <= 64; c++) at.push([index.x0 + c * index.dx, index.y0 + ((c * 7) % 65) * index.dy]);
          const tally = { tests: 0 };
          let selected = 0;
          for (const [x, y] of at) {
            const full = ringSelects(ring, x, y, tolerance);
            if (full) selected++;
            if (indexedRingSelects(index, x, y, tally) !== full) throw new Error(`differs at ${x}, ${y}: full ${full}`);
          }
          expect(selected).toBeGreaterThan(100);
          expect(selected).toBeLessThan(at.length);
          expect(tally.tests).toBeLessThan(at.length * n);
        }
      });
    }
  }

  it('settles most points of a 1,024-vertex ring with few edges', () => {
    const ring = RINGS['a circle of 1,024']!;
    const rnd = random(5);
    for (const tolerance of [0.005, 25]) {
      const index = buildPlanEdgeIndex(ring, tolerance);
      const tally = { tests: 0 };
      for (let i = 0; i < 20_000; i++) indexedRingSelects(index, (rnd() - 0.5) * 220, (rnd() - 0.5) * 220, tally);
      expect(tally.tests / 20_000).toBeLessThan(10);
    }
  });

  it('answers for rows of boxes', () => {
    for (const ring of Object.values(RINGS)) {
      const [x0, y0, x1, y1] = ringBox(ring);
      const cell = Math.max(x1 - x0, y1 - y0) / 40;
      for (const pad of [0.005, 0.7]) {
        let reached = 0;
        for (let r = -3; r < 44; r++) {
          const y = y0 + r * cell;
          const across = edgesAcross(ring, y - 3 * pad, y + cell + 3 * pad);
          for (let c = -3; c < 44; c++) {
            const box = [x0 + c * cell, y, x0 + (c + 1) * cell, y + cell] as const;
            const full = boxReachesRing(ring, box, pad);
            if (full) reached++;
            expect(boxReachesRingAmong(ring, box, pad, across)).toBe(full);
          }
        }
        expect(reached).toBeGreaterThan(20);
      }
    }
  });
});
