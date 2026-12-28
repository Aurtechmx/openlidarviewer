/**
 * inspectorLayerRemove.test.ts: the × of a layer row asks before the last scan
 * is closed, and only then. What these tests would catch: a question that says
 * the measurements are cleared while a streamed scan, or the preview of one
 * whose index is being built, stays open and nothing is cleared.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfirmOptions } from '../src/ui/Modal';

const asked: ConfirmOptions[] = [];
const answer = { ok: true };
vi.mock('../src/ui/Modal', async (importActual) => ({
  ...(await importActual<typeof import('../src/ui/Modal')>()),
  openConfirm: (o: ConfirmOptions) => { asked.push(o); return Promise.resolve(answer.ok); },
}));

import { Inspector, type InspectorCallbacks } from '../src/ui/Inspector';
import { byClass, FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = { setTimeout, clearTimeout, localStorage: undefined, confirm: () => true };
  g.HTMLSelectElement = class {};
  g.HTMLTextAreaElement = class {};
});
beforeEach(() => { asked.length = 0; answer.ok = true; });

const removed: string[] = [];
/** A panel with `layers` in its list. A stream or a preview is on screen while `scene.stream` is set. */
function panel(layers: readonly string[], scene: { stream: boolean }, more: Partial<InspectorCallbacks> = {}) {
  removed.length = 0;
  const callbacks: Partial<InspectorCallbacks> = { onRemove: (id) => { removed.push(id); }, streamStays: () => scene.stream, ...more };
  const inspector = new Inspector(callbacks as InspectorCallbacks);
  for (const id of layers) inspector.addCloud(id, `${id}.las`, 1000);
  const row = (id: string): FakeEl => (inspector as unknown as { _layerRows: Map<string, FakeEl> })._layerRows.get(id)!;
  return { inspector, x: async (id: string) => { byClass(row(id), 'olv-layer-x')!.click(); await Promise.resolve(); await Promise.resolve(); } };
}

describe('the × of the last loaded layer', () => {
  it('asks nothing while the preview of a large LAS is on screen: the scan stays and its work is kept', async () => {
    // The panel is set to its streaming layout only when the index is finished.
    const { x } = panel(['a'], { stream: true });
    await x('a');
    expect(asked).toEqual([]);
    expect(removed).toEqual(['a']);
  });

  it('asks before the scan is closed when no stream is open, also in a panel left in its streaming layout', async () => {
    for (const layout of [false, true]) {
      asked.length = 0;
      const { inspector, x } = panel(['a'], { stream: false });
      inspector.setStreamingMode(layout);
      answer.ok = false;
      await x('a');
      expect(asked.map((o) => [o.title, o.message])).toEqual([['Close this scan?', 'Removing a.las closes the scan.\nPlaced measurements, saved views and annotations are cleared. Measurements cannot be restored.']]);
      expect(removed).toEqual([]);
      answer.ok = true;
      await x('a');
      expect(removed).toEqual(['a']);
    }
  });

  it('says that the text in an open annotation card goes too, when the scan is closed with it', async () => {
    for (const stream of [false, true]) {
      asked.length = 0;
      const { x } = panel(['a'], { stream }, { unsavedCard: () => true });
      await x('a');
      expect(asked.map((o) => o.message)).toEqual(stream ? [] : ['Removing a.las closes the scan.\nPlaced measurements, saved views and annotations are cleared. Measurements cannot be restored.\nThe unsaved annotation edit is discarded.']);
    }
  });

  it('asks about class edits beside a stream, and says nothing of the measurements', async () => {
    const { x } = panel(['a'], { stream: true }, { removalClassEditsLine: () => 'Export the scan first to keep them.' });
    await x('a');
    expect(asked.map((o) => o.message)).toEqual(['Removing a.las discards its class edits.\nExport the scan first to keep them.']);
  });

  it('main.ts answers with what the viewer holds', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main).toContain('streamStays: () => viewer.hasStreamingCloud,');
    expect(main).toContain('unsavedCard: () => viewer.annotate.hasUnsavedEdit,');
  });
});
