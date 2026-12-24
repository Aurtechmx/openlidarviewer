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
import type { Inspector } from '../ui/Inspector';
import { loadImageLayerOverlay, loadImageReproject, loadImageTiles, loadRemoteImageDialog, registerImageLayerReplacer } from '../lazyChunks';
import { validateRemoteCopcUrl } from '../io/range/RangeSource';
import { createImageLayerService, type ImageLayerService } from './imageLayerService';
import { activeScanFrame } from './activeScanFrame';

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

/** The image layers held, bottom first, without building the service when none was ever opened. */
export function heldImageLayers(): ReadonlyArray<{ readonly file: File; readonly opacity: number }> {
  return service?.current() ?? [];
}

/** The names of the images held that were opened from a web address. */
export function heldRemoteImageLayers(): readonly string[] {
  return service?.remoteNames() ?? [];
}

/** Ask for a web address and open the image there as a layer. */
export async function openRemoteImage(shell: ImageLayerShell): Promise<void> {
  const { openRemoteImageDialog } = await loadRemoteImageDialog();
  openRemoteImageDialog({
    validate: (raw) => validateRemoteCopcUrl(raw),
    open: async (url, signal) => {
      const opened = await imageLayers(shell).openRemote(url, signal);
      if (!opened) return null;
      if (!opened.ok) return opened.reason;
      // An image away from the scan has its own message, and one message shows at a time.
      if (opened.apart === null) shell.toast(`${opened.name} is drawn under the scan. Its row is in the Layers section.`);
      return null;
    },
  });
}

export function imageLayers(shell: ImageLayerShell): ImageLayerService {
  if (service) return service;
  const s = createImageLayerService({
    overlayHost: () => shell.viewer.derivedLayerHost(),
    loadOverlay: loadImageLayerOverlay,
    loadReproject: loadImageReproject,
    scanFrame: () => activeScanFrame(shell)?.frame ?? null,
    scanWorldBounds: () => activeScanFrame(shell)?.worldBounds ?? null,
    slot: () => shell.inspector.imageLayerSlot,
    frameBox: (minX, minY, maxX, maxY, z) => shell.frameBox([minX, minY, z], [maxX, maxY, z]),
    toast: shell.toast,
    tiles: {
      load: () => loadImageTiles(),
      onDrawnFrame: (listener) => shell.viewer.onDrawnFrame(listener),
    },
  });
  registerImageLayerReplacer(() => s.replace());
  service = s;
  return s;
}
