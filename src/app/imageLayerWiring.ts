/**
 * imageLayerWiring.ts: the image layers' one service for the session, built
 * on first use from the shell's viewer, scan list, CRS service and Inspector.
 *
 * Loaded lazily, so a session that never opens an image pays nothing. The
 * service registers itself with `lazyChunks.ts` so the terrain runner's
 * scan-close and CRS-change teardown places the images again.
 */
import type { Viewer } from '../render/Viewer';
import type { CrsService } from '../geo/CrsService';
import { resolveLayerCrs } from '../geo/CrsService';
import type { Inspector } from '../ui/Inspector';
import { cloudUpAxisIndex } from '../render/layerUpRegistry';
import { loadImageLayerOverlay, loadImageReproject, registerImageLayerReplacer } from '../lazyChunks';
import { createImageLayerService, type ImageLayerService } from './imageLayerService';
import type { ScanFrame } from './imageLayerPlacement';

export interface ImageLayerShell {
  readonly viewer: Viewer;
  readonly activeScanId: () => string | null;
  readonly crsService: CrsService;
  readonly inspector: Pick<Inspector, 'imageLayerSlot'>;
  readonly toast: (message: string) => void;
  /** Frame a scene-space box the way the camera bar does, so Plan View hears it. */
  readonly frameBox: (min: readonly [number, number, number], max: readonly [number, number, number]) => void;
}

let service: ImageLayerService | null = null;

function scanFrameOf(shell: ImageLayerShell): ScanFrame | null {
  const id = shell.activeScanId();
  const cloud = id ? shell.viewer.getCloud(id) : undefined;
  if (!id || !cloud) return null;
  const offset = shell.viewer.layerProjectOffset(id) ?? [0, 0, 0];
  const b = cloud.bounds();
  return {
    crs: resolveLayerCrs(shell.crsService, cloud),
    sourceOrigin: cloud.sourceOrigin,
    layerOffset: offset,
    upAxis: cloudUpAxisIndex(cloud) === 2 ? 'z' : 'y',
    sceneMinZ: b.min[2] + offset[2],
    sceneMaxZ: b.max[2] + offset[2],
  };
}

/** The image layers held, bottom first, without building the service when none was ever opened. */
export function heldImageLayers(): ReadonlyArray<{ readonly file: File; readonly opacity: number }> {
  return service?.current() ?? [];
}

export function imageLayers(shell: ImageLayerShell): ImageLayerService {
  if (service) return service;
  const s = createImageLayerService({
    overlayHost: () => shell.viewer.derivedLayerHost(),
    loadOverlay: loadImageLayerOverlay,
    loadReproject: loadImageReproject,
    scanFrame: () => scanFrameOf(shell),
    slot: () => shell.inspector.imageLayerSlot,
    frameBox: (minX, minY, maxX, maxY, z) => shell.frameBox([minX, minY, z], [maxX, maxY, z]),
    toast: shell.toast,
  });
  registerImageLayerReplacer(() => s.replace());
  service = s;
  return s;
}
