/**
 * flightPathLayerRemoved.test.ts: removing one of several open scans. A path
 * opened over the removed scan goes with it, unless it meets the scan that is
 * active then, so the session of the scan that stays does not hold it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SessionFlightPath } from '../src/io/session';

vi.mock('../src/render/FlightPathOverlay', () => ({
  FlightPathOverlay: class { show(): void {} hide(): void {} dispose(): void {} },
}));
vi.mock('../src/ui/flightPathDialog', () => ({ openFlightPathDialog: () => {} }));

import { restoreFlightPathFromSession, flightPathForSession, flightPathScanRemoved, removeFlightPath } from '../src/app/flightPathWiring';

/** A Z-up scan 100 units square with its corner at `x`, `y`. */
const scan = (x: number, y: number) => ({ sourceFormat: 'las', sourceOrigin: [x, y, 0], bounds: () => ({ min: [0, 0, 0], max: [100, 100, 10] }) });
const PATH: SessionFlightPath = { name: 'clientA-flight.csv', runs: [[500010, 4000010, 50, 500150, 4000050, 50]], skipped: 0, skippedLines: [] };

/** A streamed scan 100 units square with its corner at `x`, `y`. */
const stream = (x: number, y: number) => ({ kind: 'copc', sourceOrigin: [x, y, 0], renderOrigin: [x, y, 0], dataBounds: () => [0, 0, 0, 100, 100, 10] });

function scene(scans: Record<string, ReturnType<typeof scan>>, active: string | null, streamed: ReturnType<typeof stream> | null = null) {
  const toasts: string[] = [];
  const s = { scans, active, toasts };
  const viewer = { getCloud: (id: string) => s.scans[id], layerProjectOffset: () => [0, 0, 0], streamingCloud: streamed, derivedLayerHost: () => ({}) };
  const shell = {
    viewer,
    activeScanId: () => s.active,
    crsService: { resolveFor: () => ({ kind: 'projected' }), current: () => null },
    toast: (m: string) => { toasts.push(m); },
  } as never;
  restoreFlightPathFromSession(shell, PATH);
  toasts.length = 0;
  const remove = (id: string, next: string): void => { delete s.scans[id]; s.active = next; flightPathScanRemoved(); };
  const closeStream = (next: string | null): void => { viewer.streamingCloud = null; s.active = next; flightPathScanRemoved(); };
  return { remove, closeStream, toasts };
}
const saved = (): string | undefined => flightPathForSession()?.name;

describe('a flight path when one of several scans is removed', () => {
  beforeEach(() => removeFlightPath());

  it('goes with the scan it was opened over when it does not meet the scan that stays, and says so', () => {
    const s = scene({ a: scan(500000, 4000000), b: scan(700000, 5000000) }, 'a');
    s.remove('a', 'b');
    expect(saved()).toBeUndefined();
    expect(s.toasts).toEqual(['clientA-flight.csv: the flight path was removed with the scan it was opened over.']);
  });

  it('stays when another scan is removed, even with the path outside the active scan', () => {
    const s = scene({ a: scan(500000, 4000000), b: scan(700000, 5000000), c: scan(700000, 5000000) }, 'a');
    s.remove('c', 'b');
    expect(saved()).toBe('clientA-flight.csv');
    expect(s.toasts).toEqual([]);
  });

  it('stays over the next tile, or the same file opened again, and then belongs to it', () => {
    const s = scene({ a: scan(500000, 4000000), tile: scan(500100, 4000000), far: scan(700000, 5000000) }, 'a');
    s.remove('a', 'tile');
    expect(saved()).toBe('clientA-flight.csv');
    expect(s.toasts).toEqual([]);
    s.remove('tile', 'far');
    expect(saved()).toBeUndefined();
  });

  it('goes with the streamed scan it was opened over when a scan elsewhere stays open', () => {
    const s = scene({ b: scan(700000, 5000000) }, null, stream(500000, 4000000));
    s.closeStream('b');
    expect(saved()).toBeUndefined();
    expect(s.toasts).toEqual(['clientA-flight.csv: the flight path was removed with the scan it was opened over.']);
  });

  it('stays when the streamed scan closes and the same place is open as a layer, or nothing is open yet', () => {
    const same = scene({ a: scan(500000, 4000000) }, null, stream(500000, 4000000));
    same.closeStream('a');
    expect(saved()).toBe('clientA-flight.csv');
    const none = scene({}, null, stream(500000, 4000000));
    none.closeStream(null);
    expect(saved()).toBe('clientA-flight.csv');
    expect(none.toasts).toEqual([]);
  });

  it('stays with a loaded scan when a streamed scan beside it closes', () => {
    const s = scene({ a: scan(500000, 4000000) }, 'a', stream(700000, 5000000));
    s.closeStream('a');
    expect(saved()).toBe('clientA-flight.csv');
  });
});
