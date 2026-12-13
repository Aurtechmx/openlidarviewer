/**
 * The intensity filter is one window over every layer, so the extent that seeds
 * its control is read across the visible static layers, not from whichever
 * layer was opened first (src/render/colorLegend.ts `intensityExtent`).
 */

import { describe, it, expect } from 'vitest';
import { buildColorLegend, type ColorLegendHost } from '../src/render/colorLegend';
import { ATTR_INTENSITY_INVALID, PointCloud } from '../src/model/PointCloud';

function cloud(name: string, intensity?: number[], invalid?: number[]): PointCloud {
  const n = intensity?.length ?? 3;
  return new PointCloud({
    positions: new Float32Array(n * 3),
    intensity: intensity ? new Uint16Array(intensity) : undefined,
    attributeInvalid: invalid ? new Uint8Array(invalid) : undefined,
    origin: [0, 0, 0],
    sourceFormat: 'las',
    name,
  });
}

/** An ordered scene, the way the Viewer keeps it: insertion order plus a shown flag. */
class Scene {
  readonly layers = new Map<string, { cloud: PointCloud; visible: boolean }>();
  add(id: string, c: PointCloud): this {
    this.layers.set(id, { cloud: c, visible: true });
    return this;
  }
  host(): ColorLegendHost {
    return {
      activeColorMode: () => 'intensity',
      firstStaticCloud: () => this.layers.values().next().value?.cloud ?? null,
      visibleStaticClouds: () => [...this.layers.values()].filter((l) => l.visible).map((l) => l.cloud),
      streaming: () => null,
      heightPercentileTrim: () => 0,
      projectSharedElevationRange: () => null,
      elevationUnitLabel: () => 'm',
      worldUpIsZ: () => true,
      residentIntensityBuffers: () => [],
    };
  }
  extent() {
    return buildColorLegend(this.host()).intensityExtent();
  }
}

const low = () => cloud('low.las', [100, 250, 400]);
const high = () => cloud('high.las', [1000, 2500, 4000]);
const none = () => cloud('xyz-only.las');

describe('intensity filter extent across visible layers', () => {
  it('covers both layers whichever was opened first', () => {
    const a = new Scene().add('low', low()).add('high', high()).extent();
    const b = new Scene().add('high', high()).add('low', low()).extent();
    expect(a).toEqual({ min: 100, max: 4000, layers: 2 });
    expect(b).toEqual(a);
  });

  it('skips a layer without intensity whether it was opened first or last', () => {
    expect(new Scene().add('n', none()).add('high', high()).extent()).toEqual({ min: 1000, max: 4000, layers: 1 });
    expect(new Scene().add('high', high()).add('n', none()).extent()).toEqual({ min: 1000, max: 4000, layers: 1 });
  });

  it('is null when no layer carries intensity', () => {
    expect(new Scene().add('n', none()).extent()).toBeNull();
  });

  it('leaves out a hidden first layer and brings it back when shown', () => {
    const s = new Scene().add('low', low()).add('high', high());
    s.layers.get('low')!.visible = false;
    expect(s.extent()).toEqual({ min: 1000, max: 4000, layers: 1 });
    s.layers.get('low')!.visible = true;
    expect(s.extent()).toEqual({ min: 100, max: 4000, layers: 2 });
  });

  it('is null when every layer with intensity is hidden', () => {
    const s = new Scene().add('n', none()).add('high', high());
    s.layers.get('high')!.visible = false;
    expect(s.extent()).toBeNull();
  });

  it('follows the remaining layer after the first is removed', () => {
    const s = new Scene().add('low', low()).add('high', high());
    const legend = buildColorLegend(s.host());
    expect(legend.intensityExtent()).toEqual({ min: 100, max: 4000, layers: 2 });
    s.layers.delete('low');
    expect(legend.intensityExtent()).toEqual({ min: 1000, max: 4000, layers: 1 });
  });

  it('excludes intensities flagged invalid', () => {
    const flagged = cloud('flagged.e57', [0, 300, 65535], [ATTR_INTENSITY_INVALID, 0, ATTR_INTENSITY_INVALID]);
    expect(new Scene().add('f', flagged).add('low', low()).extent()).toEqual({ min: 100, max: 400, layers: 2 });
  });

  it('skips a layer whose intensities are all flagged invalid', () => {
    const allBad = cloud('bad.e57', [5, 6], [ATTR_INTENSITY_INVALID, ATTR_INTENSITY_INVALID]);
    expect(new Scene().add('bad', allBad).add('high', high()).extent()).toEqual({ min: 1000, max: 4000, layers: 1 });
  });

  it('reads each cloud intensity array once across refreshes', () => {
    const real = high();
    let reads = 0;
    const counted = new Proxy(real, {
      get(target, prop, recv) {
        if (prop === 'intensity') reads++;
        return Reflect.get(target, prop, recv);
      },
    });
    const s = new Scene().add('h', counted);
    const legend = buildColorLegend(s.host());
    legend.intensityExtent();
    legend.intensityExtent();
    legend.intensityExtent();
    expect(reads).toBe(1);
  });
});
