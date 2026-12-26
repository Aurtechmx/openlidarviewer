/**
 * validateCount.test.ts
 *
 * The allocation guard for formats whose smallest record is known, and the
 * smallest size of a LASzip chunk. LAZ point counts are bounded by the chunk
 * table; see tests/lazCompressionLimits.test.ts.
 */

import { describe, it, expect } from 'vitest';
import {
  assertCountIsInteger,
  minLazChunkBytes,
  validateDeclaredPointCount,
} from '../src/io/validateCount';
import { LoadError } from '../src/io/loadErrors';

describe('validateDeclaredPointCount with a fractional floor', () => {
  it('refuses a header lying by orders of magnitude', () => {
    expect(() => validateDeclaredPointCount(1e12, 4096, 0.6, 'E57 CompressedVector'))
      .toThrow(/malformed E57 CompressedVector/);
    expect(() => validateDeclaredPointCount(1e9, 1024, 0.6, 'E57 CompressedVector'))
      .toThrow(LoadError);
  });

  it('holds the bound at the exact boundary the floor sets', () => {
    const most = 10_000; // 6,000 bytes at 0.6 bytes per point
    expect(validateDeclaredPointCount(most, 6_000, 0.6, 'E57 CompressedVector')).toBe(most);
    expect(() => validateDeclaredPointCount(most + 1, 6_000, 0.6, 'E57 CompressedVector'))
      .toThrow(LoadError);
  });

  it('never lets a caller make the bound vacuous', () => {
    // A zero or negative floor would admit any count at all, which is the one
    // thing this guard must not do.
    for (const bad of [0, -1, Number.NaN]) {
      expect(() => validateDeclaredPointCount(1e12, 1024, bad, 'E57 CompressedVector'))
        .toThrow(LoadError);
    }
  });

  it('names the floor it applied, so the message is checkable', () => {
    expect(() => validateDeclaredPointCount(1e9, 1024, 0.6, 'E57 CompressedVector'))
      .toThrow(/^malformed E57 CompressedVector: .*0\.60 byte\(s\) per point/);
  });

  it('keeps refusing a count that is not a safe non-negative integer', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => validateDeclaredPointCount(bad, 20_000, 0.6, 'E57 CompressedVector'))
        .toThrow(/invalid declared point count/);
      expect(() => assertCountIsInteger(bad, 'COPC node')).toThrow(/^malformed COPC node: invalid declared point count/);
    }
    expect(() => assertCountIsInteger(0, 'COPC node')).not.toThrow();
  });
});

describe('minLazChunkBytes', () => {
  it('is the first record alone for the formats stored point by point', () => {
    expect([0, 1, 2, 3].map((f) => minLazChunkBytes(f, [20, 28, 26, 34][f]!))).toEqual([20, 28, 26, 34]);
  });

  it('adds the point count and one size per layer for the layered formats', () => {
    expect(minLazChunkBytes(6, 30)).toBe(30 + 4 + 4 * 9);
    expect(minLazChunkBytes(7, 36)).toBe(36 + 4 + 4 * 10);
    expect(minLazChunkBytes(8, 38)).toBe(38 + 4 + 4 * 11);
    // Three Extra Bytes are three more layers.
    expect(minLazChunkBytes(6, 33)).toBe(33 + 4 + 4 * 12);
    expect(minLazChunkBytes(6, 30, false)).toBe(30);
  });
});
