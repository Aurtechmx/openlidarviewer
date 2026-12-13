/**
 * sourceRecord.ts: the source an observation was made on, kept with it when
 * the user reapplies it to a file that is not confirmed to be that source.
 *
 * Pure: no DOM, no I/O.
 */

export interface SourceRecord {
  /** `differs`: the file contents differ. `unconfirmed`: they could not be compared. */
  readonly basis: 'differs' | 'unconfirmed';
  readonly fileName?: string;
  /** SHA-256 of the file the observation was made on, when recorded. */
  readonly sha256?: string;
  /** The recorded height of the observation, in source units. */
  readonly elevation?: number;
}

const MAX_NAME = 255;

/** Read a stored record; malformed is absent. A session is untrusted input. */
export function parseSourceRecord(v: unknown): SourceRecord | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const r = v as Record<string, unknown>;
  if (r.basis !== 'differs' && r.basis !== 'unconfirmed') return undefined;
  return {
    basis: r.basis,
    ...(typeof r.fileName === 'string' && r.fileName ? { fileName: r.fileName.slice(0, MAX_NAME) } : {}),
    ...(typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.sha256) ? { sha256: r.sha256.toLowerCase() } : {}),
    ...(typeof r.elevation === 'number' && Number.isFinite(r.elevation) ? { elevation: r.elevation } : {}),
  };
}

/** "Recorded on another file: “a.las”, SHA-256 0123456789ab, elevation 33.528." */
export function sourceRecordText(r: SourceRecord): string {
  const parts = [
    r.fileName ? `“${r.fileName}”` : '',
    r.sha256 ? `SHA-256 ${r.sha256.slice(0, 12)}` : 'no SHA-256 recorded',
    r.elevation !== undefined ? `elevation ${r.elevation.toFixed(3)}` : '',
  ].filter(Boolean).join(', ');
  return `${r.basis === 'differs' ? 'Recorded on a file with different contents' : 'Source file not confirmed. Recorded on'}: ${parts}.`.replace('Recorded on:', 'Recorded on');
}
