/**
 * profileEndpointDragResample.test.ts
 *
 * Dragging a profile endpoint moves the line, so the chart sampled along the
 * old line no longer belongs to it. The release re-samples the section along
 * the new line, or withholds the chart when that cannot be done here.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import type { MeasureController as MC, PickedPoint } from '../src/render/measure/MeasureController';
import { controllerWith, fire, installDragWindow, pressHandle } from './support/measureDrag';

beforeAll(installDragWindow);

const profile = (): Measurement => ({
  id: 'p', kind: 'profile', name: 'p', closed: false, points: [[0, 0, 0], [10, 0, 0]],
  profileChart: [{ distance: 0, height: 1 }, { distance: 10, height: 1 }],
} as unknown as Measurement);

async function dragEnd(measure: MC, to: Vec3): Promise<void> {
  measure.setPicker(() => ({ point: to, layer: 'a' }) as PickedPoint);
  pressHandle(measure, 'p', 1, 3);
  fire('pointermove', { clientX: 60, clientY: 10, pointerType: 'mouse', pointerId: 3, buttons: 1 });
  fire('pointerup', { clientX: 60, clientY: 10, pointerId: 3 });
}

describe('dragging a profile endpoint', () => {
  it('re-samples the chart along the new line', async () => {
    const measure = await controllerWith(profile());
    const calls: [Vec3, Vec3][] = [];
    measure.setProfileSampler((a, b) => { calls.push([a, b]); return [{ distance: 0, height: 5 }, { distance: 20, height: 6 }]; });
    await dragEnd(measure, [0, 20, 0]);
    const m = measure.getMeasurements()[0]!;
    expect(m.points[1]).toEqual([0, 20, 0]);
    expect(calls.at(-1)?.[1]).toEqual([0, 20, 0]);
    expect(m.profileChart?.[1]?.height).toBe(6);
  });

  it('withholds the old chart when the section cannot be re-read', async () => {
    const measure = await controllerWith(profile());
    measure.setProfileSampler(() => null);
    await dragEnd(measure, [0, 20, 0]);
    expect(measure.getMeasurements()[0]!.profileChart).toBeUndefined();
    const row = measure.getSummaries().find((s) => s.id === 'p') as { profileChart?: unknown; profileChartWithheld?: string };
    expect(row.profileChart).toBeUndefined();
    expect(row.profileChartWithheld).toMatch(/endpoint moved/i);
  });

  it('keeps the chart when the drag is cancelled', async () => {
    const measure = await controllerWith(profile());
    let calls = 0;
    measure.setProfileSampler(() => { calls++; return null; });
    measure.setPicker(() => ({ point: [0, 20, 0], layer: 'a' }) as PickedPoint);
    pressHandle(measure, 'p', 1, 4);
    fire('pointermove', { clientX: 60, clientY: 10, pointerType: 'mouse', pointerId: 4, buttons: 1 });
    measure.cancelDrag();
    expect(calls).toBe(0);
    expect(measure.getMeasurements()[0]!.profileChart?.length).toBe(2);
  });
});
