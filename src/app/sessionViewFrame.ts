/**
 * sessionViewFrame.ts: the frame the saved views, the camera and the clip box
 * of a session are in.
 *
 * Static layers are drawn from one origin, the project's. A large LAS or LAZ
 * streamed from disk is drawn from its own render origin, beside static layers
 * too. A view, the camera and the clip box hold scene coordinates, so beside a
 * static layer the same numbers are one place on the layers and another on the
 * streamed scan. A saved view keeps the record of the scan it was made on
 * (`StoredView.scan`). The camera and the clip box of a file that records no scan
 * for them (`cameraLayerId`, `clipLayerId`) are read as the place on the scan the
 * session's summary names, which is the streamed one while it is open.
 */
import type { InspectionSession } from '../io/session';
import { recordBase, sameOrigin, shiftAnnotation, streamedBesideLayers, type SessionLayerRecord, type SessionLayerSource } from '../io/sessionFrame';
import type { Annotation, SavedCameraState } from '../render/annotate/types';
import { PREVIEW_RECORD, isPreviewRecord, streamRecordOf } from '../io/previewRecord';
import { scanFactsFromStreaming } from './sessionScanFacts';
import { knownSha256Field } from '../io/sourceFiles';
import { isZUpFormat, type SourceFormat } from '../io/sniffFormat';
import { factsOfFingerprintKey, fingerprintKey, nameAndCount } from '../model/layerFingerprintKey';
import type { StreamingSource } from '../render/streaming/StreamingSource';
import type { StoredView } from './appContext';

type Vec3 = readonly [number, number, number];

/** Where a scan is in the open scene: the origin it is drawn from, and its file's own origin. */
export interface DrawnScan {
  readonly scene: Vec3;
  readonly file: Vec3;
}

/**
 * Whether a record is of the scan the session's summary names: the same file
 * name and sampled content. With a fingerprint missing on either side, a
 * summary of a static layer must state the record's declared point count too.
 * A streamed scan's summary may state the count of its preview, so it is
 * compared by name alone.
 */
export function isSummaryScan(session: InspectionSession, r: SessionLayerSource): boolean {
  const s = session.scanSummary;
  if (!s || r.sourceName !== s.fileName) return false;
  if (r.contentFingerprint && s.contentFingerprint) return r.contentFingerprint === s.contentFingerprint;
  return !s.boundsMin || factsOfFingerprintKey(r.sourceFingerprint)?.sourcePoints === s.sourcePoints;
}

/** The session's own frame record of the scan its summary names. */
export function summaryRecordOf(session: InspectionSession): SessionLayerRecord | undefined {
  const streamed = streamedBesideLayers(session);
  return session.projectFrame?.layers.find((r) => isPreviewRecord(r.layerId) === streamed && isSummaryScan(session, r));
}

/**
 * The records of the loaded scan that was active when a file was saved beside a
 * streamed one, and of the scans drawn from one origin with it. The up frame,
 * the reference plane and the flight path of such a file are this scan's, not
 * those of the streamed scan its summary names. Empty when the file has no
 * record of it, null for any other file.
 */
export function activeLoadedRecords(session: InspectionSession): readonly SessionLayerRecord[] | null {
  if (!streamedBesideLayers(session)) return null;
  return (session.projectFrame?.layers ?? []).filter((r) => !isPreviewRecord(r.layerId) && sameOrigin(recordBase(r), session.origin));
}

/**
 * The move of the views, the camera and the clip box from the file's frame to
 * the open scene, for the scan the summary names, drawn as `drawn` says. A file
 * that states no origin for its streamed scan is read through that scan's
 * record, else through the open file: a file has one render origin.
 */
export function sceneShiftOf(session: InspectionSession, drawn: DrawnScan): [number, number, number] {
  const rec = summaryRecordOf(session);
  const from = streamedBesideLayers(session)
    ? session.scanSummary?.streamOrigin ?? rec?.sourceOrigin ?? drawn.file
    : rec ? recordBase(rec) : session.origin;
  return [from[0]! - drawn.scene[0], from[1]! - drawn.scene[1], from[2]! - drawn.scene[2]];
}

/** The work of an older file saved with a scan streamed beside layers, split by what the file says of its scan. */
export interface OlderStreamWork {
  /** The session without the work that is not placed on a layer. */
  readonly work: InspectionSession;
  /** Notes made on the streamed scan, local to the origin it is drawn from here. */
  readonly onStream: Annotation[];
  /** Notes made on the streamed scan, which is not open. */
  readonly closed: number;
  /** Work that may be on the streamed scan or on a layer. */
  readonly unsure: { readonly measurements: number; readonly annotations: number };
}

/**
 * Read the work of a file that does not state where its streamed scan is (OLV
 * 0.7.2 and earlier). A note names the file it was made on. A measurement is on
 * a layer when it names the layer it was picked on, or names an owner in a file
 * of one layer. Any other may be on the streamed scan, and so may all work of a
 * file with no layer record. Its numbers are right only while each scan is drawn
 * from the origin it had: `same` says so of a layer record, or of the file's one
 * origin (null). `streamAt` is the origin of the streamed scan here, null when it
 * is not open.
 */
export function olderStreamWork(session: InspectionSession, statics: readonly SessionLayerRecord[], streamAt: Vec3 | null, same: (r: SessionLayerRecord | null) => boolean): OlderStreamWork {
  const name = session.scanSummary?.fileName;
  const asSaved = streamAt !== null && (statics.length > 0 ? statics.every(same) : same(null));
  const ownerSays = (x: { readonly owner?: { readonly layerId?: string } }): boolean =>
    !!x.owner?.layerId && (statics.length === 1 || isPreviewRecord(x.owner.layerId));
  const measurements = session.measurements.filter((m) => asSaved || ownerSays(m) || (statics.length > 0 && (m.pickLayers?.length ?? 0) > 0));
  const onStream: Annotation[] = [];
  let closed = 0;
  let unsure = 0;
  const annotations = session.annotations.flatMap((a): Annotation[] => {
    if (a.layerId === name && !(a.owner?.layerId && isPreviewRecord(a.owner.layerId)) && !statics.some((r) => r.sourceName === name)) {
      const { worldPosition: w, localPosition: l } = a;
      if (!w || !streamAt) closed++;
      else onStream.push(shiftAnnotation({ ...a, owner: undefined }, [w.x - streamAt[0] - l.x, w.y - streamAt[1] - l.y, w.z - streamAt[2] - l.z]));
      return [];
    }
    const [on, another] = a.owner?.frame === 'source-local' ? [] : statics.filter((r) => r.sourceName === a.layerId);
    if (on && !another) return [{ ...a, owner: { layerId: on.layerId, frame: 'project' } }];
    if (asSaved || ownerSays(a)) return [a];
    unsure++;
    return [];
  });
  return { work: { ...session, measurements, annotations }, onStream, closed, unsure: { measurements: session.measurements.length - measurements.length, annotations: unsure } };
}

/** What {@link openLayerRecord} reads from the running app. */
interface OpenLayers {
  getCloud(id: string): (object & { readonly sourceOrigin?: Vec3; readonly sourceFormat?: SourceFormat; readonly sourceDigest?: string | null }) | undefined;
  layerProjectOffset?(id: string): Vec3 | null;
}

/**
 * The record of an open static layer, as a view made on it keeps it: its
 * source, and the origin it is drawn from (`recordBase`). Null when the layer
 * has no proven identity.
 */
export function openLayerRecord(viewer: OpenLayers, identity: { recordFor?(id: string): { readonly layerId: string; readonly fingerprint: string; readonly displayName: string } | null }, id: string): SessionLayerRecord | null {
  const cloud = viewer.getCloud(id);
  const rec = identity.recordFor?.(id);
  if (!cloud?.sourceOrigin || !cloud.sourceFormat || !rec) return null;
  const o = cloud.sourceOrigin;
  return {
    layerId: rec.layerId,
    sourceFingerprint: rec.fingerprint,
    ...(cloud.sourceDigest ? { contentFingerprint: cloud.sourceDigest } : {}),
    ...knownSha256Field(cloud),
    sourceName: rec.displayName,
    sourceOrigin: [o[0], o[1], o[2]],
    sourceToProject: viewer.layerProjectOffset?.(id) ?? [0, 0, 0],
    upAxis: isZUpFormat(cloud.sourceFormat) ? 'z' : 'y',
  };
}

/**
 * The record of the open streamed scan, as a view, the camera or the clip box on
 * it keeps it. A large LAS or LAZ streamed from disk has its own. A COPC or EPT
 * gets one from the content fingerprint and the point count its open read. Null
 * for a stream with no content fingerprint or no point count, as 3D Tiles.
 * Measurements and annotations on a COPC or EPT name no scan (`streamRecordOf`).
 */
export function openStreamScan(stream: StreamingSource | null | undefined): SessionLayerRecord | null {
  const own = streamRecordOf(stream);
  if (own || !stream?.sourceDigest || !Number.isFinite(stream.sourcePointCount)) return own;
  const o = stream.renderOrigin;
  return {
    layerId: `${PREVIEW_RECORD}${stream.id}`,
    sourceFingerprint: fingerprintKey({ ...scanFactsFromStreaming(stream), origin: o }),
    contentFingerprint: stream.sourceDigest,
    sourceName: stream.name,
    sourceOrigin: [o[0], o[1], o[2]],
    sourceToProject: [0, 0, 0],
    upAxis: 'z',
  };
}

/** Whether two records are proven to be of one file: its name, its declared point count and its sampled content. */
export function sameSource(a: SessionLayerSource, b: SessionLayerSource): boolean {
  return !!a.contentFingerprint && a.contentFingerprint === b.contentFingerprint && nameAndCount(a.sourceFingerprint) === nameAndCount(b.sourceFingerprint);
}

/** What {@link viewCamera} reads from the running app. */
export interface OpenScans extends OpenLayers {
  clouds(): readonly string[];
  readonly streamingCloud: StreamingSource | null;
}

/** A saved view's camera on the scan as it is placed, or null when its scan is not open. */
export function viewCamera(view: Pick<StoredView, 'pose' | 'scan'>, viewer: OpenScans, identity: Parameters<typeof openLayerRecord>[1]): SavedCameraState | null {
  const r = view.scan;
  if (!r) return view.pose;
  const open = [...viewer.clouds().map((id) => openLayerRecord(viewer, identity, id)), openStreamScan(viewer.streamingCloud)].filter((x) => x !== null);
  const found = open.find((x) => x.layerId === r.layerId) ?? open.find((x) => sameSource(x, r));
  if (!found) return null;
  const was = recordBase(r), is = recordBase(found);
  const at = (p: readonly number[]): [number, number, number] => [p[0]! + was[0] - is[0], p[1]! + was[1] - is[1], p[2]! + was[2] - is[2]];
  return { ...view.pose, position: at(view.pose.position), target: at(view.pose.target) };
}

/** Whether two records are of one file: its name, and its sampled content or else its declared point count. */
export function sameFile(a: SessionLayerSource, b: SessionLayerSource): boolean {
  if (a.sourceName !== b.sourceName) return false;
  if (a.contentFingerprint && b.contentFingerprint) return a.contentFingerprint === b.contentFingerprint;
  return factsOfFingerprintKey(a.sourceFingerprint)?.sourcePoints === factsOfFingerprintKey(b.sourceFingerprint)?.sourcePoints;
}
