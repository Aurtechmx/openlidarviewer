/**
 * supportMasks.test.ts: the three encodings of which cells hold a height.
 *
 * The live grid writes 0 missing, 1 interpolated, 2 measured. The area receipt
 * writes 0 missing, 1 measured, 2 filled. An occupancy mask writes 0 or 1.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { liveSupportMask, occupancyMask, receiptSupportMask, LIVE_SUPPORT, RECEIPT_SUPPORT } from '../src/terrain/ground/supportMasks';
import { areaResultDigests } from '../src/terrain/export/areaReceipt';

const coverage = new Uint8Array([2, 1, 0]);
const counts = new Uint32Array([3, 0, 0]);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('support masks', () => {
  it('names the codes of each encoding', () => {
    expect(LIVE_SUPPORT).toEqual({ missing: 0, interpolated: 1, measured: 2 });
    expect(RECEIPT_SUPPORT).toEqual({ missing: 0, measured: 1, filled: 2 });
  });

  it('live confidence keeps 2 measured, 1 interpolated, 0 missing', () => {
    const m = liveSupportMask(coverage);
    expect([...m]).toEqual([2, 1, 0]);
    expect(m).not.toBe(coverage);
  });

  it('the receipt turns [2, 1, 0] with counts [3, 0, 0] into [1, 2, 0]', () => {
    expect([...receiptSupportMask(coverage, counts)]).toEqual([1, 2, 0]);
  });

  it('the receipt reads measured from the ground count, not from the confidence code', () => {
    expect([...receiptSupportMask(new Uint8Array([2, 1, 0]), new Uint32Array([0, 4, 9]))]).toEqual([2, 1, 0]);
  });

  it('occupancy is 1 wherever there is a height', () => {
    expect([...occupancyMask(coverage)]).toEqual([1, 1, 0]);
  });

  it('the three encodings of one grid differ', () => {
    const all = [liveSupportMask(coverage), receiptSupportMask(coverage, counts), occupancyMask(coverage)].map((m) => [...m].join());
    expect(new Set(all).size).toBe(3);
  });

  it('refuses a code outside the live encoding and counts of another length', () => {
    expect(() => liveSupportMask(new Uint8Array([0, 3]))).toThrow('cell 1 holds 3, which is not a live support code');
    expect(() => occupancyMask(new Uint8Array([255]))).toThrow(/not a live support code/);
    expect(() => receiptSupportMask(coverage, new Uint32Array(2))).toThrow('3 cells have 2 ground counts');
  });

  it('gives the area receipt the digest and counts of the same mask', () => {
    const d = areaResultDigests({ z: new Float32Array([5, 6, 7]), coverage, counts } as unknown as Parameters<typeof areaResultDigests>[0]);
    expect(d.supportMask).toBe(sha(new Uint8Array([1, 2, 0])));
    expect([d.measuredCells, d.filledCells]).toEqual([1, 1]);
    const heights = new Uint8Array(12);
    const dv = new DataView(heights.buffer);
    dv.setFloat32(0, 5, true);
    dv.setFloat32(4, 6, true);
    dv.setFloat32(8, NaN, true);
    expect(d.heights).toBe(sha(heights));
  });
});
