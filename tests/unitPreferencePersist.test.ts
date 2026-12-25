/**
 * unitPreferencePersist.test.ts
 *
 * The units button stores the reader's preference. Opening a session sets the
 * units its figures were read in and stores nothing, as for the point size and
 * the other display settings it restores. A switch also asks for a frame.
 */
import { beforeAll, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

async function make() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  const store = vi.fn();
  measure.setOnUnitChange(store);
  return { measure, store };
}

it('units set by a session are shown and not stored', async () => {
  const { measure, store } = await make();
  measure.setUnitSystem('imperial');
  expect(measure.unitSystem).toBe('imperial');
  expect(store).not.toHaveBeenCalled();
});

it('units the reader switches to are stored', async () => {
  const { measure, store } = await make();
  store.mockImplementation(() => { expect(measure.unitSystem).toBe('imperial'); });
  (measure.hint as unknown as FakeEl).querySelectorAll('.olv-units-toggle')[0]!.click();
  expect(store).toHaveBeenCalledTimes(1);
});

it('the shell stores the units on a switch and asks for the frame that rewrites the labels on the scan', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const callback = /viewer\.measure\.setOnUnitChange\((.*)\);\n/.exec(main)?.[1];
  expect(callback).toContain('persistPrefs()');
  expect(callback).toContain('viewer.requestFrame()');
});
