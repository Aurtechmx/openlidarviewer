/** The line a restored flight path gives the restore notice. It shows no message of its own, which would replace that notice. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const placement = vi.hoisted(() => ({ result: { ok: true, verts: new Float32Array(6), apart: false } as Record<string, unknown> }));

vi.mock('../src/app/flightPathPlacement', () => ({ placeFlightPath: () => placement.result }));
vi.mock('../src/render/FlightPathOverlay', () => ({
  FlightPathOverlay: class { show(): void {} hide(): void {} dispose(): void {} },
}));
vi.mock('../src/lazyChunks', () => ({ registerFlightPathReplacer: () => {} }));
vi.mock('../src/ui/flightPathDialog', () => ({ openFlightPathDialog: () => {} }));

import { flightPathForSession, restoreFlightPathFromSession, removeFlightPath } from '../src/app/flightPathWiring';

function shell(toast: (m: string) => void) {
  return {
    viewer: { getCloud: () => undefined, derivedLayerHost: () => ({}) },
    activeScanId: () => null,
    crsService: {},
    toast,
  } as never;
}
const data = { name: 'survey.csv', runs: [[0, 0, 0, 1, 1, 1]], skipped: 0, skippedLines: [] };

describe('a flight path restored from a session', () => {
  beforeEach(() => removeFlightPath());

  it('says it was drawn', () => {
    placement.result = { ok: true, verts: new Float32Array(6), apart: false };
    const toast = vi.fn();
    const line = restoreFlightPathFromSession(shell(toast), data);
    expect(toast).not.toHaveBeenCalled();
    expect(line).toBe('survey.csv: 2 positions in 1 part, drawn in file order.');
  });

  it('names the line to check, and saves it again', () => {
    placement.result = { ok: true, verts: new Float32Array(6), apart: false };
    const check = { lines: 1, line: 3, first: '1', next: '629.90' };
    const line = restoreFlightPathFromSession(shell(vi.fn()), { ...data, check });
    expect(line).toContain('Line 3 has 1,629.90, read as 1 and then 629.90.');
    expect(flightPathForSession()?.check).toEqual(check);
  });

  it('says why it was not drawn', () => {
    placement.result = { ok: false, reason: 'The active scan is Y-up.' };
    const toast = vi.fn();
    const line = restoreFlightPathFromSession(shell(toast), data);
    expect(toast).not.toHaveBeenCalled();
    expect(line).toBe('survey.csv: not drawn. The active scan is Y-up.');
  });

  it('says when it lies outside the scan', () => {
    placement.result = { ok: true, verts: new Float32Array(6), apart: true };
    const toast = vi.fn();
    const line = restoreFlightPathFromSession(shell(toast), data);
    expect(toast).not.toHaveBeenCalled();
    expect(line).toContain('The path lies outside the scan’s extent');
  });
});
