/**
 * A large LAS or LAZ opened over a streamed scan asks about the work on that
 * scan at the start, and replaces the scan minutes later. What these tests
 * would catch:
 *
 *  - Work placed on the open scan after the answer, deleted with no message
 *    when the file opens as a sample because its index cannot be stored.
 *  - A view or a measurement made on the preview of the file, treated as work
 *    of a scan that was closed while the file was opening.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { requestReplace, type ReplaceRequest } from '../src/app/discardGuard';
import { RETIRED_SCAN_OWNER } from '../src/app/measurementOwnership';
import type { StorageEstimateReading } from '../src/io/heavy/storagePreflight';
import type { ConfirmOptions } from '../src/ui/Modal';
import { add, app, expectPlaced, P1, P2, OTHER, place, quota, SECOND, useSessionScenes, type App, type AppOptions } from './support/sessionScenes';

useSessionScenes();

const NEXT = 'second.las';
/** The message of the sample, alone. */
const SAMPLE = /^Opened an even sample of .+ points in second\.las\.(?!.*replaced scan)/;
/** Storage that holds no index. */
const FULL = { readStorage: (): Promise<StorageEstimateReading> => Promise.resolve({ available: true, quotaBytes: 1_000_000, usageBytes: 0 }) };

/** `big.las` is open as a stream, and the replace question is answered with Replace. */
async function streamOpen(opts: AppOptions = {}): Promise<{ a: App; asked: ConfirmOptions[] }> {
  const a = await app(opts);
  const asked: ConfirmOptions[] = [];
  const replaceGuard = (r: ReplaceRequest) => requestReplace(r, {
    work: () => ({ measurements: a.work.measure.getMeasurements().length, annotations: a.work.annotate.getAnnotations().length, views: a.bookmarks.count(), classEdits: false, results: 0 }),
    confirm: async (o) => { asked.push(o); return 'confirm'; },
  });
  await a.open(() => {});
  Object.assign(a.streaming, { replaceGuard });
  Object.assign(a.deps, { replaceGuard });
  a.toasts.length = 0;
  return { a, asked };
}
const ids = (a: App): string[] => [...a.work.measure.getMeasurements(), ...a.work.annotate.getAnnotations()].map((x) => x.id);
const owners = (a: App): Array<string | undefined> => [...a.work.measure.getMeasurements(), ...a.work.annotate.getAnnotations()].map((x) => x.owner?.layerId);
const NOTICE = '1 measurement and 1 annotation placed while second.las was opening were taken on the replaced scan. They are kept, but left out of sessions and exports of second.las. Delete them if not needed. 1 view saved in that time belongs to the replaced scan and is removed.';

describe('a file that opens as a sample over a streamed scan', () => {
  it.each([
    ['the build runs out of storage', (a: App) => a.open((o) => { place(a, o, '2'); return quota(); }, SECOND, NEXT)],
    ['the storage is known to be too small', (a: App) => a.open(() => {}, SECOND, NEXT, FULL)],
  ])('keeps the work placed after Replace was chosen and says so when %s', async (_what, openNext) => {
    let during = (): void => {};
    const { a, asked } = await streamOpen({ duringSample: () => during() });
    place(a, a.sceneOrigin(), '1');
    during = () => { if (!ids(a).includes('m2')) place(a, a.sceneOrigin(), '2'); };
    await openNext(a);
    expect(a.sampled()).toBe(1);
    expect(asked.map((o) => o.message)).toEqual([expect.stringContaining('discards 1 measurement, 1 annotation, 1 saved view.')]);
    expect(ids(a)).toEqual(['m2', 'a2']);
    expect(owners(a)).toEqual([RETIRED_SCAN_OWNER, RETIRED_SCAN_OWNER]);
    expect(a.views()).toEqual([]);
    expect(a.listed.views).toEqual([]);
    expect(a.toasts).toEqual([expect.stringMatching(/^Opened an even sample of .+ points in second\.las\./)]);
    expect(a.toasts[0]!.endsWith(` ${NOTICE}`)).toBe(true);
  });

  it('keeps the work placed on a scan that had none when the open started, and says so', async () => {
    const { a, asked } = await streamOpen();
    await a.open((o) => { place(a, o, '2'); return quota(); }, SECOND, NEXT);
    expect(asked).toEqual([]);
    expect(ids(a)).toEqual(['m2', 'a2']);
    expect(owners(a)).toEqual([RETIRED_SCAN_OWNER, RETIRED_SCAN_OWNER]);
    expect(a.views()).toEqual([]);
    expect(a.toasts).toEqual([expect.stringMatching(/^Opened an even sample of .+ points in second\.las\./)]);
    expect(a.toasts[0]!.endsWith(` ${NOTICE}`)).toBe(true);
  });

  it('keeps a note card that holds unsaved text', async () => {
    const { a } = await streamOpen();
    const reset = vi.spyOn(a.work.annotate, 'reset');
    await a.open(() => { Object.assign(a.work.annotate, { unsavedCard: 1 }); return quota(); }, SECOND, NEXT);
    expect(a.sampled()).toBe(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it('clears the work the question named, with no message of its own', async () => {
    const { a } = await streamOpen();
    place(a, a.sceneOrigin(), '1');
    await a.open(() => quota(), SECOND, NEXT);
    expect(ids(a)).toEqual([]);
    expect(a.views()).toEqual([]);
    expect(a.toasts).toEqual([expect.stringMatching(SAMPLE)]);
  });

  it('beside a static layer, removes only the work of the stream that the question named', async () => {
    const { a } = await streamOpen({ statics: [OTHER] });
    const s1 = a.identity.stableIdFor('s1')!;
    a.work.measure.getMeasurements().push({ id: 'onStatic', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3]], owner: { layerId: s1, frame: 'project' }, pickLayers: [s1] } as never);
    const origin = [...(a.viewer.streamingCloud as unknown as { renderOrigin: [number, number, number] }).renderOrigin] as [number, number, number];
    place(a, origin, '1');
    await a.open(() => { place(a, origin, '2'); return quota(); }, SECOND, NEXT);
    expect(a.sampled()).toBe(1);
    expect(ids(a)).toEqual(['onStatic', 'm2', 'a2']);
  });
});

describe('work placed on a streamed scan beside a loaded layer after Replace was chosen', () => {
  const BESIDE = '1 measurement and 1 annotation placed while second.las was opening were taken on the replaced scan. They are kept, but left out of sessions and exports of second.las. Delete them if not needed.';

  it.each([
    ['the index is finished', (a: App, later: () => void) => a.open(() => { later(); }, SECOND, NEXT), /^/],
    ['the build runs out of storage', (a: App, later: () => void) => a.open(() => { later(); return quota(); }, SECOND, NEXT), /^Opened an even sample of .+ points in second\.las\. .*/],
  ] as const)('is kept, and a message says so, when %s', async (_what, openNext, first) => {
    const { a, asked } = await streamOpen({ statics: [OTHER] });
    const origin = [...(a.viewer.streamingCloud as unknown as { renderOrigin: [number, number, number] }).renderOrigin] as [number, number, number];
    place(a, origin, '1');
    await openNext(a, () => { place(a, origin, '2'); });
    expect(asked.map((o) => o.message)).toEqual([expect.stringContaining('discards 1 measurement, 1 annotation.')]);
    expect(ids(a)).toEqual(['m2', 'a2']);
    expect(owners(a)).toEqual(['m2', 'a2'].map(() => expect.stringMatching(/^(preview-|retired-scan$)/)));
    expect(a.toasts).toEqual([expect.stringMatching(first)]);
    expect(a.toasts[0]!.endsWith(BESIDE)).toBe(true);
  });
});

describe('the streamed scan is closed while the next file opens over it', () => {
  /** The next file, with the open scan closed before its preview goes up. */
  const closeFirst = async (a: App, during: Parameters<App['open']>[0]): Promise<void> => {
    await a.open(during, SECOND, NEXT, { readStorage: () => { a.closeScan(); return Promise.resolve({ available: true, quotaBytes: 200_000_000_000, usageBytes: 0 }); } });
  };

  it('keeps the work placed on the preview, as work of the file', async () => {
    const { a } = await streamOpen();
    await closeFirst(a, (o) => { place(a, o); });
    expect(a.viewer.hasStreamingCloud).toBe(true);
    expect(a.toasts).toEqual([]);
    expectPlaced(a, a.sceneOrigin());
    expect(owners(a)).toEqual([undefined, undefined]);
    expect(a.views().map((v) => [v.name, add(v.pose.position, a.sceneOrigin()), add(v.pose.target, a.sceneOrigin())])).toEqual([['View 1', P2, P1]]);
    expect(a.listed.views).toEqual(['View 1']);
  });

  it('keeps it on the sample when the build runs out of storage', async () => {
    const { a } = await streamOpen();
    await closeFirst(a, (o) => { place(a, o); return quota(); });
    expect(a.sampled()).toBe(1);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views().map((v) => v.name)).toEqual(['View 1']);
    expect(a.toasts).toEqual([expect.stringMatching(SAMPLE)]);
  });
});
