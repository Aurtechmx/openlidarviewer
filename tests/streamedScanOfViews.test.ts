/**
 * streamedScanOfViews.test.ts: a view saved while a COPC or EPT scan is open
 * records that scan, so it is not read as a view of a scan opened after it. A
 * session of the streamed scan alone keeps its form.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { activateCommittedStreamingCloud } from '../src/app/openStreaming';
import { openScan } from '../src/app/openScan';
import { heldSessionWork, holdSessionWork } from '../src/app/pendingSessionRestore';
import { importSession as runImport } from '../src/app/sessionIo';
import { NAME, SECOND, add, app, sessionFile, settled, useSessionScenes, type App, type V3 } from './support/sessionScenes';

useSessionScenes();

const AT: V3 = [500000, 4000000, 100];
const PRINT = `olvsrc1-copc:${'a'.repeat(64)}`;
let opened = 0;
/** A streamed source as its open attaches it. Each open has its own id. */
const source = (over: Record<string, unknown> = {}) => ({
  id: `streaming:${opened++}`, kind: 'copc', name: 'site.copc.laz', renderOrigin: AT, sourcePointCount: 5_000_000, sourceDigest: PRINT,
  dataBounds: () => [0, 0, 0, 100, 100, 20], crs: () => ({ name: 'UTM 13N', epsg: 32613, linearUnit: 'metre' }), availableColorModes: () => [], ...over,
});
async function streamed(over: Record<string, unknown> = {}): Promise<App> {
  const a = await app();
  await a.viewer.attachStreamingCloud(source(over));
  return a;
}
/** Look at a place, set a clip box there and save the view. */
function saveViewAt(a: App, p: V3): void {
  a.viewer.applyCameraPose({ target: p, position: add(p, [20, 20, 11]) });
  a.viewer.setClip({ box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true });
  a.saveView();
}

describe('a view saved on a streamed scan', () => {
  it.each(['copc', 'ept'])('records the %s scan for its camera and its clip box', async (kind) => {
    const a = await streamed({ kind });
    saveViewAt(a, [10, 10, 1]);
    const [view] = a.views();
    expect(view!.scan).toMatchObject({ sourceName: 'site.copc.laz', contentFingerprint: PRINT, sourceOrigin: AT, upAxis: 'z' });
    // The clip box is on the scan of the camera, which one record says.
    expect(view!.clipScans).toBeUndefined();
  });

  it.each([
    ['its content has no fingerprint', { sourceDigest: null }],
    ['it states no point count, as 3D Tiles', { kind: '3dtiles', sourceDigest: undefined, sourcePointCount: null }],
  ])('records no scan when %s', async (_why, over) => {
    const a = await streamed(over);
    saveViewAt(a, [10, 10, 1]);
    expect(a.views()).toHaveLength(1);
    expect(a.views()[0]).not.toHaveProperty('scan');
  });

  it.each([
    ['Replace was chosen', 'replace' as const],
    ['nothing was asked', 'none' as const],
  ])('goes with that scan when a large LAS replaces it after %s, and a message says so', async (_why, answer) => {
    const a = await streamed();
    Object.assign(a.streaming, { replaceGuard: async () => answer });
    await a.open(() => { saveViewAt(a, [10, 10, 1]); });
    expect(a.viewer.streamingCloud).toMatchObject({ name: NAME });
    expect(a.toasts).toContain(`1 view saved while ${NAME} was opening belongs to the replaced scan and is removed.`);
    expect(a.views()).toEqual([]);
    expect(a.listed.views).toEqual([]);
    expect(a.save().views).toEqual([]);
  });

  it('stays when its scan is replaced beside a loaded layer, and is held once the new scan is alone, whose session leaves it out and says why', async () => {
    const a = await app({ statics: [{ id: 'roof', name: 'roof.las', origin: AT }] });
    await a.open(() => {});
    saveViewAt(a, [10, 10, 1]);
    await a.open(() => {}, SECOND, 'second.las');
    expect(a.views()).toHaveLength(1);
    a.removeStatic('roof');
    expect(a.viewer.streamingCloud).toMatchObject({ name: 'second.las' });
    expect([a.views(), a.listed.views]).toEqual([[], []]);
    expect(a.toasts.at(-1)).toMatch(new RegExp(`^1 saved view on “${NAME}” is kept\\. `));
    a.toasts.length = 0;
    expect(a.save().views).toEqual([]);
    expect(a.toasts.join(' ')).toContain(`1 item waiting for its scan left out of the session: no open scan has a proven identity to record it against. Open “${NAME}”, then save the session again.`);
  });
});

describe('the first view saved after one streamed scan replaced another', () => {
  it('is on the scan that is open, whose open framed the camera', async () => {
    const a = await streamed();
    a.saveView();
    a.bookmarks.clear();
    const next = source({ name: 'next.copc.laz', sourceDigest: `olvsrc1-copc:${'b'.repeat(64)}` });
    await a.viewer.attachStreamingCloud(next);
    activateCommittedStreamingCloud(next as never, a.streaming);
    saveViewAt(a, [30, 30, 3]);
    expect(a.views()[0]!.scan).toMatchObject({ sourceName: 'next.copc.laz' });
  });
});

describe('a view saved after a COPC replaced another that was framed at the same pose', () => {
  /** The start of a COPC file, as far as the open reads it to tell the format. */
  const copcFile = (name: string): File => {
    const head = new Uint8Array(1024);
    head.set(new TextEncoder().encode('LASF'), 0);
    head.set(new TextEncoder().encode('copc'), 377);
    head[393] = 1;
    return new File([head], name);
  };
  const FRAMED = { target: [50, 50, 10] as V3, position: [150, 150, 60] as V3 };
  /** Open a COPC from a file: its attach frames the camera, then the open is published. */
  const openCopc = (a: App, name: string, digit: string): Promise<void> => openScan(copcFile(name), {
    ...a.deps,
    openLocalCopc: async (file) => {
      const scan = source({ name: file.name, sourceDigest: `olvsrc1-copc:${digit.repeat(64)}` });
      await a.viewer.attachStreamingCloud(scan);
      a.viewer.applyCameraPose(FRAMED);
      activateCommittedStreamingCloud(scan as never, a.streaming);
    },
  });

  it('names the second file when the camera was not moved', async () => {
    const a = await app();
    await openCopc(a, 'first.copc.laz', 'a');
    await openCopc(a, 'second.copc.laz', 'b');
    expect(a.errors).toEqual([]);
    a.saveView();
    expect(a.views()).toHaveLength(1);
    expect(a.views()[0]!.pose).toMatchObject(FRAMED);
    expect(a.views()[0]!.scan).toMatchObject({ sourceName: 'second.copc.laz', contentFingerprint: `olvsrc1-copc:${'b'.repeat(64)}` });
  });
});

describe('a view held for a COPC that is not open', () => {
  it('names that file with the id of its new layer when the file opens again', async () => {
    const a = await streamed();
    saveViewAt(a, [10, 10, 1]);
    const { name, pose, scan } = a.views()[0]!;
    holdSessionWork({
      upAxis: 'z', projectOrigin: AT, layers: [scan!], measurements: [], annotations: [],
      views: [{ layerId: scan!.layerId, view: { name, camera: pose } }],
    });
    const b = await app();
    const again = source();
    await b.viewer.attachStreamingCloud(again);
    activateCommittedStreamingCloud(again as never, b.streaming);
    await settled();
    expect(heldSessionWork()).toBeNull();
    expect(b.views()).toHaveLength(1);
    expect(b.views()[0]!.pose.target).toEqual([10, 10, 1]);
    expect(b.views()[0]!.scan).toMatchObject({ layerId: `preview-${again.id}`, sourceName: 'site.copc.laz', contentFingerprint: PRINT });
    expect(b.views()[0]!.scan!.layerId).not.toBe(scan!.layerId);
  });
});

describe('a session of a streamed scan alone', () => {
  it('names no layer for a view, the camera or the clip box', async () => {
    const a = await streamed();
    saveViewAt(a, [10, 10, 1]);
    const doc = a.save(true);
    expect(a.toasts).toEqual([]);
    expect(doc.projectFrame).toBeUndefined();
    expect(doc.scanSummary).toMatchObject({ fileName: 'site.copc.laz', contentFingerprint: PRINT });
    expect(doc.views).toHaveLength(1);
    expect(doc.views[0]).not.toHaveProperty('layerId');
    expect(doc.views[0]!.camera.target).toEqual([10, 10, 1]);
    expect(doc.views[0]!.clip!.box.min).toEqual([10, 10, 1]);
    expect(doc).not.toHaveProperty('cameraLayerId');
    expect(doc).not.toHaveProperty('clipLayerId');
  });

  it('opens on its scan with its views in place, recorded on that scan', async () => {
    const a = await streamed();
    saveViewAt(a, [10, 10, 1]);
    const doc = a.save(true);
    const next = await streamed();
    expect(await runImport(sessionFile(doc), {}, next.io)).toBe(true);
    await settled();
    expect(next.views()).toHaveLength(1);
    expect(next.views()[0]!.pose.target).toEqual([10, 10, 1]);
    expect(next.views()[0]!.state!.clip!.box.min).toEqual([10, 10, 1]);
    expect(next.views()[0]!.scan).toMatchObject({ sourceName: 'site.copc.laz' });
    expect(next.viewer.pose.target).toEqual([10, 10, 1]);
    expect(next.save(true).views).toEqual(doc.views);
  });
});
