/**
 * findingSource.ts: which packaged scan a finding is on.
 *
 * The scan is read from the annotation's owner, a stable layer id. The
 * annotation's `layerId` is a display name: two scans can share it, and it can
 * equal another scan's id, so it never decides.
 */
import type { Annotation } from '../render/annotate/types';

/**
 * The source a note was made on: the scan its owner names, or the only source
 * when it names none. Null when the named scan is not a source, or when the
 * note names none and there is not exactly one source.
 */
export function findingSourceId(note: Pick<Annotation, 'owner'>, sourceIds: readonly string[]): string | null {
  const named = note.owner?.layerId;
  if (named !== undefined) return sourceIds.includes(named) ? named : null;
  return sourceIds.length === 1 ? sourceIds[0]! : null;
}
