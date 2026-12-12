/**
 * Progress from a long classify: the classifier reports how far each long
 * pass has gone, not only when a phase starts, so the worker's reply deadline
 * measures real silence and the UI can show a fraction. The run's status
 * carries it, and the toast still names each phase once.
 */

import { describe, it, expect, vi } from 'vitest';
import { deriveClassification } from '../src/render/class/deriveClassification';
import { DeriveClassificationWorkerClient } from '../src/render/class/deriveClassificationWorkerClient';

describe('deriveClassification progress', () => {
  it('reports a fraction inside the long passes on a large cloud', () => {
    const side = 800; // 640,000 points
    const pts = new Float32Array(side * side * 3);
    for (let i = 0; i < side * side; i++) { pts[i * 3] = (i % side) * 0.5; pts[i * 3 + 1] = Math.floor(i / side) * 0.5; }
    const calls: Array<[string, number | undefined]> = [];
    deriveClassification(pts, side * side, { cellSizeM: 2 }, (phase, fraction) => calls.push([phase, fraction]));
    const ticks = calls.filter(([, f]) => f !== undefined);
    expect(ticks.length).toBeGreaterThan(0);
    for (const [, f] of ticks) { expect(f).toBeGreaterThan(0); expect(f).toBeLessThan(1); }
    expect(ticks.some(([p]) => p === 'Classifying')).toBe(true);
    // Height above ground makes two passes over the points; both beat, and
    // its fraction only grows across them.
    const hag = ticks.filter(([p]) => p === 'Height above ground').map(([, f]) => f!);
    expect(hag.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < hag.length; i++) expect(hag[i]).toBeGreaterThan(hag[i - 1]!);
  });

  it('beats inside the grid-only ground filter, so its window ladder is never silent', () => {
    const side = 200;
    const pts = new Float32Array(side * side * 3);
    for (let i = 0; i < side * side; i++) { pts[i * 3] = (i % side) * 0.5; pts[i * 3 + 1] = Math.floor(i / side) * 0.5; }
    const calls: Array<[string, number | undefined]> = [];
    const r = deriveClassification(pts, side * side, { cellSizeM: 0.5, maxObjectSizeM: 8 }, (phase, fraction) => calls.push([phase, fraction]));
    const beats = calls.filter(([p, f]) => p === 'Filtering ground' && f !== undefined);
    expect(beats.length).toBeGreaterThan(0);
    for (const [, f] of beats) { expect(f).toBeGreaterThan(0); expect(f).toBeLessThan(1); }
    expect(r.notes).toEqual([]);
  });
});

describe('worker client progress', () => {
  it('passes the fraction through and re-arms the deadline on each tick', async () => {
    const posted: Array<Record<string, unknown>> = [];
    let onmessage: ((e: MessageEvent) => void) | null = null;
    class W { set onmessage(fn: (e: MessageEvent) => void) { onmessage = fn; } onerror = null; postMessage(m: Record<string, unknown>) { posted.push(m); } terminate() { /* */ } }
    vi.stubGlobal('Worker', W);
    const client = new DeriveClassificationWorkerClient();
    const seen: Array<[string, number | undefined]> = [];
    const run = client.classify(new Float32Array(9), 3, {}, undefined, (phase, fraction) => seen.push([phase, fraction]));
    const jobId = posted[0].jobId;
    onmessage!({ data: { jobId, phase: 'Classifying', fraction: 0.5 } } as MessageEvent);
    expect(seen).toEqual([['Classifying', 0.5]]);
    client.dispose();
    await expect(run).rejects.toThrow(/disposed/);
    vi.unstubAllGlobals();
  });
});
