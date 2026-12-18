/**
 * lockedPickHints.test.ts
 *
 * Locked layers are left out of picking. A click on a drawn, locked scan with
 * Annotate or Inspect must say the scan is locked and how to unlock it, as
 * Measure does, not that there is no point. The Viewer wiring that asks the
 * locked question is pinned by its source text.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three/webgpu';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const viewerSrc = readFileSync(join(import.meta.dirname, '..', 'src', 'render', 'Viewer.ts'), 'utf8');
const bodyOf = (sig: string): string => {
  const start = viewerSrc.indexOf(sig);
  expect(start).toBeGreaterThan(-1);
  return viewerSrc.slice(start, viewerSrc.indexOf('\n  }\n', start));
};

describe('Annotate on a drawn, locked scan', () => {
  it('says the scan is locked and how to unlock it', async () => {
    const { AnnotationController, ANNOTATE_LOCKED_HINT } = await import('../src/render/annotate/AnnotationController');
    const c = new AnnotationController();
    c.pickMissed(true);
    const text = (c.hint as unknown as FakeEl).textContent ?? '';
    expect(text).toContain(ANNOTATE_LOCKED_HINT);
    expect(text).toMatch(/locked.*Unlock it with the lock button on its row in Data/);
    expect(text).not.toMatch(/No scan point there/);
    c.pickMissed();
    expect((c.hint as unknown as FakeEl).textContent).toMatch(/No scan point there/);
  });

  it('the Viewer asks whether a locked layer is under the missed click', async () => {
    expect(bodyOf('  private _handleAnnotateClick(')).toMatch(/this\._annotate\.pickMissed\(this\._pickDetailed\(ndcX, ndcY, true\) !== null\)/);
    const { Viewer } = await import('../src/render/Viewer');
    const run = (lockedUnder: boolean) => {
      const pickMissed = vi.fn();
      const v = Object.assign(Object.create(Viewer.prototype) as object, {
        _annotate: { acceptsScenePick: true, pickMissed, beginDraft: vi.fn() },
        _pickDetailed: (_x: number, _y: number, withLocked = false) => (withLocked && lockedUnder ? { point: { x: 0, y: 0, z: 0 } } : null),
        _pickStreaming: () => null,
      }) as unknown as { _handleAnnotateClick(e: MouseEvent, c: HTMLCanvasElement): void };
      v._handleAnnotateClick({ offsetX: 50, offsetY: 50, clientX: 0, clientY: 0 } as MouseEvent, { clientWidth: 100, clientHeight: 100 } as HTMLCanvasElement);
      return pickMissed;
    };
    expect(run(true)).toHaveBeenCalledWith(true);
    expect(run(false)).toHaveBeenCalledWith(false);
  });
});

describe('Inspect on a drawn, locked scan', () => {
  it('says the scan is locked and how to unlock it', async () => {
    const { InspectTool, INSPECT_LOCKED_HINT } = await import('../src/render/InspectTool');
    const tool = new InspectTool(new THREE.PerspectiveCamera(), new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: vi.fn() });
    tool.setActive(true);
    tool.showPoint(null, null, true);
    expect(tool.hint.textContent).toContain(INSPECT_LOCKED_HINT);
    expect(INSPECT_LOCKED_HINT).toMatch(/locked.*Unlock it with the lock button on its row in Data/);
    tool.showPoint(null, null);
    expect(tool.hint.textContent).toMatch(/No point there/);
  });

  it('the Viewer asks whether a locked layer is under the missed click', () => {
    expect(bodyOf('  private _handleInspectClick(')).toMatch(/this\._inspect\.showPoint\(null, null, this\._pickDetailed\(ndcX, ndcY, true\) !== null\)/);
  });
});

describe('the Viewer wiring of the locked question', () => {
  it('Measure gets the locked-pick callback', () => {
    expect(viewerSrc).toMatch(/this\._measure\.setPicker\(\(ndcX, ndcY, options\) => \{[\s\S]{0,600}?\}, \(ndcX, ndcY\) => this\._pickDetailed\(ndcX, ndcY, true\) !== null\)/);
  });

  it('Lasso volume gets the drawn, locked layers', () => {
    expect(bodyOf('  computeLassoVolume(')).toMatch(/integrable, locked: drawnLockedEntries\(this\._clouds\)/);
  });
});
