/**
 * measureDefaultNames.test.ts
 *
 * Default names count on from the measurements already in the list, so a
 * session opened in a fresh tab does not get a second "Distance 1". A number
 * is taken when a measurement is saved, so a discarded draft skips none.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

async function make() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setActive(true);
  return measure;
}

const saved = (kind: Measurement['kind'], name: string, i: number): Measurement =>
  ({ id: `s${i}`, kind, name, closed: false, points: [[i, 0, 0], [i, 1, 0]] }) as Measurement;

describe('default measurement names', () => {
  it('count on from a loaded session', async () => {
    const measure = await make();
    measure.loadMeasurements([saved('distance', 'Distance 1', 1), saved('distance', 'Distance 3', 2), saved('distance', 'Kerb', 3)]);
    measure.setKind('distance');
    measure.addPoint([0, 0, 0]);
    measure.addPoint([1, 0, 0]);
    expect(measure.getMeasurements().at(-1)!.name).toBe('Distance 4');
  });

  it('skip no number for a discarded draft', async () => {
    const measure = await make();
    measure.setKind('distance');
    measure.addPoint([0, 0, 0]);
    measure.setActive(false);
    measure.setActive(true);
    measure.addPoint([0, 0, 0]);
    measure.addPoint([1, 0, 0]);
    expect(measure.getMeasurements()[0].name).toBe('Distance 1');
  });
});
