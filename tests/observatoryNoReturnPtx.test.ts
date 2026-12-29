/**
 * No-return cells of a PTX grid, read in the axes of the scanner. A grid is
 * even in angle about the scanner's own axes, so on a tilted scanner its
 * directions are worked out about those and turned by the registration.
 */
import { describe, it, expect } from 'vitest';
import { loadPtx } from '../src/io/loadPtx';
import { runObservatoryOverCloud } from '../src/app/observatoryFromCloud';
import { noReturnEvidenceText } from '../src/ui/observatory/observatoryPanel';

const EDGE = 0.1;
const COLUMNS = 7;
const OPTIONS = { voxelEdge: EDGE, declaredStepBudget: 1e7, filename: null, metresPerUnit: 1, buildTag: 'test', planning: false as const };
type V = [number, number, number];
type Turn = readonly [V, V, V];
type Angles = (column: number, row: number) => readonly [number, number];

const even: Angles = (c, r) => [0.2 + 0.11 * c, 1.15 + 0.07 * r];
const point = ([a, p]: readonly [number, number], range: number): V => [range * Math.sin(p) * Math.cos(a), range * Math.sin(p) * Math.sin(a), range * Math.cos(p)];
const turned = (m: Turn, v: V): V => [0, 1, 2].map((i) => v[0] * m[0][i]! + v[1] * m[1][i]! + v[2] * m[2][i]!) as V;
const roll = (degrees: number): Turn => {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return [[1, 0, 0], [0, c, s], [0, -s, c]];
};

/** The middle cell of a grid of `rows` rows has no return. */
const missing = (rows: number): readonly [number, number] => [3, Math.floor(rows / 2)];

const scan = (rows: number, m: Turn, angles: Angles = even, at: V = [0, 0, 0]) => {
  const lines = [String(COLUMNS), String(rows), '0 0 0', '1 0 0', '0 1 0', '0 0 1', ...m.map((r) => `${r.join(' ')} 0`), `${at.join(' ')} 1`];
  for (let c = 0; c < COLUMNS; c++) for (let r = 0; r < rows; r++) lines.push(c === missing(rows)[0] && r === missing(rows)[1] ? '0 0 0 0' : `${point(angles(c, r), 6 + c * 0.2).join(' ')} 0.5`);
  return loadPtx(new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer);
};

async function run(...args: Parameters<typeof scan>) {
  const out = runObservatoryOverCloud(await scan(...args), OPTIONS);
  if (out.status !== 'ok') throw new Error(out.status);
  const crossed = out.rows.filter((row) => row.counters.noReturn > 0);
  const line = out.record.limitations.find((l) => l.startsWith('no-return evidence'))!;
  return { out, crossed, line };
}

describe('no-return cells of a PTX grid', () => {
  const cases: ReadonlyArray<readonly [string, Turn, V]> = [
    ['level', roll(0), [0, 0, 0]],
    ['rolled 5 degrees', roll(5), [0, 0, 0]],
    ['rolled 15 degrees', roll(15), [500, 800, 20]],
    ['on its side', roll(90), [0, 0, 0]],
    ['upside down', roll(180), [0, 0, 0]],
    ['turned about the vertical', [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], [0, 0, 0]],
    ['rolled, in feet', roll(15).map((r) => r.map((v) => v / 0.3048)) as unknown as Turn, [0, 0, 0]],
  ];
  it.each(cases)('cross only voxels on the ray of the cell: %s', async (_name, m, at) => {
    const { out, crossed } = await run(5, m, even, at);
    expect(out.noReturnEvidence).toEqual({ rayCount: 1, stationCount: 1 });
    expect(crossed.length).toBeGreaterThan(5);
    const w = turned(m, point(even(...missing(5)), 1));
    const len = Math.hypot(...w);
    const { nx, ny } = out.grid;
    for (const { key } of crossed) {
      const q = [key % nx, Math.floor(key / nx) % ny, Math.floor(key / nx / ny)].map((v, i) => out.domain.min[i]! + (v + 0.5) * EDGE - at[i]!);
      const along = q.reduce((s, v, i) => s + (v * w[i]!) / len, 0);
      expect(Math.hypot(...q.map((v, i) => v - (along * w[i]!) / len))).toBeLessThan((Math.sqrt(3) * EDGE) / 2 + 1e-3);
    }
  });

  it('are counted as left out, with the reason, when the grid is too small to give angles', async () => {
    const { out, crossed, line } = await run(1, roll(0));
    expect(out.noReturnEvidence).toEqual({ rayCount: 0, stationCount: 0, withheldCount: 1 });
    expect(crossed).toEqual([]);
    expect(line).toContain('1 no-return cell(s) in the file are not counted');
    expect(noReturnEvidenceText(out.noReturnEvidence)).toBe('No-return evidence: 1 fired direction with no return in the file is not counted, because the scan grid does not give its angle closely enough.');
  });

  it('are left out when the grid is not even in angle', async () => {
    const { out, crossed } = await run(5, roll(0), (c, r) => [0.2 + 0.03 * c * c, 1.15 + 0.07 * r]);
    expect(out.noReturnEvidence).toEqual({ rayCount: 0, stationCount: 0, withheldCount: 1 });
    expect(crossed).toEqual([]);
  });
});
