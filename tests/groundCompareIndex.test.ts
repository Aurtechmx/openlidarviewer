/** groundCompareIndex.test.ts: a comparison reads the blocks near its line, and the blocks never leave a return out. */
import { describe, expect, it } from 'vitest';
import { corridorBlocks, INDEX_BLOCK_POINTS } from '../src/app/groundCompareIndex';
import { buildProfileFrame } from '../src/render/measure/profileGeometry';

/** 60 returns along a 20 m line, then distant ones. */
function scan(total: number) {
  const xyz = new Float64Array(total * 3);
  for (let i = 0; i < total; i++) xyz.set(i < 60 ? [i / 3, (i % 3) - 1, 2] : [500 + (i % 350), 600 + Math.floor(i / 350), 2], i * 3);
  const state = { reads: 0, dx: 0 };
  const read = (i: number, out: Float64Array): boolean => {
    state.reads++;
    out[0] = xyz[i * 3]! + state.dx;
    out[1] = xyz[i * 3 + 1]!;
    out[2] = xyz[i * 3 + 2]!;
    return true;
  };
  return { query: { scan: {}, pointCount: total, read, pause: async () => true }, state, xyz };
}
const line = buildProfileFrame([0, 0, 0], [20, 0, 0], [0, 0, 1]);

describe('corridorBlocks', () => {
  it.each([10_000, 100_000])('reads %i returns once and then none of the distant ones', async (total) => {
    const s = scan(total);
    expect(await corridorBlocks(s.query, line, 73)).toEqual([{ start: 0, end: INDEX_BLOCK_POINTS }]);
    expect(s.state.reads).toBeLessThanOrEqual(total + 6);
    s.state.reads = 0;
    expect(await corridorBlocks(s.query, line, 10)).toHaveLength(1);
    expect(s.state.reads).toBeLessThanOrEqual(6);
  });

  it('holds every return within reach, whatever the line’s direction', async () => {
    let seed = 11;
    const rand = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const s = scan(20_000);
    for (let i = 0; i < s.xyz.length; i++) s.xyz[i] = rand() * 300;
    const leftOut: number[] = [];
    for (let k = 0; k < 20; k++) {
      const frame = buildProfileFrame([rand() * 300, rand() * 300, 0], [rand() * 300, rand() * 300, 0], [0, 0, 1]);
      const blocks = (await corridorBlocks(s.query, frame, 5))!;
      const held = (i: number): boolean => blocks.some((b) => i >= b.start && i < b.end);
      for (let i = 0; i < 20_000; i++) {
        const dx = s.xyz[i * 3]! - frame.horizontalAnchor[0], dy = s.xyz[i * 3 + 1]! - frame.horizontalAnchor[1];
        const along = dx * frame.along[0] + dy * frame.along[1], off = dx * frame.lateral[0] + dy * frame.lateral[1];
        if (Math.abs(off) <= 5 && along >= -5 && along <= frame.horizontalLength + 5 && !held(i)) leftOut.push(i);
      }
    }
    expect(leftOut).toEqual([]);
  });

  it('is rebuilt for a scan that moved, and not kept when cancelled', async () => {
    const s = scan(10_000);
    expect(await corridorBlocks({ ...s.query, pause: async () => false }, line, 10)).toBeNull();
    expect(await corridorBlocks(s.query, line, 10)).toHaveLength(1);
    s.state.dx = 5000;
    expect(await corridorBlocks(s.query, line, 10)).toEqual([]);
  });
});
