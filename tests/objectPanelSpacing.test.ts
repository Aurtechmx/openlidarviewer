/**
 * objectPanelSpacing.test.ts
 *
 * The Object panel showed two spacings: "Points · spacing ~12.0 cm" (a strided
 * probe's nearest-neighbour median scaled by √(P/N)) and, two rows down,
 * "Density · spacing ~25.0 cm" (areal). On SL west the true median 3-D
 * nearest-neighbour distance over all 991,369 points is 20.6 cm, so the first
 * figure read about 40 % low, and the PDF printed only the second. The panel
 * now prints one spacing, the areal one the PDF prints.
 *
 * Fixture: a layered scan, ground and a canopy layer 10 m above it, each a
 * regular 0.25 m grid over 40 x 40 m (161 x 161 x 2 = 51,842 points).
 * Independent check (python3 -I, scipy cKDTree on the same points): median
 * 3-D nearest-neighbour distance 0.250 m; the old estimator gives 0.180 m on
 * the same points (probe of 2,074 strided, median NN x √(P/N)).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeEl, allTitles } from './support/objectPanelDom';

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
});

function layered(): Float32Array {
  const t: number[] = [];
  for (let i = 0; i <= 160; i++)
    for (let j = 0; j <= 160; j++) {
      t.push(i * 0.25, j * 0.25, 0);
      t.push(i * 0.25, j * 0.25, 10);
    }
  return Float32Array.from(t);
}

describe('Object panel spacing', () => {
  it('prints one spacing, the areal spacing the report prints', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { objectMetrics } = await import('../src/terrain/objectMetrics');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const pos = layered();
    const metrics = objectMetrics(pos);
    // The estimator still reads low on this layered grid (the reason it is not shown).
    expect(metrics.medianSpacingM).toBeCloseTo(0.1803, 3);
    const space = spaceMetrics(pos, { upAxis: 'z', spaceKind: 'object', unitToMetres: 1, unitKnown: true });
    const panel = new ObjectPanel();
    panel.showObject(metrics, space, null);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).not.toContain('Points · spacing');
    const spacings = [...text.matchAll(/~(\d+(?:\.\d+)?) cm/g)].map((m) => Number(m[1]));
    expect(spacings).toEqual([Number((space.quality.meanSpacingM * 100).toFixed(1))]);
    // The areal spacing names its method beside the value.
    expect(text).toMatch(/~\d+(?:\.\d+)? cm from density/);
    expect(allTitles(panel.element as unknown as FakeEl).join(' ')).not.toContain('mean point spacing');
  });

  it('without capture quality the row gives the point count only', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { objectMetrics } = await import('../src/terrain/objectMetrics');
    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(layered()), null, null);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('Points 51,842');
    expect(text).not.toMatch(/~\d+(?:\.\d+)? cm/);
  });

  it('the measured-points hint says the dimensions come from the measured subset', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { objectMetrics } = await import('../src/terrain/objectMetrics');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const pos = layered();
    // A 1-in-17 routing gather of a larger loaded scan, as on SL west.
    const space = spaceMetrics(pos, { upAxis: 'z', spaceKind: 'object', unitToMetres: 1, unitKnown: true, sourcePointCount: 51_842 * 17 });
    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(pos, { sourcePointCount: 51_842 * 17 }), space, null);
    expect(allTitles(panel.element as unknown as FakeEl).join(' ')).toContain(
      'Dimensions, areas and volumes are measured on 51,842 of 881,314 loaded points, so extents can read slightly short.',
    );
  });
  it('under a clip box the hint counts the points the clip box keeps', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { objectMetrics } = await import('../src/terrain/objectMetrics');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const pos = layered();
    // 881,314 loaded, 103,684 inside the clip box, 51,842 measured (1 in 2).
    const space = spaceMetrics(pos, {
      upAxis: 'z', spaceKind: 'object', unitToMetres: 1, unitKnown: true,
      sourcePointCount: 51_842 * 17, densitySourceCount: 51_842 * 2, densitySourceClipped: true,
    });
    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(pos, { sourcePointCount: 51_842 * 17 }), space, null);
    const titles = allTitles(panel.element as unknown as FakeEl).join(' ');
    expect(titles).toContain(
      'Dimensions, areas and volumes are measured on 51,842 of the 103,684 loaded points inside the clip box, so extents can read slightly short.',
    );
    expect(titles).not.toContain('of 881,314 loaded points');
  });
});
