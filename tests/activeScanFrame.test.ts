import { describe, it, expect } from 'vitest';
import { activeScanFrame } from '../src/app/activeScanFrame';
import { placeImage } from '../src/app/imageLayerPlacement';
import { placeFlightPath } from '../src/app/flightPathPlacement';
import { readFlightPath, type FlightPath } from '../src/io/flightPathCsv';
import { CrsService } from '../src/geo/CrsService';
import { crsFromEpsg } from '../src/io/crs';

type Shell = Parameters<typeof activeScanFrame>[0];

const crs = new CrsService({ get: () => null, set: () => true, clear: () => {} } as never);
crs.resolveForScan({ name: 'yard.copc.laz', detected: crsFromEpsg(32612), source: 'las-vlr' } as never);

const stream = { renderOrigin: [500000, 4100000, 100], dataBounds: () => [0, 0, 5, 200, 100, 30] };
const shell = (streamingCloud: unknown): Shell => ({
  viewer: { getCloud: () => undefined, layerProjectOffset: () => null, streamingCloud } as unknown as Shell['viewer'],
  activeScanId: () => null,
  crsService: crs,
});

describe('the frame of a streamed scan', () => {
  it('is its render origin, its tight bounds and the current CRS', () => {
    const at = activeScanFrame(shell(stream))!;
    expect(at.frame).toMatchObject({ sourceOrigin: [500000, 4100000, 100], layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: 5, sceneMaxZ: 30 });
    expect(at.frame.crs?.epsg).toBeTruthy();
    expect(at.worldBounds).toEqual([500000, 4100000, 500200, 4100100]);
  });

  it('places an image and a flight path over it', () => {
    const at = activeScanFrame(shell(stream))!;
    const img = placeImage({ a: 1, b: 0, c: 500000, d: 0, e: -1, f: 4100100 }, 200, 100, crsFromEpsg(32612), at.frame);
    expect(img.ok && img.corners).toEqual([[0, 100], [200, 100], [200, 0], [0, 0]]);
    const path = readFlightPath('x,y,z\n500010,4100020,180\n500030,4100040,181\n') as FlightPath;
    const p = placeFlightPath(path, at.frame, at.worldBounds);
    expect(p.ok && [...p.verts]).toEqual([10, 20, 80, 30, 40, 81]);
    expect(p.ok && p.apart).toBe(false);
  });

  it('is null when nothing is open', () => {
    expect(activeScanFrame(shell(null))).toBeNull();
  });
});
