/**
 * Declared Extra Bytes ranges describe the records of the file they are in. A
 * clip keeps the parent descriptor; the LAS 1.4 write computes each declared
 * range again over the records it writes, and the parent keeps its own.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { extraBytesRecordForRecords } from '../src/io/lasExtraBytes';
import { clipCloud } from '../src/render/clip/clipCloud';
import type { PointCloud } from '../src/model/PointCloud';
import { wktForEpsg } from '../src/io/epsgWkt';
import { buildExtraRangeSource, QUALITY, readExtraRange, RESIDUAL } from './helpers/extraBytesRangeLas';

const WKT = wktForEpsg(32613)!;
const source = (declared: boolean): Uint8Array => buildExtraRangeSource(declared, WKT);
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const las14 = (c: PointCloud) => readExtraRange(convertCloud(c, { format: 'las14' }).file!.bytes);
const span = (v: number[]): [number, number] => [Math.min(...v), Math.max(...v)];

/** Keeps x in [1.2, 6.8] (inside: points 1 to 3) or outside it (points 0 and 4). */
function clip(c: PointCloud, mode: 'keep-inside' | 'keep-outside'): PointCloud {
  const x = c.positions;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < x.length; i += 3) { lo = Math.min(lo, x[i]); hi = Math.max(hi, x[i]); }
  return clipCloud(c, { enabled: true, mode, box: { min: [lo + 1.2, -1e9, -1e9], max: [lo + 6.8, 1e9, 1e9] } });
}

describe('Extra Bytes declared ranges', () => {
  for (const declared of [true, false]) {
    const label = declared ? 'declared' : 'unspecified';

    it(`a full export keeps the source ranges (${label})`, async () => {
      const out = las14(await decodeFull(buf(source(declared)), 'e.las'));
      expect(out.quality).toEqual(QUALITY);
      expect(out.residual).toEqual(RESIDUAL);
      expect(out.names).toEqual(['quality', 'residual']);
      expect(out.qualityRange).toEqual(declared ? [1, 100] : null);
      expect(out.residualRange).toEqual(declared ? [-8, 16] : null);
    });

    for (const mode of ['keep-inside', 'keep-outside'] as const) {
      it(`a ${mode} clip declares the ranges of the points it writes (${label})`, async () => {
        const full = await decodeFull(buf(source(declared)), 'e.las');
        const out = las14(clip(full, mode));
        expect(out.count).toBe(mode === 'keep-inside' ? 3 : 2);
        expect(out.quality).toEqual(mode === 'keep-inside' ? [20, 45, 70] : [1, 100]);
        expect(out.qualityRange).toEqual(declared ? span(out.quality) : null);
        expect(out.residualRange).toEqual(declared ? span(out.residual) : null);
        // The full cloud, exported after the clip, still declares its own ranges.
        const again = las14(full);
        expect(again.qualityRange).toEqual(declared ? [1, 100] : null);
        expect(again.residualRange).toEqual(declared ? [-8, 16] : null);
      });
    }
  }

  it('a clip that removes both extrema declares the inner range', async () => {
    const out = las14(clip(await decodeFull(buf(source(true)), 'e.las'), 'keep-inside'));
    expect(out.qualityRange).toEqual([20, 70]);
    expect(out.residualRange).toEqual([-1.5, 2.5]);
  });

  it('a descriptor that does not match the record width loses its ranges, not its names', () => {
    const src = buildExtraRangeSource(true);
    const rec = src.slice(375 + 54, 375 + 54 + 384);
    const next = extraBytesRecordForRecords(rec, new Uint8Array(10), 5, 2);
    expect(next[3] & 6).toBe(0);
    expect(next[192 + 3] & 6).toBe(0);
    expect(new TextDecoder().decode(next.subarray(4, 11))).toBe('quality');
    expect(rec[3] & 6).toBe(6);
  });

  it('a value equal to the declared no-data value is left out of the range', () => {
    const rec = buildExtraRangeSource(true).slice(375 + 54, 375 + 54 + 384);
    const dv = new DataView(rec.buffer);
    rec[3] |= 1;
    dv.setBigUint64(40, 65535n, true);
    const extra = new Uint8Array(12);
    const e = new DataView(extra.buffer);
    e.setUint16(0, 65535, true); e.setFloat32(2, 1, true);
    e.setUint16(6, 9, true); e.setFloat32(8, 3, true);
    const next = new DataView(extraBytesRecordForRecords(rec, extra, 6, 2).buffer);
    expect([next.getBigUint64(64, true), next.getBigUint64(88, true)]).toEqual([9n, 9n]);
    expect([next.getFloat64(192 + 64, true), next.getFloat64(192 + 88, true)]).toEqual([1, 3]);
  });
});
