/**
 * measureExitDiscard.test.ts
 *
 * Leaving Measure with Esc, the pill's Cancel or a second click on the active
 * kind discards an open draft. The bar says so, and the Done and kind tooltips
 * no longer call Esc the same as Done, which saves the draft.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

async function make() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => measure.setActive(false) } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setActive(true);
  return measure;
}

const SQUARE: Vec3[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]];

describe('leaving Measure with a draft open', () => {
  it('says the draft was discarded', async () => {
    const measure = await make();
    measure.setKind('area');
    for (const p of SQUARE) measure.addPoint(p);
    measure.setActive(false);
    expect(measure.getMeasurements()).toHaveLength(0);
    expect(measure.hint.textContent).toMatch(/Area draft with 4 points discarded/);
    expect(measure.hint.classList.contains('olv-hidden')).toBe(false);
  });

  it('says nothing about a draft when none was open', async () => {
    const measure = await make();
    measure.setActive(false);
    expect(measure.hint.textContent).not.toMatch(/discarded/);
  });
});

describe('the exit tooltips', () => {
  it('say Esc and the kind re-click leave without saving, unlike Done', async () => {
    const measure = await make();
    const bar = measure.hint as unknown as FakeEl;
    const done = bar.querySelectorAll('.olv-measure-done')[0]!.title;
    expect(done).not.toMatch(/Same as pressing Esc/);
    expect(done).toMatch(/without saving/);
    for (const k of bar.querySelectorAll('.olv-mkind').filter((x: { title: string }) => /^(Polyline|Area|Volume)/.test(x.title))) {
      expect(k.title).toMatch(/without saving/);
    }
  });
});
