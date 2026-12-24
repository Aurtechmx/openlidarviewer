/**
 * imageLayerService.ts: open a local GeoTIFF as an image layer over the scan.
 *
 * Up to `IMAGE_LAYER_MAX` images, drawn in the order they were opened, the last
 * on top. A file whose frame matches the active scan is drawn on the ground
 * plane with its own Show, opacity, Fit and Remove row in the Layers section.
 * A file in another CRS that can be reprojected is drawn reprojected onto the
 * scan's CRS (see `imageReproject.ts`). One that cannot be placed opens as a
 * standalone preview that says why. When the scan or its CRS changes, the
 * image is placed again from the kept pixels, reprojected again for a new
 * target CRS, or hidden with the reason, each image on its own.
 */
import { decodeGeoTiff, readGeoTiffInfo, GeoTiffError, type Affine, type DecodedImage, type GeoTiffInfo } from '../io/geotiffRead';
import { placeAffine, placeImage, planImageReprojection, type ImagePlacement, type ReprojectionPlan, type ScanFrame } from './imageLayerPlacement';
import { isWorldMapGrid, validateCrsForMeasurement } from '../geo/CrsValidation';
import { formatLength } from '../render/measure/format';
import type { ImageLayerOverlay } from '../render/ImageLayerOverlay';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
export { isTiffHead } from '../io/tiffSignature';
import { buildImageLayerRow, openImagePreview, type ImageLayerRow } from '../ui/imageLayerRow';

/** Most image layers shown at once; a further open is refused with the reason. */
export const IMAGE_LAYER_MAX = 4;
/** Longest texture side drawn. WebGPU guarantees 8192; WebGL2 devices commonly allow at least that. */
export const IMAGE_LAYER_MAX_SIDE = 8192;
export const IMAGE_LAYER_MAX_PIXELS = 32 * 1024 * 1024;
/**
 * Most decoded pixels all image layers hold together, source and reprojected
 * copies counted: two full-size images, about 512 MiB of RGBA.
 */
export const IMAGE_LAYERS_TOTAL_PIXELS = 2 * IMAGE_LAYER_MAX_PIXELS;
const PREVIEW_MAX_PIXELS = 4 * 1024 * 1024;
/**
 * Most source pixels decoded for a reprojection, leaving room for a turned
 * footprint under its output cap. A layer decoded larger, in the scan's own
 * CRS, is not reprojected when the scan's CRS changes.
 */
export const REPROJECT_SOURCE_MAX_PIXELS = 8 * 1024 * 1024;

export interface ImageLayerServiceDeps {
  readonly overlayHost: () => SceneOverlayHost;
  readonly loadOverlay: () => Promise<{ ImageLayerOverlay: typeof ImageLayerOverlay }>;
  readonly loadReproject: () => Promise<typeof import('./imageReproject')>;
  /** The active scan's frame, or null with no scan open. */
  readonly scanFrame: () => ScanFrame | null;
  /** The active scan's extent in survey coordinates: min X, min Y, max X, max Y. */
  readonly scanWorldBounds?: () => readonly [number, number, number, number] | null;
  /** Where the Layers rows go. */
  readonly slot: () => HTMLElement;
  /** Frame the camera on a scene-XY box. */
  readonly frameBox: (minX: number, minY: number, maxX: number, maxY: number, z: number) => void;
  readonly toast: (message: string) => void;
  /** Most decoded pixels all layers hold together; defaults to {@link IMAGE_LAYERS_TOTAL_PIXELS}. */
  readonly totalPixels?: number;
}

interface Held {
  /** Open order; a later one draws over an earlier one. */
  readonly seq: number;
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
  /** Says the image lies outside the scan's extent; null when the two meet. */
  apart: string | null;
  /** The image reprojected onto EPSG `to`, kept while the scan stays in that CRS. */
  reprojected: { readonly to: number; readonly image: DecodedImage & { readonly transform: Affine }; readonly note: string } | null;
  /** Placement request; a reprojection whose request is not current is dropped. */
  job: number;
  /** Corners and height last drawn, so an unchanged placement does not upload the texture again. */
  drawn: string | null;
  /** Hidden because its reprojected copy would pass the pixel budget; placed again when a layer is removed. */
  overBudget: boolean;
}

export interface ImageLayerService {
  /** Open `file` as a further image layer, drawn on top, at `opacity` (0 to 1, default 1). */
  open(file: File, opacity?: number): Promise<void>;
  /** The image layers held, bottom first. */
  current(): ReadonlyArray<{ readonly file: File; readonly opacity: number }>;
  /** Place the held images again after the scan or its frame changed. */
  replace(): void;
  /** Remove every image layer and stop the opens in progress. */
  remove(): void;
}

/** A stretch limit with four significant digits. */
const stretchValue = (x: number): string => Number(x.toPrecision(4)).toLocaleString('en-US');

export function createImageLayerService(deps: ImageLayerServiceDeps): ImageLayerService {
  /** Bottom first. */
  const layers: Held[] = [];
  /** Pixels of opens past the budget check and not yet in `layers`. */
  let reserved = 0;
  const budget = (): number => deps.totalPixels ?? IMAGE_LAYERS_TOTAL_PIXELS;
  const px = (n: number): string => n.toLocaleString('en-US');

  const hide = (h: Held, reason: string): void => {
    h.overlay.setVisible(false);
    h.box = null;
    h.drawn = null;
    h.row.setState({ placed: false, reason, visible: h.visible, opacity: h.opacity, detail: h.detail });
  };

  /**
   * "outside the scan's extent, 706 km away" when the drawn box does not meet
   * the scan, else null. The distance is left out where a grid distance is not
   * a ground distance: degrees, an unknown unit, or a world map projection.
   */
  const apartNote = (box: readonly number[]): string | null => {
    const scan = deps.scanFrame();
    const w = deps.scanWorldBounds?.();
    if (!scan || !w) return null;
    const gap = [0, 1].map((k) => {
      const shift = scan.layerOffset[k]! - scan.sourceOrigin[k]!;
      return Math.max(w[k]! + shift - box[k + 2]!, box[k]! - (w[k + 2]! + shift), 0);
    });
    const distance = Math.hypot(gap[0]!, gap[1]!);
    if (!(distance > 0)) return null;
    const crs = scan.crs;
    const known = crs && validateCrsForMeasurement(crs).canDisplayMetric && !isWorldMapGrid(crs);
    return `outside the scan’s extent${known ? `, ${formatLength(distance * crs.linearUnitToMetres, 'metric')} away` : ''}`;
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
    h.apart = apartNote(h.box);
    h.row.setState({ placed: true, reason: null, visible: h.visible, opacity: h.opacity, detail: [h.detail, note, h.apart].filter((t) => t !== null).join(', ') });
  };

  const reproject = async (image: DecodedImage, plan: ReprojectionPlan & { ok: true }, stale: () => boolean) =>
    (await deps.loadReproject()).reprojectImage(image, plan.from, plan.to, { stale });

  const place = (h: Held): void => {
    const job = ++h.job;
    h.overBudget = false;
    const scan = deps.scanFrame();
    const p = placeImage(h.image.transform, h.image.width, h.image.height, h.info.crs, scan);
    const r = h.reprojected;
    // A copy for any CRS other than the one drawn is dropped, so its pixels count no more.
    h.reprojected = null;
    if (p.ok) return draw(h, h.image, p, null);
    if (!p.crsDiffers || !h.info.crs || !scan) return hide(h, p.reason);
    const plan = planImageReprojection(h.info.crs, scan.crs);
    if (!plan.ok) return hide(h, plan.reason);
    if (r?.to === plan.to) {
      h.reprojected = r;
      return draw(h, r.image, placeAffine(r.image.transform, r.image.width, r.image.height, scan), r.note);
    }
    const source = h.image.width * h.image.height;
    if (source > REPROJECT_SOURCE_MAX_PIXELS) {
      return hide(h, `The image is not reprojected to EPSG:${plan.to}: it holds ${px(source)} pixels, over the ${px(REPROJECT_SOURCE_MAX_PIXELS)} that are reprojected. Remove it and open it again to draw it reprojected.`);
    }
    hide(h, `The image is being reprojected to EPSG:${plan.to}.`);
    const current = (): boolean => layers.includes(h) && h.job === job;
    reproject(h.image, plan, () => !current())
      .then((out) => {
        if (!out || !current()) return;
        if (!out.ok) return hide(h, out.reason);
        // The new copy is counted.
        const held = layers.reduce((n, x) => n + (x === h ? 0 : heldPixels(x.image, x.reprojected)), 0) + reserved + heldPixels(h.image, out);
        if (held > budget()) {
          hide(h, `The image is not drawn: reprojected to EPSG:${plan.to}, the image layers would hold ${px(held)} pixels, over the ${px(budget())} kept for images. Remove a layer to draw it.`);
          h.overBudget = true;
          return;
        }
        h.reprojected = { to: plan.to, image: out.image, note: out.note };
        place(h);
      })
      .catch(() => {
        if (current()) hide(h, 'The image could not be reprojected.');
      });
  };

  /** Request generation. Each call to remove() moves it on; an open whose generation is not current stops at its next step. */
  let generation = 0;
  let opened = 0;
  /** Opens started and not yet finished, counted against `IMAGE_LAYER_MAX`. */
  let pending = 0;

  /** Draw order and rows follow `layers`: the rows are listed top first. */
  const restack = (): void => {
    layers.forEach((h, i) => {
      h.overlay.setDrawOrder(i);
      h.row.setPosition(layers.length - i, layers.length);
    });
    const slot = deps.slot();
    for (let i = layers.length - 1; i >= 0; i--) slot.append(layers[i]!.row.element);
  };

  const drop = (h: Held): void => {
    const i = layers.indexOf(h);
    if (i < 0) return;
    layers.splice(i, 1);
    h.overlay.dispose();
    h.row.element.remove();
    restack();
    for (const x of layers) if (x.overBudget) place(x);
  };

  const remove = (): void => {
    generation++;
    for (const h of [...layers]) drop(h);
  };

  async function openLayer(file: File, opacity: number, seq: number): Promise<void> {
    const request = generation;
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
    // Opens past this check hold their pixels in `reserved` until they are in
    // `layers` or stop, so two opens in progress cannot both pass it.
    const mine = heldPixels(image, reprojected);
    const held = layers.reduce((n, x) => n + heldPixels(x.image, x.reprojected), 0) + reserved + mine;
    if (held > budget()) {
      deps.toast(`${file.name} is not opened: the image layers would hold ${px(held)} pixels, over the ${px(budget())} kept for images. Remove a layer to open it.`);
      return;
    }
    reserved += mine;
    try {
      await addLayer(file, opacity, seq, info, image, reprojected, stale);
    } finally {
      reserved -= mine;
    }
  }

  async function addLayer(
    file: File,
    opacity: number,
    seq: number,
    info: GeoTiffInfo,
    image: DecodedImage,
    reprojected: Held['reprojected'],
    stale: () => boolean,
  ): Promise<void> {
    const { ImageLayerOverlay } = await deps.loadOverlay();
    if (stale()) return;
    const overlay = new ImageLayerOverlay(deps.overlayHost());
    const reduced = image.width < info.width;
    const detail = `${image.width.toLocaleString('en-US')} × ${image.height.toLocaleString('en-US')} px${reduced ? ' (overview)' : ''}${info.crs ? `, ${info.crs.name}` : ''}${image.stretch ? `, drawn from ${stretchValue(image.stretch.low)} (black) to ${stretchValue(image.stretch.high)} (white)` : ''}${image.maskNotApplied ? `, internal mask not applied (${image.maskNotApplied.replace(/\.$/, '')})` : ''}`;
    // Each row acts on its own layer; its Remove leaves the other layers and opens in progress running.
    const row = buildImageLayerRow({
      name: file.name,
      detail,
      onVisible: (v) => {
        h.visible = v;
        h.overlay.setVisible(v && h.box !== null);
      },
      onOpacity: (o) => {
        h.opacity = o;
        h.overlay.setOpacity(o);
      },
      onFit: () => {
        if (h.box) deps.frameBox(...h.box);
      },
      onRemove: () => drop(h),
    });
    const h: Held = { seq, file, name: file.name, info, image, overlay, row, visible: true, opacity: Math.min(1, Math.max(0, opacity)), box: null, drawn: null, detail, apart: null, reprojected, job: 0, overBudget: false };
    const above = layers.findIndex((x) => x.seq > seq);
    layers.splice(above < 0 ? layers.length : above, 0, h);
    restack();
    place(h);
    if (!h.box) return;
    // An image away from the scan leaves the camera on the scan.
    if (h.apart) deps.toast(`${file.name} lies ${h.apart}; check its georeferencing. Fit in its Layers row shows it.`);
    else deps.frameBox(...h.box);
  }

  return {
    async open(file, opacity = 1) {
      if (layers.length + pending >= IMAGE_LAYER_MAX) {
        deps.toast(`${file.name} is not opened: at most ${IMAGE_LAYER_MAX} image layers are shown at once. Remove one to open another.`);
        return;
      }
      pending++;
      try {
        await openLayer(file, opacity, ++opened);
      } finally {
        pending--;
      }
    },
    current() {
      return layers.map((h) => ({ file: h.file, opacity: h.opacity }));
    },
    replace() {
      for (const h of layers) place(h);
    },
    remove,
  };

}

/** Decoded pixels a layer holds: its source image and any reprojected copy. */
function heldPixels(image: DecodedImage, reprojected: { readonly image: DecodedImage } | null): number {
  return image.width * image.height + (reprojected ? reprojected.image.width * reprojected.image.height : 0);
}
