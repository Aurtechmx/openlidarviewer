/**
 * repeatedHeaderAndNumberedComment.test.ts: a header repeated over rows wider
 * than it, a comment that leaves out the point number column, and a line whose
 * shifted values cannot be the x or y of the file. A split number stays out.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

async function read(lines: readonly string[]): Promise<{ points: number[][]; intensity: number[] | null; warnings: string }> {
  const c = await loadXyz(new TextEncoder().encode(`${lines.join('\n')}\n`).buffer as ArrayBuffer, 'list.csv');
  const points = Array.from({ length: c.positions.length / 3 }, (_, i) => [0, 1, 2].map((k) => Math.round((c.positions[i * 3 + k]! + c.origin[k]!) * 100) / 100));
  return { points, intensity: c.intensity ? [...c.intensity] : null, warnings: (c.metadata?.loadWarnings ?? []).join(' ') };
}
const six = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => `${500123 + from + i},${4649876 + from + i},${132 + i},10,20,30`);

describe('a header X,Y,Z further down, over rows of six fields', () => {
  it.each([['no header above', []], ['a longer header above', ['x,y,z,r,g,b']]])('keeps every row with %s', async (_, head) => {
    for (const again of ['X,Y,Z', '# x,y,z']) expect((await read([...head, ...six(3), again, ...six(3, 3)])).points).toHaveLength(6);
  });
  it('still skips a split number under a repeated header one column shorter', async () => {
    const r = await read(['x,y,z,intensity', '500000.5,4000000.5,100.5,7', '500001.5,4000001.5,101.5,8', 'x,y,z', '500002.5,4000002.5,102,5', '500003.5,4000003.5,103.5']);
    expect(r.points.map((p) => p[2])).toEqual([100.5, 101.5, 103.5]);
    expect(r.warnings).toContain('5');
  });
});

describe('a comment that leaves out the point number', () => {
  const rows = [1, 2, 3, 4].map((n) => `${n},4649876.45,50012${n}.12,132.55`);
  it('names the columns after the number', async () => {
    const r = await read(['# northing,easting,elevation', ...rows]);
    expect(r.points[0]).toEqual([500121.12, 4649876.45, 132.55]);
    expect(r.points).toHaveLength(4);
  });
  it('reads the intensity it names, with commas and semicolons', async () => {
    for (const sep of [',', ';']) {
      const r = await read(['# x,y,z,intensity', ...[1, 2, 3, 4].map((n) => `${n},500123.12,4649876.45,132.55,${50 + n}`)].map((l) => l.replaceAll(',', sep)));
      expect(r.points[0]).toEqual([500123.12, 4649876.45, 132.55]);
      expect(r.intensity).toEqual([51, 52, 53, 54]);
    }
  });
  it('keeps the names in place over rows with no number', async () => {
    const r = await read(['# northing,easting,elevation', '4649876.45,500121.12,132.55,TREE', '4649877.45,500122.12,132.65,KERB', '4649878.45,500123.12,132.75,TREE']);
    expect(r.points[0]).toEqual([500121.12, 4649876.45, 132.55]);
  });
});

describe('a whole x with a remark after the last column', () => {
  const file = (row: string): string[] => ['id,x,y,z,quality', '1,502143.9,4000284.3,203.4,0.004', row, '3,501771.5,4001432.4,592.7,0.014'];
  it('is read when the shifted values cannot be its x and y', async () => {
    expect((await read(file('2,500400,4000850.5,301.6,0.063,EP'))).points[1]).toEqual([500400, 4000850.5, 301.6]);
  });
  it('is skipped when x is split', async () => {
    expect((await read(file('2,500400,5,4000850.5,301.6,0.063'))).points).toHaveLength(2);
  });
});
