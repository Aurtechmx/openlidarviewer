/**
 * sessionSourceGate.ts: the whole-file check around a session save and
 * restore. Loaded lazily.
 *
 * Save: hash the open files so the session records them. Restore: hash the
 * open files, compare with what the session recorded, and ask before work is
 * applied to a file that is not confirmed to be its source.
 *
 * A hash runs in a worker, shows progress after a moment and can be cancelled.
 * A cancelled or failed hash leaves the source unconfirmed; it never blocks a
 * save or loses work.
 */
import { cloudFileOf, knownSourceSha256 } from '../io/sourceFiles';
import { onDigestProgress, sourceDigestOf } from '../export/exportDigests';
import { SOURCE_CANCELLED_NOTE, STREAMED_SOURCE_NOTE, type SourceDigest } from '../science/exportDigestRecord';
import { checkFor, itemPoint, withSourceRecord, type SourceCheck } from '../io/sessionSourceIdentity';
import { loadModal } from '../lazyChunks';
import { sourcePositions } from '../model/pointFrames';
import type { PointCloud } from '../model/PointCloud';
import type { Annotation } from '../render/annotate/types';
import type { Measurement } from '../render/measure/types';

type Vec3 = readonly [number, number, number];

/** The load toast, as the check uses it. */
export interface DigestProgressUi {
  readonly operation: number;
  /** True while the toast is hidden. Absent: a wait that lost the toast does not take it back. */
  readonly idle?: boolean;
  setProgress(text: string | null, fraction?: number): void;
  setCancelHandler(handler: (() => void) | null): void;
}

/** A hash shorter than this shows nothing. */
const SHOW_AFTER_MS = 400;

/** The wait each toast shows. The others on it show nothing until that one ends. */
const shownWait = new WeakMap<DigestProgressUi, AbortController>();

/**
 * The digest of the file behind `key`, waiting for it with progress and a
 * Cancel. Another task or an open can take the toast: the wait takes it back
 * once it is hidden, so an error message stays for its full time.
 */
export async function waitForDigest(key: object, ui: DigestProgressUi, digest = sourceDigestOf): Promise<SourceDigest> {
  const known = knownSourceSha256(key);
  if (known) return { sha256: known, note: null };
  const file = cloudFileOf(key);
  if (!file) return digest({ key, streamed: false });
  const abort = new AbortController();
  const cancelled = new Promise<SourceDigest>((resolve) => {
    abort.signal.addEventListener('abort', () => resolve({ sha256: null, note: SOURCE_CANCELLED_NOTE }), { once: true });
  });
  let op = ui.operation;
  const mine = (): boolean => ui.operation === op;
  let fraction = 0;
  let shown = false;
  const draw = (): void => { if (mine()) ui.setProgress(`Checking the source file ${file.name}… ${Math.floor(fraction * 100)}%`, fraction); };
  const timer = setInterval(() => {
    if (mine() ? shown : !ui.idle) return;
    if ((shownWait.get(ui) ?? abort) !== abort) return;
    shownWait.set(ui, abort);
    op = ui.operation;
    shown = true;
    ui.setCancelHandler(() => abort.abort());
    draw();
  }, SHOW_AFTER_MS);
  const off = onDigestProgress(file, (f) => { fraction = f; if (shown) draw(); });
  try {
    return await Promise.race([digest({ key, streamed: false }, undefined, abort.signal), cancelled]);
  } finally {
    clearInterval(timer);
    off();
    if (shownWait.get(ui) === abort) shownWait.delete(ui);
    if (shown && mine()) {
      ui.setCancelHandler(null);
      ui.setProgress(null);
    }
  }
}

/** An open source a session covers: its name and the object its File is held under. */
export interface OpenSource {
  readonly name: string;
  readonly key: object;
  readonly streamed: boolean;
}

/** The whole-file digest of an open source. A remote stream has none. */
export async function openSourceDigest(source: OpenSource, ui: DigestProgressUi): Promise<SourceDigest> {
  if (source.streamed && !cloudFileOf(source.key)) return { sha256: null, note: STREAMED_SOURCE_NOTE };
  return waitForDigest(source.key, ui);
}

/**
 * Hash every open source before a save. Returns one sentence naming the files
 * saved without a digest, or null.
 */
export async function hashForSave(sources: readonly OpenSource[], ui: DigestProgressUi): Promise<string | null> {
  const without: string[] = [];
  for (const s of sources) {
    const d = await openSourceDigest(s, ui).catch(() => null);
    if (!d?.sha256) without.push(`“${s.name}” (${d?.note ?? 'not computed'})`);
  }
  return without.length === 0
    ? null
    : `No whole-file SHA-256 saved for ${without.join(', ')}. A restore will ask before applying this work.`;
}

/** The nearest loaded point in plan to `at`, in source coordinates. */
function nearestInPlan(cloud: PointCloud, at: Vec3, up: 1 | 2): { readonly height: number; readonly away: number } | null {
  const p = sourcePositions(cloud);
  const o = cloud.sourceOrigin;
  const h = up === 2 ? 1 : 2;
  const [x, y] = [at[0] - o[0], at[h] - o[h]];
  let best = Infinity;
  let height = 0;
  for (let i = 0; i < p.length; i += 3) {
    const d = (p[i] - x) ** 2 + (p[i + h] - y) ** 2;
    if (d < best) { best = d; height = p[i + up] + o[up]; }
  }
  return best < Infinity ? { height, away: Math.sqrt(best) } : null;
}

/** The origin an item's coordinates are local to. */
type OriginOf = (item: Annotation | Measurement) => Vec3;

/** Items listed in the comparison. */
const MAX_COMPARED = 6;

export interface SourceDecisionRequest {
  readonly checks: readonly SourceCheck[];
  readonly items: ReadonlyArray<Annotation | Measurement>;
  /** Origin an item's local position is read from. */
  readonly originOf: OriginOf;
  readonly upAxis: 'y' | 'z';
  /** The static cloud behind a check, for the comparison. */
  readonly cloud: (layerId: string | null) => PointCloud | null;
}

function shaText(sha: string | null | undefined): string {
  return sha ? `SHA-256 ${sha.slice(0, 12)}…` : 'no whole-file SHA-256';
}

/** The dialog's words: both identities, why, and each item's recorded and present height. */
export function sourceDecisionText(req: SourceDecisionRequest): { title: string; message: string } {
  const open = req.checks.filter((c) => c.verdict !== 'same');
  const differs = open.some((c) => c.verdict === 'differs');
  const lines: string[] = [];
  for (const c of open) {
    lines.push(`Session source: ${c.savedName ? `“${c.savedName}”, ` : ''}${shaText(c.savedSha256)}. Open file: ${c.openName ? `“${c.openName}”, ` : ''}${shaText(c.openSha256)}.`);
    lines.push(c.verdict === 'differs'
      ? 'The file contents differ, so this work was not recorded on the open file.'
      : `It cannot be confirmed that this is the same file: ${c.reason}.`);
  }
  const up = req.upAxis === 'y' ? 1 : 2;
  let compared = 0;
  for (const item of req.items) {
    const check = checkFor(item, req.checks);
    const at = check && itemPoint(item, req.originOf(item));
    if (!check || !at) continue;
    if (compared++ >= MAX_COMPARED) continue;
    const name = 'localPosition' in item ? item.title : item.name;
    const cloud = req.cloud(check.layerId);
    const near = cloud ? nearestInPlan(cloud, at, up) : null;
    lines.push(`“${name.slice(0, 60)}”: recorded at ${at[up].toFixed(3)}${near ? `; nearest open point in plan ${near.height.toFixed(3)} (${near.away.toFixed(3)} away)` : ''}.`);
  }
  if (compared > MAX_COMPARED) lines.push(`${compared - MAX_COMPARED} more not listed.`);
  lines.push('Reapply keeps each recorded position and elevation and labels it with its original source.');
  return { title: differs ? 'The open file differs from the session source' : 'The session source cannot be confirmed', message: lines.join('\n') };
}

/** Ask whether to reapply work onto a source that is not confirmed. */
export async function confirmSource(req: SourceDecisionRequest): Promise<boolean> {
  const { openConfirm } = await loadModal();
  return openConfirm({ ...sourceDecisionText(req), confirmLabel: 'Reapply', cancelLabel: 'Do not apply', risk: true });
}

/** The items with the original source recorded on each that is not confirmed. */
export function labelWork<T extends Annotation | Measurement>(items: readonly T[], checks: readonly SourceCheck[], originOf: OriginOf, upAxis: 'y' | 'z'): T[] {
  return items.map((item) => {
    const check = checkFor(item, checks);
    return check ? withSourceRecord(item, check, itemPoint(item, originOf(item)), upAxis) : item;
  });
}
