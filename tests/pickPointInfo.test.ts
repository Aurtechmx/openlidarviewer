import { describe, expect, it } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import type { DecodedChunk } from '../src/io/copc/copcChunkDecode';
import { staticPickInfo, streamingPickInfo } from '../src/render/pickPointInfo';

const cloud = () => new PointCloud({
  positions: Float32Array.from([1, 2, 3, 4, 5, 6]),
  origin: [100, 200, 0],
  colors: Uint8Array.from([10, 20, 30, 40, 50, 60]),
  intensity: Uint16Array.from([7, 8]),
  attributeInvalid: Uint8Array.from([0, 3]),
  sourceFormat: 'las',
  name: 'a.las',
});

describe('staticPickInfo', () => {
  it('reads the point in world coordinates with its colour and intensity', () => {
    const info = staticPickInfo(cloud(), 0, { geographicHorizontal: false, layerId: 'L1', distance: 2.5 });
    expect(info).toMatchObject({ layer: 'a.las', layerId: 'L1', index: 0, x: 101, y: 202, z: 3, distance: 2.5, rgb: [10, 20, 30], intensity: 7 });
  });

  it('shows no colour or intensity the invalid flags mark as missing', () => {
    const info = staticPickInfo(cloud(), 1, { geographicHorizontal: false, layerId: undefined, distance: 1 });
    expect(info.rgb).toBeNull();
    expect(info.intensity).toBeNull();
  });
});

describe('streamingPickInfo', () => {
  const decoded = {
    pointCount: 1,
    positions: Float32Array.from([1, 1, 1]),
    intensity: Uint16Array.from([9]),
    classification: Uint8Array.from([2]),
  } as unknown as DecodedChunk;

  it('adds the render origin to the picked point and names the source', () => {
    const info = streamingPickInfo(decoded, 0, [1, 2, 3], true, {
      geographicHorizontal: false,
      source: { name: 'site.copc.laz', pointFormat: 6, renderOrigin: [1000, 2000, 10] },
      distance: 4,
    });
    expect(info).toMatchObject({ layer: 'site.copc.laz', pointFormat: 6, x: 1001, y: 2002, z: 13, intensity: 9, classification: 2, rgb: null, streamingRefining: true });
  });

  it('falls back to the COPC label at the origin when no source is attached', () => {
    const info = streamingPickInfo(decoded, 0, [1, 2, 3], false, { geographicHorizontal: false, source: undefined, distance: 4 });
    expect(info).toMatchObject({ layer: 'COPC', x: 1, y: 2, z: 3 });
  });
});
