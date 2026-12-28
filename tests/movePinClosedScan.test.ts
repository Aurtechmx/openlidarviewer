/**
 * movePinClosedScan.test.ts: a pin moved while the scan of its note is closed
 * belongs to the scan the new point was picked on, so a session keeps it and it
 * stays at its survey position when that scan is drawn from another origin.
 * A card open on a streamed scan that a large LAS replaces is on a closed scan.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { activateCommittedStreamingCloud } from '../src/app/openStreaming';
import type { AnnotationController } from '../src/render/annotate/AnnotationController';
import type { AnnotationGeoref } from '../src/render/annotate/pickGeoref';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';
import { NAME, add, app, savedAt, sub, useSessionScenes, type App, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();
beforeAll(() => { Object.assign((globalThis as unknown as { window: object }).window, { innerWidth: 1280, innerHeight: 800 }); });

const A: StaticLayer = { id: 'a', name: 'a.las', origin: [399000, 5199000, 10], crs: 'flat' };
const B: StaticLayer = { id: 'b', name: 'b.las', origin: [401200, 5198500, 30], crs: 'none' };
const C: StaticLayer = { id: 'c', name: 'c.las', origin: [402500, 5203000, 30], crs: 'none' };
/** A place on a.las, one on b.las, and one on the streamed scan. */
const ON_A: V3 = [399050, 5199060, 12];
const ON_B: V3 = [401300, 5198600, 32];
const ON_STREAM: V3 = [400050, 5200050, 57];

interface Tools { readonly a: App; readonly annotate: AnnotationController }

/** The app over the real annotation controller, with its card loaded. */
async function real(statics: StaticLayer[]): Promise<Tools> {
  installFakeDom({ ns: true, textarea: true, noResizeObserver: true });
  Object.assign((globalThis as unknown as { document: object }).document, { body: { classList: { add: () => {}, remove: () => {} } }, querySelector: () => null });
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const annotate = new AnnotationController();
  await annotate.ensureEditor();
  const a = await app({ statics, annotate });
  annotate.setActive(true);
  return { a, annotate };
}
const base = (a: App, id: string): V3 => [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
/** Click the point `at` on the layer `id`, or on the streamed scan. */
function click({ a, annotate }: Tools, id: string | 'stream', at: V3): void {
  const stream = id === 'stream' ? a.viewer.streamingCloud! : null;
  const cloud = stream ?? a.clouds.get(id)!;
  const [x, y, z] = sub(at, stream ? stream.renderOrigin : base(a, id));
  const georef: AnnotationGeoref = {
    worldPosition: { x: at[0], y: at[1], z: at[2] }, layerId: (cloud as { name: string }).name, ...(stream ? { pickedStream: stream } : { pickedCloud: cloud }),
  };
  annotate.beginDraft({ x, y, z }, 0, 0, undefined, georef);
}
const press = ({ annotate }: Tools, button: string): void => (annotate.editorElement as unknown as FakeEl).querySelectorAll(`.olv-anno-editor-${button}`)[0]!.click();
/** Place a note at `at` on the layer `id`. Returns its id. */
function note(t: Tools, id: string, at: V3): string {
  click(t, id, at);
  press(t, 'save');
  return t.annotate.getAnnotations().at(-1)!.id;
}
/** Move pin on the card of the note `n`, then a click on `at`. */
function movePin(t: Tools, n: string, id: string, at: V3): void {
  t.annotate.beginEdit(n, 0, 0);
  press(t, 'move');
  click(t, id, at);
}
const near = (got: readonly number[], want: readonly number[]): void => { got.forEach((c, k) => expect(c, `${got.join()} is ${want.join()}`).toBeCloseTo(want[k]!, 6)); };

describe('Move pin while the scan of the note is closed', () => {
  /** A note on a.las, which is closed, with its pin moved to b.las, the one open scan. */
  const moved = async (): Promise<Tools & { n: string }> => {
    const t = await real([A, B]);
    const n = note(t, 'a', ON_A);
    t.a.removeStatic('a');
    t.a.toasts.length = 0;
    movePin(t, n, 'b', ON_B);
    return { ...t, n };
  };

  it('keeps the note in a session of the open scan', async () => {
    const { a, n } = await moved();
    const doc = a.save();
    expect(a.toasts).toEqual([]);
    expect(doc.annotations.map((x) => x.id)).toEqual([n]);
    near(savedAt(doc, n)[0]!, ON_B);
  });

  it('keeps the note at its survey position when the open scan is drawn elsewhere', async () => {
    const { a, annotate, n } = await moved();
    await a.openStatic(C);
    a.deps.scans.setActive('b');
    const was = base(a, 'b');
    await a.openStatic({ ...A, id: 'a2' });
    a.deps.scans.setActive('b');
    a.pickCrs(32633);
    expect(base(a, 'b')).not.toEqual(was);
    const { x, y, z } = annotate.get(n)!.localPosition;
    near(add([x, y, z], base(a, 'b')), ON_B);
    expect(annotate.get(n)!.owner?.layerId).toBe(a.identity.stableIdFor('b'));
  });

  it('gives the note back to the closed scan on Undo', async () => {
    const { a, annotate, n } = await moved();
    annotate.undo();
    await a.openStatic({ ...A, id: 'a2' });
    const { x, y, z } = annotate.get(n)!.localPosition;
    near(add([x, y, z], base(a, 'a2')), ON_A);
    expect(annotate.get(n)!.owner?.layerId).toBe(a.identity.stableIdFor('a2'));
  });

  it('keeps the note in a session of the streamed scan, also once that is the only one open', async () => {
    const t = await real([A, B]);
    await t.a.open(() => {});
    const n = note(t, 'a', ON_A);
    t.a.removeStatic('a');
    movePin(t, n, 'stream', ON_STREAM);
    t.a.removeStatic('b');
    t.a.toasts.length = 0;
    const doc = t.a.save();
    expect(t.a.toasts).toEqual([]);
    expect(doc.annotations.map((x) => x.id)).toEqual([n]);
    near(savedAt(doc, n)[0]!, ON_STREAM);
  });
});

describe('a note card left open while a large LAS is indexed', () => {
  const COPC_AT: V3 = [500000, 4100000, 200];
  const copc = {
    id: 'streaming:site', kind: 'copc', name: 'site.copc.laz', renderOrigin: COPC_AT, sourcePointCount: 5_000_000,
    dataBounds: () => [0, 0, 0, 100, 100, 20], crs: () => ({ name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnit: 'metre' }), availableColorModes: () => [],
  };
  const hint = ({ annotate }: Tools): string => (annotate.hint as unknown as FakeEl).textContent;

  it('is not saved on the LAS when its point was picked on the COPC the LAS replaced', async () => {
    const t = await real([]);
    await t.a.viewer.attachStreamingCloud(copc);
    activateCommittedStreamingCloud(copc as never, t.a.streaming);
    await t.a.open(() => { click(t, 'stream', add(COPC_AT, [12.5, 40, 3])); });
    expect(t.a.viewer.streamingCloud).toMatchObject({ name: NAME });
    press(t, 'save');
    expect(t.annotate.getAnnotations()).toEqual([]);
    expect(hint(t)).toContain('The scan this point was picked on was closed, so the annotation was not saved');
  });

  it('is saved when its point was picked on the preview of that LAS', async () => {
    const t = await real([A]);
    t.a.removeStatic('a');
    await t.a.open(() => { click(t, 'stream', ON_STREAM); });
    expect(t.annotate.isEditing).toBe(true);
    press(t, 'save');
    expect(t.annotate.getAnnotations()).toHaveLength(1);
    const { x, y, z } = t.annotate.getAnnotations()[0]!.localPosition;
    near(add([x, y, z], t.a.viewer.streamingCloud!.renderOrigin), ON_STREAM);
  });
});
