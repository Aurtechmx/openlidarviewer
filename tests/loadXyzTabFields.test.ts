/**
 * loadXyzTabFields.test.ts
 *
 * Empty fields in a tab-separated point list. A tab between two values may
 * separate two columns, or only line the columns up. Reading every run of tabs
 * as one separator shifts the field after an empty one into its place: a
 * missing y read the height as y and the intensity as z, and an empty id in
 * front read y as x. The header width, or the records that have no empty
 * field, say which reading the file uses; a file where nothing says is refused.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

function buf(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

async function load(text: string): Promise<{ points: number[][]; intensity: number[] | null; warnings: readonly string[] }> {
  const cloud = await loadXyz(buf(text));
  const points = Array.from({ length: cloud.pointCount }, (_, i) => [0, 1, 2].map((a) => cloud.origin[a]! + cloud.positions[i * 3 + a]!));
  return { points, intensity: cloud.intensity ? Array.from(cloud.intensity) : null, warnings: cloud.metadata?.loadWarnings ?? [] };
}

async function refusal(text: string): Promise<string> {
  return loadXyz(buf(text)).then(
    (c) => { throw new Error(`loaded ${c.pointCount} points`); },
    (e: Error) => e.message,
  );
}

function expectPoints(got: number[][], want: number[][]): void {
  expect(got.length).toBe(want.length);
  got.forEach((p, i) => p.forEach((v, a) => expect(v, `point ${i} axis ${a}`).toBeCloseTo(want[i]![a]!, 6)));
}

const FIRST = [500000, 3200000, 125];
const LAST = [500004, 3200003, 131];

describe('a tab-separated record with an empty field', () => {
  it('skips a record whose y is empty, and says so, under a point_id header', async () => {
    const got = await load('point_id\tx\ty\tz\tintensity\n1\t500000\t\t125\t700\n2\t500004\t3200003\t131\t710\n');
    expectPoints(got.points, [LAST]);
    expect(got.warnings).toEqual(['1 record was skipped for an empty or unreadable x, y or z (line 2).']);
  });

  it('skips the same record under a spaced Point ID header', async () => {
    const got = await load('Point ID\tX\tY\tZ\tIntensity\n1\t500000\t\t125\t700\n2\t500004\t3200003\t131\t710\n');
    expectPoints(got.points, [LAST]);
    expect(got.warnings).toEqual(['1 record was skipped for an empty or unreadable x, y or z (line 2).']);
  });

  it('keeps x, y and z of a record whose leading id is empty, under a spaced Point ID header', async () => {
    const got = await load('Point ID\tX\tY\tZ\tIntensity\n\t500000\t3200000\t125\t700\n2\t500004\t3200003\t131\t710\n');
    expectPoints(got.points, [FIRST, LAST]);
    expect(got.intensity).toEqual([700, 710]);
    expect(got.warnings).toEqual([]);
  });

  it('keeps x, y and z of a record whose leading id is empty, under a point_id header', async () => {
    const got = await load('point_id\tx\ty\tz\tintensity\n\t500000\t3200000\t125\t700\n2\t500004\t3200003\t131\t710\n');
    expectPoints(got.points, [FIRST, LAST]);
    expect(got.intensity).toEqual([700, 710]);
  });

  it('marks an empty intensity between tabs unavailable and keeps the point', async () => {
    const got = await load('point_id\tx\ty\tz\tintensity\tclass\n1\t500000\t3200000\t125\t\t2\n2\t500004\t3200003\t131\t710\t2\n');
    expectPoints(got.points, [FIRST, LAST]);
    expect(got.warnings).toEqual(['1 point has an empty or nan intensity, marked unavailable.']);
  });

  it('reads the complete-row controls as before', async () => {
    for (const header of ['point_id\tx\ty\tz\tintensity', 'Point ID\tX\tY\tZ\tIntensity']) {
      const got = await load(`${header}\n1\t500000\t3200000\t125\t700\n2\t500004\t3200003\t131\t710\n`);
      expectPoints(got.points, [FIRST, LAST]);
      expect(got.warnings, header).toEqual([]);
    }
  });

  it('skips the comma version of the missing y the same way', async () => {
    const got = await load('point_id,x,y,z,intensity\n1,500000,,125,700\n2,500004,3200003,131,710\n');
    expectPoints(got.points, [LAST]);
    expect(got.warnings).toEqual(['1 record was skipped for an empty or unreadable x, y or z (line 2).']);
  });
});

describe('tabs used only to line columns up', () => {
  it('reads repeated tabs under a three-name header as padding', async () => {
    const got = await load('X\tY\tZ\n500000\t\t3200000\t125\n500004\t\t3200003\t131\n');
    expectPoints(got.points, [FIRST, LAST]);
    expect(got.warnings).toEqual([]);
  });

  it('reads leading tabs under a header as padding', async () => {
    const got = await load('x\ty\tz\n\t\t500000\t3200000\t125\n\t\t500004\t3200003\t131\n');
    expectPoints(got.points, [FIRST, LAST]);
  });

  it('reads padding with no header from the width of a record with no empty field', async () => {
    const got = await load('500000\t3200000\t125\n500004\t\t3200003\t131\n');
    expectPoints(got.points, [FIRST, LAST]);
  });

  it('settles padded records before the first complete one from that record', async () => {
    const got = await load('500000\t\t3200000\t125\n500004\t3200003\t131\n');
    expectPoints(got.points, [FIRST, LAST]);
  });

  it('reads a header aligned with the same tabs as its records', async () => {
    const got = await load('X\t\tY\t\tZ\n500000\t\t3200000\t\t125\n500004\t\t3200003\t\t131\n');
    expectPoints(got.points, [FIRST, LAST]);
  });

  it('skips an empty y in a headerless file whose complete records show single tabs', async () => {
    const got = await load('500000\t3200000\t125\n500002\t\t128\n500004\t3200003\t131\n');
    expectPoints(got.points, [FIRST, LAST]);
    expect(got.warnings).toEqual(['1 record was skipped for an empty or unreadable x, y or z (line 2).']);
  });
});

describe('a leading tab in the header', () => {
  it('keeps the unnamed first column, as a table tool writes its row index', async () => {
    const got = await load('\tx\ty\tz\n0\t500000\t3200000\t125\n1\t500004\t3200003\t131\n');
    expectPoints(got.points, [FIRST, LAST]);
    expect(got.warnings).toEqual([]);
  });
});

describe('tabs that cannot be read either way', () => {
  it('refuses a headerless file where every record has an empty field between tabs', async () => {
    const msg = await refusal('500000\t\t3200000\t125\n500004\t\t3200003\t131\n');
    expect(msg).toBe(
      'Line 1 has an empty field between two tabs, and nothing in the file shows whether its tabs separate columns or only line them up. Add a header row with one name per column, separated by single tabs.',
    );
  });

  it('refuses a record that fits neither reading of the header', async () => {
    const msg = await refusal('x\ty\tz\n500000\t3200000\t125\n500004\t\t3200003\t131\t7\n');
    expect(msg).toBe(
      'Line 3 has an empty field between two tabs and fits neither reading of the 3 header names: split at each tab it has 5 fields, split at runs of tabs it has 4. Correct the line, or give every column a name.',
    );
  });
});
