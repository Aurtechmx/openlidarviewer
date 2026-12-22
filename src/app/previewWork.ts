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
 * and places it on the sample.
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
import { shiftAnnotation, shiftMeasurement, shiftSavedView, withSavedViews, type HeldSessionWork, type HeldView, type SessionLayerRecord } from '../io/sessionFrame';
import { ownByStream, ownerIdsOf, releaseStreamMarks } from './measurementOwnership';
import { countedWork, heldSessionWork, holdSessionWork, joinPreviewWork, pendingSessionWaits } from './pendingSessionRestore';
import { scanFactsFromStreaming } from './sessionScanFacts';
import { settleViewFrames } from './sessionViewFrame';

type Vec3 = readonly [number, number, number];

/** The scan preview work is placed on. */
export interface PreviewWorkTarget {
  /** Its stable layer id, or null when it has none. */
  readonly layerId: string | null;
  /** The origin its scene coordinates are local to. */
  readonly origin: Vec3;
  /** How work on it is owned: `project` in a shared scene, `source-local` alone. */
  readonly frame: WorkOwnership['frame'];
}

/** Work held after its preview came down. */
export interface HeldPreviewWork {
  /** The sentence for the user while the work is held, or null. */
  notice(): string | null;
  /** What did not follow the work placed on the scan that replaced the preview, or null. */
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
   * record beside static layers, and nothing when the stream is alone. Call
   * the result once the source is revealed.
   */
  settle(origin: Vec3, claim: () => void): () => void;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const between = (from: Vec3, to: Vec3): Vec3 => [from[0] - to[0], from[1] - to[1], from[2] - to[2]];

const FILE_LEFT_OUT = 'A file still being attached was left out.';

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
  if (!startedAlone) settleViewFrames(listedViews(), streamRecordOf(viewer.streamingCloud));
  const before = new Set<unknown>([...measure.getMeasurements().map((m) => m.id), ...annotate.getAnnotations().map((a) => a.id), ...listedViews()]);
  const isNew = (x: { readonly id: string }): boolean => !before.has(x.id);
  const newViews = (): StoredView[] => listedViews().filter((v) => !before.has(v));

  // A pick beside a static layer names the scan it landed on, so only an item
  // naming this stream and nothing else is its work. An item naming no scan is
  // the preview's when no other scan was open.
  const isMine = (x: Measurement | Annotation): boolean => {
    const ids = ownerIdsOf(x);
    return ids.length > 0 ? ids.every((id) => id === own.layerId) : startedAlone && isNew(x);
  };
  const mine = (): { measurements: Measurement[]; annotations: Annotation[] } =>
    ({ measurements: measure.getMeasurements().filter(isMine), annotations: annotate.getAnnotations().filter(isMine) });
  /** Keep the bytes of attachments on notes out of the scene when it is cleared. */
  const keepAttachments = (out: readonly Annotation[] = []): void => {
    annotate.heldAttachments = () => [...out, ...(heldSessionWork()?.annotations ?? [])].flatMap((a) => a.attachments ?? []);
  };
  const takeOut = (work: { measurements: readonly Measurement[]; annotations: readonly Annotation[] }): void => {
    const out = new Set([...work.measurements, ...work.annotations].map((x) => x.id));
    // An undo step must not bring back work in the frame of the preview. Loading
    // the list ends the undo of a delete, so with no other scan open it is always loaded.
    if (work.measurements.length > 0 || viewer.clouds().length === 0) measure.loadMeasurements(measure.getMeasurements().filter((m) => !out.has(m.id)));
    if (work.annotations.length > 0) annotate.loadAnnotations(annotate.getAnnotations().filter((a) => !out.has(a.id)));
    else annotate.forgetHistoryOf(isMine);
  };
  const putBack = (work: { measurements: readonly Measurement[]; annotations: readonly Annotation[] }): void => {
    if (work.measurements.length > 0) measure.loadMeasurements([...measure.getMeasurements(), ...work.measurements]);
    if (work.annotations.length > 0) annotate.loadAnnotations([...annotate.getAnnotations(), ...work.annotations]);
  };
  /**
   * Save the card that is open on the preview. Taking notes out of the scene
   * closes a card on another scan too, so that one is saved with it. True when
   * a file still being attached was left out.
   */
  const settleCard = (): boolean => {
    const onPreview = (id: string | null): boolean => (id === null ? startedAlone : id === own.layerId);
    return annotate.settleCard(onPreview) || (mine().annotations.length > 0 && annotate.settleCard(() => true));
  };

  const hold = (): HeldPreviewWork | null => {
    const statics = viewer.clouds();
    // A shape being drawn on a preview shown alone is finished when it has enough points, else dropped.
    if (statics.length === 0 && measure.drafting) {
      measure.finishCurrent();
      if (measure.drafting) measure.loadMeasurements(measure.getMeasurements());
    }
    const fileLeftOut = settleCard();
    const work = mine();
    // Beside a static layer a view frames that layer too, so it stays in the list.
    const views = statics.length === 0 ? newViews() : [];
    const listed = statics.length === 0 ? 0 : newViews().length;
    if (listed > 0) settleViewFrames(newViews(), own);
    // Picks on the one static layer go back to the form work on a lone layer has.
    const sole = statics.length === 1 ? deps.stableLayerId?.(statics[0]!) ?? null : null;
    for (const x of [...measure.getMeasurements(), ...annotate.getAnnotations()]) {
      if (isNew(x) && sole !== null && ownerIdsOf(x).every((id) => id === sole)) { delete x.owner; if ('pickLayers' in x) delete x.pickLayers; }
    }
    takeOut(work);
    if (work.measurements.length + work.annotations.length + views.length + listed === 0) return null;
    const already = heldSessionWork();
    const known = already?.layers.find((l) => isPreviewRecord(l.layerId) && l.sourceFingerprint === own.sourceFingerprint && l.contentFingerprint === own.contentFingerprint);
    const record = known ?? own;
    const owner: WorkOwnership = { layerId: record.layerId, frame: 'source-local' };
    const held: HeldSessionWork = {
      upAxis: 'z',
      projectOrigin: record.sourceOrigin,
      layers: [record],
      // The axis its heights run along, so a record joined to work of another
      // up axis is still moved along its own.
      measurements: work.measurements.map((m) => {
        const { pickLayers: _picks, ...rest } = m;
        return { ...rest, ...(m.profileChart || m.volume ? { derivedUpAxis: m.derivedUpAxis ?? 'z' as const } : {}), owner };
      }),
      annotations: work.annotations.map((a) => ({ ...a, owner })),
      views: views.map((v): HeldView => ({ layerId: record.layerId, view: { name: v.name, camera: v.pose, ...(v.state ?? {}) } })),
    };
    if (views.length > 0) { deps.savedViews?.restore(listedViews().filter((v) => before.has(v))); deps.streaming.refreshViewsUI(); }
    holdSessionWork(joinPreviewWork(already, held));
    keepAttachments();

    const ids = new Set([...held.measurements, ...held.annotations].map((x) => x.id));
    const myViews = new Set(held.views);
    let moved = false;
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
        const n = w.measurements.length + w.annotations.length + w.views.length;
        const out = [
          ...(n > 0 ? [
            `${countedWork(w.measurements.length, w.annotations.length, w.views.length)} placed on the preview of “${source.name}” ${n === 1 ? 'is' : 'are'} kept.`,
            `Open the file again to put ${n === 1 ? 'it' : 'them'} back; you may be asked to confirm that it is the same file.`,
            `Save session writes ${n === 1 ? 'it' : 'them'} to a file, except while a streamed scan is the only one open.`,
          ] : []),
          ...(listed > 0 ? [`${plural(listed, 'saved view')} made during the preview ${listed === 1 ? 'stays' : 'stay'} in the list.`] : []),
          ...(fileLeftOut ? [FILE_LEFT_OUT] : []),
        ];
        return out.length > 0 ? out.join(' ') : null;
      },
      remark() {
        const out = [
          ...(moved && listed > 0 ? [`${plural(listed, 'saved view')} made during the preview ${listed === 1 ? 'was' : 'were'} not moved with the scan, so ${listed === 1 ? 'it' : 'they'} may not frame it.`] : []),
          ...(fileLeftOut ? [FILE_LEFT_OUT] : []),
        ];
        return out.length > 0 ? out.join(' ') : null;
      },
      placeOn({ layerId, origin: to, frame }) {
        const d = between(record.sourceOrigin, to);
        moved = d.some((c) => c !== 0);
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
        if (w.views.length > 0 && deps.savedViews) {
          deps.savedViews.restore(withSavedViews(deps.savedViews.list(), w.views.map((v) => shiftSavedView(v.view, d))));
          deps.streaming.refreshViewsUI();
        }
        const rest = {
          measurements: h.measurements.filter((m) => !ids.has(m.id)),
          annotations: h.annotations.filter((a) => !ids.has(a.id)),
          views: (h.views ?? []).filter((v) => !myViews.has(v)),
        };
        const inUse = new Set([...rest.measurements, ...rest.annotations].flatMap((x) => [x.owner?.layerId, ...ownerIdsOf(x)]).concat(rest.views.map((v) => v.layerId)));
        holdSessionWork({ ...h, ...rest, views: rest.views.length > 0 ? rest.views : undefined, layers: h.layers.filter((l) => inUse.has(l.layerId)) });
      },
    };
  };

  const settle = (origin: Vec3, claim: () => void): (() => void) => {
    const d = between(own.sourceOrigin, origin);
    // A session imported with no scan open is dropped when a stream commits, and
    // everything in the scene with it. The preview's work is not that session's.
    const stays = d.every((c) => c === 0) && !pendingSessionWaits();
    if (!stays) settleCard();
    const work = mine();
    const alone = viewer.clouds().length === 0;
    claim();
    const items = [...work.measurements, ...work.annotations];
    ownByStream(items, own.layerId);
    if (alone) releaseStreamMarks(items, own.layerId);
    const views = alone ? newViews() : [];
    if (stays) return () => {};
    takeOut(work);
    keepAttachments(work.annotations);
    if (views.length > 0) deps.savedViews?.restore(listedViews().filter((v) => before.has(v)));
    return () => {
      keepAttachments();
      putBack({ measurements: work.measurements.map((m) => shiftMeasurement(m, d, 'z')), annotations: work.annotations.map((a) => shiftAnnotation(a, d)) });
      if (views.length === 0 || !deps.savedViews) return;
      deps.savedViews.restore(withSavedViews(deps.savedViews.list(), views.map((v) => shiftSavedView({ name: v.name, camera: v.pose, ...(v.state ?? {}) }, d))));
      deps.streaming.refreshViewsUI();
    };
  };

  return { hold, settle };
}
