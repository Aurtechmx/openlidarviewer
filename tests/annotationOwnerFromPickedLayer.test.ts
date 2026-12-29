/**
 * tests/annotationOwnerFromPickedLayer.test.ts
 *
 * A note belongs to the scan it was placed on. With two scans open, a click on
 * scan A while scan B is the selected layer must record A as the owner, the
 * same way a measurement records the layer each point was picked on. A pick
 * that names no cloud (a streamed scan) keeps the active-layer owner, and a
 * single open scan still records no owner at all. A note whose scan is closed
 * before Save is not saved, so it never lands on another scan. A streamed scan
 * that another one replaces is closed in the same way.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { annotationGeorefFor, streamedAnnotationGeoref } from '../src/render/annotate/pickGeoref';
import { createLayerIdentityService } from '../src/app/layerIdentityService';
import type { LayerFingerprint } from '../src/model/layerIdentity';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true, textarea: true, noResizeObserver: true });
  const g = globalThis as unknown as Record<string, unknown>;
  (g.document as Record<string, unknown>).querySelector = () => null;
  g.window = { innerWidth: 1280, innerHeight: 800 };
});

const FP_A: LayerFingerprint = { fileName: 'a.laz', sourcePoints: 1_000_000, width: 120, depth: 80, height: 12, epsg: 25830 };
const FP_B: LayerFingerprint = { fileName: 'b.laz', sourcePoints: 250_000, width: 60, depth: 40, height: 9, epsg: 25830 };
const FP_C: LayerFingerprint = { fileName: 'c.laz', sourcePoints: 500_000, width: 90, depth: 70, height: 6, epsg: 25830 };

const cloudA = { name: 'a.laz', worldXYZ: (): [number, number, number] => [1, 2, 3] };
const cloudB = { name: 'b.laz', worldXYZ: (): [number, number, number] => [4, 5, 6] };
const cloudC = { name: 'c.laz', worldXYZ: (): [number, number, number] => [7, 8, 9] };

/** Two scans open, B selected, the controller wired the way openScan wires it. */
async function twoScans(open: Array<'A' | 'B' | 'C'> = ['A', 'B']) {
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const c = new AnnotationController();
  await c.ensureEditor();
  let n = 0;
  const svc = createLayerIdentityService({ generateId: () => `layer_${n++}` });
  const viewerIds = open.map((_, i) => `cloud_${i}`);
  const objects = open.map((k) => ({ A: cloudA, B: cloudB, C: cloudC })[k]);
  open.forEach((k, i) => svc.bindOnLoad(viewerIds[i]!, { A: FP_A, B: FP_B, C: FP_C }[k], `${k.toLowerCase()}.laz`, viewerIds.slice(0, i)));
  const active = viewerIds[viewerIds.length - 1]!;
  svc.ensureStoresWired([c], () => active, () => viewerIds.length);
  c.setLayerResolver((obj) => (viewerIds.length > 1 ? svc.stableIdFor(viewerIds[objects.indexOf(obj as typeof cloudA)] ?? '') : null));
  c.setLayerPresence((obj) => objects.includes(obj as typeof cloudA));
  const ids = viewerIds.map((v) => svc.stableIdFor(v)!);
  const card = c.editorElement as unknown as FakeEl;
  const begin = (cloud: typeof cloudA | null): void => {
    c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0, undefined, cloud ? annotationGeorefFor({ cloud, index: 0 }, null) : undefined);
  };
  const save = (): void => card.querySelectorAll('.olv-anno-editor-save')[0].click();
  const place = (cloud: typeof cloudA | null): void => { begin(cloud); save(); };
  /** Close a scan the way the viewer does: its cloud and id leave the lists. */
  const close = (cloud: typeof cloudA): void => {
    const i = objects.indexOf(cloud);
    objects.splice(i, 1);
    viewerIds.splice(i, 1);
  };
  return { c, svc, place, begin, save, close, ids };
}

describe('the owner of a new note', () => {
  it('is the scan the note was placed on, not the selected scan', async () => {
    const h = await twoScans();
    h.place(cloudA);
    const [note] = h.c.getAnnotations();
    expect(note!.owner).toEqual({ layerId: h.ids[0], frame: 'project' });
    expect(note!.layerId).toBe('a.laz');
  });

  it('is the selected scan when the pick names no cloud', async () => {
    const h = await twoScans();
    h.place(null);
    expect(h.c.getAnnotations()[0]!.owner?.layerId).toBe(h.ids[1]);
  });

  it('is not recorded while a single scan is open', async () => {
    const h = await twoScans(['A']);
    h.place(cloudA);
    expect(h.c.getAnnotations()[0]!.owner).toBeUndefined();
  });

  it('survives a session save and reopen', async () => {
    const { serializeSession, parseSession } = await import('../src/io/session');
    const h = await twoScans();
    h.place(cloudA);
    const reread = parseSession(serializeSession({
      upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
      annotations: h.c.getAnnotations().map((a) => ({ ...a })), software: 'test',
    }));
    expect(reread.annotations[0]!.owner).toEqual({ layerId: h.ids[0], frame: 'project' });
  });

  for (const open of [['A', 'B', 'C'], ['A', 'B']] as const) {
    it(`is not saved when its scan is closed before Save (${open.length} scans open)`, async () => {
      const h = await twoScans([...open]);
      h.begin(cloudA);
      h.close(cloudA);
      h.save();
      expect(h.c.getAnnotations()).toEqual([]);
    });
  }
});

describe('a card left open while one streamed scan replaces another', () => {
  const site = { name: 'site.copc.laz', renderOrigin: [500000, 4100000, 200] as const };
  const next = { name: 'next.copc.laz', renderOrigin: [612000, 3950000, 40] as const };
  const at = { x: 12.5, y: -3.25, z: 4 };
  type Scan = typeof site | typeof next;

  /** `site` open alone, and the controller told which scan is open. */
  async function streamed() {
    const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
    const c = new AnnotationController();
    await c.ensureEditor();
    let open: Scan = site;
    c.setLayerPresence((scan) => scan === open);
    const card = c.editorElement as unknown as FakeEl;
    return {
      c,
      pick: (scan: Scan): void => c.beginDraft(at, 0, 0, undefined, streamedAnnotationGeoref(at, scan, 'WGS 84 / UTM zone 13N')),
      press: (button: 'save' | 'move'): void => card.querySelectorAll(`.olv-anno-editor-${button}`)[0]!.click(),
      replace: (): void => { open = next; },
      hint: (): string => (c.hint as unknown as FakeEl).textContent,
    };
  }

  it('saves no note on the new scan, and says why', async () => {
    const h = await streamed();
    h.pick(site);
    h.replace();
    h.press('save');
    expect(h.c.getAnnotations()).toEqual([]);
    expect(h.hint()).toContain('The scan this point was picked on was closed, so the annotation was not saved');
  });

  it('saves a note picked on the scan that is open', async () => {
    const h = await streamed();
    h.replace();
    h.pick(next);
    h.press('save');
    expect(h.c.getAnnotations()).toHaveLength(1);
    expect(h.c.getAnnotations()[0]).toMatchObject({ layerId: 'next.copc.laz', localPosition: at, worldPosition: { x: 612012.5, y: 3949996.75, z: 44 } });
  });

  it('leaves a pin where it is when the new spot was picked on the replaced scan', async () => {
    const h = await streamed();
    h.replace();
    h.pick(next);
    h.press('save');
    const [note] = h.c.getAnnotations();
    h.c.setActive(true);
    h.c.beginEdit(note!.id, 0, 0);
    h.press('move');
    h.pick(site);
    expect(h.c.getAnnotations()).toEqual([note]);
    expect(h.hint()).toContain('The scan this point was picked on was closed, so the pin was not moved');
  });
});
