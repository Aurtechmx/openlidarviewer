/**
 * The binary EPT decode benchmark: its tile, its counts, and its refusal of a
 * decoder that returns one wrong value in any channel. No time is asserted.
 */
import { describe, expect, it } from 'vitest';
import { decodeEptBinaryTile } from '../../src/io/ept/eptBinaryDecode';
import { benchTile } from '../../benchmarks/fixtures/eptBinaryTile';
import {
  EPT_BINARY_DECODE_MEASURED, EPT_BINARY_DECODE_SIZES, EPT_BINARY_DECODE_WARMUPS, measureEptBinaryDecode,
} from '../../benchmarks/performance/eptBinaryDecode';

it('uses the stated sizes and repeat counts', () => {
  expect(EPT_BINARY_DECODE_SIZES).toEqual([50_000, 100_000, 250_000, 500_000]);
  expect([EPT_BINARY_DECODE_WARMUPS, EPT_BINARY_DECODE_MEASURED]).toEqual([10, 11]);
});

it('stores 31 bytes a record, little-endian, wrapping at 65,536', () => {
  const view = new DataView(benchTile(70_000));
  expect(view.byteLength).toBe(70_000 * 31);
  const at = 69_999 * 31;
  expect([0, 4, 8].map((o) => view.getInt32(at + o, true))).toEqual([69_999, 139_998, 209_997]);
  expect([12, 14, 16, 18].map((o) => view.getUint16(at + o, true))).toEqual(
    [1, 3, 2, 11].map((k) => (k * 69_999) % 65_536));
  expect([20, 21, 22].map((o) => view.getUint8(at + o))).toEqual([2, 1, 1]);
  expect(view.getFloat64(at + 23, true)).toBe(12_345 + 69_999);
});

it('checks every decode and keeps the first one apart', () => {
  const r = measureEptBinaryDecode(500, 2, 3);
  expect(r).toMatchObject({ points: 500, tileBytes: 15_500, warmups: 2, checked: 6 });
  expect(r.measuredMs).toHaveLength(3);
  expect(r.medianMs).toBe([...r.measuredMs].sort((a, b) => a - b)[1]);
  expect(r.p95Ms).toBeLessThanOrEqual(Math.max(...r.measuredMs));
});

describe('a decoder that is wrong in one channel', () => {
  it.each(['positions', 'intensity', 'classification', 'returnNumber', 'returnCount', 'gpsTime', 'rgb'] as const)(
    'is refused for %s', (channel) => {
      const wrong: typeof decodeEptBinaryTile = (...args) => {
        const decoded = decodeEptBinaryTile(...args);
        const values = decoded[channel] as unknown as number[];
        values[values.length - 1] += 1;
        return decoded;
      };
      expect(() => measureEptBinaryDecode(200, 0, 1, wrong)).toThrow('point 199 differs');
    });

  it('is refused for a missing channel or a wrong count', () => {
    expect(() => measureEptBinaryDecode(200, 0, 1, (...a) => ({ ...decodeEptBinaryTile(...a), intensity: undefined }))).toThrow('channels differ');
    expect(() => measureEptBinaryDecode(200, 0, 1, (...a) => ({ ...decodeEptBinaryTile(...a), pointCount: 199 }))).toThrow('pointCount 199');
  });
});
