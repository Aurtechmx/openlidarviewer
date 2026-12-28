/**
 * layerLeaves.ts: the work in the scene when a loaded layer is removed.
 *
 * When the last loaded layer is removed and a streamed scan or a preview stays,
 * the work on that layer leaves the scene and is held for its file
 * (`pendingSessionRestore.ts`), and so is work left in the scene by scans that
 * closed before. It is not drawn or saved as work of the scan that stays, Save
 * session writes it under its own scan, and it is placed again when its file
 * opens. The user is told what is kept. Work that names the scan that stays too
 * is not held. Work of a layer with no proven identity has no record to be held
 * under: it stays listed as work whose scan is not open. Beside another loaded
 * layer, the work of the removed one stays listed under its name.
 *
 * The shape being drawn and the lasso result that waits for Save are in no
 * list. A shape whose points are all on the layer is finished while the points
 * are loaded, when it has enough of them, and goes with the other work. Any
 * other shape or lasso result with points on the layer is cleared, and a
 * sentence says so.
 */
import type { Viewer } from '../render/Viewer';
import type { LassoArmingDeps } from '../ui/LassoVolumeTool';
import { recordBase } from '../io/sessionFrame';
import { FILE_LEFT_OUT, heldForm, keepAttachments, keptSentence, type LeavingScan } from './heldForm';
import { RETIRED_SCAN_OWNER, ownerIdsOf, type OwnedItem } from './measurementOwnership';
import { heldSessionWork, holdSessionWork, inWords, joinPreviewWork } from './pendingSessionRestore';
import { openLayerRecord, openStreamScan } from './sessionViewFrame';
import type { ViewBookmarksService } from './viewBookmarks';

/** The sentence for an open shape that was cleared because `on` left the scene. */
export function clearedShape(on = 'a scan that is not open'): string {
  return `The shape being drawn had points on ${on}, so it was cleared. Draw it again.`;
}

/** The sentence for a lasso result that was cleared because `on` left the scene. */
export function clearedLasso(on = 'a scan that is not open'): string {
  return `The lasso volume waiting for Save was measured on ${on}, so it was cleared. Measure it again.`;
}

export interface LayerLeavesDeps {
  readonly identity: Parameters<typeof openLayerRecord>[1] & { stableIdFor(viewerId: string): string | null };
  /** The record of a layer that was open, by its id, and the origin it was last drawn from (`LayerService.lastDrawn`). */
  lastDrawn(recordId: string): LeavingScan | undefined;
  readonly bookmarks: Pick<ViewBookmarksService, 'count' | 'get' | 'remove'>;
  refreshViewsUI(): void;
  /** Drops the lasso result that waits for Save, when `gone` holds for it. */
  clearLasso?: LassoArmingDeps['clearPending'];
}

type ListedViews = Pick<LayerLeavesDeps, 'bookmarks' | 'refreshViewsUI'>;
type Scene = Pick<Viewer, 'clouds' | 'getCloud' | 'layerProjectOffset' | 'hasStreamingCloud' | 'streamingCloud' | 'measure' | 'annotate'>;

/** The scan of each listed view, by its id. */
const scansOfViews = (bookmarks: ListedViews['bookmarks']): [string, LeavingScan][] => Array.from({ length: bookmarks.count() }, (_, i) => bookmarks.get(i)?.scan)
  .flatMap((scan) => (scan ? [[scan.layerId, { record: scan, origin: recordBase(scan) }]] : []));

/**
 * The scans whose work is held when `id`, the last loaded layer, is removed, by
 * the id their work names: the layer, which work that names no scan is on too
 * (''), and every closed scan that work in the scene names.
 */
function leavingScans(viewer: Scene, id: string, { identity, lastDrawn, bookmarks }: LayerLeavesDeps): Map<string, LeavingScan> {
  const { measure, annotate } = viewer;
  const scans = new Map<string, LeavingScan>();
  const record = openLayerRecord(viewer, identity, id);
  if (record) {
    const layer = { record, origin: recordBase(record) };
    scans.set('', layer).set(record.layerId, layer);
  }
  const stays = openStreamScan(viewer.streamingCloud)?.layerId;
  const add = (layerId: string, scan: LeavingScan | undefined): void => {
    if (scan && layerId !== stays && !scans.has(layerId)) scans.set(layerId, scan);
  };
  for (const x of [...measure.getMeasurements(), ...measure.heldWork(), ...annotate.getAnnotations(), ...annotate.heldWork()]) for (const on of ownerIdsOf(x)) add(on, lastDrawn(on));
  for (const [on, scan] of scansOfViews(bookmarks)) add(on, scan);
  return scans;
}

/**
 * Take the work on `scans` out of the scene, with its undo steps, and hold it.
 * Work that names a scan not in `scans` too stays. With no `scene`, only the
 * saved views go. Returns what is kept, or null.
 */
function holdWorkOn(scene: Pick<Scene, 'measure' | 'annotate'> | null, scans: ReadonlyMap<string, LeavingScan>, { bookmarks, refreshViewsUI }: ListedViews): string | null {
  const idsOf = (x: OwnedItem): readonly string[] => { const ids = ownerIdsOf(x); return ids.length > 0 ? ids : ['']; };
  const leaves = (x: OwnedItem): boolean => idsOf(x).every((on) => scans.has(on));
  scene?.measure.putVertexBack((x) => idsOf(x).some((on) => scans.has(on)));
  const measurements = scene?.measure.getMeasurements().filter(leaves) ?? [], annotations = scene?.annotate.getAnnotations().filter(leaves) ?? [];
  const views = Array.from({ length: bookmarks.count() }, (_, index) => ({ index, view: bookmarks.get(index)! })).filter(({ view }) => !!view.scan && scans.has(view.scan.layerId));
  const held = heldForm({ measurements, annotations, views: views.map(({ view }) => view) }, scans);
  for (const m of measurements) scene!.measure.removeMeasurement(m.id);
  for (const a of annotations) scene!.annotate.remove(a.id);
  // An undo step must not bring the work back beside its held copy.
  scene?.measure.layersMoved(null, leaves);
  scene?.annotate.forgetHistoryOf(leaves);
  for (const { index } of [...views].reverse()) bookmarks.remove(index);
  if (views.length > 0) refreshViewsUI();
  if (!held) return null;
  holdSessionWork(joinPreviewWork(heldSessionWork(), { ...held, fromScene: held.layers.map((l) => l.layerId) }));
  if (scene) keepAttachments(scene.annotate);
  const files = new Set([...[...measurements, ...annotations].flatMap(idsOf), ...views.map(({ view }) => view.scan!.layerId)].map((on) => scans.get(on)!.record));
  const names = [...files].map((r) => `“${r.sourceName}”`);
  return keptSentence({ measurements: measurements.length, annotations: annotations.length, views: views.length }, `on ${inWords(names)}`, names.length);
}

/**
 * Hold the saved views of the scans that were open, once another scan has taken
 * the place of the last one. Returns what is kept, or null. A view of a layer
 * with no proven identity has no record to be held under and stays listed.
 */
export function holdListedViews({ bookmarks, refreshViewsUI }: { readonly bookmarks: Partial<ListedViews['bookmarks']>; refreshViewsUI(): void }): string | null {
  if (!bookmarks.count?.()) return null;
  const listed = bookmarks as ListedViews['bookmarks'];
  return holdWorkOn(null, new Map(scansOfViews(listed)), { bookmarks: listed, refreshViewsUI });
}

/**
 * Loaded layer `id` is about to leave the viewer. Returns what to tell the
 * user, or null. A layer that its own reloaded copy replaces keeps its work, and
 * the last scan in the viewer takes all work with it, after a question.
 */
export function layerLeaves(viewer: Scene, id: string, deps: LayerLeavesDeps): string | null {
  const { measure, annotate } = viewer;
  const { stableIdFor } = deps.identity;
  const own = stableIdFor(id);
  const others = viewer.clouds().filter((c) => c !== id);
  if (own !== null && others.some((c) => stableIdFor(c) === own)) return null;
  if (others.length === 0 && !viewer.hasStreamingCloud) return null;
  const sole = others.length === 0;
  const scans = sole ? leavingScans(viewer, id, deps) : new Map<string, LeavingScan>();
  const isGone = (on: string): boolean => on === own || scans.has(on);
  const on = measure.draftLayers;
  if (measure.drafting && (on.length > 0 ? on.every(isGone) : sole)) measure.finishCurrent();
  const fileLeftOut = sole && annotate.settleCard((layerId) => layerId === null || isGone(layerId));
  const kept = sole ? holdWorkOn(viewer, scans, deps) : null;
  // A layer read again at another density has another viewer id and the same identity.
  const isIt = (viewerId: string): boolean => viewerId === id || (own !== null && stableIdFor(viewerId) === own);
  const said = [
    ...(kept ? [kept] : []),
    ...(fileLeftOut ? [FILE_LEFT_OUT] : []),
    ...(measure.forgetShapes((ids) => (ids.length > 0 ? ids.some(isGone) : sole)) ? [clearedShape()] : []),
    ...(deps.clearLasso?.((waiting) => waiting.layers.some(isIt)) ? [clearedLasso()] : []),
  ];
  // What names no scan here is on a layer with no record.
  if (sole) { measure.claimUnowned(RETIRED_SCAN_OWNER); annotate.claimUnowned(RETIRED_SCAN_OWNER); }
  return said.length > 0 ? said.join(' ') : null;
}
