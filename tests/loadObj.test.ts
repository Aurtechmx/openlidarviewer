import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadObj } from '../src/io/loadObj';

const fixturePath = fileURLToPath(new URL('./fixtures/tiny.obj', import.meta.url));

/** Read a fixture as a tightly-sliced ArrayBuffer (no pooled Node padding). */
function loadFixture(): ArrayBuffer {
  const file = readFileSync(fixturePath);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
}

describe('loadObj — tiny.obj fixture (ground truth from FIXTURES.md)', () => {
  test('produces a non-empty point set whose count is a multiple of 3 components', async () => {
    const pc = await loadObj(loadFixture(), 'tiny.obj');
    expect(pc.pointCount).toBeGreaterThan(0);
    expect(pc.positions.length % 3).toBe(0);
  });

  test('first vertex is the origin [0, 0, 0]', async () => {
    const pc = await loadObj(loadFixture());
    expect(pc.positions[0]).toBeCloseTo(0, 5);
    expect(pc.positions[1]).toBeCloseTo(0, 5);
    expect(pc.positions[2]).toBeCloseTo(0, 5);
  });

  test('local bounds match the unit-ish cube [0,0,0]..[2,2,2]', async () => {
    const pc = await loadObj(loadFixture());
    const { min, max } = pc.bounds();
    expect(min[0]).toBeCloseTo(0, 4);
    expect(min[1]).toBeCloseTo(0, 4);
    expect(min[2]).toBeCloseTo(0, 4);
    expect(max[0]).toBeCloseTo(2, 4);
    expect(max[1]).toBeCloseTo(2, 4);
    expect(max[2]).toBeCloseTo(2, 4);
  });

  test('origin is [0, 0, 0] and sourceFormat is obj', async () => {
    const pc = await loadObj(loadFixture());
    expect(pc.origin).toEqual([0, 0, 0]);
    expect(pc.sourceFormat).toBe('obj');
  });

  test('name round-trips when given', async () => {
    const pc = await loadObj(loadFixture(), 'cube.obj');
    expect(pc.name).toBe('cube.obj');
  });
});

describe('loadObj: reference records with tabs, repeated spaces and comments', () => {
  const obj = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;
  const V = 'v 500000.125 4500000.25 100\nv 500001.125 4500001.25 101\nv 500002.125 4500002.25 102\n';
  const xs = (pc: Awaited<ReturnType<typeof loadObj>>): number[] =>
    Array.from({ length: pc.pointCount }, (_, i) => pc.positions[i * 3] + pc.origin[0]);

  test('a p record separated by tabs gives one point per index', async () => {
    const pc = await loadObj(obj(V + 'p 1\t2\t3\n'));
    expect(xs(pc)).toEqual([500000.125, 500001.125, 500002.125]);
  });

  test('an l record separated by tabs gives one point per index', async () => {
    const pc = await loadObj(obj(V + 'l 1\t2\t3\n'));
    expect(pc.pointCount).toBe(3);
  });

  test('repeated spaces in a p record add no excluded points', async () => {
    const pc = await loadObj(obj(V + 'p 1  2   3\n'));
    expect(pc.pointCount).toBe(3);
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
  });

  test('an inline comment on a face is not read as corners', async () => {
    const pc = await loadObj(obj(V + 'f 1 2 3 #hi\n'));
    expect(xs(pc)).toEqual([500000.125, 500001.125, 500002.125]);
  });

  test('negative indices and a line continuation still resolve in order', async () => {
    const pc = await loadObj(obj(V + 'p -1 \\\n-3\t-2\n'));
    expect(xs(pc)).toEqual([500002.125, 500000.125, 500001.125]);
  });
});
