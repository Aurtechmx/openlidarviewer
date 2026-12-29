/**
 * flightPathLayerRemoved.test.ts: removing one of several open scans. A path
 * opened over the removed scan goes with it, unless it meets the scan that is
 * active then, so the session of the scan that stays does not hold it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FlightPathDialogDeps } from '../src/ui/flightPathDialog';
import type { SessionFlightPath } from '../src/io/session';

vi.mock('../src/render/FlightPathOverlay', () => ({
  FlightPathOverlay: class { show(): void {} hide(): void {} dispose(): void {} },
}));
let dialog: FlightPathDialogDeps;
vi.mock('../src/ui/flightPathDialog', () => ({ openFlightPathDialog: (d: FlightPathDialogDeps) => { dialog = d; } }));

import { openFlightPath, restoreFlightPathFromSession, flightPathForSession, flightPathScanRemoved, removeFlightPath } from '../src/app/flightPathWiring';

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
  const setActive = (id: string): void => { s.active = id; };
  return { remove, closeStream, setActive, toasts, shell: shell as Parameters<typeof openFlightPath>[0] };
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

describe('flight path files completing out of order', () => {
  const csv = 'X,Y,Z\n500010,4000010,50\n500150,4000050,50\n';
  const start = () => {
    const s = scene({ a: scan(500000, 4000000), b: scan(700000, 5000000) }, 'a');
    openFlightPath(s.shell);
    let resolve!: (text: string) => void;
    const pending = new Promise<string>((done) => { resolve = done; });
    const ctl = new AbortController();
    const slow = dialog.open({ name: 'slow.csv', text: () => pending } as File, ctl.signal);
    return { s, ctl, finish: async () => { resolve(csv); await slow; } };
  };

  it('keeps the most recently selected CSV in the saved session', async () => {
    const { finish } = start();
    await dialog.open(new File([csv], 'new.csv'));
    expect(saved()).toBe('new.csv');
    await finish();
    expect(saved()).toBe('new.csv');
  });

  it('keeps the previous path when the dialog is closed during the read', async () => {
    const { ctl, finish } = start();
    ctl.abort();
    await finish();
    expect(saved()).toBe(PATH.name);
  });

  it('does not undo Remove path', async () => {
    const { finish } = start();
    dialog.remove();
    await finish();
    expect(saved()).toBeUndefined();
  });

  it('does not carry a pending file into a different scan', async () => {
    const { s, finish } = start();
    s.remove('a', 'b');
    await finish();
    expect(saved()).toBeUndefined();
  });

  it('checks the scan itself, even when its replacement has the same ID', async () => {
    const scans = { a: scan(500000, 4000000) };
    const s = scene(scans, 'a');
    openFlightPath(s.shell);
    const reading = dialog.open(new File([csv], 'wrong.csv'));
    scans.a = scan(700000, 5000000);
    expect(await reading).toContain('scan changed');
    expect(saved()).toBe(PATH.name);
  });

  it('does not overwrite a session restored during the read', async () => {
    const { s, finish } = start();
    restoreFlightPathFromSession(s.shell, { ...PATH, name: 'restored.csv' });
    await finish();
    expect(saved()).toBe('restored.csv');
  });

  it('opens a CSV chosen after a session put its path back behind the open dialog', async () => {
    const { s } = start();
    // As the app does it: each call makes its own shell.
    restoreFlightPathFromSession({ ...s.shell }, { ...PATH, name: 'restored.csv' });
    await dialog.open(new File([csv], 'after.csv'));
    expect(saved()).toBe('after.csv');
  });

  it('says that the scan changed when the scene is replaced during the read', async () => {
    const s = scene({ a: scan(500000, 4000000), b: scan(700000, 5000000) }, 'a');
    openFlightPath(s.shell);
    const reading = dialog.open(new File([csv], 'late.csv'));
    s.remove('a', 'b');
    removeFlightPath();
    expect(await reading).toBe('The active scan changed. Choose the CSV again for the current scan.');
    expect(saved()).toBeUndefined();
  });

  it('opens the CSV of the active scan when the scan of the held path is removed during the read', async () => {
    const s = scene({ a: scan(700000, 5000000), b: scan(500000, 4000000) }, 'a');
    openFlightPath(s.shell);
    await dialog.open(new File(['X,Y,Z\n700010,5000010,50\n700150,5000050,50\n'], 'old.csv'));
    s.setActive('b');
    const reading = dialog.open(new File([csv], 'late.csv'));
    s.remove('a', 'b');
    await reading;
    expect(saved()).toBe('late.csv');
  });
});
