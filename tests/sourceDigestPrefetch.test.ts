import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lazyChunks', () => ({
  loadExportDigests: () => Promise.reject(new Error('chunk did not load')),
}));

import { prefetchDigestWhenIdle } from '../src/app/sourceDigestPrefetch';
import { rememberCloudFile, sourceDigestFailed } from '../src/io/sourceFiles';

describe('prefetchDigestWhenIdle', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('marks the digest failed when the digest chunk does not load', async () => {
    vi.useFakeTimers();
    const cloud = {};
    rememberCloudFile(cloud, new File(['x y z'], 'a.xyz'));
    prefetchDigestWhenIdle(cloud);
    await vi.runAllTimersAsync();
    expect(sourceDigestFailed(cloud)).toBe(true);
  });
});
