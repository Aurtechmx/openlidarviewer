/**
 * sessionOneSystem.test.ts: a session file holds one coordinate system, that of
 * the scan its summary names.
 *
 * A save names every other open scan whose system was set by hand, active or
 * not, with a large file streamed beside them and without one. The recovery
 * copy says nothing, and the scan the summary names is never in the message.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});
// Opening a scan starts the checksum of its file two seconds later, and the result reaches every page made in this test file. Here a checksum settles only when a test calls `checksum`.
vi.mock('../src/app/sourceDigestPrefetch', async (importActual) => ({ ...(await importActual<typeof import('../src/app/sourceDigestPrefetch')>()), prefetchDigestWhenIdle: () => {} }));

import { importSession } from '../src/app/sessionIo';
import { serializeForRecovery, serializePackagedSession } from '../src/app/sessionSnapshot';
import * as sessionModule from '../src/io/session';
import { app, NAME, pickStore, sessionFile, useSessionScenes, type App, type StaticLayer } from './support/sessionScenes';

useSessionScenes();

/** UTM zone 33N, UTM zone 34N, and a scan that states no system. */
const A: StaticLayer = { id: 's1', name: 'a.las', origin: [500000, 4000000, 200], crs: 'flat' };
const B: StaticLayer = { id: 's2', name: 'b.las', origin: [600000, 4100000, 100], crs: 'other' };
const PLAIN: StaticLayer = { id: 's3', name: 'plain.las', origin: [500000, 4000000, 200], crs: 'none' };
const BY_HAND = { epsg: 32632, source: 'user-override', userConfirmed: true };

/** A.las, b.las and plain.las open, UTM zone 32N set by hand for each of `set`, then the large file streamed beside them when asked, with `active` active. */
async function page(set: readonly StaticLayer[], active: StaticLayer, streamed = false): Promise<App> {
  const s = await app({ statics: [A, B, PLAIN] });
  for (const l of set) {
    s.deps.scans.setActive(l.id);
    s.pickCrs(32632);
  }
  if (streamed) await s.open(() => {});
  s.deps.scans.setActive(active.id);
  s.toasts.length = 0;
  return s;
}
const one = (name: string, of: string): string => `withheld: The coordinate system set for “${name}” left out of the session: a session holds the coordinate system of one scan, “${of}”.`;
const several = (names: string, of: string): string => `withheld: The coordinate systems set for ${names} left out of the session: a session holds the coordinate system of one scan, “${of}”.`;

describe('a system set by hand for a scan the summary of a saved session does not name', () => {
  it.each([
    ['a scan that is not active', [PLAIN], A, false, one('plain.las', 'a.las')],
    ['a scan that is not active, beside a streamed one', [PLAIN], A, true, one('plain.las', NAME)],
    ['the active scan, beside a streamed one', [PLAIN], PLAIN, true, one('plain.las', NAME)],
    ['two scans that are not active', [B, PLAIN], A, false, several('“b.las” and “plain.las”', 'a.las')],
    ['the active scan and another, beside a streamed one', [A, PLAIN], A, true, several('“a.las” and “plain.las”', NAME)],
    ['three scans beside a streamed one', [A, B, PLAIN], B, true, several('“a.las”, “b.las” and “plain.las”', NAME)],
  ] as const)('is told of once: %s', async (_what, set, active, streamed, said) => {
    const s = await page(set, active, streamed);
    const doc = s.save();
    expect(doc.scanSummary!.fileName).toBe(streamed ? NAME : active.name);
    expect(doc.crs?.epsg).not.toBe(32632);
    expect(s.toasts).toEqual([said]);
  });

  it('leaves out of the message the scan the summary names, whose system the file holds', async () => {
    const s = await page([PLAIN], PLAIN);
    expect(s.save()).toMatchObject({ scanSummary: { fileName: 'plain.las' }, crs: BY_HAND });
    expect(s.toasts).toEqual([]);
    const both = await page([A, PLAIN], PLAIN);
    expect(both.save()).toMatchObject({ scanSummary: { fileName: 'plain.las' }, crs: BY_HAND });
    expect(both.toasts).toEqual([one('a.las', 'plain.las')]);
  });

  it('is not told of once the scan has the system of its file again, or is closed', async () => {
    const s = await page([PLAIN], PLAIN);
    s.pickCrs(null, 'detected');
    s.deps.scans.setActive(A.id);
    s.save();
    expect(s.toasts).toEqual([]);
    const gone = await page([PLAIN], A);
    gone.removeStatic(PLAIN.id);
    gone.toasts.length = 0;
    gone.save();
    expect(gone.toasts).toEqual([]);
  });

  it('is told of when a session set it, or an earlier visit', async () => {
    const doc = (await page([PLAIN], PLAIN)).save();
    const s = await page([], A);
    expect(await importSession(sessionFile(doc), {}, s.io), s.toasts.join(' | ')).toBe(true);
    s.toasts.length = 0;
    s.save();
    expect(s.toasts).toEqual([one('plain.las', 'a.las')]);

    const picks = pickStore();
    const first = await app({ statics: [PLAIN], picks });
    first.pickCrs(32632);
    await first.checksum(PLAIN.id);
    const next = await app({ statics: [A, PLAIN], picks });
    next.save();
    expect(next.toasts).toEqual([]);
    await next.checksum(PLAIN.id);
    next.save();
    expect(next.toasts).toEqual([one('plain.las', 'a.las')]);
  });

  it('is named in the notes of a review package, and not told of by the recovery copy', async () => {
    for (const [streamed, of] of [[false, 'a.las'], [true, NAME]] as const) {
      const s = await page([PLAIN], A, streamed);
      const notes: string[] = [];
      serializePackagedSession(sessionModule, s.saveDeps(), (sentence) => { notes.push(`withheld: ${sentence}`); });
      expect(notes).toEqual([one('plain.las', of)]);
      const copy = serializeForRecovery(sessionModule, { ...s.saveDeps(), onWithheld: undefined });
      expect(sessionModule.parseSession(copy!).scanSummary!.fileName).toBe(of);
      expect(s.toasts).toEqual([]);
    }
  });

  it('is read by the app from the one resolve of a loaded layer', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const from = main.indexOf('const sessionSnapshotDeps: SessionSnapshotDeps = {');
    expect(from).toBeGreaterThan(-1);
    expect(main.slice(from, main.indexOf(' };\n', from))).toContain('layerCrs: (c) => resolveLayerCrs(crsService, c)');
  });
});
