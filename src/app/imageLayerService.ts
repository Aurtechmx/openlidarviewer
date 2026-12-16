/**
 * imageLayerService.ts: open a local GeoTIFF as an image layer over the scan.
 *
 * One image at a time. A file whose frame matches the active scan is drawn on
 * the ground plane with Show, opacity, Fit and Remove in the Layers section.
 * One that cannot be placed opens as a standalone preview that says why.
 * When the scan or its CRS changes, the image is placed again from the kept
 * pixels, or hidden with the reason if it no longer matches.
 */
import { decodeGeoTiff, readGeoTiffInfo, GeoTiffError, type DecodedImage, type GeoTiffInfo } from '../io/geotiffRead';
import { placeImage, type ScanFrame } from './imageLayerPlacement';
import type { ImageLayerOverlay } from '../render/ImageLayerOverlay';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
export { isTiffHead } from '../io/tiffSignature';
import { buildImageLayerRow, openImagePreview, type ImageLayerRow } from '../ui/imageLayerRow';

/** Longest texture side drawn. WebGPU guarantees 8192; WebGL2 devices commonly allow at least that. */
export const IMAGE_LAYER_MAX_SIDE = 8192;
export const IMAGE_LAYER_MAX_PIXELS = 32 * 1024 * 1024;
const PREVIEW_MAX_PIXELS = 4 * 1024 * 1024;

export interface ImageLayerServiceDeps {
  readonly overlayHost: () => SceneOverlayHost;
  readonly loadOverlay: () => Promise<{ ImageLayerOverlay: typeof ImageLayerOverlay }>;
  /** The active scan's frame, or null with no scan open. */
  readonly scanFrame: () => ScanFrame | null;
  /** Where the Layers row goes. */
  readonly slot: () => HTMLElement;
  /** Frame the camera on a scene-XY box. */
  readonly frameBox: (minX: number, minY: number, maxX: number, maxY: number, z: number) => void;
  readonly toast: (message: string) => void;
}

interface Held {
  readonly file: File;
  readonly name: string;
  readonly info: GeoTiffInfo;
  readonly image: DecodedImage;
  readonly overlay: ImageLayerOverlay;
  readonly row: ImageLayerRow;
  visible: boolean;
  opacity: number;
  box: [number, number, number, number, number] | null;
  /** Corners and height last drawn, so an unchanged placement does not upload the texture again. */
  drawn: string | null;
}

export interface ImageLayerService {
  /** Open `file` as the image layer, at `opacity` (0 to 1, default 1). */
  open(file: File, opacity?: number): Promise<void>;
  /** The image layer shown now, or null. */
  current(): { readonly file: File; readonly opacity: number } | null;
  /** Place the held image again after the scan or its frame changed. */
  replace(): void;
  remove(): void;
}

/** A stretch limit with four significant digits. */
const stretchValue = (x: number): string => Number(x.toPrecision(4)).toLocaleString('en-US');

export function createImageLayerService(deps: ImageLayerServiceDeps): ImageLayerService {
  let held: Held | null = null;

  const place = (h: Held): void => {
    const p = placeImage(h.image.transform, h.image.width, h.image.height, h.info.crs, deps.scanFrame());
    if (!p.ok) {
      h.overlay.setVisible(false);
      h.box = null;
      h.drawn = null;
      h.row.setState({ placed: false, reason: p.reason, visible: h.visible, opacity: h.opacity });
      return;
    }
    const key = JSON.stringify([p.corners, p.z]);
    if (key !== h.drawn) {
      h.overlay.show({ width: h.image.width, height: h.image.height, rgba: h.image.rgba, corners: p.corners, z: p.z }, h.opacity);
      h.drawn = key;
    }
    h.overlay.setVisible(h.visible);
    const xs = p.corners.map((c) => c[0]);
    const ys = p.corners.map((c) => c[1]);
    h.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), p.z];
    h.row.setState({ placed: true, reason: null, visible: h.visible, opacity: h.opacity });
  };

  /** Request generation. Each open and each call to remove() moves it on; an open whose generation is not current stops at its next step. */
  let generation = 0;

  const clear = (): void => {
    if (!held) return;
    held.overlay.dispose();
    held.row.element.remove();
    held = null;
  };

  const remove = (): void => {
    generation++;
    clear();
  };

  return {
    async open(file, opacity = 1) {
      const request = ++generation;
      const stale = (): boolean => request !== generation;
      let info: GeoTiffInfo;
      try {
        info = await readGeoTiffInfo(file);
      } catch (e) {
        if (stale()) return;
        deps.toast(e instanceof GeoTiffError ? `${file.name}: ${e.message}` : `${file.name} could not be read as a GeoTIFF.`);
        return;
      }
      if (stale()) return;
      const first = placeImage(info.transform, info.width, info.height, info.crs, deps.scanFrame());
      if (!first.ok) {
        try {
          const preview = await decodeGeoTiff(file, info, { maxPixels: PREVIEW_MAX_PIXELS });
          if (stale()) return;
          openImagePreview(file.name, preview, first.reason);
        } catch (e) {
          if (stale()) return;
          deps.toast(`${file.name}: ${first.reason} ${e instanceof GeoTiffError ? e.message : ''}`.trim());
        }
        return;
      }
      let image: DecodedImage;
      try {
        image = await decodeGeoTiff(file, info, { maxPixels: IMAGE_LAYER_MAX_PIXELS, maxSide: IMAGE_LAYER_MAX_SIDE });
      } catch (e) {
        if (stale()) return;
        deps.toast(e instanceof GeoTiffError ? `${file.name}: ${e.message}` : `${file.name} could not be decoded.`);
        return;
      }
      if (stale()) return;
      const { ImageLayerOverlay } = await deps.loadOverlay();
      if (stale()) return;
      // The shown layer goes only when its replacement is ready to draw.
      clear();
      const overlay = new ImageLayerOverlay(deps.overlayHost());
      const reduced = image.width < info.width;
      const row = buildImageLayerRow({
        name: file.name,
        detail: `${image.width.toLocaleString('en-US')} × ${image.height.toLocaleString('en-US')} px${reduced ? ' (overview)' : ''}${info.crs ? `, ${info.crs.name}` : ''}${image.stretch ? `, drawn from ${stretchValue(image.stretch.low)} (black) to ${stretchValue(image.stretch.high)} (white)` : ''}`,
        onVisible: (v) => {
          if (!held) return;
          held.visible = v;
          held.overlay.setVisible(v && held.box !== null);
        },
        onOpacity: (o) => {
          if (!held) return;
          held.opacity = o;
          held.overlay.setOpacity(o);
        },
        onFit: () => {
          if (held?.box) deps.frameBox(...held.box);
        },
        // This row's own Remove clears its layer and leaves an open in progress running.
        onRemove: () => {
          if (held?.row === row) clear();
        },
      });
      deps.slot().append(row.element);
      held = { file, name: file.name, info, image, overlay, row, visible: true, opacity: Math.min(1, Math.max(0, opacity)), box: null, drawn: null };
      place(held);
      if (held.box) deps.frameBox(...held.box);
    },
    current() {
      return held ? { file: held.file, opacity: held.opacity } : null;
    },
    replace() {
      if (held) place(held);
    },
    remove,
  };
}
