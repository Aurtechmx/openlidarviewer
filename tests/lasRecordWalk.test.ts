/**
 * lasRecordWalk.test.ts: the raw record walk gives the same records, in file
 * order, for a LAS file and its LAZ twin, and for any part size.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { walkLasRecords } from '../src/io/lasRecordWalk';
import { selectGroundPoints } from '../src/terrain/export/groundPointsExport';
import { AxisWriter } from '../src/terrain/export/groundGrid';

const fixture = (name: string) => new File([readFileSync(join(__dirname, 'fixtures', name))], name);

/**
 * Index and survey X, Y, Z of every record, in walk order. The twins of a pair
 * may be stored with different scales and offsets, so survey values are compared.
 */
async function records(file: File, partBytes?: number) {
  const out: number[][] = [];
  let w: AxisWriter[] = [];
  const res = await walkLasRecords(
    file,
    (p) => {
      for (let j = 0; j < p.count; j++) {
        const b = j * p.recordLength;
        out.push([p.firstIndex + j, p.view.getInt32(b, true), p.view.getInt32(b + 4, true), p.view.getInt32(b + 8, true)]);
      }
    },
    { partBytes },
  );
  w = [0, 1, 2].map((k) => new AxisWriter({ scale: res.header.scale[k]!, offset: res.header.offset[k]! }));
  return { res, out: out.map(([i, ...xyz]) => [i!, ...xyz.map((v, k) => Number(w[k]!.survey(v!)))]) };
}

describe('walkLasRecords', () => {
  // The evlr-crs-utm15 pair is stored at different precisions, so only this pair is an exact twin.
  it.each([['withheld-flags.las', 'withheld-flags.laz']])('reads the same records from %s and %s', async (las, laz) => {
    const a = await records(fixture(las));
    const b = await records(fixture(laz));
    expect(a.res.read).toBe(a.res.declared);
    expect(b.res.read).toBe(b.res.declared);
    expect(b.res.compressed).toBe(true);
    expect(b.out).toEqual(a.out);
  });

  it('numbers records continuously across LAZ chunks', async () => {
    const { res, out } = await records(fixture('multichunk.laz'));
    expect(res.read).toBe(res.declared);
    expect(out.map((r) => r[0])).toEqual(Array.from({ length: res.declared }, (_, i) => i));
  });

  it('gives the same records for any part size', async () => {
    const file = fixture('withheld-flags.las');
    const a = await records(file);
    const b = await records(file, 1);
    expect(b.out).toEqual(a.out);
  });

  it('reads no more than the header records of a LAZ with a long gap before its points', async () => {
    const bytes = new Uint8Array(readFileSync(join(__dirname, 'fixtures', 'multichunk.laz')));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const points = view.getUint32(96, true);
    const gap = 6 * 1024 * 1024;
    view.setBigInt64(points, view.getBigInt64(points, true) + BigInt(gap), true);
    view.setUint32(96, points + gap, true);
    let largest = 0;
    const file = new File([bytes.slice(0, points), new Uint8Array(gap), bytes.slice(points)], 'gap.laz');
    const slice = file.slice.bind(file);
    file.slice = (from = 0, to = file.size) => { largest = Math.max(largest, to - from); return slice(from, to); };
    const { out } = await records(file);
    expect(out).toEqual((await records(fixture('multichunk.laz'))).out);
    expect(largest).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  it('selects ground returns from a LAZ file read in full, one per cell', async () => {
    const s = await selectGroundPoints({ file: fixture('evlr-crs-utm15.laz'), spacing: 5 });
    expect(s.counts.records).toBe(s.header.pointCount);
    expect(s.counts.eligible).toBe(s.counts.ground - s.counts.withheld - s.counts.synthetic - s.counts.outsideFootprint);
    expect(new Set(s.rows.map((r) => `${r.i},${r.j}`)).size).toBe(s.rows.length);
    expect(s.rows.length).toBeGreaterThan(0);
  });
});
