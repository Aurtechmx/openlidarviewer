/**
 * annotationMovePin.test.ts
 *
 * A placed pin can be moved without retyping it: Move pin on its Edit card,
 * then a click on the scan, as one undo step that re-reads the position, its
 * survey coordinate, its coordinate system and the layer it sits on. While a
 * new note's card is untouched, a click elsewhere on the scan moves it there.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { FakeEl } from './support/measurePanelDom';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    querySelector: () => null,
    contains: () => true,
    activeElement: null,
  };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
  g.HTMLTextAreaElement = class HTMLTextAreaElement {};
  g.window = { innerWidth: 1280, innerHeight: 800 };
  g.ResizeObserver = class { observe(): void {} disconnect(): void {} };
});

async function rig() {
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const c = new AnnotationController();
  await c.ensureEditor();
  const card = c.editorElement as unknown as FakeEl;
  const q = (sel: string) => card.querySelectorAll(sel)[0]!;
  const text = (): string => (c.hint as unknown as FakeEl).textContent ?? '';
  return { c, q, text, save: () => q('.olv-anno-editor-save').click() };
}

const layerA = { name: 'A' };
const layerB = { name: 'B' };

describe('Move pin', () => {
  it('moves a placed pin in one undo step and keeps its fields', async () => {
    const r = await rig();
    r.c.setLayerResolver((l) => (l === layerA ? 'layer-a' : l === layerB ? 'layer-b' : null));
    r.c.setActive(true);
    const a = r.c.add(
      { title: 'Crack', note: 'Wide', type: 'issue', localPosition: { x: 0, y: 0, z: 0 }, worldPosition: { x: 10, y: 0, z: 0 }, layerId: 'layer-a', crs: 'EPSG:1' },
      { layerId: 'layer-a', frame: 'project' },
    );
    r.c.resetHistory();
    r.c.beginEdit(a.id, 0, 0);
    expect(r.c.acceptsScenePick).toBe(false);
    const move = r.q('.olv-anno-editor-move');
    expect(move.textContent).toBe('Move pin');
    move.click();
    expect(r.c.acceptsScenePick).toBe(true);
    expect(r.text()).toContain('Click the new spot for pin #1');

    r.c.beginDraft({ x: 5, y: 6, z: 7 }, 0, 0, undefined, { worldPosition: { x: 15, y: 6, z: 7 }, layerId: 'layer-b', pickedCloud: layerB });
    const moved = r.c.get(a.id)!;
    expect(moved.localPosition).toEqual({ x: 5, y: 6, z: 7 });
    expect(moved.worldPosition).toEqual({ x: 15, y: 6, z: 7 });
    expect(moved.crs).toBeUndefined();
    expect(moved.layerId).toBe('layer-b');
    expect(moved.owner).toEqual({ layerId: 'layer-b', frame: 'project' });
    expect(moved.title).toBe('Crack');
    expect(moved.note).toBe('Wide');
    expect(r.text()).toContain('Pin #1 moved');
    expect(r.c.acceptsScenePick).toBe(false);
    expect(r.c.isEditing).toBe(true);

    r.c.undo();
    expect(r.c.get(a.id)!.localPosition).toEqual({ x: 0, y: 0, z: 0 });
    expect(r.c.canUndo).toBe(false);
  });

  it('takes the camera view of the click when it goes to another scan, and keeps its own on the same one', async () => {
    const r = await rig();
    r.c.setLayerResolver((l) => (l === layerA ? 'layer-a' : 'layer-b'));
    r.c.setActive(true);
    const saved = { position: [1, 1, 1] as [number, number, number], target: [0, 0, 0] as [number, number, number] };
    const here = { position: [9, 9, 9] as [number, number, number], target: [5, 5, 5] as [number, number, number] };
    const move = (id: string, cloud: { name: string }, camera?: typeof here) => {
      r.c.beginEdit(id, 0, 0);
      r.q('.olv-anno-editor-move').click();
      expect(r.text()).toContain('Click the new spot for pin #1. Its title and note stay.');
      r.c.beginDraft({ x: 5, y: 5, z: 5 }, 0, 0, camera, { worldPosition: { x: 5, y: 5, z: 5 }, layerId: `${cloud.name}.las`, pickedCloud: cloud });
      return r.c.get(id)!;
    };
    const a = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 }, cameraState: saved }, { layerId: 'layer-a', frame: 'project' });
    expect(move(a.id, layerA, here).cameraState).toEqual(saved);
    expect(r.text()).toContain('Pin #1 moved. The saved camera view is unchanged.');
    expect(move(a.id, layerB, here).cameraState).toEqual(here);
    expect(r.text()).toContain('Pin #1 moved to another scan. Its saved camera view is the view at that click.');
    r.c.undo();
    expect(r.c.get(a.id)!.cameraState).toEqual(saved);
    expect(move(a.id, layerB)).not.toHaveProperty('cameraState');
    expect(r.text()).toContain('Pin #1 moved to another scan. It has no saved camera view.');
  });

  it('gives no camera view to a pin that had none, and reads the file name when no owner is recorded', async () => {
    const r = await rig();
    r.c.setActive(true);
    const camera = { position: [9, 9, 9] as [number, number, number], target: [5, 5, 5] as [number, number, number] };
    const move = (id: string, file: string) => {
      r.c.beginEdit(id, 0, 0);
      r.q('.olv-anno-editor-move').click();
      r.c.beginDraft({ x: 5, y: 5, z: 5 }, 0, 0, camera, { worldPosition: { x: 5, y: 5, z: 5 }, layerId: file });
      return r.c.get(id)!.cameraState;
    };
    const plain = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 }, layerId: 'a.las' });
    expect(move(plain.id, 'b.las')).toBeUndefined();
    const own = { ...camera, position: [1, 1, 1] as [number, number, number] };
    const b = r.c.add({ title: 'B', type: 'note', localPosition: { x: 0, y: 0, z: 0 }, layerId: 'a.las', cameraState: own });
    expect(move(b.id, 'a.las')).toEqual(own);
    expect(move(b.id, 'b.las')).toEqual(camera);
  });

  it('updates the open card when the pin lands on a survey coordinate', async () => {
    const r = await rig();
    r.c.setActive(true);
    const a = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 } });
    r.c.beginEdit(a.id, 0, 0);
    const note = r.q('.olv-anno-editor-position');
    expect(note.textContent).toBe('Position kept in viewer coordinates only.');
    expect(note.className).not.toContain('olv-hidden');
    r.q('.olv-anno-editor-move').click();
    r.c.beginDraft({ x: 1, y: 1, z: 1 }, 0, 0, undefined, { worldPosition: { x: 11, y: 1, z: 1 }, layerId: 'layer-a' });
    expect(note.className).toContain('olv-hidden');

    r.q('.olv-anno-editor-move').click();
    r.c.beginDraft({ x: 2, y: 2, z: 2 }, 0, 0);
    expect(note.textContent).toBe('Position kept in viewer coordinates only.');
    expect(note.className).not.toContain('olv-hidden');
  });

  it('takes the active layer as owner when the picked scan has no layer of its own', async () => {
    const r = await rig();
    r.c.setActive(true);
    r.c.setLayerResolver(() => null);
    r.c.setOwnerProvider(() => ({ layerId: 'layer-active', frame: 'project' }));
    const a = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 } }, { layerId: 'layer-a', frame: 'project' });
    r.c.beginEdit(a.id, 0, 0);
    r.q('.olv-anno-editor-move').click();
    r.c.beginDraft({ x: 1, y: 1, z: 1 }, 0, 0, undefined, { worldPosition: { x: 11, y: 1, z: 1 }, layerId: 'layer-x', pickedCloud: layerB });
    expect(r.c.get(a.id)!.owner).toEqual({ layerId: 'layer-active', frame: 'project' });
  });

  it('records no owner when a new note on the picked scan would record none', async () => {
    const r = await rig();
    r.c.setActive(true);
    r.c.setLayerResolver(() => null);
    r.c.setOwnerProvider(() => undefined);
    const a = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 } }, { layerId: 'layer-closed', frame: 'project' });
    r.c.beginEdit(a.id, 0, 0);
    r.q('.olv-anno-editor-move').click();
    r.c.beginDraft({ x: 1, y: 1, z: 1 }, 0, 0, undefined, { worldPosition: { x: 11, y: 1, z: 1 }, layerId: 'layer-b', pickedCloud: layerB });
    expect(r.c.get(a.id)).not.toHaveProperty('owner');
    r.c.undo();
    expect(r.c.get(a.id)!.owner).toEqual({ layerId: 'layer-closed', frame: 'project' });
  });

  it('is offered only while Annotate is on, and the card says how', async () => {
    const r = await rig();
    const a = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 } });
    r.c.beginEdit(a.id, 0, 0);
    const move = r.q('.olv-anno-editor-move') as FakeEl & { disabled: boolean };
    expect(move.disabled).toBe(true);
    expect(move.dataset.tip).toContain('Works while Annotate (A) is on.');
  });

  it('is not shown on a new note', async () => {
    const r = await rig();
    r.c.setActive(true);
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    expect(r.q('.olv-anno-editor-move').className).toContain('olv-hidden');
  });

  it('ends with the card', async () => {
    const r = await rig();
    r.c.setActive(true);
    const a = r.c.add({ title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 } });
    r.c.beginEdit(a.id, 0, 0);
    r.q('.olv-anno-editor-move').click();
    r.q('.olv-anno-editor-cancel').click();
    expect(r.c.acceptsScenePick).toBe(true);
    r.c.beginDraft({ x: 9, y: 9, z: 9 }, 0, 0);
    expect(r.c.get(a.id)!.localPosition).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe('a new note whose card is untouched', () => {
  it('moves to the next click on the scan', async () => {
    const r = await rig();
    r.c.setActive(true);
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    expect(r.c.acceptsScenePick).toBe(true);
    r.c.beginDraft({ x: 3, y: 3, z: 3 }, 0, 0);
    r.save();
    expect(r.c.getSummaries()).toHaveLength(1);
    expect(r.c.get(r.c.getSummaries()[0]!.id)!.localPosition).toEqual({ x: 3, y: 3, z: 3 });
  });

  it('stays put once something is typed or picked', async () => {
    const r = await rig();
    r.c.setActive(true);
    r.c.beginDraft({ x: 0, y: 0, z: 0 }, 0, 0);
    r.q('.olv-anno-chip-warning').click();
    expect(r.c.acceptsScenePick).toBe(false);
  });

  it('the scene asks the controller before it picks', () => {
    const src = readFileSync('src/render/Viewer.ts', 'utf8');
    expect(src).toContain('if (!this._annotate.acceptsScenePick) return;');
  });
});
