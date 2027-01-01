/**
 * classChanges.ts: a loaded scan's working classes, into a session file and
 * back onto the scan.
 *
 * Save: every loaded scan whose classes differ from its file (hand edits,
 * Clear classifications, Auto-classify, Fill unclassified points) is written
 * as one entry of the session's `classChanges` field
 * (`io/sessionClassChanges.ts`), with the facts a restore checks. A scan whose
 * class data would pass the size budget is left out and named, so the save
 * still succeeds and says so. A streamed scan holds no class buffer and is
 * never collected.
 *
 * Restore: an entry is applied only to an open loaded scan that is the same
 * source file, with the same loaded point count, load basis and loaded points.
 * It goes through the viewer's own class-edit calls, so the legend, the class
 * filter, the colours, the provenance caption and the export guard all see it
 * as they see a live edit; the restore is then the scan's only undo history.
 * Anything else is left untouched and the reason is returned for the restore
 * notice.
 */
import { layerHasClassEdits } from '../classEditLayers';
import { SESSION_CLASS_EDITS_NOT_STORED } from '../../export/exportScanIdentity';
import { knownSourceSha256 } from '../../io/sourceFiles';
import {
  CLASS_CHANGES_VERSION,
  MAX_CLASS_DATA_CHARS,
  SESSION_FILE_MAX_BYTES,
  classChangeMismatch,
  decodeClassCodes,
  encodeClassCodes,
  encodedClassChars,
  hashClassCodes,
  positionsChecksum,
  type ClassLoadBasis,
  type LiveClassTarget,
  type SessionClassChange,
  type SessionClassChanges,
} from '../../io/sessionClassChanges';
import type { ClassState, DerivedRunMark, PointCloud } from '../../model/PointCloud';
import { classesHandEdited } from '../../export/fullResClassGuard';
import { sourcePositions } from '../../model/pointFrames';
import { isMethodId } from '../../science/methodRegistry';
import { singleLine } from '../../export/safeText';
import { AUTO_CLASSIFY_NAME, FILL_UNCLASSIFIED_NAME } from '../../render/class/classifyCopy';
import { classRunsFrameStop, type ClassifierFrame } from '../../render/class/classifyOffer';
import { peekCloudUpAxisIndex } from '../../render/layerUpRegistry';

/** The viewer surface used: the class-edit calls a live edit goes through. */
export interface ClassChangeViewer {
  clouds(): readonly string[];
  getCloud(id: string): PointCloud | null | undefined;
  classificationEpoch(id: string): number;
  /** Edits that changed the scan's codes since it loaded; a frame change alone does not count. */
  classCodeChanges(id: string): number;
  editClassification(id: string, edit: (buf: Uint8Array) => void, to?: ClassState, method?: string, run?: DerivedRunMark): void;
  applyDerivedClassification(id: string, codes: Uint8Array, method?: string, run?: DerivedRunMark): boolean;
  /** Drop the scan's class undo history. */
  resetClassHistory(id: string): void;
}

/** How a scan was loaded, from the counts its loader recorded and its positions. */
function classLoadBasis(cloud: PointCloud): ClassLoadBasis {
  const stride = Math.max(1, Math.floor(cloud.loadStride ?? 1));
  const declared = cloud.sourceDeclaredPointCount ?? cloud.declaredPointCount;
  return {
    sampled: stride > 1 || (declared !== undefined && declared > cloud.pointCount),
    stride,
    ...(cloud.decodedPointCount !== undefined ? { decoded: cloud.decodedPointCount } : {}),
    ...(declared !== undefined ? { declared } : {}),
    pointsCheck: positionsChecksum(sourcePositions(cloud)),
  };
}

/**
 * A key for the coordinate frame derived classes are current under: the facts
 * that restate the classifier's metre thresholds. Null with no coordinate
 * system. Equal keys at save and restore mean the frame did not change.
 */
export function classFrameKey(
  crs: { readonly kind?: string; readonly epsg?: number; readonly linearUnitToMetres?: number; readonly verticalUnitToMetres?: number } | null | undefined,
): string | null {
  if (!crs) return null;
  return [crs.kind ?? '', crs.epsg ?? '', crs.linearUnitToMetres ?? '', crs.verticalUnitToMetres ?? ''].join('|').slice(0, 200);
}

/**
 * {@link classFrameKey} for one scan. Derived classes read height along the
 * scan's up axis, so a Y-up scan has it in its key. Sessions written before the
 * key held it were classified along Z, and their key has no axis.
 */
function scanFrameKey(frame: string | null, cloud: PointCloud): string | null {
  return peekCloudUpAxisIndex(cloud) === 1 ? `${frame ?? ''}|y-up` : frame;
}

/** What a save did with the open scans' class changes, by scan name. */
export interface ClassChangeSaveOutcome {
  readonly stored: readonly string[];
  readonly tooLarge: readonly string[];
}

export interface ClassChangeSave extends ClassChangeSaveOutcome {
  /** The field to write, or undefined when no scan's classes were stored. */
  readonly block?: SessionClassChanges;
}

const nameOf = (cloud: PointCloud, id: string): string => cloud.name || id;

/** Collect the class changes of every loaded scan that has any, within `budgetChars` of class data. */
export function collectClassChanges(
  viewer: ClassChangeViewer,
  opts: {
    readonly frame: string | null;
    readonly stableIdFor?: (id: string) => string | null | undefined;
    readonly budgetChars?: number;
    /**
     * Class changes an import is holding for a scan that is not open
     * (`pendingSessionRestore.ts`). They are written back as they were read,
     * after the open scans' own, within the same budget, so a save made while
     * they wait does not lose them.
     */
    readonly held?: readonly SessionClassChange[];
  },
): ClassChangeSave {
  const budget = opts.budgetChars ?? MAX_CLASS_DATA_CHARS;
  const layers: SessionClassChange[] = [];
  const stored: string[] = [];
  const tooLarge: string[] = [];
  let used = 0;
  for (const id of viewer.clouds()) {
    const cloud = viewer.getCloud(id);
    const codes = cloud?.classification;
    if (!cloud || !codes || !layerHasClassEdits(id, viewer)) continue;
    const state = cloud.classificationProvenance;
    if (state !== 'source' && state !== 'cleared' && state !== 'derived') continue;
    // The length is counted first, so a scan that cannot fit is never encoded.
    if (used + encodedClassChars(codes) > budget) {
      tooLarge.push(nameOf(cloud, id));
      continue;
    }
    const encoded = encodeClassCodes(codes);
    used += encoded.data.length;
    const sha256 = knownSourceSha256(cloud);
    const layerId = opts.stableIdFor?.(id);
    const mark = cloud.classMark;
    const derived = state === 'derived';
    const frame = scanFrameKey(opts.frame, cloud);
    layers.push({
      ...(layerId ? { layerId } : {}),
      fileName: nameOf(cloud, id),
      ...(sha256 ? { sha256: sha256.toLowerCase() } : {}),
      points: cloud.pointCount,
      basis: classLoadBasis(cloud),
      state,
      ...(derived && mark.method ? { method: mark.method } : {}),
      ...(derived && mark.filled ? { filled: true as const } : {}),
      // Derived or cleared codes that hold hand edits, made after the derive or
      // clear or kept by a fill: without it a restore reads them as unedited.
      ...(state !== 'source' && classesHandEdited(cloud) ? { edited: true as const } : {}),
      ...(derived && mark.support !== undefined ? { support: mark.support } : {}),
      ...(derived && frame ? { frame } : {}),
      ...(derived && cloud.derivedClassificationFrameInvalid ? { frameStale: true as const } : {}),
      ...encoded,
      codesHash: hashClassCodes(codes),
    });
    stored.push(nameOf(cloud, id));
  }
  // What an import still holds for a scan that is not open, unless that file is
  // open after all and its classes were just collected above.
  // Layers of one file are told apart by their recorded layer id: a held entry
  // with an id is replaced only by a collected layer with that id, so a sibling
  // of the same file that is open does not stand in for it.
  const collected = new Set(layers.map((l) => l.sha256).filter((d): d is string => !!d));
  const collectedIds = new Set(layers.map((l) => l.layerId).filter((d): d is string => !!d));
  for (const entry of opts.held ?? []) {
    if (entry.layerId !== undefined ? collectedIds.has(entry.layerId) : !!entry.sha256 && collected.has(entry.sha256)) continue;
    const name = noticeName(entry.fileName);
    if (used + entry.data.length > budget) {
      tooLarge.push(name);
      continue;
    }
    used += entry.data.length;
    layers.push(entry);
    stored.push(name);
  }
  return { ...(layers.length > 0 ? { block: { version: CLASS_CHANGES_VERSION, layers } } : {}), stored, tooLarge };
}

/** Whether a serialised session is within the size the session reader will open. */
function withinSessionFileCap(json: string, maxBytes = SESSION_FILE_MAX_BYTES): boolean {
  // One UTF-16 unit is at most three UTF-8 bytes, so most files need no byte count.
  if (json.length * 3 <= maxBytes) return true;
  if (json.length > maxBytes) return false;
  return new TextEncoder().encode(json).length <= maxBytes;
}

/**
 * Write the session with as much of the collected class data as the file
 * allows. `write` serialises the session with the block it is given. When the
 * whole file would pass `maxBytes`, class data is dropped one scan at a time,
 * the largest first, until it fits: the fewest scans that have to go. The
 * outcome names every scan left out, here or earlier for the class budget.
 */
export function fitClassChangesToFile(
  collected: ClassChangeSave,
  write: (block: SessionClassChanges | undefined) => string,
  maxBytes: number = SESSION_FILE_MAX_BYTES,
): { readonly json: string; readonly outcome: ClassChangeSaveOutcome } {
  let json = write(collected.block);
  if (!collected.block || withinSessionFileCap(json, maxBytes)) return { json, outcome: { stored: collected.stored, tooLarge: collected.tooLarge } };
  // `stored` names the block's layers in order.
  const layers = collected.block.layers;
  const bySize = layers.map((_, i) => i).sort((a, b) => layers[b]!.data.length - layers[a]!.data.length || a - b);
  const dropped = new Set<number>();
  for (const i of bySize) {
    dropped.add(i);
    const kept = layers.filter((_, k) => !dropped.has(k));
    json = write(kept.length > 0 ? { version: CLASS_CHANGES_VERSION, layers: kept } : undefined);
    if (withinSessionFileCap(json, maxBytes)) break;
  }
  return {
    json,
    outcome: {
      stored: collected.stored.filter((_, k) => !dropped.has(k)),
      tooLarge: [...collected.stored.filter((_, k) => dropped.has(k)), ...collected.tooLarge],
    },
  };
}

const join = (names: readonly string[]): string => (names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * The class sentence of the saved notice. `outcome` is what the save
 * collected, or null when it collected nothing (the recovery journal, an
 * older caller); then `hasClassEdits` keeps the plain "not stored" sentence.
 */
export function classChangesSavedSentence(outcome: ClassChangeSaveOutcome | null, hasClassEdits: boolean): string | null {
  if (!outcome) return hasClassEdits ? SESSION_CLASS_EDITS_NOT_STORED : null;
  const parts: string[] = [];
  if (outcome.stored.length > 0) {
    parts.push(`Class changes on ${join(outcome.stored)} are stored in it and return when the same file is opened the same way.`);
  }
  if (outcome.tooLarge.length > 0) {
    const which = outcome.tooLarge.length === 1 ? outcome.tooLarge[0] : 'each of them';
    parts.push(`Class changes on ${join(outcome.tooLarge)} were too large to store in the session file. To keep them, export ${which} as LAS at display resolution.`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

let lastSave: ClassChangeSaveOutcome | null = null;

/** Record what the newest Save session did with class changes. */
export function noteClassChangeSave(outcome: ClassChangeSaveOutcome | null): void {
  lastSave = outcome;
}

/** Scans whose class changes the newest Save session left out for their size. */
export function classChangesLeftOutOfLastSave(): readonly string[] {
  return lastSave?.tooLarge ?? [];
}

/** Said when a save meant to protect class changes before a close could not hold them. */
export function classChangesLeftOutLine(names: readonly string[]): string {
  const which = names.length === 1 ? names[0] : 'each of them';
  return `The session was saved without the class changes on ${join(names)}: they were too large to store. The scan is still open. To keep them, export ${which} as LAS at display resolution.`;
}

/** What the session import knows when it hands over the class data. */
export interface ClassRestoreContext {
  /** The active loaded scan's viewer id, or null (streamed scan, or none). */
  readonly activeId: string | null;
  /** The import confirmed the active scan as the session's scan (a strong match, or the user's word). */
  readonly confirmed: boolean;
  /** Limit fallback confirmation to the scan described by the session summary. */
  readonly confirmedEntry?: (entry: SessionClassChange) => boolean;
  /** {@link classFrameKey} of the frame in force now, after the session's own was applied. */
  readonly frame: string | null;
  /** The classifier's facts about that frame, so the notice names no run that would refuse in it. */
  readonly classifierFrame?: ClassifierFrame | null;
  /** The stable layer id of an open scan, to tell two copies of one file apart. */
  readonly stableIdFor?: (id: string) => string | null | undefined;
  /** The viewer id of the scan the restore put the other work of a saved layer on, so its classes go there too. */
  readonly placedOn?: (layerId: string | undefined) => string | null;
  /**
   * Set when the caller is offering changes it already holds to a scan that
   * has just opened: an entry whose file is still not open stays held and is
   * not mentioned again.
   */
  readonly reoffer?: boolean;
}

/** What a restore did: the notice sentences, and the entries whose file is not open. */
export interface ClassRestoreResult {
  /** Sentences for the restore notice; each starts with a space. Empty when there is nothing to say. */
  readonly note: string;
  /**
   * Entries that name a file by SHA-256 that no open loaded scan has. They
   * were not applied and not refused for good: the caller holds them, offers
   * them again when a scan opens, and the next save writes them back.
   */
  readonly unopened: readonly SessionClassChange[];
}

/** Said once, after the reasons, when some changes wait for their file. */
export const CLASS_CHANGES_WAIT = ' Class changes for a file that is not open are kept: open it beside this scan and they are applied, and a session saved before then stores them.';

const sameCodes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** Refused scans the restore notice names; the rest are counted. */
const NOTICE_REFUSALS = 5;
/** Characters of a file name from the session the notice shows. */
const NOTICE_NAME_CHARS = 60;

/** A file name from the session, on one line and short enough for a notice. */
function noticeName(name: string): string {
  const flat = singleLine(name).trim() || 'a scan';
  return flat.length > NOTICE_NAME_CHARS ? `${flat.slice(0, NOTICE_NAME_CHARS - 3)}...` : flat;
}

/** ASPRS class 1, which Clear writes to every point. */
const CLEARED_CODE = 1;

/**
 * Write an entry's decoded codes onto its scan through the viewer's class-edit
 * calls, as the scan's only undo steps. `hadClasses` is whether the scan held
 * classes before. Returns true when derived codes came back out of date with
 * `frame`, the coordinate frame in force.
 */
function applyRestoredCodes(
  viewer: ClassChangeViewer,
  id: string,
  cloud: PointCloud,
  entry: SessionClassChange,
  codes: Uint8Array,
  hadClasses: boolean,
  frame: string | null,
): boolean {
  // Steps this page undid before the import would redo over the restore: drop them first.
  viewer.resetClassHistory(id);
  // `restored`: the run's caveats are not in the file, and the Classes page says so.
  // `edited`: derived codes that held hand edits keep that mark, so every export
  // still says edited and Undo returns the file's codes, unedited.
  const run: DerivedRunMark = { ...(entry.filled ? { filled: true } : {}), ...(entry.state === 'derived' && entry.edited ? { edited: true } : {}), ...(entry.support !== undefined ? { support: entry.support } : {}), restored: true };
  if (entry.state === 'derived' || (!hadClasses && entry.state !== 'cleared')) {
    viewer.applyDerivedClassification(id, codes, entry.method, run);
  } else if (entry.state === 'cleared') {
    // The clear, then the hand edits made after it as a step of their own.
    if (hadClasses) viewer.editClassification(id, (buf) => buf.fill(CLEARED_CODE), 'cleared');
    else {
      viewer.applyDerivedClassification(id, new Uint8Array(codes.length).fill(CLEARED_CODE), entry.method, run);
      viewer.editClassification(id, () => {}, 'cleared');
    }
    viewer.editClassification(id, (buf) => buf.set(codes));
  } else {
    viewer.editClassification(id, (buf) => buf.set(codes));
  }
  // Derived codes are current only under the frame they were made in.
  if (entry.state !== 'derived' || !(entry.frameStale || (entry.frame ?? null) !== frame)) return false;
  cloud.classMark = { ...cloud.classMark, frame: cloud.classMark.frame - 1 };
  return true;
}

/**
 * Apply a session's class changes to the open loaded scans they match, and
 * return the sentences for the restore notice (each starts with a space; empty
 * when the session holds no class data). A scan is changed only after its
 * entry has passed every check and decoded whole.
 *
 * The restore is recorded as the scan's only undo steps, so there is a way
 * back: Undo after restored hand edits returns the file's own codes. Cleared
 * classes that were then edited by hand come back as those two steps, a clear
 * and a hand edit, so the Classes page reads and acts as it did when saved.
 */
export function restoreClassChanges(viewer: ClassChangeViewer, block: SessionClassChanges | undefined, ctx: ClassRestoreContext): string {
  return restoreClassChangesDetailed(viewer, block, ctx).note;
}

/**
 * {@link restoreClassChanges}, also returning the entries whose file is not
 * open. Such an entry names its file by SHA-256, so it can be matched when
 * that file opens: it is handed back to be held, where an entry with no
 * SHA-256, or one refused on an open copy of its file, is refused for good.
 */
export function restoreClassChangesDetailed(viewer: ClassChangeViewer, block: SessionClassChanges | undefined, ctx: ClassRestoreContext): ClassRestoreResult {
  if (!block) return { note: '', unopened: [] };
  if (block.refused) return { note: ` Class changes in this session were not restored because ${block.refused}.`, unopened: [] };
  const unopened: SessionClassChange[] = [];
  const restored: string[] = [];
  const stale: string[] = [];
  // Filled scans keep producer classes, so Auto-classify refuses them: no run to point to.
  const staleFilled: string[] = [];
  const notes: string[] = [];
  const used = new Set<string>();
  const ids = viewer.clouds();
  const liveOf = (id: string, cloud: PointCloud, entry: SessionClassChange): LiveClassTarget => ({
    points: cloud.pointCount,
    basis: classLoadBasis(cloud),
    sha256: knownSourceSha256(cloud),
    confirmed: ctx.confirmed && id === ctx.activeId && (ctx.confirmedEntry?.(entry) ?? true),
    hasClasses: !!cloud.classification,
    zeroBelowOrigin: cloud.sourceOrigin.some((o, k) => o > 0 && cloud.bounds().min[k] === -o),
  });
  // Class changes of the scan's own are those made since it was opened. Derived
  // or cleared codes read unchanged from the file are not: a reopen brings them back as they are.
  const changedHere = (id: string): boolean => viewer.classCodeChanges(id) > 0;
  const digestOf = (id: string): string | undefined => knownSourceSha256(viewer.getCloud(id))?.toLowerCase();
  const fitsOn = (entry: SessionClassChange, id: string): boolean => classChangeMismatch(entry, liveOf(id, viewer.getCloud(id)!, entry)) === null;
  // Exact matches first: an entry whose recorded layer id is an open scan with
  // its file, loaded so the entry fits, takes that scan before any entry falls
  // back to the digest. Two layers of one file hold different ids, so neither
  // takes the other's classes, whatever order the session lists them in.
  const reserved = new Map<SessionClassChange, string>();
  const taken = new Set<string>();
  for (const entry of block.layers) {
    if (entry.layerId === undefined || !ctx.stableIdFor) continue;
    const exact = ids.find((id) => !taken.has(id) && ctx.stableIdFor!(id) === entry.layerId && (!entry.sha256 || digestOf(id) === entry.sha256) && fitsOn(entry, id));
    if (exact) { reserved.set(entry, exact); taken.add(exact); }
  }
  // Of several open copies of the file, the one the work of the entry's layer went on, unless its classes were changed since it was opened.
  for (const entry of block.layers) {
    if (reserved.has(entry) || !entry.sha256 || ids.filter((id) => digestOf(id) === entry.sha256).length < 2) continue;
    const on = ctx.placedOn?.(entry.layerId);
    if (on && ids.includes(on) && !taken.has(on) && digestOf(on) === entry.sha256 && fitsOn(entry, on) && !changedHere(on)) { reserved.set(entry, on); taken.add(on); }
  }
  // An open scan that carries another entry's recorded id is that entry's.
  const claimed = new Set(block.layers.map((e) => e.layerId).filter((l): l is string => l !== undefined));
  for (const entry of block.layers) {
    const refuse = (why: string): void => { notes.push(` Class changes on ${noticeName(entry.fileName)} were not restored because ${why}.`); };
    // Derived classes name their classifier in exports and reports: only a method this viewer has.
    if (entry.method !== undefined && !isMethodId(entry.method.slice(0, entry.method.lastIndexOf('@')))) {
      refuse(`they were derived by a method this viewer does not know (${entry.method})`);
      continue;
    }
    // Then the digest, for an entry no open scan matched exactly: one file may
    // be open more than once, loaded differently. A copy the entry fits with no
    // class changes of its own comes first, then one it fits. A copy another
    // entry claims by id is not offered. When a sibling entry of the same file
    // that also found no exact match fits the same copy, the match is
    // ambiguous and both wait. Without a digest, the active scan under the
    // import's own verdict.
    const own = reserved.get(entry);
    const copies = own ? [own] : entry.sha256
      ? ids.filter((id) => !used.has(id) && !taken.has(id) && digestOf(id) === entry.sha256 && !(claimed.has(ctx.stableIdFor?.(id) ?? '') && ctx.stableIdFor?.(id) !== entry.layerId))
      : [];
    const fits = copies.filter((id) => fitsOn(entry, id));
    const siblings = own || !entry.sha256 ? [] : block.layers.filter((e) => e !== entry && e.sha256 === entry.sha256 && !reserved.has(e));
    const ambiguous = siblings.length > 0 && fits.some((id) => siblings.some((e) => fitsOn(e, id)));
    const byDigest = own ?? (ambiguous ? undefined : fits.find((id) => !changedHere(id)) ?? (siblings.length > 0 ? undefined : fits[0] ?? copies[0]));
    // The active scan stands in only when it is no other entry's exact match
    // and no sibling is waiting on the same file.
    const active = ctx.activeId && !taken.has(ctx.activeId) && siblings.length === 0 ? ctx.activeId : null;
    const id = byDigest ?? active;
    const cloud = id ? viewer.getCloud(id) : null;
    // No open loaded scan has the entry's file, or none it can take without
    // guessing between siblings: it waits for that file.
    const fileNotOpen = !!entry.sha256 && (copies.length === 0 || (!byDigest && siblings.length > 0));
    const refuseOrWait = (why: string): void => {
      if (fileNotOpen) unopened.push(entry);
      if (!fileNotOpen || !ctx.reoffer) refuse(why);
    };
    if (!id || !cloud) { refuseOrWait('their scan is not open as a loaded scan'); continue; }
    if (used.has(id)) { refuse('another entry in the session already set that scan\'s classes'); continue; }
    const mismatch = classChangeMismatch(entry, liveOf(id, cloud, entry));
    if (mismatch) { refuseOrWait(mismatch); continue; }
    let codes: Uint8Array;
    try {
      codes = decodeClassCodes(entry, cloud.pointCount);
    } catch (err) {
      const why = err instanceof Error ? err.message : 'The class data could not be read.';
      refuse(`${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, '')}`);
      continue;
    }
    if (hashClassCodes(codes) !== entry.codesHash) { refuse('the class data is damaged (it does not match its own hash)'); continue; }
    const live = cloud.classification;
    const name = nameOf(cloud, id);
    // Identical codes do not prove the derived labels belong to the current frame.
    const frame = scanFrameKey(ctx.frame, cloud);
    const staleFrame = entry.state === 'derived' && (entry.frameStale || (entry.frame ?? null) !== frame);
    if (live && !staleFrame && cloud.classificationProvenance === entry.state && sameCodes(live, codes)) { used.add(id); restored.push(name); continue; }
    if (live && changedHere(id)) {
      // Class changes made on the open scan since it was opened are the user's work.
      refuse('the open scan already has class changes of its own, which were kept. To take the session\'s, close and reopen the scan, then import the session again');
      continue;
    }
    if (applyRestoredCodes(viewer, id, cloud, entry, codes, !!live, frame)) (entry.filled ? staleFilled : stale).push(name);
    used.add(id);
    restored.push(name);
  }
  const head = restored.length > 0 ? ` Class changes restored on ${join(restored)}.` : '';
  // Analyse leaves out every class on a frame-stale filled scan, the file's
  // kept codes included, and Fill refuses it until Restore brings the file's
  // codes back. Where the frame stops the runs, the frame's fix is said instead.
  const stop = classRunsFrameStop([...(stale.length > 0 ? [AUTO_CLASSIFY_NAME] : []), ...(staleFilled.length > 0 ? [FILL_UNCLASSIFIED_NAME] : [])], ctx.classifierFrame);
  const staleNote = stale.length > 0
    ? ` The derived classes on ${join(stale)} were made under another coordinate system or up axis${stop ? ', so Analyse leaves them out.' : ', so run Auto-classify again before analysing.'}`
    : '';
  const those = staleFilled.length === 1 ? 'that scan' : 'those scans';
  const staleFilledNote = staleFilled.length > 0
    ? ` The filled classes on ${join(staleFilled)} were made under another coordinate system or up axis, so Analyse leaves out every class on ${those}, the file's own included.${stop ? '' : ' Where the Classes page offers Restore earlier classes, press it, then Fill unclassified points.'}`
    : '';
  const stopNote = stop ? ` ${stop}` : '';
  const more = notes.length - NOTICE_REFUSALS;
  const rest = more > 0 ? ` Class changes on ${more.toLocaleString('en-US')} more ${more === 1 ? 'scan' : 'scans'} were not restored.` : '';
  const waitNote = unopened.length > 0 && !ctx.reoffer ? CLASS_CHANGES_WAIT : '';
  return { note: `${head}${staleNote}${staleFilledNote}${stopNote}${notes.slice(0, NOTICE_REFUSALS).join('')}${rest}${waitNote}`, unopened };
}
