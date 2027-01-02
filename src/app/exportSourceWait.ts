/**
 * exportSourceWait.ts: what an export does while the whole-file checksum of
 * its source is still being computed. It waits as Save session does
 * (`sessionSourceGate.ts`), with the file, the share read and a Cancel on the
 * load toast. After a Cancel the export is written with the checksum recorded
 * as not computed.
 */
import { sourceDigestReady } from '../io/sourceFiles';
import { isStreamedCloud } from '../io/streamedClouds';
import { loadSessionSourceGate } from '../lazyChunks';
import type { ExportSourceRef } from '../export/exportDigests';
import type { SourceDigest } from '../science/exportDigestRecord';
import type { DigestProgressUi } from './sessionSourceGate';

/** Said when the same export of the same scan is pressed again during its wait. */
export const ALREADY_WAITING = 'This export is already waiting for the check of its source file, so the second press wrote nothing. Press it again after the first file is saved.';

/** The exports that wait, by the scan they describe. */
const waiting = new WeakMap<object, Set<string>>();

/** One kind of export, and how a second press of it is answered. */
export interface ExportPress {
  readonly kind: string;
  readonly say?: (message: string) => void;
}

/**
 * Wait for the checksum of the file behind `ref`. The result holds the digest
 * to write, or none when there is nothing to wait for. Null when `press`
 * already waits for this scan: the caller then writes nothing.
 */
export async function waitForExportSource(
  ref: ExportSourceRef | null | undefined,
  ui: DigestProgressUi | undefined,
  press?: ExportPress,
): Promise<{ readonly digest?: SourceDigest } | null> {
  if (!ref || !ui || ref.streamed || isStreamedCloud(ref.key) || sourceDigestReady(ref.key)) return {};
  const kinds = waiting.get(ref.key) ?? new Set<string>();
  waiting.set(ref.key, kinds);
  if (press && kinds.has(press.kind)) {
    press.say?.(ALREADY_WAITING);
    return null;
  }
  if (press) kinds.add(press.kind);
  try {
    // With the part that shows the wait missing, the export still waits for the checksum itself.
    const gate = await loadSessionSourceGate().catch(() => null);
    return gate ? { digest: await gate.waitForDigest(ref.key, ui) } : {};
  } finally {
    if (press) kinds.delete(press.kind);
  }
}
