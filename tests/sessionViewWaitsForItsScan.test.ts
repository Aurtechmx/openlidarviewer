/**
 * sessionViewWaitsForItsScan.test.ts: the clip box, the reference plane and the
 * flight path of a session imported with no scan open are put in the scene when
 * the scan they are on opens, and never on another scan.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import * as sessionModule from '../src/io/session';
import { serializeActiveSession } from '../src/app/sessionSnapshot';
import { importSession as runImport } from '../src/app/sessionIo';
import { heldSessionClip, heldSessionWork, pendingSessionWaits } from '../src/app/pendingSessionRestore';
import type { WorkplaneSettings } from '../src/model/workplaneSettings';
import {
  add, app, NAME, OTHER, P1, P2, place, reset, sessionFile, settled, sub, useSessionScenes,
  type App, type Doc, type StaticLayer, type V3,
} from './support/sessionScenes';

useSessionScenes();

const FIRST: StaticLayer = { id: 's3', name: 'first.las', origin: [400000, 5200000, 50] };
const PLANE: WorkplaneSettings = { enabled: true, orientation: 'horizontal', originH: [400010, 5200010], elevation: 57, elevationSource: 'typed', fixedSpacing: null, points: null };
const PATH = { name: 'path.csv', runs: [[...P1, ...P2]], skipped: 0, skippedLines: [] };

/** The origin the open scan `name` is drawn from. */
function drawnFrom(a: App, name: string): V3 {
  const s = a.viewer.streamingCloud as unknown as { name: string; renderOrigin: V3 } | null;
  if (s?.name === name) return s.renderOrigin;
  const id = a.viewer.clouds().find((c) => a.clouds.get(c)!.name === name)!;
  return [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
}
/** The app with a reference plane and a flight path that a restore sets. */
async function page(statics: StaticLayer[] = []) {
  const a = await app({ statics });
  const plane = vi.fn();
  const path = vi.fn((_p: unknown) => Promise.resolve(''));
  Object.assign(a.io, { restoreReferencePlane: plane, restoreFlightPath: path });
  return Object.assign(a, { plane, path });
}
const boxOn = (a: App, name: string): NonNullable<Doc['clip']> => ({ box: { min: sub(P1, drawnFrom(a, name)), max: sub(P2, drawnFrom(a, name)) }, mode: 'keep-inside', enabled: true });
/** The file saved with `active` the active scan and the clip box around P1 and P2 on it. */
function saved(a: App, active: string): Doc {
  a.live.state = { clip: boxOn(a, active) };
  return sessionModule.parseSession(serializeActiveSession(sessionModule, { ...a.saveDeps(), referencePlane: () => PLANE, flightPath: () => PATH }));
}
const load = async (a: App, doc: Doc): Promise<void> => {
  expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
  await settled();
};
/** The clip box in the scene, at its survey position on the scan `name`. */
function boxAt(a: App, name: string): V3[] | null {
  const clip = a.viewer.getClip();
  return clip ? [add(clip.box.min, drawnFrom(a, name)), add(clip.box.max, drawnFrom(a, name))] : null;
}
const nearBox = (got: V3[] | null): void => {
  expect(got).not.toBeNull();
  [P1, P2].forEach((want, i) => got![i]!.forEach((c, k) => expect(c).toBeCloseTo(want[k]!, 6)));
};

describe('a session of two scans, imported with no scan open', () => {
  const twoScans = async (): Promise<Doc> => {
    const a = await page([FIRST, OTHER]);
    const doc = saved(a, FIRST.name);
    reset();
    return doc;
  };

  it('puts nothing in the scene while it waits', async () => {
    const b = await page();
    await load(b, await twoScans());
    expect(pendingSessionWaits()).toBe(true);
    expect(b.viewer.getClip()).toBeNull();
    expect(b.plane).not.toHaveBeenCalled();
    expect(b.path.mock.calls.filter(([p]) => p !== null)).toEqual([]);
  });

  it('leaves the other scan as it is, says what was not applied, and keeps the clip box for its scan in the next save', async () => {
    const b = await page();
    await load(b, await twoScans());
    await b.openStatic(OTHER);
    await settled();
    expect(b.toasts.at(-1)).toContain(`Its clip box, reference plane and flight path are those of “${FIRST.name}”, so they were not applied.`);
    expect(b.viewer.getClip()).toBeNull();
    expect(b.plane).not.toHaveBeenCalled();
    expect(b.path.mock.calls.filter(([p]) => p !== null)).toEqual([]);
    b.toasts.length = 0;
    const next = b.save(true);
    expect(b.toasts).toEqual([]);
    const on = next.projectFrame!.layers.find((l) => l.layerId === next.clipLayerId)!;
    expect(on.sourceName).toBe(FIRST.name);
    nearBox([add(next.clip!.box.min, on.sourceOrigin as V3), add(next.clip!.box.max, on.sourceOrigin as V3)]);
  });

  it('puts them in the scene when their scan opens', async () => {
    const b = await page();
    await load(b, await twoScans());
    await b.openStatic(FIRST);
    await settled();
    nearBox(boxAt(b, FIRST.name));
    expect(b.plane).toHaveBeenCalledExactlyOnceWith(PLANE);
    expect(b.path.mock.calls.filter(([p]) => p !== null)).toEqual([[PATH]]);
  });

  it('puts them in the scene at once when their scan is open', async () => {
    const doc = await twoScans();
    const b = await page([FIRST]);
    await load(b, doc);
    nearBox(boxAt(b, FIRST.name));
    expect(b.plane).toHaveBeenCalledExactlyOnceWith(PLANE);
    expect(b.path).toHaveBeenCalledExactlyOnceWith(PATH);
  });
});

it('a session imported with no scan open takes out the flight path that was open, also when it has none', async () => {
  const a = await page([FIRST]);
  const doc = a.save();
  reset();
  const b = await page();
  await load(b, doc);
  expect(b.path).toHaveBeenCalledExactlyOnceWith(null);
});

describe('a session saved while its work waited for a large LAS, imported with no scan open', () => {
  const onStream = async (): Promise<Doc> => {
    const a = await page();
    let clip!: NonNullable<Doc['clip']>;
    await a.open((o) => {
      place(a, o);
      clip = boxOn(a, NAME);
      a.cancel();
    });
    await settled();
    const on = heldSessionWork()!.layers[0]!;
    const doc = sessionModule.parseSession(serializeActiveSession(sessionModule, { ...a.saveDeps(), heldClip: () => ({ clip, on }) }));
    expect(doc.clipLayerId).toBe(on.layerId);
    reset();
    return doc;
  };

  it('puts its clip box on that scan when it opens', async () => {
    const b = await page();
    await load(b, await onStream());
    expect(pendingSessionWaits()).toBe(false);
    expect(b.viewer.getClip()).toBeNull();
    await b.open(() => {});
    await settled();
    nearBox(boxAt(b, NAME));
    expect(heldSessionClip()).toBeNull();
  });

  it('keeps its clip box off another scan, and in the next save', async () => {
    const b = await page();
    await load(b, await onStream());
    await b.openStatic(OTHER);
    await settled();
    expect(b.viewer.getClip()).toBeNull();
    const next = b.save(true);
    const on = next.projectFrame!.layers.find((l) => l.layerId === next.clipLayerId)!;
    expect(on.sourceName).toBe(NAME);
    nearBox([add(next.clip!.box.min, on.sourceOrigin as V3), add(next.clip!.box.max, on.sourceOrigin as V3)]);
  });
});
