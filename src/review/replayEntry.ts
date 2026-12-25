/**
 * replayEntry.ts: the replay entry of a version 2 review package.
 *
 * It names four stored files: an area receipt and the points its terrain was
 * built from, as positions, classes and inside flags. The entry holds the
 * number of points and the methods that ran, never a script or an address.
 *
 * Pure: no DOM, no I/O.
 */
import { schemaProblem, type ClosedSchema } from '../process/closedSchema';

/** The one path each replay file has. */
export const REPLAY_PATHS = {
  receipt: 'replay/area-receipt.json',
  xyz: 'replay/xyz.f32le',
  classes: 'replay/class.u8',
  inside: 'replay/inside.u8',
} as const;

/** Most points one area run takes. */
export const REPLAY_MAX_ROWS = 2_000_000;
/** A receipt is a few kilobytes plus its ring; anything far larger is not one. */
export const RECEIPT_MAX_BYTES = 16 * 1024 * 1024;
const METHODS_MAX = 8;

type ReplayFile = keyof typeof REPLAY_PATHS;

export interface ReviewReplayEntry {
  readonly kind: 'area-terrain';
  /** The ground and surface methods that ran, as `id@version`, in order. */
  readonly algorithm: readonly string[];
  readonly sourceId: string;
  /** Points in the three point files, margin included. */
  readonly rows: number;
  readonly receipt: string;
  readonly xyz: string;
  readonly classes: string;
  readonly inside: string;
}

/** Bytes per point in each point file: three little-endian float32 values, then one byte each. */
export const REPLAY_ROW_BYTES: Readonly<Record<Exclude<ReplayFile, 'receipt'>, number>> = { xyz: 12, classes: 1, inside: 1 };

const path = (p: string): ClosedSchema => ({ type: 'text', oneOf: [p] });
const ENTRY: ClosedSchema = {
  type: 'record',
  fields: {
    kind: { type: 'text', oneOf: ['area-terrain'] },
    algorithm: { type: 'list', of: { type: 'text', max: 100, pattern: /^olv\.[a-z0-9.-]+@[1-9]\d{0,5}$/ }, max: METHODS_MAX },
    sourceId: { type: 'text', max: 100 },
    rows: { type: 'number', integer: true, min: 1, max: REPLAY_MAX_ROWS },
    receipt: path(REPLAY_PATHS.receipt),
    xyz: path(REPLAY_PATHS.xyz),
    classes: path(REPLAY_PATHS.classes),
    inside: path(REPLAY_PATHS.inside),
  },
};

interface ReplayArtifact {
  readonly path: string;
  readonly type: string;
  readonly bytes: number;
}

/** The entry of a version 2 manifest, checked against the files and scans it names. Undefined when it has none, or a problem was told to `fail`. */
export function parseReplayEntry(
  raw: unknown,
  known: { readonly artifacts: readonly ReplayArtifact[]; readonly sourceIds: ReadonlySet<string>; readonly stored: (path: string) => boolean },
  fail: (problem: string) => void,
): ReviewReplayEntry | undefined {
  const files = new Map(known.artifacts.filter((a) => a.type === 'replay').map((a) => [a.path, a]));
  let entry: ReviewReplayEntry | undefined;
  if (raw !== undefined) {
    const bad = schemaProblem(ENTRY, raw, 'The replay entry');
    if (bad) {
      fail(`${bad}.`);
      return undefined;
    }
    entry = raw as ReviewReplayEntry;
    if (entry.algorithm.length === 0) fail('The replay entry names no method.');
    if (!known.sourceIds.has(entry.sourceId)) fail('The replay entry names an unknown source.');
    for (const key of Object.keys(REPLAY_PATHS) as ReplayFile[]) {
      const file = files.get(entry[key]);
      if (!file) fail(`"${entry[key]}" is not a packaged replay file.`);
      else if (!known.stored(file.path)) fail(`The replay file "${file.path}" must be stored uncompressed in the package.`);
      else if (key === 'receipt' ? file.bytes > RECEIPT_MAX_BYTES : file.bytes !== entry.rows * REPLAY_ROW_BYTES[key]) {
        fail(key === 'receipt' ? `"${file.path}" is too large to be a receipt.` : `"${file.path}" is not the size its ${entry.rows} points need.`);
      }
      files.delete(entry[key]);
    }
  }
  for (const p of files.keys()) fail(`"${p}" is a replay file that no entry lists.`);
  return entry;
}
