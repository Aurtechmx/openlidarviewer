/**
 * sourceDigestListeners.test.ts: a digest that settles runs every listener,
 * and one listener that throws stops neither the others nor the caller.
 */
import { describe, it, expect, vi } from 'vitest';
import { clearSourceDigestFailed, markSourceDigestSettled, markSourceDigestFailed, onSourceDigestSettled, settledFileSha256 } from '../src/io/sourceFiles';

describe('source digest listeners', () => {
  it('runs every listener when one throws, and the caller returns normally', async () => {
    const seen: string[] = [];
    const reported: unknown[] = [];
    const onError = (e: unknown) => { reported.push(e); };
    process.on('uncaughtException', onError);
    const offA = onSourceDigestSettled(() => { throw new Error('no viewer yet'); });
    const offB = onSourceDigestSettled(() => { seen.push('b'); });
    const file = new File([new Uint8Array([1, 2, 3])], 'scan.laz');
    try {
      expect(() => markSourceDigestSettled(file, 'a'.repeat(64))).not.toThrow();
      expect(() => markSourceDigestFailed(new File([new Uint8Array([4])], 'other.laz'))).not.toThrow();
      expect(seen).toEqual(['b', 'b']);
      expect(settledFileSha256(file)).toBe('a'.repeat(64));
      await vi.waitFor(() => expect(reported).toHaveLength(2));
    } finally {
      offA();
      offB();
      process.off('uncaughtException', onError);
    }
  });

  it('hands the file to the listener when its digest fails, is asked for again and settles', () => {
    const seen: File[] = [];
    const off = onSourceDigestSettled((f) => { seen.push(f); });
    const file = new File([new Uint8Array([5])], 'scan.las');
    markSourceDigestFailed(file);
    clearSourceDigestFailed(file);
    markSourceDigestSettled(file, 'b'.repeat(64));
    off();
    expect(seen).toHaveLength(3);
    for (const f of seen) expect(f).toBe(file);
  });
});
