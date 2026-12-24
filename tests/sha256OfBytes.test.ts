import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';

const cases = [0, 1, 55, 56, 64, 65, 100_003].map((n) => Uint8Array.from({ length: n }, (_, i) => (i * 31) & 255));

afterEach(() => vi.unstubAllGlobals());

describe('SHA-256 with and without the browser digest', () => {
  it.each([['with crypto.subtle', false], ['on a plain HTTP page', true]])('%s', async (_name, plain) => {
    if (plain) vi.stubGlobal('crypto', { getRandomValues: () => undefined });
    for (const bytes of cases) {
      const want = createHash('sha256').update(bytes).digest('hex');
      expect(await sha256OfBytes(bytes)).toBe(want);
      expect(await sha256OfBytes(bytes.slice().buffer)).toBe(want);
    }
  });

  it('hashes only the bytes of a view into a larger buffer', async () => {
    const whole = cases[6]!;
    const want = createHash('sha256').update(whole.slice(10, 90)).digest('hex');
    expect(await sha256OfBytes(whole.subarray(10, 90))).toBe(want);
    vi.stubGlobal('crypto', {});
    expect(await sha256OfBytes(whole.subarray(10, 90))).toBe(want);
  });
});
