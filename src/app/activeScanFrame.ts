/**
 * activeScanFrame.ts: where the active scan sits in the scene, for a layer
 * placed against it (an image layer, a flight path).
 *
 * A loaded scan gives its own resolved CRS, source origin and placement
 * offset, also beside a streamed one. A streamed scan (COPC, EPT, an indexed
 * LAS or LAZ, 3D Tiles) is the active scan when it is open alone, so its CRS is
 * the CRS service's current one; its points are drawn relative to the render
 * origin, with no placement offset.
 */
import type { Viewer } from '../render/Viewer';
import { resolveLayerCrs, type CrsService } from '../geo/CrsService';
import { cloudUpAxisIndex } from '../render/layerUpRegistry';
import type { ScanFrame } from './imageLayerPlacement';

export interface ActiveScanFrame {
  readonly frame: ScanFrame;
  /** The scan's extent in survey coordinates: min X, min Y, max X, max Y. */
  readonly worldBounds: [number, number, number, number];
}

export function activeScanFrame(shell: {
  readonly viewer: Pick<Viewer, 'getCloud' | 'layerProjectOffset' | 'streamingCloud'>;
  readonly activeScanId: () => string | null;
  readonly crsService: Pick<CrsService, 'resolveFor' | 'current'>;
}): ActiveScanFrame | null {
  const id = shell.activeScanId();
  const cloud = id ? shell.viewer.getCloud(id) : undefined;
  if (id && cloud) {
    const offset = shell.viewer.layerProjectOffset(id) ?? [0, 0, 0];
    const b = cloud.bounds();
    const o = cloud.sourceOrigin;
    return {
      frame: {
        crs: resolveLayerCrs(shell.crsService, cloud),
        sourceOrigin: o,
        layerOffset: offset,
        upAxis: cloudUpAxisIndex(cloud) === 2 ? 'z' : 'y',
        sceneMinZ: b.min[2] + offset[2],
        sceneMaxZ: b.max[2] + offset[2],
      },
      worldBounds: [b.min[0] + o[0], b.min[1] + o[1], b.max[0] + o[0], b.max[1] + o[1]],
    };
  }
  const stream = shell.viewer.streamingCloud;
  if (!stream) return null;
  const [minX, minY, minZ, maxX, maxY, maxZ] = stream.dataBounds();
  const o = stream.renderOrigin;
  return {
    frame: { crs: shell.crsService.current(), sourceOrigin: o, layerOffset: [0, 0, 0], upAxis: 'z', sceneMinZ: minZ, sceneMaxZ: maxZ },
    worldBounds: [minX + o[0], minY + o[1], maxX + o[0], maxY + o[1]],
  };
}
