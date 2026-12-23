/**
 * measureActiveKindClick.test.ts
 *
 * Measure opens with Distance active. The quick start says to press M and then
 * choose Distance, so the first click on the active kind keeps Measure on. A
 * later click on the active kind exits.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

async function make() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => measure.setActive(false) } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setActive(true);
  const click = (label: string): void => {
    (measure.hint as unknown as FakeEl).querySelectorAll('.olv-mkind').find((b) => b.getAttribute('aria-label') === label)!.click();
  };
  return { measure, click };
}

describe('clicking the kind Measure opened with', () => {
  it('keeps Measure on, and the next two clicks measure a distance', async () => {
    const { measure, click } = await make();
    click('Distance');
    expect(measure.active).toBe(true);
    measure.addPoint([0, 0, 0]);
    measure.addPoint([3, 4, 0]);
    expect(measure.getMeasurements().map((m) => m.kind)).toEqual(['distance']);
  });

  it('exits on the second click', async () => {
    const { measure, click } = await make();
    click('Distance');
    click('Distance');
    expect(measure.active).toBe(false);
  });

  it('exits once a point was placed', async () => {
    const { measure, click } = await make();
    measure.addPoint([0, 0, 0]);
    click('Distance');
    expect(measure.active).toBe(false);
  });

  it('exits on the second click of a kind that was switched to', async () => {
    const { measure, click } = await make();
    click('Area');
    expect(measure.active).toBe(true);
    click('Area');
    expect(measure.active).toBe(false);
  });

  it('keeps Measure on again after it is reopened', async () => {
    const { measure, click } = await make();
    click('Distance');
    click('Distance');
    measure.setActive(true);
    click('Distance');
    expect(measure.active).toBe(true);
  });
});
