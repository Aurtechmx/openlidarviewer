/**
 * sessionSourceIdentity.ts: whether the open file is the file a session's work
 * was made on, from the whole-file SHA-256 of each, and the record kept with
 * work reapplied to one that is not confirmed.
 *
 * Pure: no DOM, no I/O.
 */
import type { Annotation } from '../render/annotate/types';
import type { Measurement } from '../render/measure/types';
import type { SourceRecord } from '../model/sourceRecord';
import { compareRemote, type RemoteIdentity } from './remoteSourceIdentity';

type Vec3 = readonly [number, number, number];

/** A digest, or why there is none (`science/exportDigestRecord.ts`). */
export interface LiveDigest {
  readonly sha256: string | null;
  readonly note: string | null;
  /** A remote stream's identity, compared when neither side has a SHA-256. */
  readonly remote?: RemoteIdentity | null;
}

/** One saved source paired with the open file its work would be placed on. */
export interface SourceCheck {
  /** Open layer id, or null for the one active scan. */
  readonly layerId: string | null;
  readonly savedName?: string;
  readonly savedSha256?: string;
  readonly openName?: string;
  readonly openSha256: string | null;
  readonly verdict: 'same' | 'differs' | 'unconfirmed';
  /** Why the identity is not confirmed. */
  readonly reason?: string;
  /** What a `same` verdict rests on when it is not the whole-file SHA-256. */
  readonly basis?: string;
}

export function checkSource(
  layerId: string | null,
  saved: { readonly name?: string; readonly sha256?: string; readonly remote?: RemoteIdentity },
  open: LiveDigest & { readonly name?: string },
): SourceCheck {
  const base = { layerId, savedName: saved.name, savedSha256: saved.sha256, openName: open.name, openSha256: open.sha256 };
  if (saved.sha256 && open.sha256) {
    return { ...base, verdict: saved.sha256.toLowerCase() === open.sha256.toLowerCase() ? 'same' : 'differs' };
  }
  const remote = compareRemote(saved.remote, open.remote);
  if (remote) return remote.same ? { ...base, verdict: 'same', basis: remote.basis } : { ...base, verdict: 'unconfirmed', reason: remote.basis };
  const reason = !saved.sha256
    ? 'the session holds no whole-file SHA-256 of its source'
    : `the SHA-256 of the open file is ${open.note ?? 'not available'}`;
  return { ...base, verdict: 'unconfirmed', reason };
}

/** A saved item's height in source units along the file's up axis, from its rebased position. */
export function itemPoint(item: Annotation | Measurement, origin: Vec3): Vec3 | null {
  if ('localPosition' in item) {
    const w = item.worldPosition;
    const p = item.localPosition;
    return w ? [w.x, w.y, w.z] : [p.x + origin[0], p.y + origin[1], p.z + origin[2]];
  }
  const p = item.points[0];
  return p ? [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]] : null;
}

/** The unconfirmed check an item depends on, or null when every source it names is confirmed. */
export function checkFor(item: Annotation | Measurement, checks: readonly SourceCheck[]): SourceCheck | null {
  const ids = new Set([item.owner?.layerId, ...('pickLayers' in item ? item.pickLayers ?? [] : [])].filter((id): id is string => !!id));
  const open = checks.filter((c) => c.verdict !== 'same' && (c.layerId === null || ids.size === 0 || ids.has(c.layerId)));
  return open.find((c) => c.verdict === 'differs') ?? open[0] ?? null;
}

/** The item with its original source recorded, unless it already records an earlier one. */
export function withSourceRecord<T extends Annotation | Measurement>(item: T, check: SourceCheck, point: Vec3 | null, upAxis: 'y' | 'z'): T {
  if (item.sourceRecord) return item;
  const record: SourceRecord = {
    basis: check.verdict === 'differs' ? 'differs' : 'unconfirmed',
    ...(check.savedName ? { fileName: check.savedName } : {}),
    ...(check.savedSha256 ? { sha256: check.savedSha256 } : {}),
    ...(point ? { elevation: point[upAxis === 'y' ? 1 : 2] } : {}),
  };
  return { ...item, sourceRecord: record };
}
