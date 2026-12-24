/**
 * imageTiles.ts: image layers drawn in windows, as one group for the session:
 * the shared scheduler with its worker, and a scene overlay per layer.
 *
 * Loaded on first use, so a session without a large or remote image fetches
 * neither the worker nor this module.
 */
import { ImageTileWorkerClient } from '../io/imageTileWorkerClient';
import type { TiledImageInfo, TileSource } from '../io/imageTileProtocol';
import { ImageTileOverlay } from '../render/ImageTileOverlay';
import { currentPixelRatio } from '../render/viewerRenderBootstrap';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
import { ImageTileScheduler, type TileLayer, type TileLayerEvents, type TileReads } from './imageTileScheduler';

export interface ImageTilesDeps {
  readonly overlayHost: () => SceneOverlayHost;
  /** Call `listener` after each drawn frame; returns the unsubscribe. */
  readonly onDrawnFrame: (listener: () => void) => () => void;
  /** Most image layers open together. */
  readonly layers: number;
  readonly layerPixels: number;
  readonly totalPixels: () => number;
  /** Pixels held by the images drawn whole. */
  readonly otherPixels: () => number;
  /** Memory for windows; `TILE_BUDGET_BYTES` by default. */
  readonly budgetBytes?: number;
}

export interface OpenedTiles {
  readonly session: string;
  readonly info: TiledImageInfo;
  /** False when some views, or other layers, leave no room to draw even the coarsest resolution. */
  readonly alwaysDrawn: boolean;
}

export interface TiledLayer {
  readonly layer: TileLayer;
  readonly overlay: ImageTileOverlay;
  /** Stop its reads, release its windows and textures, and close its source. */
  close(): void;
}

export interface ImageTiles {
  open(source: TileSource, signal?: AbortSignal): Promise<OpenedTiles>;
  /** Close an opened image that is not going to be added. */
  discard(opened: OpenedTiles): void;
  add(opened: OpenedTiles, events: TileLayerEvents): TiledLayer;
  usage(): ReturnType<ImageTileScheduler['usage']>;
}

export function createImageTiles(deps: ImageTilesDeps, createReads: () => TileReads = () => new ImageTileWorkerClient()): ImageTiles {
  const scheduler = new ImageTileScheduler(createReads, deps);
  let layers = 0;
  let unsubscribe: (() => void) | null = null;
  return {
    open: (source, signal) => scheduler.open(source, signal),
    discard: (opened) => scheduler.close(opened.session),
    usage: () => scheduler.usage(),
    add(opened, events) {
      const overlay = new ImageTileOverlay(deps.overlayHost(), currentPixelRatio);
      const layer = scheduler.add(opened.session, opened.info, overlay, events);
      if (layers++ === 0) unsubscribe = deps.onDrawnFrame(() => scheduler.update());
      return {
        layer,
        overlay,
        close() {
          if (layer.closed) return;
          layer.close();
          overlay.dispose();
          if (--layers === 0) {
            unsubscribe?.();
            unsubscribe = null;
          }
        },
      };
    },
  };
}
