/**
 * previewWork.ts: the measurements, annotations and saved views placed on the
 * preview of a large LAS or LAZ, followed to the scan that replaces it.
 *
 * The preview is a stream that lives while the index is built. Its work is
 * local to the preview's render origin. When the index completes the finished
 * source takes the preview's place and the work stays. When the preview comes
 * down for any other reason, the work leaves the scene and is held as session
 * work whose scan is not open (`pendingSessionRestore.ts`): Save session writes
 * it, and it is placed when its file opens. An open that goes on as a sample
 * takes it back out of there and places it on the sample.
 *
 * Every move between origins is a float64 shift, so the survey coordinates stay.
 */
import type { Viewer } from '../render/Viewer';
import type { Annotation } from '../render/annotate/types';
import type { Measurement } from '../render/measure/types';
import type { WorkOwnership } from '../model/workOwnership';
import type { StoredView } from './appContext';
import type { HeavyLasBridgeDeps } from './heavyLasTypes';
import type { PreviewCloudSource } from '../io/heavy/OlvTileSource';
import { PREVIEW_RECORD, isPreviewRecord } from '../io/previewRecord';
import { fingerprintKey } from '../model/layerFingerprintKey';
import { shiftAnnotation, shiftMeasurement, shiftSavedView, withSavedViews, type HeldSessionWork, type HeldView, type SessionLayerRecord } from '../io/sessionFrame';
import { ownerIdsOf } from './measurementOwnership';
import { heldSessionWork, holdSessionWork, joinPreviewWork, pendingSessionWaits } from './pendingSessionRestore';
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
}

/** Work held after its preview came down. */
export interface HeldPreviewWork {
  /** The sentence for the user, or null once the work is placed. */
  notice(): string | null;
  /** Place the work on the scan that replaces the preview. */
  placeOn(target: PreviewWorkTarget): void;
}

/** The work of one preview, from just before it attaches. */
export interface PreviewWork {
  /** The preview comes down: hold its work. Null when there is none. */
  hold(): HeldPreviewWork | null;
  /**
   * The finished source took the preview's place. `claim` stamps the work of
   * the static layers beside it; the preview's own work is left with no owner,
   * as work on a stream is. Call the result once the source is revealed.
   */
  settle(origin: Vec3, claim: () => void): () => void;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function countedWork(measurements: number, annotations: number, views: number): string {
  const parts = [
    ...(measurements > 0 ? [plural(measurements, 'measurement')] : []),
    ...(annotations > 0 ? [plural(annotations, 'annotation')] : []),
    ...(views > 0 ? [plural(views, 'saved view')] : []),
  ];
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const between = (from: Vec3, to: Vec3): Vec3 => [from[0] - to[0], from[1] - to[1], from[2] - to[2]];

/** Follow the work placed from here on. Called just before the preview attaches. */
export function followPreviewWork(
  source: PreviewCloudSource,
  file: { readonly openId: string; readonly declaredPointCount: number; readonly contentFingerprint: string | null },
  deps: HeavyLasBridgeDeps,
): PreviewWork {
  const viewer: Viewer = deps.getViewer();
  const { measure, annotate } = viewer;
  const statics = viewer.clouds();
  const listedViews = (): readonly StoredView[] => deps.savedViews?.list() ?? [];
  const before = new Set<unknown>([...measure.getMeasurements().map((m) => m.id), ...annotate.getAnnotations().map((a) => a.id), ...listedViews()]);

  // Beside one static layer no pick records its layer, so picks on that layer
  // record it while the preview is up.
  const sole = statics.length === 1 ? deps.stableLayerId?.(statics[0]!) ?? null : null;
  const resolve = (on: boolean): void => {
    if (!sole) return;
    const cloud = viewer.getCloud(statics[0]!);
    const layerOf = on ? (c: unknown): string | null => (c === cloud ? sole : null) : null;
    measure.setLayerResolver(layerOf);
    annotate.setLayerResolver(layerOf);
  };
  resolve(true);

  const isNew = (x: { readonly id: string }): boolean => !before.has(x.id);
  const onSole = (x: Measurement | Annotation): boolean => sole !== null && ownerIdsOf(x).includes(sole);
  // Beside several static layers a pick on one records it. A pick on the
  // preview records none and takes the active layer's owner.
  const isMine = (x: Measurement | Annotation): boolean => {
    if (!isNew(x) || onSole(x)) return false;
    if (statics.length < 2) return true;
    if ('localPosition' in x) return x.layerId === source.name;
    return !x.pickLayers && !(x.kind === 'volume' && x.owner);
  };
  const mine = (): { measurements: Measurement[]; annotations: Annotation[] } =>
    ({ measurements: measure.getMeasurements().filter(isMine), annotations: annotate.getAnnotations().filter(isMine) });
  /** Keep the bytes of attachments on notes out of the scene when it is cleared. */
  const keepAttachments = (out: readonly Annotation[] = []): void => {
    annotate.heldAttachments = () => [...out, ...(heldSessionWork()?.annotations ?? [])].flatMap((a) => a.attachments ?? []);
  };
  const takeOut = (work: { measurements: readonly Measurement[]; annotations: readonly Annotation[] }): void => {
    const out = new Set([...work.measurements, ...work.annotations].map((x) => x.id));
    if (work.measurements.length > 0) measure.loadMeasurements(measure.getMeasurements().filter((m) => !out.has(m.id)));
    if (work.annotations.length > 0) annotate.loadAnnotations(annotate.getAnnotations().filter((a) => !out.has(a.id)));
  };
  const putBack = (work: { measurements: readonly Measurement[]; annotations: readonly Annotation[] }): void => {
    if (work.measurements.length > 0) measure.loadMeasurements([...measure.getMeasurements(), ...work.measurements]);
    if (work.annotations.length > 0) annotate.loadAnnotations([...annotate.getAnnotations(), ...work.annotations]);
  };

  const hold = (): HeldPreviewWork | null => {
    resolve(false);
    const work = mine();
    // Beside a static layer a view frames that layer too, so it stays in the list.
    const views = statics.length === 0 ? listedViews().filter((v) => !before.has(v)) : [];
    // Picks on the one static layer go back to the form work on a lone layer has.
    for (const x of [...measure.getMeasurements(), ...annotate.getAnnotations()]) {
      if (isNew(x) && onSole(x)) { delete x.owner; if ('pickLayers' in x) delete x.pickLayers; }
    }
    if (work.measurements.length + work.annotations.length + views.length === 0) return null;
    const origin: Vec3 = source.renderOrigin;
    const key = fingerprintKey({ ...scanFactsFromStreaming(source), sourcePoints: file.declaredPointCount, origin });
    const already = heldSessionWork();
    const known = already?.layers.find((l) => isPreviewRecord(l.layerId) && l.sourceFingerprint === key && (l.contentFingerprint ?? null) === file.contentFingerprint);
    const record: SessionLayerRecord = known ?? {
      layerId: `${PREVIEW_RECORD}${file.openId}`,
      sourceFingerprint: key,
      ...(file.contentFingerprint ? { contentFingerprint: file.contentFingerprint } : {}),
      sourceName: source.name,
      sourceOrigin: origin,
      sourceToProject: [0, 0, 0],
      upAxis: 'z',
    };
    const owner: WorkOwnership = { layerId: record.layerId, frame: 'source-local' };
    const held: HeldSessionWork = {
      upAxis: 'z',
      projectOrigin: origin,
      layers: [record],
      measurements: work.measurements.map((m) => { const { pickLayers: _picks, ...rest } = m; return { ...rest, owner }; }),
      annotations: work.annotations.map((a) => ({ ...a, owner })),
      views: views.map((v): HeldView => ({ layerId: record.layerId, view: { name: v.name, camera: v.pose, ...(v.state ?? {}) } })),
    };
    takeOut(work);
    if (views.length > 0) { deps.savedViews?.restore(listedViews().filter((v) => before.has(v))); deps.streaming.refreshViewsUI(); }
    holdSessionWork(joinPreviewWork(already, held));
    keepAttachments();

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
        const n = w.measurements.length + w.annotations.length + w.views.length;
        if (n === 0) return null;
        return `${countedWork(w.measurements.length, w.annotations.length, w.views.length)} placed on the preview of “${source.name}” ${n === 1 ? 'is' : 'are'} kept. `
          + `${n === 1 ? 'It goes' : 'They go'} back on the scan when this file opens, and Save session writes ${n === 1 ? 'it' : 'them'} to a file.`;
      },
      placeOn({ layerId, origin: to, frame }) {
        const h = heldSessionWork();
        const w = waiting();
        if (!h) return;
        const d = between(record.sourceOrigin, to);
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
    resolve(false);
    const work = mine();
    claim();
    for (const x of [...work.measurements, ...work.annotations]) { delete x.owner; if ('pickLayers' in x) delete x.pickLayers; }
    const views = statics.length === 0 ? listedViews().filter((v) => !before.has(v)) : [];
    const d = between(source.renderOrigin, origin);
    // A session imported with no scan open is dropped when a stream commits, and
    // everything in the scene with it. The preview's work is not that session's.
    if (d.every((c) => c === 0) && !pendingSessionWaits()) return () => {};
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
