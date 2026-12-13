import { describe, expect, it } from 'vitest';
import { checkAreaReceipt } from '../src/app/areaReceiptCheck';
import { InstrumentedRangeSource } from '../src/io/range/InstrumentedRangeSource';
import type { RangeSource } from '../src/io/range/RangeSource';

describe('checking an area receipt', () => {
  it('says the file could not be read and leaves nothing on the panel', async () => {
    let shown = 0;
    const toasts: string[] = [];
    const unreadable = { name: 'r.json', size: 10, text: () => Promise.reject(new Error('gone')) } as unknown as File;
    await checkAreaReceipt({
      getViewer: () => { throw new Error('not reached'); },
      showPanel: async () => { shown++; return {} as never; },
      toast: (m) => toasts.push(m),
      pickFile: async () => unreadable,
    });
    expect(toasts).toEqual(['Receipt not checked: the file could not be read.']);
    expect(shown).toBe(0);
  });
});

describe('a measured range source', () => {
  it('reports the strong ETag of the source it measures', () => {
    const inner = { strongEtag: () => '"v1"' } as unknown as RangeSource;
    expect(new InstrumentedRangeSource(inner, () => {}).strongEtag()).toBe('"v1"');
    expect(new InstrumentedRangeSource({} as RangeSource, () => {}).strongEtag()).toBeNull();
  });
});
