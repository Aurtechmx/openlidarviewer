/**
 * previewRecord.ts: the layer record of work placed on a large LAS or LAZ that
 * is streamed from disk, on its preview or on its finished index.
 *
 * Such a stream is no static layer, so it has no stable layer id. Work on it
 * names this record: beside static layers in the scene, and in a session file
 * or the held work wherever its scan is not open.
 */
import type { SessionLayerRecord } from './sessionFrame';

/** How the id of such a record starts. */
export const PREVIEW_RECORD = 'preview-';

/** Whether `layerId` names the record of work placed on such a stream. */
export const isPreviewRecord = (layerId: string): boolean => layerId.startsWith(PREVIEW_RECORD);

const records = new WeakMap<object, SessionLayerRecord>();

/** Give an open stream its record. */
export function setStreamRecord(stream: object, record: SessionLayerRecord): void {
  records.set(stream, record);
}

/** The record work on an open stream names, or null: COPC, EPT and static layers have none. Views on a COPC or EPT keep `openStreamScan`. */
export function streamRecordOf(stream: unknown): SessionLayerRecord | null {
  return typeof stream === 'object' && stream !== null ? records.get(stream) ?? null : null;
}
