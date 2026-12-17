/**
 * imageLayerService.ts: open a local GeoTIFF as an image layer over the scan.
 *
 * One image at a time. A file whose frame matches the active scan is drawn on
 * the ground plane with Show, opacity, Fit and Remove in the Layers section.
 * A file in another CRS that can be reprojected is drawn reprojected onto the
 * scan's CRS (see `imageReproject.ts`). One that cannot be placed opens as a
 * standalone preview that says why. When the scan or its CRS changes, the
 * image is placed again from the kept pixels, reprojected again for a new
 * target CRS, or hidden with the reason.
 */
import { decodeGeoTiff, readGeoTiffInfo, GeoTiffError, type Affine, type DecodedImage, type GeoTiffInfo } from '../io/geotiffRead';
import { placeAffine, placeImage, planImageReprojection, type ImagePlacement, type ReprojectionPlan, type ScanFrame } from './imageLayerPlacement';
import type { ImageLayerOverlay } from '../render/ImageLayerOverlay';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
export { isTiffHead } from '../io/tiffSignature';
import { buildImageLayerRow, openImagePreview, type ImageLayerRow } from '../ui/imageLayerRow';

/** Longest texture side drawn. WebGPU guarantees 8192; WebGL2 devices commonly allow at least that. */
export const IMAGE_LAYER_MAX_SIDE = 8192;
export const IMAGE_LAYER_MAX_PIXELS = 32 * 1024 * 1024;
const PREVIEW_MAX_PIXELS = 4 * 1024 * 1024;
/** Most source pixels decoded for a reprojection, leaving room for a turned footprint under its output cap. */
const REPROJECT_SOURCE_MAX_PIXELS = 8 * 1024 * 1024;

export interface ImageLayerServiceDeps {
  readonly overlayHost: () => SceneOverlayHost;
  readonly loadOverlay: () => Promise<{ ImageLayerOverlay: typeof ImageLayerOverlay }>;
  readonly loadReproject: () => Promise<typeof import('./imageReproject')>;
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
  readonly detail: string;
  /** The image reprojected onto EPSG `to`, kept while the scan stays in that CRS. */
  reprojected: { readonly to: number; readonly image: DecodedImage & { readonly transform: Affine }; readonly note: string } | null;
  /** Placement request; a reprojection whose request is not current is dropped. */
  job: number;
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

  const hide = (h: Held, reason: string): void => {
    h.overlay.setVisible(false);
    h.box = null;
    h.drawn = null;
    h.row.setState({ placed: false, reason, visible: h.visible, opacity: h.opacity, detail: h.detail });
  };

  const draw = (h: Held, image: DecodedImage, p: ImagePlacement, note: string | null): void => {
    if (!p.ok) return hide(h, p.reason);
    const key = JSON.stringify([note, p.corners, p.z]);
    if (key !== h.drawn) {
      h.overlay.show({ width: image.width, height: image.height, rgba: image.rgba, corners: p.corners, z: p.z }, h.opacity);
      h.drawn = key;
    }
    h.overlay.setVisible(h.visible);
    const xs = p.corners.map((c) => c[0]);
    const ys = p.corners.map((c) => c[1]);
    h.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), p.z];
    h.row.setState({ placed: true, reason: null, visible: h.visible, opacity: h.opacity, detail: note === null ? h.detail : `${h.detail}, ${note}` });
  };

  const reproject = async (image: DecodedImage, plan: ReprojectionPlan & { ok: true }, stale: () => boolean) =>
    (await deps.loadReproject()).reprojectImage(image, plan.from, plan.to, { stale });

  const place = (h: Held): void => {
    const job = ++h.job;
    const scan = deps.scanFrame();
    const p = placeImage(h.image.transform, h.image.width, h.image.height, h.info.crs, scan);
    if (p.ok) return draw(h, h.image, p, null);
    if (!p.crsDiffers || !h.info.crs || !scan) return hide(h, p.reason);
    const plan = planImageReprojection(h.info.crs, scan.crs);
    if (!plan.ok) return hide(h, plan.reason);
    const r = h.reprojected;
    if (r?.to === plan.to) return draw(h, r.image, placeAffine(r.image.transform, r.image.width, r.image.height, scan), r.note);
    hide(h, `The image is being reprojected to EPSG:${plan.to}.`);
    const current = (): boolean => held === h && h.job === job;
    reproject(h.image, plan, () => !current())
      .then((out) => {
        if (!out || !current()) return;
        if (!out.ok) return hide(h, out.reason);
        h.reprojected = { to: plan.to, image: out.image, note: out.note };
        place(h);
      })
      .catch(() => {
        if (current()) hide(h, 'The image could not be reprojected.');
      });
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
      const preview = async (reason: string): Promise<void> => {
        try {
          const small = await decodeGeoTiff(file, info, { maxPixels: PREVIEW_MAX_PIXELS });
          if (stale()) return;
          openImagePreview(file.name, small, reason);
        } catch (e) {
          if (stale()) return;
          deps.toast(`${file.name}: ${reason} ${e instanceof GeoTiffError ? e.message : ''}`.trim());
        }
      };
      const scan = deps.scanFrame();
      const first = placeImage(info.transform, info.width, info.height, info.crs, scan);
      const plan = !first.ok && first.crsDiffers && info.crs && scan ? planImageReprojection(info.crs, scan.crs) : null;
      if (!first.ok && !plan?.ok) return preview(plan ? plan.reason : first.reason);
      let image: DecodedImage;
      try {
        image = await decodeGeoTiff(file, info, { maxPixels: plan ? REPROJECT_SOURCE_MAX_PIXELS : IMAGE_LAYER_MAX_PIXELS, maxSide: IMAGE_LAYER_MAX_SIDE });
      } catch (e) {
        if (stale()) return;
        deps.toast(e instanceof GeoTiffError ? `${file.name}: ${e.message}` : `${file.name} could not be decoded.`);
        return;
      }
      if (stale()) return;
      let reprojected: Held['reprojected'] = null;
      if (plan?.ok) {
        const out = await reproject(image, plan, stale).catch(() => ({ ok: false as const, reason: 'The image could not be reprojected.' }));
        if (stale() || !out) return;
        if (!out.ok) return preview(out.reason);
        reprojected = { to: plan.to, image: out.image, note: out.note };
      }
      const { ImageLayerOverlay } = await deps.loadOverlay();
      if (stale()) return;
      // The shown layer goes only when its replacement is ready to draw.
      clear();
      const overlay = new ImageLayerOverlay(deps.overlayHost());
      const reduced = image.width < info.width;
      const detail = `${image.width.toLocaleString('en-US')} × ${image.height.toLocaleString('en-US')} px${reduced ? ' (overview)' : ''}${info.crs ? `, ${info.crs.name}` : ''}${image.stretch ? `, drawn from ${stretchValue(image.stretch.low)} (black) to ${stretchValue(image.stretch.high)} (white)` : ''}`;
      const row = buildImageLayerRow({
        name: file.name,
        detail,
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
      held = { file, name: file.name, info, image, overlay, row, visible: true, opacity: Math.min(1, Math.max(0, opacity)), box: null, drawn: null, detail, reprojected, job: 0 };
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
