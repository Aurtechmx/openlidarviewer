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
 *
 * A tiled file in the scan's CRS that is over the size of one texture is drawn
 * in windows (`imageTiles.ts`), and so is every image opened from a web
 * address. Those are not reprojected. An image is requested from the web only
 * by `openRemote`, and its address is not kept once the image is open.
 */
import { decodeGeoTiff, readGeoTiffInfo, GeoTiffError, type Affine, type DecodedImage, type GeoTiffInfo } from '../io/geotiffRead';
import { placeAffine, placeImage, planImageReprojection, type ImagePlacement, type ReprojectionPlan, type ScanFrame } from './imageLayerPlacement';
import { isWorldMapGrid, validateCrsForMeasurement } from '../geo/CrsValidation';
import { formatLength } from '../render/measure/format';
import type { ImageLayerOverlay } from '../render/ImageLayerOverlay';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
export { isTiffHead } from '../io/tiffSignature';
import { stretchValue, tiledDetail, tiledStatusText, remoteHost, remoteReadFailure } from './imageTileText';
import { TileReadError } from '../io/imageTileProtocol';
import type { TileStatus } from './imageTileScheduler';
import type { ImageTiles, ImageTilesDeps, OpenedTiles, TiledLayer } from './imageTiles';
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
  /** Drawing in windows. Without it a large image is drawn from an overview, and no remote image opens. */
  readonly tiles?: {
    readonly load: () => Promise<{ createImageTiles: (deps: ImageTilesDeps) => ImageTiles }>;
    readonly onDrawnFrame: ImageTilesDeps['onDrawnFrame'];
  };
  /** Most decoded pixels all layers hold together; defaults to {@link IMAGE_LAYERS_TOTAL_PIXELS}. */
  readonly totalPixels?: number;
}

interface HeldLayer {
  /** Open order; a later one draws over an earlier one. */
  readonly seq: number;
  readonly name: string;
  readonly row: ImageLayerRow;
  visible: boolean;
  opacity: number;
  box: [number, number, number, number, number] | null;
  /** Says the image lies outside the scan's extent; null when the two meet. */
  apart: string | null;
}

/** An image decoded whole and drawn as one texture. */
interface WholeLayer extends HeldLayer {
  readonly kind: 'whole';
  readonly file: File;
  readonly info: GeoTiffInfo;
  readonly image: DecodedImage;
  readonly overlay: ImageLayerOverlay;
  readonly detail: string;
  /** The image reprojected onto EPSG `to`, kept while the scan stays in that CRS. */
  reprojected: { readonly to: number; readonly image: DecodedImage & { readonly transform: Affine }; readonly note: string } | null;
  /** Placement request; a reprojection whose request is not current is dropped. */
  job: number;
  /** Corners and height last drawn, so an unchanged placement does not upload the texture again. */
  drawn: string | null;
  /** Hidden because its reprojected copy would pass the pixel budget; placed again when a layer is removed. */
  overBudget: boolean;
}

/** An image read and drawn in windows. */
interface WindowedLayer extends HeldLayer {
  readonly kind: 'windowed';
  /** The local file; null for an image opened from a web address. */
  readonly file: File | null;
  readonly info: OpenedTiles['info'];
  readonly tiled: TiledLayer;
  readonly overlay: TiledLayer['overlay'];
  status: TileStatus | null;
}

type Held = WholeLayer | WindowedLayer;

export type RemoteOpenResult =
  /** `apart` says where the image lies when it does not meet the scan, else null. */
  | { readonly ok: true; readonly name: string; readonly apart: string | null }
  | { readonly ok: false; readonly reason: string };

export interface ImageLayerService {
  /** Open `file` as a further image layer, drawn on top, at `opacity` (0 to 1, default 1). */
  open(file: File, opacity?: number): Promise<void>;
  /**
   * Open the GeoTIFF at a web address the person entered, already validated.
   * Resolves with the reason when it is not opened, or null when `signal` stopped it.
   */
  openRemote(url: string, signal: AbortSignal): Promise<RemoteOpenResult | null>;
  /** The names of the images held that were opened from a web address, which no file can stand for. */
  remoteNames(): readonly string[];
  /** The image layers opened from local files, bottom first. */
  current(): ReadonlyArray<{ readonly file: File; readonly opacity: number }>;
  /** Place the held images again after the scan or its frame changed. */
  replace(): void;
  /** Remove every image layer and stop the opens in progress. */
  remove(): void;
}

export function createImageLayerService(deps: ImageLayerServiceDeps): ImageLayerService {
  /** Bottom first. */
  const layers: Held[] = [];
  /** Pixels of opens past the budget check and not yet in `layers`. */
  let reserved = 0;
  const budget = (): number => deps.totalPixels ?? IMAGE_LAYERS_TOTAL_PIXELS;
  const px = (n: number): string => n.toLocaleString('en-US');
  /** Pixels of the images drawn whole, without `but`. */
  const wholePixels = (but?: Held): number => layers.reduce((n, x) => n + (x === but || x.kind !== 'whole' ? 0 : heldPixels(x.image, x.reprojected)), 0);
  let tiles: Promise<ImageTiles> | null = null;
  const imageTiles = (with_: NonNullable<ImageLayerServiceDeps['tiles']>): Promise<ImageTiles> => {
    tiles ??= with_.load().then(({ createImageTiles }) =>
      createImageTiles({
        overlayHost: deps.overlayHost,
        onDrawnFrame: with_.onDrawnFrame,
        layers: IMAGE_LAYER_MAX,
        layerPixels: IMAGE_LAYER_MAX_PIXELS,
        totalPixels: budget,
        otherPixels: () => wholePixels() + reserved,
      }));
    // A chunk that did not load is asked for again at the next open.
    tiles.catch(() => { tiles = null; });
    return tiles;
  };

  const detailOf = (h: Held): string => (h.kind === 'whole' ? h.detail : tiledDetail(h.info, h.status, h.file === null));

  const hide = (h: Held, reason: string): void => {
    h.overlay.setVisible(false);
    h.box = null;
    if (h.kind === 'whole') h.drawn = null;
    else h.tiled.layer.unplace();
    h.row.setState({ placed: false, reason, visible: h.visible, opacity: h.opacity, detail: detailOf(h) });
  };

  /** Record where the image lies, and say so in its row. */
  const placed = (h: Held, corners: readonly (readonly [number, number])[], z: number, note: string | null): void => {
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    h.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), z];
    h.apart = apartNote(h.box);
    describe(h, note);
  };

  const describe = (h: Held, note: string | null): void => {
    h.row.setState({ placed: true, reason: null, visible: h.visible, opacity: h.opacity, detail: [detailOf(h), note, h.apart].filter((t) => t !== null).join(', ') });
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

  const draw = (h: WholeLayer, image: DecodedImage, p: ImagePlacement, note: string | null): void => {
    if (!p.ok) return hide(h, p.reason);
    const key = JSON.stringify([note, p.corners, p.z]);
    if (key !== h.drawn) {
      h.overlay.show({ width: image.width, height: image.height, rgba: image.rgba, corners: p.corners, z: p.z }, h.opacity);
      h.drawn = key;
    }
    h.overlay.setVisible(h.visible);
    placed(h, p.corners, p.z, note);
  };

  const placeWindowed = (h: WindowedLayer): void => {
    const scan = deps.scanFrame();
    const p = placeImage(h.info.transform, h.info.width, h.info.height, h.info.crs, scan);
    if (!p.ok) return hide(h, p.crsDiffers ? `${p.reason} An image drawn in windows is not reprojected.` : p.reason);
    h.tiled.layer.place(p.corners, p.z);
    h.overlay.setVisible(h.visible);
    placed(h, p.corners, p.z, null);
  };

  const reproject = async (image: DecodedImage, plan: ReprojectionPlan & { ok: true }, stale: () => boolean) =>
    (await deps.loadReproject()).reprojectImage(image, plan.from, plan.to, { stale });

  const place = (h: Held): void => (h.kind === 'whole' ? placeWhole(h) : placeWindowed(h));

  const placeWhole = (h: WholeLayer): void => {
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
        const held = wholePixels(h) + reserved + heldPixels(h.image, out);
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
    if (h.kind === 'whole') h.overlay.dispose();
    else h.tiled.close();
    h.row.element.remove();
    restack();
    for (const x of layers) if (x.kind === 'whole' && x.overBudget) place(x);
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
    const oversize = info.width * info.height > IMAGE_LAYER_MAX_PIXELS || Math.max(info.width, info.height) > IMAGE_LAYER_MAX_SIDE;
    if (deps.tiles && !plan && oversize && info.tiled && (await openWindowed(file, info, opacity, seq, stale))) return;
    if (stale()) return;
    let image: DecodedImage;
    try {
      image = await decodeGeoTiff(file, info, { maxPixels: plan ? REPROJECT_SOURCE_MAX_PIXELS : IMAGE_LAYER_MAX_PIXELS, maxSide: IMAGE_LAYER_MAX_SIDE });
    } catch (e) {
      if (stale()) return;
      deps.toast(e instanceof GeoTiffError ? `${file.name}: ${e.message}${sizeAdvice(info, plan, scan)}` : `${file.name} could not be decoded.`);
      return;
    }
    if (stale()) return;
    let reprojected: WholeLayer['reprojected'] = null;
    if (plan?.ok) {
      const out = await reproject(image, plan, stale).catch(() => ({ ok: false as const, reason: 'The image could not be reprojected.' }));
      if (stale() || !out) return;
      if (!out.ok) return preview(out.reason);
      reprojected = { to: plan.to, image: out.image, note: out.note };
    }
    // Opens past this check hold their pixels in `reserved` until they are in
    // `layers` or stop, so two opens in progress cannot both pass it.
    const mine = heldPixels(image, reprojected);
    const held = wholePixels() + reserved + mine;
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

  /** How to supply an image that is too large to be drawn whole. Empty for one that is not. */
  const sizeAdvice = (info: GeoTiffInfo, plan: ReprojectionPlan | null, scan: ScanFrame | null): string => {
    const most = plan ? REPROJECT_SOURCE_MAX_PIXELS : IMAGE_LAYER_MAX_PIXELS;
    if (!deps.tiles || (info.width * info.height <= most && Math.max(info.width, info.height) <= IMAGE_LAYER_MAX_SIDE)) return '';
    if (plan) return ` An image this large is drawn only in the scan’s own coordinate system: supply a tiled GeoTIFF in ${scan?.crs?.name ?? 'it'}.`;
    return info.tiled ? '' : ' A GeoTIFF of this size stored in tiles is drawn without overviews.';
  };

  /**
   * Open a local file in windows. False when an overview has to be drawn: the
   * layout cannot be read in windows, or some views or other layers would leave
   * windows no room where an overview is drawn. True once it is open, refused or
   * overtaken.
   */
  async function openWindowed(file: File, header: GeoTiffInfo, opacity: number, seq: number, stale: () => boolean): Promise<boolean> {
    let all: ImageTiles;
    let opened: OpenedTiles;
    try {
      all = await imageTiles(deps.tiles!);
      if (stale()) return true;
      opened = await all.open({ file });
    } catch (e) {
      return stale() || !(e instanceof TileReadError && e.code === 'file') ? failedOpen(file.name, stale) : false;
    }
    if (stale()) {
      all.discard(opened);
      return true;
    }
    const overview = header.images.find((i) => i.width * i.height <= IMAGE_LAYER_MAX_PIXELS && Math.max(i.width, i.height) <= IMAGE_LAYER_MAX_SIDE);
    if (overview && (!opened.alwaysDrawn || opened.info.levels[0]!.width < overview.width)) {
      all.discard(opened);
      return false;
    }
    addWindowed(all, opened, { file, name: file.name, host: null, opacity, seq });
    return true;
  }

  const failedOpen = (name: string, stale: () => boolean): true => {
    if (!stale()) deps.toast(`${name} could not be read in windows. Open it again to retry.`);
    return true;
  };

  function addWindowed(all: ImageTiles, opened: OpenedTiles, o: { file: File | null; name: string; host: string | null; opacity: number; seq: number }): WindowedLayer {
    const { info } = opened;
    const tiled = all.add(opened, {
      status: (s) => {
        h.status = s;
        h.row.setWindows({ text: tiledStatusText(s, o.host), failed: s.failed > 0 });
        if (h.box) describe(h, null);
      },
      changed: () => {
        drop(h);
        deps.toast(`${o.name}: the file changed after it was opened, so the layer was removed. Open it again to draw the new version.`);
      },
      nothingToStretch: (unread) => deps.toast(`${o.name}: ${unread ? 'the values in view could not be read' : 'no values in view to stretch'}. The stretch is unchanged.`),
    });
    const row = buildImageLayerRow({
      name: o.name,
      detail: tiledDetail(info, null, o.file === null),
      ...rowActions(() => h),
      windows: { onRetry: () => tiled.layer.retry(), ...(info.stretched ? { onRestretch: () => tiled.layer.restretch() } : {}) },
    });
    const h: WindowedLayer = { kind: 'windowed', seq: o.seq, file: o.file, name: o.name, info, tiled, overlay: tiled.overlay, row, visible: true, opacity: Math.min(1, Math.max(0, o.opacity)), box: null, apart: null, status: null };
    tiled.overlay.setOpacity(h.opacity);
    insert(h);
    return h;
  }

  /** What the row's controls do to its own layer. Remove leaves the other layers and opens in progress running. */
  const rowActions = (layer: () => Held): Pick<Parameters<typeof buildImageLayerRow>[0], 'onVisible' | 'onOpacity' | 'onFit' | 'onRemove'> => ({
    onVisible: (v) => {
      const h = layer();
      h.visible = v;
      h.overlay.setVisible(v && h.box !== null);
      if (h.kind === 'windowed') h.tiled.layer.setVisible(v);
    },
    onOpacity: (o) => {
      const h = layer();
      h.opacity = o;
      h.overlay.setOpacity(o);
    },
    onFit: () => {
      const { box } = layer();
      if (box) deps.frameBox(...box);
    },
    onRemove: () => drop(layer()),
  });

  /** Add a layer at its place in open order, draw it, and frame it when it meets the scan. */
  const insert = (h: Held): void => {
    const above = layers.findIndex((x) => x.seq > h.seq);
    layers.splice(above < 0 ? layers.length : above, 0, h);
    restack();
    place(h);
    if (!h.box) return;
    // An image away from the scan leaves the camera on the scan.
    if (h.apart) deps.toast(`${h.name} lies ${h.apart}; check its georeferencing. Fit in its Layers row shows it.`);
    else deps.frameBox(...h.box);
  };

  async function openRemote(url: string, signal: AbortSignal): Promise<RemoteOpenResult | null> {
    if (!deps.tiles) return { ok: false, reason: 'Remote images are not available in this build.' };
    const host = remoteHost(url);
    const request = generation;
    const stale = (): boolean => signal.aborted || request !== generation;
    const seq = ++opened;
    let all: ImageTiles;
    let image: OpenedTiles;
    try {
      all = await imageTiles(deps.tiles);
      if (stale()) return null;
      image = await all.open({ url }, signal);
    } catch (e) {
      if (stale()) return null;
      return { ok: false, reason: e instanceof TileReadError ? remoteReadFailure(e.code, e.message, host) : 'The image reader could not be loaded. Check the connection and try again.' };
    }
    if (stale()) {
      all.discard(image);
      return null;
    }
    const p = placeImage(image.info.transform, image.info.width, image.info.height, image.info.crs, deps.scanFrame());
    if (!p.ok) {
      all.discard(image);
      return { ok: false, reason: p.crsDiffers ? `${p.reason} A remote image is not reprojected: use one in the scan’s coordinate system.` : p.reason };
    }
    const name = `Image from ${host}`;
    const { apart } = addWindowed(all, image, { file: null, name, host, opacity: 1, seq });
    return { ok: true, name, apart };
  }

  async function addLayer(
    file: File,
    opacity: number,
    seq: number,
    info: GeoTiffInfo,
    image: DecodedImage,
    reprojected: WholeLayer['reprojected'],
    stale: () => boolean,
  ): Promise<void> {
    const { ImageLayerOverlay } = await deps.loadOverlay();
    if (stale()) return;
    const overlay = new ImageLayerOverlay(deps.overlayHost());
    const reduced = image.width < info.width;
    const detail = `${image.width.toLocaleString('en-US')} × ${image.height.toLocaleString('en-US')} px${reduced ? ' (overview)' : ''}${info.crs ? `, ${info.crs.name}` : ''}${image.stretch ? `, drawn from ${stretchValue(image.stretch.low)} (black) to ${stretchValue(image.stretch.high)} (white)` : ''}${image.maskNotApplied ? `, internal mask not applied (${image.maskNotApplied.replace(/\.$/, '')})` : ''}`;
    const row = buildImageLayerRow({ name: file.name, detail, ...rowActions(() => h) });
    const h: WholeLayer = { kind: 'whole', seq, file, name: file.name, info, image, overlay, row, visible: true, opacity: Math.min(1, Math.max(0, opacity)), box: null, drawn: null, detail, apart: null, reprojected, job: 0, overBudget: false };
    insert(h);
  }

  const full = (): string | null => (layers.length + pending >= IMAGE_LAYER_MAX ? `at most ${IMAGE_LAYER_MAX} image layers are shown at once. Remove one to open another.` : null);

  return {
    async open(file, opacity = 1) {
      const refusal = full();
      if (refusal) {
        deps.toast(`${file.name} is not opened: ${refusal}`);
        return;
      }
      pending++;
      try {
        await openLayer(file, opacity, ++opened);
      } finally {
        pending--;
      }
    },
    async openRemote(url, signal) {
      const refusal = full();
      if (refusal) return { ok: false, reason: `The image is not opened: ${refusal}` };
      pending++;
      try {
        return await openRemote(url, signal);
      } finally {
        pending--;
      }
    },
    remoteNames() {
      return layers.filter((h) => h.file === null).map((h) => h.name);
    },
    current() {
      return layers.flatMap((h) => (h.file ? [{ file: h.file, opacity: h.opacity }] : []));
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
