/**
 * The classifier worker's message handler, run in Node: it posts the whole
 * result as one field, transfers the codes buffer, and reports phases and a
 * failure in the shapes the client reads. A field added to the result crosses
 * the boundary without being listed again.
 */

import { describe, it, expect } from 'vitest';
import { handleClassifyMessage } from '../src/render/class/deriveClassificationWorker';
import { deriveClassification } from '../src/render/class/deriveClassification';

function plane(): { positions: Float32Array; n: number } {
  const pts: number[] = [];
  for (let x = 0; x <= 20; x += 0.5) for (let y = 0; y <= 20; y += 0.5) pts.push(x, y, 0);
  return { positions: new Float32Array(pts), n: pts.length / 3 };
}

describe('handleClassifyMessage', () => {
  it('posts the result object whole, with the codes buffer transferred', () => {
    const { positions, n } = plane();
    const posts: Array<{ msg: Record<string, unknown>; transfer?: Transferable[] }> = [];
    handleClassifyMessage({ jobId: 7, positions: positions.slice().buffer, n, options: { cellSizeM: 1 } }, (msg, transfer) => posts.push({ msg: msg as Record<string, unknown>, transfer }));
    const final = posts.at(-1)!;
    expect(final.msg.jobId).toBe(7);
    expect(final.msg.ok).toBe(true);
    const result = final.msg.result as ReturnType<typeof deriveClassification>;
    const expected = deriveClassification(positions, n, { cellSizeM: 1 });
    expect(Object.keys(result).sort()).toEqual(Object.keys(expected).sort());
    expect(result.derived).toBe(true);
    expect(result.classifier.method).toBe(expected.classifier.method);
    expect(final.transfer).toEqual([result.codes.buffer]);
    // Phases arrive before the result, as progress messages with no `ok`.
    const phases = posts.slice(0, -1).map((p) => p.msg);
    expect(phases.length).toBeGreaterThan(0);
    for (const p of phases) { expect(p.jobId).toBe(7); expect('ok' in p).toBe(false); expect(typeof p.phase).toBe('string'); }
  });

  it('posts a failure as ok: false with the message', () => {
    const posts: Array<Record<string, unknown>> = [];
    handleClassifyMessage({ jobId: 3, positions: new ArrayBuffer(4), n: 10, options: {} }, (msg) => posts.push(msg as Record<string, unknown>));
    expect(posts.at(-1)).toMatchObject({ jobId: 3, ok: false });
    expect(typeof posts.at(-1)!.error).toBe('string');
  });
});
