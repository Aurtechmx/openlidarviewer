/**
 * A session that waits for its scan is checked against the scan once it opens:
 * the whole file is hashed while the scan is usable. A view the user saves in
 * that time is theirs, as a measurement placed then is. It stays in the list
 * when the session is applied and when it is refused.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { importSession as runImport } from '../src/app/sessionIo';
import type { Measurement } from '../src/render/measure/types';
import { app, sessionFile, settled, useSessionScenes, type App, type Doc, type StaticLayer } from './support/sessionScenes';

useSessionScenes();
const SITE: StaticLayer = { id: 's1', name: 'site.las', origin: [400000, 5200000, 0] };
const names = (a: App): string[] => a.views().map((v) => v.name);

/** A session on site.las that holds one view, "View 1", and a distance or not. `matches` false: it was saved on a file with another point count. */
async function saved(matches: boolean, distance = false): Promise<Doc> {
  const a = await app({ statics: [SITE] });
  if (distance) a.work.measure.getMeasurements().push({ id: 'm', kind: 'distance', name: 'm', closed: false, points: [[1, 2, 3], [4, 5, 6]], owner: { layerId: a.identity.stableIdFor('s1')!, frame: 'project' } } as Measurement);
  a.bookmarks.add({ pose: { position: [11, 0, 0], target: [0, 0, 0] } });
  const doc = a.save();
  a.closeScan();
  if (!matches) doc.scanSummary!.sourcePoints = 7;
  return doc;
}

/** Open the session, then its scan, and run `during` once while the file of the scan is hashed. */
async function checked(doc: Doc, during: (b: App) => void): Promise<{ b: App; hashes: number }> {
  const b = await app();
  expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
  let hashes = 0;
  const digest = async (): Promise<{ sha256: null; note: string }> => {
    await new Promise((r) => setTimeout(r, 0));
    if (hashes++ === 0) during(b);
    return { sha256: null, note: 'not available' };
  };
  Object.assign(b.io.sourceIdentity!, { digest });
  await b.openStatic(SITE);
  await settled();
  await settled();
  expect(hashes).toBeGreaterThan(0);
  return { b, hashes };
}
/** Save view with the camera at `x`. */
const save = (x: number) => (b: App): void => {
  b.viewer.pose = { target: [5, 5, 0], position: [x, 60, 70] };
  b.saveView();
};

describe('a view saved while a waiting session is checked', () => {
  it('is listed after the view of the session when that is applied', async () => {
    const { b } = await checked(await saved(true), save(50));
    expect(names(b)).toEqual(['View 1', 'View 2']);
    expect(b.views()[1]!.pose.position[0]).toBe(50);
    expect(b.listed.views).toEqual(['View 1', 'View 2']);
  });

  it('stays alone in the list when the session is refused', async () => {
    const { b } = await checked(await saved(false), save(50));
    expect(names(b)).toEqual(['View 2']);
    expect(b.listed.views).toEqual(['View 2']);
  });

  it('keeps its own name, with a number when the session has a view of that name', async () => {
    const { b } = await checked(await saved(true), (x) => { save(50)(x); x.bookmarks.rename(1, 'View 1'); });
    expect(names(b)).toEqual(['View 1', 'View 1 (2)']);
    expect(b.views().map((v) => v.pose.position[0])).toEqual([11, 50]);
  });

  it('stays when a layer is placed elsewhere before the session is applied, which checks it a second time', async () => {
    const doc = await saved(true, true);
    const { b, hashes } = await checked(doc, (x) => {
      save(50)(x);
      // The question about the source of the measurement is open when the layer moves.
      x.confirm.mockImplementationOnce(() => {
        const at = x.io.layerOrigin!;
        Object.assign(x.io, { layerOrigin: (id: string) => { const o = at(id); return o && [o[0] + 1, o[1], o[2]]; } });
        return Promise.resolve(true);
      });
    });
    expect(hashes).toBe(2);
    expect(names(b)).toEqual(['View 1', 'View 2']);
  });

  it('leaves the list of the session alone when the user saves none', async () => {
    expect(names((await checked(await saved(true), () => {})).b)).toEqual(['View 1']);
    expect(names((await checked(await saved(false), () => {})).b)).toEqual([]);
  });
});
