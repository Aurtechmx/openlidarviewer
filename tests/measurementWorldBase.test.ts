/**
 * The CRS offset a bearing's true north is worked at: the scans the points
 * were picked on, so two scans with different file origins in one project
 * still place it.
 */
import { describe, it, expect } from 'vitest';
import { measurementWorldBase } from '../src/app/measureLayerUnits';
import { setStreamRecord } from '../src/io/previewRecord';

const layers: Record<string, { stable: string; origin: [number, number, number]; offset: [number, number, number] | null }> = {
  v1: { stable: 'A', origin: [500000, 4000000, 100], offset: [0, 0, 0] },
  v2: { stable: 'B', origin: [500100, 4000000, 50], offset: [100, 0, -50] },
  v3: { stable: 'C', origin: [600000, 4000000, 0], offset: null },
};
const src = {
  clouds: () => Object.keys(layers),
  cloud: (id: string) => (layers[id] ? ({ sourceOrigin: layers[id]!.origin } as never) : undefined),
  stableIdFor: (id: string) => layers[id]?.stable ?? null,
  projectOffset: (id: string) => layers[id]?.offset ?? null,
};

describe('measurementWorldBase', () => {
  it('places points picked on one scan through its origin less its offset', () => {
    expect(measurementWorldBase({ pickLayers: ['B'] }, src)).toEqual([500000, 4000000, 100]);
  });

  it('agrees across scans mounted in one project frame', () => {
    expect(measurementWorldBase({ pickLayers: ['A', 'B'] }, src)).toEqual([500000, 4000000, 100]);
  });

  it('is null across scans that place the points differently, or a closed scan', () => {
    expect(measurementWorldBase({ pickLayers: ['A', 'C'] }, src)).toBeNull();
    expect(measurementWorldBase({ pickLayers: ['Z'] }, src)).toBeNull();
  });

  it('places points picked on a stream beside the scans through the origin of its record', () => {
    const stream = { renderOrigin: [399000, 5199000, 10] as [number, number, number] };
    setStreamRecord(stream, { layerId: 'preview-x', sourceFingerprint: 'f', sourceName: 'big.las', sourceOrigin: [399000, 5199000, 10], sourceToProject: [0, 0, 0], upAxis: 'z' });
    const beside = { ...src, streaming: () => stream };
    expect(measurementWorldBase({ pickLayers: ['preview-x'] }, beside)).toEqual([399000, 5199000, 10]);
    expect(measurementWorldBase({ pickLayers: ['preview-y'] }, beside)).toBeNull();
  });

  it('reads a source-local owner in its own file frame, and leaves a measurement with no layer to the scene', () => {
    expect(measurementWorldBase({ owner: { layerId: 'B', frame: 'source-local' } as never }, src)).toEqual([500100, 4000000, 50]);
    expect(measurementWorldBase({ owner: { layerId: 'B', frame: 'project' } as never }, src)).toEqual([500000, 4000000, 100]);
    expect(measurementWorldBase({}, src)).toBeUndefined();
  });
});
