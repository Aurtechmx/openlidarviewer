/**
 * previewWork.ts: the measurements, annotations and saved views placed on the
 * preview of a large LAS or LAZ, followed to the scan that replaces it.
 *
 * The preview is a stream that lives while the index is built. Its work is
 * local to the preview's render origin, and a pick on it names the record of
 * the stream (`io/previewRecord.ts`). When the index completes the finished
 * source takes the preview's place, with the same record id, and the work
 * stays. When the preview comes down for any other reason, the work leaves the
 * scene and is held as session work whose scan is not open
 * (`pendingSessionRestore.ts`): Save session writes it, and it is placed when
 * its file opens. An open that goes on as a sample takes it back out of there
 * and places it on the sample. While the preview is on screen the recovery
 * journal reads the work in that same form (`readPreviewWorkWith`).
 *
 * A shape being drawn with all its points on the preview is finished when it
 * has enough of them, and then follows the file as the other work does. Any
 * other shape with a point on the preview is cleared, and so is a lasso result
 * that waits for Save with points of the preview in it. The user is told.
 *
 * Every move between origins is a float64 shift, so the survey coordinates stay.
 */
import type { Viewer } from '../render/Viewer';
import type { Annotation } from '../render/annotate/types';
import type { Measurement } from '../render/measure/types';
import type { WorkOwnership } from '../model/workOwnership';
import type { StoredView } from './appContext';
import type { HeavyLasBridgeDeps } from './heavyLasTypes';
import type { StreamingSource } from '../render/streaming/StreamingSource';
import { PREVIEW_RECORD, isPreviewRecord, setStreamRecord, streamRecordOf } from '../io/previewRecord';
import { fingerprintKey } from '../model/layerFingerprintKey';
import { heldViewLayers, shiftAnnotation, shiftMeasurement, shiftClip, shiftSavedView, recordBase, withSavedViews, type HeldSessionWork, type PlacedView, type SessionLayerRecord } from '../io/sessionFrame';
import { FILE_LEFT_OUT, heldForm, keepAttachments, keptSentence, savedForm } from './heldForm';
import { clearedLasso, clearedShape } from './layerLeaves';
import { ownByStream, ownerIdsOf, releaseStreamMarks } from './measurementOwnership';
import { heldSessionWork, holdSessionWork, joinPreviewWork, pendingSessionWaits, readPreviewWorkWith } from './pendingSessionRestore';
import { drawnFrom } from './sceneFollow';
import { scanFactsFromStreaming } from './sessionScanFacts';

type Vec3 = readonly [number, number, number];

/** The scan preview work is placed on. */
export interface PreviewWorkTarget {
  /** Its stable layer id, or null when it has none. */
  readonly layerId: string | null;
  /** The origin its scene coordinates are local to. */
  readonly origin: Vec3;
  /** How work on it is owned: `project` in a shared scene, `source-local` alone. */
  readonly frame: WorkOwnership['frame'];
  /** The record its saved views keep (`StoredView.scan`). */
  readonly scan?: SessionLayerRecord | null;
}

/** Work held after its preview came down. */
export interface HeldPreviewWork {
  /** The sentence for the user while the work is held, or null. */
  notice(): string | null;
  /** What was left out of the work placed on the scan that replaced the preview, or null. */
  remark(): string | null;
  /** Place the work on the scan that replaces the preview. */
  placeOn(target: PreviewWorkTarget): void;
}

/** The work of one preview, from just before it attaches. */
export interface PreviewWork {
  /** The preview comes down: hold its work. Null when there is none. */
  hold(): HeldPreviewWork | null;
  /**
   * The finished source took the preview's place. `claim` stamps the work of
   * the static layers beside it. The preview's own work names the stream's
   * record beside static layers, and nothing when the stream is alone. `say`
   * is given what was cleared because the source is drawn from another origin
   * or a session waits. Call the result once the source is revealed.
   */
  settle(origin: Vec3, claim: () => void, say?: (text: string) => void): () => void;
}

const between = (from: Vec3, to: Vec3): Vec3 => [from[0] - to[0], from[1] - to[1], from[2] - to[2]];

/** What identifies the file behind a preview and its finished index. */
export interface StreamFile {
  readonly openId: string;
  readonly declaredPointCount: number;
  readonly contentFingerprint: string | null;
}

/** Give the preview or the finished source of a large LAS or LAZ its layer record. */
export function recordStream(source: Pick<StreamingSource, 'name' | 'renderOrigin'>, file: StreamFile): SessionLayerRecord {
  const origin: Vec3 = source.renderOrigin;
  const record: SessionLayerRecord = {
    layerId: `${PREVIEW_RECORD}${file.openId}`,
    sourceFingerprint: fingerprintKey({ ...scanFactsFromStreaming(source as StreamingSource), sourcePoints: file.declaredPointCount, origin }),
    ...(file.contentFingerprint ? { contentFingerprint: file.contentFingerprint } : {}),
    sourceName: source.name,
    sourceOrigin: origin,
    sourceToProject: [0, 0, 0],
    upAxis: 'z',
  };
  setStreamRecord(source, record);
  return record;
}

/** Follow the work placed from here on. Called just before the preview attaches. */
export function followPreviewWork(source: Pick<StreamingSource, 'name' | 'renderOrigin'>, own: SessionLayerRecord, deps: HeavyLasBridgeDeps): PreviewWork {
  const viewer: Viewer = deps.getViewer();
  const { measure, annotate } = viewer;
  const startedAlone = viewer.clouds().length === 0;
  const listedViews = (): readonly StoredView[] => deps.savedViews?.list() ?? [];
  const before = new Set<unknown>([...measure.getMeasurements().map((m) => m.id), ...annotate.getAnnotations().map((a) => a.id), ...listedViews()]);
  const isNew = (x: { readonly id: string }): boolean => !before.has(x.id);
  // The one static layer is named on a shape begun on it, since the next point can be on the preview.
  const beside = viewer.clouds();
  const first = beside.length === 1 ? deps.stableLayerId?.(beside[0]!) : null;
  if (first) measure.claimDraft(first);

  // A pick beside a static layer names the scan it landed on, so only an item
  // naming this stream and nothing else is its work. An item naming no scan is
  // the preview's when no other scan is open: work on a static layer that names
  // none leaves the scene with that layer (`layerLeaves.ts`).
  const isMine = (x: Measurement | Annotation): boolean => {
    const ids = ownerIdsOf(x);
    return ids.length > 0 ? ids.every((id) => id === own.layerId) : viewer.clouds().length === 0 && isNew(x);
  };
  // A view keeps the record of the scan it was made on.
  const isMyView = (v: StoredView): boolean => (v.scan ? v.scan.layerId === own.layerId : v.scan === undefined && startedAlone && !before.has(v));
  const viewsOnIt = (): StoredView[] => listedViews().filter(isMyView);
  /** The scan the clip box of a view on the preview is on, when that is another. */
  const boxOf = (v: StoredView): SessionLayerRecord | undefined => (v.state?.clip && v.clipScans?.[0]?.layerId !== own.layerId ? v.clipScans?.[0] : undefined);
  /** The record of a layer beside the preview, at the origin it is drawn from here. */
  const asDrawn = (r: SessionLayerRecord): SessionLayerRecord => {
    const id = viewer.clouds().find((c) => deps.stableLayerId?.(c) === r.layerId);
    const at = id ? drawnFrom(viewer, id) : null;
    return at ? { ...r, sourceToProject: between(r.sourceOrigin, at) } : r;
  };
  /** The clip boxes on the preview, of views whose camera is on another scan, go on the scan drawn from `to`. */
  const moveBoxes = (to: Vec3, scan: SessionLayerRecord | null | undefined): void => {
    for (const v of listedViews()) {
      const was = v.clipScans?.find((s) => s.layerId === own.layerId);
      if (!was || !v.state?.clip) continue;
      if (v.clipScans!.length === 1) v.state = { ...v.state, clip: shiftClip(v.state.clip, between(recordBase(was), to)) };
      v.clipScans = v.clipScans!.flatMap((s) => (s !== was ? [s] : scan ? [scan] : []));
    }
  };
  const mine = (): { measurements: Measurement[]; annotations: Annotation[] } =>
    ({ measurements: measure.getMeasurements().filter(isMine), annotations: annotate.getAnnotations().filter(isMine) });
  const takeOut = (work: { measurements: readonly Measurement[]; annotations: readonly Annotation[] }): void => {
    const out = new Set([...work.measurements, ...work.annotations].map((x) => x.id));
    // An undo step must not bring back work in the frame of the preview. Loading
    // the list ends the undo of a delete, so with no other scan open it is always
    // loaded. Beside other scans the shape being drawn and the undo of their work
    // stay; with nothing to take out, only the deleted work of the preview is forgotten.
    const rest = measure.getMeasurements().filter((m) => !out.has(m.id));
    if (viewer.clouds().length === 0) measure.loadMeasurements(rest);
    else measure.layersMoved(work.measurements.length > 0 ? rest : null, isMine, (open, undo) => (undo && isMine(open) ? null : open));
    if (work.annotations.length > 0) annotate.loadKeepingCard(annotate.getAnnotations().filter((a) => !out.has(a.id)));
    else annotate.forgetHistoryOf(isMine);
  };
  /** `open` is the shape being drawn: the one on screen, or one that left the scene with the work. */
  const putBack = (work: { measurements: readonly Measurement[]; annotations: readonly Annotation[] }, open = measure.openShape): void => {
    if (work.measurements.length > 0 || open !== measure.openShape) measure.loadMeasurements([...measure.getMeasurements(), ...work.measurements], open);
    if (work.annotations.length > 0) annotate.loadKeepingCard([...annotate.getAnnotations(), ...work.annotations]);
  };
  /**
   * Save and close the card that is open on the preview. With notes to take out
   * of the scene, a card on another scan is saved and closed too. True when a
   * file still being attached was left out.
   */
  const settleCard = (): boolean => {
    const onPreview = (id: string | null): boolean => (id === null ? startedAlone : id === own.layerId);
    return annotate.settleCard(onPreview) || (mine().annotations.length > 0 && annotate.settleCard(() => true));
  };
  /**
   * Finish the shape being drawn when all its points are on the preview, while
   * they are loaded. With `goesOn` it stays open. One with too few points, or
   * with a point on another scan too, is cleared, and so is a waiting lasso
   * result with points of the preview. Returns the sentences for what was
   * cleared; each names `on` as the scan it was on.
   */
  const settleOpenShapes = (goesOn = false): ((on?: string) => string[]) => {
    const alone = viewer.clouds().length === 0;
    const only = (ids: readonly string[]): boolean => (ids.length > 0 ? ids.every((id) => id === own.layerId) : alone);
    measure.putVertexBack((m) => isMine(m) || ownerIdsOf(m).includes(own.layerId));
    if (!goesOn && measure.drafting && only(measure.draftLayers)) measure.finishCurrent();
    const shape = measure.forgetShapes((ids) => (goesOn ? !only(ids) && ids.includes(own.layerId) : ids.length > 0 ? ids.includes(own.layerId) : alone));
    const lasso = deps.streaming.dropLasso?.() === true;
    return (name) => [...(shape ? [clearedShape(name)] : []), ...(lasso ? [clearedLasso(name)] : [])];
  };

  /** The work in the form it is held in, under the record held work of the same file has, else under its own; null when there is none. Changes nothing. */
  const asHeld = (work = mine(), views = viewsOnIt()): HeldSessionWork | null => {
    const known = heldSessionWork()?.layers.find((l) => isPreviewRecord(l.layerId) && l.sourceFingerprint === own.sourceFingerprint && l.contentFingerprint === own.contentFingerprint);
    const on = { record: known ?? own, origin: own.sourceOrigin };
    return heldForm({ ...work, views }, new Map([[own.layerId, on], ['', on]]));
  };
  readPreviewWorkWith(() => asHeld());

  const hold = (): HeldPreviewWork | null => {
    readPreviewWorkWith(null);
    const statics = viewer.clouds();
    const cleared = settleOpenShapes();
    const fileLeftOut = settleCard();
    const work = mine();
    const views = viewsOnIt();
    // Picks on the one static layer go back to the form work on a lone layer has.
    const sole = statics.length === 1 ? deps.stableLayerId?.(statics[0]!) ?? null : null;
    for (const x of [...measure.getMeasurements(), ...annotate.getAnnotations()]) {
      if (isNew(x) && sole !== null && ownerIdsOf(x).every((id) => id === sole)) { delete x.owner; if ('pickLayers' in x) delete x.pickLayers; }
    }
    takeOut(work);
    const held = asHeld(work, views);
    const joined = (texts: readonly string[]): string | null => (texts.length > 0 ? texts.join(' ') : null);
    if (!held) return cleared().length > 0 ? { notice: () => joined(cleared()), remark: () => joined(cleared('the preview')), placeOn: () => {} } : null;
    const record = held.layers[0]!;
    if (views.length > 0) { deps.savedViews?.restore(listedViews().filter((v) => !isMyView(v))); deps.streaming.refreshViewsUI(); }
    holdSessionWork(joinPreviewWork(heldSessionWork(), held));
    keepAttachments(annotate);

    const ids = new Set([...held.measurements, ...held.annotations].map((x) => x.id));
    const myViews = new Set(held.views);
    const waiting = () => {
      const h = heldSessionWork();
      return {
        measurements: (h?.measurements ?? []).filter((m) => ids.has(m.id)),
        annotations: (h?.annotations ?? []).filter((a) => ids.has(a.id)),
        views: (h?.views ?? []).filter((v) => myViews.has(v)),
      };
    };
    return {
      notice() {
        const w = waiting();
        const n = { measurements: w.measurements.length, annotations: w.annotations.length, views: w.views.length };
        return joined([
          ...(n.measurements + n.annotations + n.views > 0 ? [keptSentence(n, `placed on the preview of “${source.name}”`)] : []),
          ...(fileLeftOut ? [FILE_LEFT_OUT] : []),
          ...cleared(),
        ]);
      },
      remark() {
        // A sample of the same file is open in the preview's place.
        return joined([...(fileLeftOut ? [FILE_LEFT_OUT] : []), ...cleared('the preview')]);
      },
      placeOn({ layerId, origin: to, frame, scan }) {
        const d = between(record.sourceOrigin, to);
        const h = heldSessionWork();
        const w = waiting();
        if (!h) return;
        const stamp = layerId ? { layerId, frame } : null;
        const measurements = w.measurements.map((m): Measurement => {
          const { owner: _held, ...rest } = shiftMeasurement(m, d, 'z');
          return stamp ? { ...rest, owner: stamp, pickLayers: [stamp.layerId] } : rest;
        });
        const annotations = w.annotations.map((a): Annotation => {
          const { owner: _held, ...rest } = shiftAnnotation(a, d);
          return stamp ? { ...rest, owner: stamp } : rest;
        });
        putBack({ measurements, annotations });
        moveBoxes(to, scan);
        if (w.views.length > 0 && deps.savedViews) {
          deps.savedViews.restore(withSavedViews(deps.savedViews.list(), w.views.map(({ view }): PlacedView => {
            const { clipLayerId, ...placed } = shiftSavedView(view, d);
            const box = clipLayerId && placed.clip ? h.layers.find((l) => l.layerId === clipLayerId) : undefined;
            if (!box) return { ...placed, scan };
            const on = asDrawn(box);
            return { ...placed, scan, clip: shiftClip(placed.clip!, between(box.sourceOrigin, recordBase(on))), clipScans: [on] };
          })));
          deps.streaming.refreshViewsUI();
        }
        const rest = {
          measurements: h.measurements.filter((m) => !ids.has(m.id)),
          annotations: h.annotations.filter((a) => !ids.has(a.id)),
          views: (h.views ?? []).filter((v) => !myViews.has(v)),
        };
        const inUse = new Set([...rest.measurements, ...rest.annotations].flatMap((x) => [x.owner?.layerId, ...ownerIdsOf(x)]).concat(rest.views.flatMap(heldViewLayers)));
        holdSessionWork({ ...h, ...rest, views: rest.views.length > 0 ? rest.views : undefined, layers: h.layers.filter((l) => inUse.has(l.layerId)) });
      },
    };
  };

  const settle = (origin: Vec3, claim: () => void, say?: (text: string) => void): (() => void) => {
    readPreviewWorkWith(null);
    const d = between(own.sourceOrigin, origin);
    // A session imported with no scan open is dropped when a stream commits, and
    // everything in the scene with it. The preview's work is not that session's.
    const stays = d.every((c) => c === 0) && !pendingSessionWaits();
    if (!stays) { for (const text of settleOpenShapes(true)('the preview')) say?.(text); settleCard(); }
    const work = mine();
    const open = measure.openShape;
    // The shape being drawn on the preview goes on on the finished source.
    const drawn = open && isMine(open) ? open : undefined;
    const alone = viewer.clouds().length === 0;
    claim();
    const items = [...work.measurements, ...work.annotations];
    ownByStream(items, own.layerId);
    if (alone) releaseStreamMarks(items, own.layerId);
    const views = viewsOnIt();
    if (stays) return () => {};
    takeOut(work);
    keepAttachments(annotate, work.annotations);
    if (views.length > 0) deps.savedViews?.restore(listedViews().filter((v) => !isMyView(v)));
    return () => {
      keepAttachments(annotate);
      putBack(
        { measurements: work.measurements.map((m) => shiftMeasurement(m, d, 'z')), annotations: work.annotations.map((a) => shiftAnnotation(a, d)) },
        drawn && shiftMeasurement(drawn, d, 'z'),
      );
      const scan = streamRecordOf(viewer.streamingCloud) ?? undefined;
      moveBoxes(origin, scan);
      if (views.length === 0 || !deps.savedViews) return;
      deps.savedViews.restore(withSavedViews(deps.savedViews.list(), views.map((v): PlacedView => ({ ...shiftSavedView(savedForm(v), d, boxOf(v) ? [0, 0, 0] : d), scan, ...(v.clipScans ? { clipScans: v.clipScans } : {}) }))));
      deps.streaming.refreshViewsUI();
    };
  };

  return { hold, settle };
}
