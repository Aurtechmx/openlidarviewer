/**
 * measureLockedPick.test.ts
 *
 * Locked layers are left out of picking. A click on a drawn, locked scan must
 * say the scan is locked and how to unlock it, not that there is no point.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

async function makeController(lockedAt?: (x: number, y: number) => boolean) {
  const { MeasureController, MEASURE_LOCKED_HINT } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setPicker(() => null, lockedAt);
  (measure as unknown as { _lastCanvas: unknown })._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }) };
  measure.setActive(true);
  measure.setKind('distance');
  return { measure, MEASURE_LOCKED_HINT };
}

describe('a click that picks nothing while measuring', () => {
  it('over a locked scan says it is locked and how to unlock it', async () => {
    const { measure, MEASURE_LOCKED_HINT } = await makeController(() => true);
    measure.clickAt(20, 20);
    expect(measure.hint.textContent).toContain(MEASURE_LOCKED_HINT);
    expect(MEASURE_LOCKED_HINT).toMatch(/locked/);
    expect(MEASURE_LOCKED_HINT).toMatch(/Unlock/);
    expect(measure.hint.textContent).not.toMatch(/No scan point there/);
  });

  it('over empty space still says there is no scan point', async () => {
    const { measure } = await makeController(() => false);
    measure.clickAt(20, 20);
    expect(measure.hint.textContent).toMatch(/No scan point there/);
  });
});
