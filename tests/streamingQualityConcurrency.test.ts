/**
 * A quality change keeps the decode ceiling the session was attached with: a
 * PNTS layer holds its own, a COPC or EPT layer the shared one.
 */
import { expect, it } from 'vitest';
import { PntsChunkDecoder } from '../src/io/tiles3d/pntsDecode';
import { Viewer } from '../src/render/Viewer';
import { sessionBudgets } from '../src/render/streaming/streamingAttach';

const other = { decode: () => Promise.reject(new Error('unused')) } as never;

it.each([
  ['PNTS on a phone', () => new PntsChunkDecoder(), true, 1],
  ['PNTS on a desktop', () => new PntsChunkDecoder(), false, 2],
  ['COPC on a phone', () => other, true, 2],
  ['COPC on a desktop', () => other, false, 4],
] as const)('%s keeps its decode ceiling through a quality change', (_name, make, isMobile, ceiling) => {
  const decoder = make();
  const applied: { maxConcurrentDecodes: number }[] = [];
  const session = { decoder, scheduler: { setBudgets: (b: { maxConcurrentDecodes: number }) => applied.push(b) } };
  for (const quality of ['high', 'low', 'balanced'] as const) {
    Viewer.prototype.setStreamingQuality.call({ _streaming: session, _demand: { changed: () => {} } } as never, quality, isMobile);
    expect(applied.at(-1)!.maxConcurrentDecodes).toBe(ceiling);
    expect(applied.at(-1)).toEqual(sessionBudgets(decoder, quality, isMobile));
  }
});
