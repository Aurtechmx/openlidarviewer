/**
 * measureSnapAvailability.test.ts
 *
 * Snap works in the orthographic view, where the snap radius comes from the
 * view height instead of a field of view. Where nothing can be snapped to (a
 * streaming scan), the Snap button and the measure bar say so.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

interface Internals {
  _hintEl: { textContent: string };
  _snapBtn: { getAttribute(n: string): string | null };
}

async function make() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  return { measure, inner: measure as unknown as Internals };
}

describe('snap radius', () => {
  it('is sized from the view height under an orthographic camera', async () => {
    const { snapWorldRadius } = await import('../src/render/measure/projectSnap');
    const ortho = { isOrthographicCamera: true, top: 10, bottom: -10, zoom: 2, position: { x: 0, y: 0, z: 50 } };
    expect(snapWorldRadius([0, 0, 0], ortho, 100, 14)).toBeCloseTo(14 * (20 / 2 / 100), 9);
    // A perspective camera still scales with depth: 90 degrees at depth 50 on a 100 px view.
    const persp = { isPerspectiveCamera: true, fov: 90, position: { x: 0, y: 0, z: 50 } };
    expect(snapWorldRadius([0, 0, 0], persp, 100, 14)).toBeCloseTo(14 * (2 * 50 / 100), 9);
  });
});

describe('snap with nothing to snap to', () => {
  it('labels the button and tells the bar', async () => {
    const { measure, inner } = await make();
    measure.setSnapLayers(() => [], () => true);
    measure.setActive(true);
    measure.setSnapMode('point');
    expect(inner._snapBtn.getAttribute('aria-label')).toBe('snap: n/a');
    expect(inner._hintEl.textContent).toMatch(/Snap not available/);
    measure.setSnapMode('off');
    expect(inner._snapBtn.getAttribute('aria-label')).toBe('snap: off');
    expect(inner._hintEl.textContent).not.toMatch(/Snap not available/);
  });
});
