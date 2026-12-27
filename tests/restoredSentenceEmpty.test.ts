/** Held work that is all in the list already is said so, with no empty count. */
import { describe, expect, it } from 'vitest';
import { restoredSentence } from '../src/app/sessionIo';
import { PREVIEW_RECORD } from '../src/io/previewRecord';

describe('restoredSentence', () => {
  const from = [{ layerId: `${PREVIEW_RECORD}1` }] as unknown as Parameters<typeof restoredSentence>[0];
  it('names what was put back', () => {
    expect(restoredSentence(from, { measurements: 0, annotations: 0, views: 2 }, 'the scan')).toBe('Put back 2 saved views on the scan.');
  });
  it('says the views are listed already when nothing was added', () => {
    expect(restoredSentence(from, { measurements: 0, annotations: 0, views: 0 }, 'the scan')).toBe('The saved views kept for the scan are already in the list.');
  });
});
