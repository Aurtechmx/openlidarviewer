/**
 * sessionViewFrame.ts: the frame the saved views, the camera and the clip box
 * of a session are in.
 *
 * Static layers are drawn from one origin, the project's. A large LAS or LAZ
 * streamed from disk is drawn from its own render origin, beside static layers
 * too. A view, the camera and the clip box hold scene coordinates, so beside a
 * static layer the same numbers are one place on the layers and another on the
 * streamed scan. A saved view keeps the record of the scan it was made on
 * (`StoredView.scan`). The camera and the clip box are read as the place on the
 * scan the session's summary names, which is the streamed one while it is open.
 */
import type { InspectionSession } from '../io/session';
import { recordBase, streamedBesideLayers, type SessionLayerRecord } from '../io/sessionFrame';
import { isPreviewRecord } from '../io/previewRecord';
import { knownSha256Field } from '../io/sourceFiles';
import { isZUpFormat, type SourceFormat } from '../io/sniffFormat';
import { factsOfFingerprintKey } from '../model/layerFingerprintKey';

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
export function isSummaryScan(session: InspectionSession, r: SessionLayerRecord): boolean {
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

/** Whether two records are of one file: its name, and its sampled content or else its declared point count. */
export function sameFile(a: SessionLayerRecord, b: SessionLayerRecord): boolean {
  if (a.sourceName !== b.sourceName) return false;
  if (a.contentFingerprint && b.contentFingerprint) return a.contentFingerprint === b.contentFingerprint;
  return factsOfFingerprintKey(a.sourceFingerprint)?.sourcePoints === factsOfFingerprintKey(b.sourceFingerprint)?.sourcePoints;
}
