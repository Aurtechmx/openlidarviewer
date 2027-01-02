/** A session's flight path waits for its module, and stays with the scan it was asked for. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as wiring from '../src/app/flightPathWiring';
import { createFlightPathRequests } from '../src/app/flightPathRequests';
import { parseSession, serializeSession } from '../src/io/session';

const path = { name: 'first.csv', runs: [[1, 1, 0, 2, 2, 0]], skipped: 0, skippedLines: [] };
const stream = () => ({ renderOrigin: [0, 0, 0], dataBounds: () => [0, 0, 0, 4, 4, 1] });

function setup() {
  const host = { add: vi.fn(), remove: vi.fn(), requestFrame: vi.fn() };
  const target = { id: null as string | null, cloud: {} };
  const viewer = { streamingCloud: stream(), getCloud: () => target.cloud, derivedLayerHost: () => host };
  const shell = () => ({ viewer, activeScanId: () => target.id, crsService: { current: () => null }, toast: vi.fn() }) as unknown as wiring.FlightPathShell;
  const api = { ...wiring, openFlightPath: vi.fn() };
  const pending: Array<{ done: () => void; fail: () => void }> = [];
  const requests = createFlightPathRequests(shell, () => new Promise((resolve, reject) => {
    pending.push({ done: () => resolve(api), fail: () => reject(new Error('offline')) });
  }));
  function nextSave() {
    return parseSession(serializeSession({
      upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [],
      flightPath: requests.flightPathForSession() ?? undefined,
    })).flightPath;
  }
  return { host, target, viewer, requests, pending, nextSave, api };
}

afterEach(() => wiring.removeFlightPath());

describe('flight path requests while the module is loading', () => {
  it('a session with no path cancels an earlier restore on the same scan', async () => {
    const s = setup();
    const first = s.requests.restoreFlightPath(path);
    s.requests.removeFlightPath();
    s.pending[0].done();
    expect(await first).toContain('not restored');
    expect(s.host.add).not.toHaveBeenCalled();
    expect(s.nextSave()).toBeUndefined();
  });

  it('a replacement stream has the same null layer id but must not receive this path', async () => {
    const s = setup();
    const first = s.requests.restoreFlightPath(path);
    s.viewer.streamingCloud = stream();
    expect(s.nextSave()).toBeUndefined();
    s.pending[0].done();
    expect(await first).toContain('not restored');
    expect(s.nextSave()).toBeUndefined();
  });

  it.each(['active id', 'cloud object'])('a change of %s during restore invalidates the pending draw', async kind => {
    const s = setup();
    s.target.id = 'one';
    const first = s.requests.restoreFlightPath(path);
    if (kind === 'active id') s.target.id = 'two';
    else s.target.cloud = {};
    s.pending[0].done();
    expect(await first).toContain('not restored');
    expect(s.nextSave()).toBeUndefined();
  });

  it('keeps the newer path when the older load resolves last and drops it at close', async () => {
    const s = setup();
    const first = s.requests.restoreFlightPath(path);
    const second = s.requests.restoreFlightPath({ ...path, name: 'second.csv' });
    s.pending[1].done();
    expect(await second).toContain('second.csv');
    s.pending[0].done();
    expect(await first).toContain('not restored');
    expect(s.nextSave()?.name).toBe('second.csv');
    expect(s.requests.shownFlightPathName()).toBe('second.csv');
    expect(s.host.add).toHaveBeenCalledTimes(1);
    s.requests.removeFlightPath();
    expect(s.nextSave()).toBeUndefined();
  });

  it('opening the dialog while the session path waits keeps that path', async () => {
    const s = setup();
    const first = s.requests.restoreFlightPath(path);
    const dialog = s.requests.openFlightPath();
    s.pending.forEach((p) => p.done());
    expect(await first).toContain('first.csv');
    await dialog;
    expect(s.api.openFlightPath).toHaveBeenCalledOnce();
    expect(s.nextSave()).toEqual(path);
  });

  it('a save made while the path waits writes it, and a closed scan drops it', async () => {
    const s = setup();
    const first = s.requests.restoreFlightPath(path);
    expect(s.nextSave()).toEqual(path);
    expect(s.requests.shownFlightPathName()).toBe('first.csv');
    s.requests.removeFlightPath();
    expect(s.nextSave()).toBeUndefined();
    s.pending[0].done();
    expect(await first).toContain('not restored');
  });

  it('retries a failed import and drops the live path when the scan closes', async () => {
    const s = setup();
    const first = s.requests.restoreFlightPath(path);
    s.pending[0].fail();
    await expect(first).rejects.toThrow('offline');
    expect(s.nextSave()).toBeUndefined();
    const retry = s.requests.restoreFlightPath(path);
    s.pending[1].done();
    await retry;
    expect(s.nextSave()).toEqual(path);
    s.requests.removeFlightPath();
    expect(s.host.remove).toHaveBeenCalledOnce();
    expect(s.nextSave()).toBeUndefined();
  });
});
