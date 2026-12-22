/**
 * sessionViewFrame.ts: the frame the saved views, the camera and the clip box
 * of a session are in.
 *
 * Static layers are drawn from one origin, the project's. A large LAS or LAZ
 * streamed from disk is drawn from its own render origin, beside static layers
 * too. A view, the camera and the clip box hold scene coordinates, so beside a
 * static layer the same numbers are one place on the layers and another on the
 * streamed scan. They are read as the place on the scan the session's summary
 * names, which is the streamed one while it is open.
 */
import type { InspectionSession } from '../io/session';
import { recordBase, streamedBesideLayers, type SessionLayerRecord } from '../io/sessionFrame';
import { isPreviewRecord } from '../io/previewRecord';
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

/** The scan a listed view was made on, once another scan may be open: the record of a streamed one, null for static layers. */
const madeOn = new WeakMap<object, SessionLayerRecord | null>();

/**
 * Record what the views made so far show: the streamed scan `stream`, or the
 * static layers when it is null. Called before a stream opens, is replaced or
 * comes down beside static layers. A view recorded earlier keeps its record.
 */
export function settleViewFrames(views: readonly object[], stream: SessionLayerRecord | null): void {
  for (const v of views) if (!madeOn.has(v)) madeOn.set(v, stream);
}

/** What `view` shows, by {@link settleViewFrames}. Undefined: the scan that is open. */
export const viewFrameOf = (view: object): SessionLayerRecord | null | undefined => madeOn.get(view);

/** Whether two records are of one file: its name, and its sampled content or else its declared point count. */
export function sameFile(a: SessionLayerRecord, b: SessionLayerRecord): boolean {
  if (a.sourceName !== b.sourceName) return false;
  if (a.contentFingerprint && b.contentFingerprint) return a.contentFingerprint === b.contentFingerprint;
  return factsOfFingerprintKey(a.sourceFingerprint)?.sourcePoints === factsOfFingerprintKey(b.sourceFingerprint)?.sourcePoints;
}
