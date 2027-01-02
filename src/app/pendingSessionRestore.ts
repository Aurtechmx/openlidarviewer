/**
 * pendingSessionRestore.ts: a session imported with no scan open.
 *
 * Its work is restored verbatim, in the frame of the scan it was saved over,
 * and waits for that scan. The import records the file here; the next fresh
 * scan open takes it and applies the session again through the scan match and
 * the rebase, instead of clearing the restored annotations and views. Kept out
 * of `sessionIo.ts` so the eager scan-open path does not load the session
 * importer.
 *
 * A session refused because another scan is open waits too, in a slot of its
 * own: nothing of it was applied, so it is not cleared with the scene, and each
 * scan that opens is offered it, beside other scans or alone, streamed or
 * static, until its own scan opens and it applies once.
 *
 * Edits made to the restored work while it waits are read just before the scan
 * is added (`readSessionEdits`) and go with the file: into the reapply, and
 * into a later offer when the scan that opened was not its own. So do the text
 * of the file, read once at the import, and the bytes of the files attached to
 * its notes, which the text does not hold.
 *
 * One session waits at a time. When another takes the place of a session
 * imported with no scan open, the work of that session leaves the scene, and
 * the import names it.
 *
 * Both are automatic restores, older than anything the user imports later. A
 * session the user imports replaces either waiting one once it is past its
 * replace question, and an automatic restore still running then does nothing.
 * One session question is open at a time: an automatic restore waits for the
 * user's imports to finish before it asks, and a user import that would ask
 * while an automatic restore's question is open is refused, so no answer the
 * user gives is ignored.
 */

import { isPreviewRecord } from '../io/previewRecord';
import { shiftSavedView, type HeldSessionWork, type HeldView, type SessionLayerRecord } from '../io/sessionFrame';
import type { SessionClassChange } from '../io/sessionClassChanges';
import type { InspectionSession } from '../io/session';
import type { ViewLayerColor } from '../io/viewDisplay';
import { sameViewStyle, styleMissing } from '../io/viewStyle';
import { forgetSessionMeshUps } from '../model/meshUp';
import type { ClipBox } from '../render/clip/clipBox';
import { overlayRegistry } from './overlayRegistry';

export interface WorkCounts { readonly measurements: number; readonly annotations: number; readonly views: number }

/** Puts the edits made to the work of a waiting session into the session as its file has it. */
export type SessionEdits = (session: InspectionSession) => InspectionSession;

/** The items and views an import placed, as they read in the scene, and how many of them were edited or deleted. */
export interface PlacedWork { readonly text: string; readonly counts: WorkCounts }

/** The work of a waiting session in the scene (`waitingWorkEdits.ts`). */
export interface WaitingWork {
  /** The work in the viewer that the import did not place, and the work it placed that was edited or deleted since. */
  readonly counts: () => WorkCounts;
  /** Those edits, or null when there are none. */
  readonly edits: () => SessionEdits | null;
  /** The placed work alone, without what was added beside it. With `since`, the text of an earlier read, only what was edited after that read is counted. */
  readonly placed: (since?: string) => PlacedWork;
  /** Puts the bytes of the files attached to the notes back in the store, or null when there are none. */
  readonly files: () => (() => void) | null;
}

/** What an import with no scan open leaves in the scene, beside the file. */
export interface PendingWork {
  /** The text of the file, for telling whether a later import is the same session. */
  readonly text?: string;
  /** Takes the work the import placed out of the scene. */
  readonly takeOut?: () => void;
  /** What was edited since. */
  readonly work?: WaitingWork;
  /** Set when a scan of the session was a copy that was not saved. */
  readonly copy?: PendingCopy;
}

/** What keeps a session while the scan its unsaved copy was made from opens. */
export interface PendingCopy {
  /** Whether the scan `name` with the content `fingerprint` is one the copies were made from. */
  readonly isParent: (name: string, fingerprint?: string | null) => boolean;
  /** How to make the copies again. */
  readonly note: string;
  /** The import that applies the session to the copy. */
  readonly retry: (file: File, opts: { awaiting: number }) => Promise<unknown>;
}

/** `covered`: how its placed work read when the last replace question was answered. `lost`: what was edited after that, once a stream has committed. */
let pending: ({ readonly file: File; covered?: string; lost?: WorkCounts | null } & PendingWork) | null = null;

/** The edits made to the work of a session while it waited, by its file, until it is applied. */
const editsOf = new WeakMap<File, SessionEdits>();

/** The text of a session file that waits, and what puts the bytes of its attached files back, until it is applied. */
const textsOf = new WeakMap<File, string>();
const filesOf = new WeakMap<File, () => void>();

const anyWork = (n: WorkCounts | null | undefined): boolean => !!n && n.measurements + n.annotations + n.views > 0;

/** Keep the bytes of the files attached to the waiting session's notes, which leave with its work. */
function readSessionFiles(): void {
  const putBack = pending?.work?.files();
  if (pending && putBack) filesOf.set(pending.file, putBack);
}

/** Read the edits made to the waiting session's work, and its attached files. Called before the scan that opens is added, which can change items in the scene. */
export function readSessionEdits(): void {
  if (!pending) return;
  const edits = pending.work?.edits();
  if (edits) editsOf.set(pending.file, edits); else editsOf.delete(pending.file);
  // Read last: an open card is saved with the edits, and can hold a new file.
  readSessionFiles();
}

/** The edits that go with `file` when it is applied after waiting, or null. */
export function sessionEditsOf(file: File): SessionEdits | null {
  return editsOf.get(file) ?? null;
}

/** The text read when the session of `file` was imported, while it waits; undefined when it does not. */
export function waitingSessionText(file: File): string | undefined {
  return textsOf.get(file);
}

/** Put the bytes of the files attached to the notes of the waiting session of `file` back. */
export function putSessionFiles(file: File): void {
  filesOf.get(file)?.();
}

/** The session of `file` was applied: a later import reads the file as it is. */
export function forgetSessionEdits(file: File): void {
  editsOf.delete(file);
  textsOf.delete(file);
  filesOf.delete(file);
}

/** Automatic restores being checked against a scan. */
const checking = new Set<{ readonly file: File }>();

/** An automatic restore of `file` starts; call the result when it has ended. */
export function beginSessionCheck(file: File): () => void {
  const check = { file };
  checking.add(check);
  return () => { checking.delete(check); };
}

/**
 * The file of a session with edits that waits for its scan, other than
 * `except`, or null. `inScene`: the session imported with no scan open counts
 * too, by its placed work. `checked`: so does one being checked against a scan.
 */
export function editedSessionWaiting(except: File | null, { inScene, checked }: { readonly inScene: boolean; readonly checked: boolean }): File | null {
  if (inScene && pending && pending.file !== except && anyWork(pending.work?.placed().counts)) return pending.file;
  return [awaiting, ...(checked ? checking : [])].find((s) => s && s.file !== except && editsOf.has(s.file))?.file ?? null;
}

/** Whether the session of `file` waits in the slot of a refused session. */
export function sessionAwaitsScan(file: File): boolean {
  return awaiting?.file === file;
}

/** Call when a replace question is asked, and the result once its answer lets the open go on: the edits made by then are covered. */
export function coverSessionEdits(): () => void {
  const asked = pending;
  const text = asked?.work?.placed().text;
  return () => { if (asked) asked.covered = text; };
}

/** The edits made to the waiting session's placed work after the last answer, counted, or null. */
function editsSinceAnswer(): WorkCounts | null {
  const counts = pending?.work?.placed(pending.covered).counts;
  return counts && anyWork(counts) ? counts : null;
}

/** All edits to the waiting session's placed work, counted, when some were made after the last answer, or null. */
export function uncoveredSessionEdits(): WorkCounts | null {
  return editsSinceAnswer() && pending!.work!.placed().counts;
}

/** A stream has committed and the scene is about to be cleared: note what the message of {@link dropPendingSessionForStream} names. */
export function noteUncoveredSessionEdits(): void {
  if (!pending) return;
  readSessionFiles();
  pending.lost = editsSinceAnswer();
}

/** The edits made to the waiting session's work, counted, or null when no session waits. */
export function pendingSessionEdits(): WorkCounts | null {
  return pending?.work?.counts() ?? null;
}

/** Imports a waiting session again, matched against the scan now open. */
type SessionOffer = (file: File, opts: { awaiting: number }) => Promise<unknown>;

/**
 * A session refused on another scan, waiting for its own, with the import that
 * refused it, so a scan opened by a path that has no importer of its own (a
 * streamed open) can still be offered it.
 */
let awaiting: { readonly file: File; readonly text?: string; readonly retry?: SessionOffer } | null = null;

/** The offer still being checked against a scan, so a scan opened meanwhile waits for it. */
let offering: Promise<boolean> | null = null;

/**
 * The order of session events. Each event takes the next number: the waiting
 * slot changing (a session kept for its scan, or the waiting sessions
 * replaced) sets `slotChanged`, an import placing its work in the scene sets
 * `sceneTaken`. An automatic restore records the number it started at, so an
 * older retry cannot put its session back, and a restore a newer import
 * overtook can tell.
 */
let seq = 0;
let slotChanged = 0;
let sceneTaken = 0;

/** Session imports the user started that have not finished, and their end. */
let userImports = 0;
let userImportsDone: { readonly done: Promise<void>; readonly resolve: () => void } | null = null;

/** Questions an automatic restore has open. */
let restoreQuestions = 0;

/**
 * Restored work whose scan is not open (or is open more than once). It is not
 * placed in the scene, so no output can use it, and the next session save
 * writes it back with the records it is read through, so it is never lost.
 * Opening a scan it maps to places it (`restoreHeldSessionWork` in
 * `sessionIo.ts`) and removes it from here.
 */
let held: HeldSessionWork | null = null;

/** Told each time the held work changes, so a copy can be kept past a page reload. */
let heldWatcher: ((work: HeldSessionWork | null) => void) | null = null;

function setHeld(next: HeldSessionWork | null): void {
  if (next === held) return;
  held = next;
  try {
    heldWatcher?.(held);
  } catch {
    // A failed copy never blocks the restore that changed the held work.
  }
}

/**
 * Watch the held work. The watcher is told the work held now, then every
 * change. One watcher at a time; null stops it.
 */
export function watchHeldSessionWork(fn: ((work: HeldSessionWork | null) => void) | null): void {
  heldWatcher = fn;
  if (fn && held) fn(held);
}

/** Reads the work on the preview of a large file (`previewWork.ts`), while one is on screen. */
let previewReader: (() => HeldSessionWork | null) | null = null;

/** Set what reads the work on the preview; null once it is held or on the scan that replaced the preview. */
export function readPreviewWorkWith(read: (() => HeldSessionWork | null) | null): void {
  previewReader = read;
}

/**
 * The work on the preview, in the form it is held in when the preview goes.
 * Null when nothing is on it; undefined when no preview is on screen.
 */
export function previewWorkOnScreen(): HeldSessionWork | null | undefined {
  return previewReader?.();
}

/**
 * Class changes of a restored session whose scan is not open. They ride with
 * the held work: not applied to anything, written back by the next session
 * save, offered to each scan that opens (through the same match a session
 * import makes: file SHA-256, loaded point count, load basis and loaded
 * points), and kept when the scene is closed. Unlike
 * the held work they are not copied to the recovery journal, whose entry size
 * cap class data would not fit, so they do not survive a page reload.
 */
let heldClasses: readonly SessionClassChange[] = [];

/** Record the class changes an import could not apply because their scan is not open. */
export function holdSessionClassChanges(entries: readonly SessionClassChange[]): void {
  heldClasses = [...entries];
}

/** The class changes waiting for their scan; empty when none. */
export function heldSessionClassChanges(): readonly SessionClassChange[] {
  return heldClasses;
}

/**
 * The colour modes a restored session gives layers that are not open. Each
 * goes once on the scan that opens for it (`offerHeldColours` in
 * `sessionIo.ts`). A later restore of layer colours drops them. A session save writes back those still waiting.
 */
let heldColours: readonly ViewLayerColor[] = [];

/** Record the layer colours an import could not apply because their scan is not open. */
export function holdSessionColours(layers: readonly ViewLayerColor[]): void {
  heldColours = layers;
}

/** The layer colours waiting for their scan; empty when none. */
export function heldSessionColours(): readonly ViewLayerColor[] {
  return heldColours;
}

/** The clip box of a scan that is not open, local to the base of that scan's record: one of a restored session, or one that was in the scene. */
export interface HeldClip {
  readonly clip: ClipBox;
  readonly on: SessionLayerRecord;
  /** It was in the scene when its scan left it. It is put back when the file opens again (`sceneFollow.ts`). */
  readonly fromScene?: boolean;
  /** Its session was imported with no scan open and is not applied again. It is put in the scene when the file opens. */
  readonly onOpen?: boolean;
}

/** It is written back by a session save, and replaced by the next import. */
let heldClip: HeldClip | null = null;

/** Record (or with null, forget) the clip box of a scan that is not open. */
export function holdSessionClip(clip: HeldClip | null): void {
  heldClip = clip;
}

/** The clip box of a layer that is not open, or null. */
export function heldSessionClip(): HeldClip | null {
  return heldClip;
}

/** Whether anything is held for a scan that is not open: work, class changes, or layer colours. */
export function sessionWorkWaits(): boolean {
  return held !== null || heldClasses.length > 0 || heldColours.length > 0;
}

/** Record (or with null, forget) the held work. */
export function holdSessionWork(work: HeldSessionWork | null): void {
  setHeld(work && work.measurements.length + work.annotations.length + (work.views?.length ?? 0) > 0 ? work : null);
}

/** Whether the work on a held record was in the scene, on a preview (`previewWork.ts`) or a removed layer (`layerLeaves.ts`). */
const wasInScene = (id: string): boolean => isPreviewRecord(id) || held?.fromScene?.includes(id) === true;

/** The held work that was in the scene, or null. No session file is known to have it, so imports and closed scans leave it held. */
function sceneHeldWork(placed?: ReadonlySet<string>, placedViews: readonly HeldView[] = []): HeldSessionWork | null {
  const layers = held?.layers.filter((l) => wasInScene(l.layerId)) ?? [];
  if (!held || layers.length === 0) return null;
  const mine = (x: { readonly id: string; readonly owner?: { readonly layerId?: string } }): boolean =>
    !placed?.has(x.id) && layers.some((l) => l.layerId === x.owner?.layerId);
  const views = held.views?.filter((v) => layers.some((l) => l.layerId === v.layerId) && !placedViews.some((p) => coversHeldView(p, v)));
  // A clip box on a layer beside the preview is read through the record of that layer.
  const boxed = new Set(views?.map((v) => v.view.clipLayerId));
  return { ...held, layers: held.layers.filter((l) => layers.includes(l) || boxed.has(l.layerId)), measurements: held.measurements.filter(mine), annotations: held.annotations.filter(mine), ...(views ? { views } : {}) };
}

const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The parts as one list: "a, b and c". */
export const inWords = (parts: readonly string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** The kinds of work present, counted: "1 measurement and 2 saved views". */
export function countedWork(measurements: number, annotations: number, views: number): string {
  const parts = [
    ...(measurements > 0 ? [count(measurements, 'measurement')] : []),
    ...(annotations > 0 ? [count(annotations, 'annotation')] : []),
    ...(views > 0 ? [count(views, 'saved view')] : []),
  ];
  return inWords(parts);
}

/**
 * The same view held twice: one name, but for the number a list adds to a name in use, one record, one camera to within a micrometre, one display state.
 * Two clip boxes are on one record too: the one each names, else the record of its camera.
 */
export function sameHeldView(a: HeldView, b: HeldView): boolean {
  const name = (v: HeldView): string => v.view.name.replace(/ \(\d+\)$/, '');
  const near = (p: readonly number[], q: readonly number[]): boolean => p.every((v, i) => Math.abs(v - q[i]!) < 1e-6);
  const boxOn = (v: HeldView): string => v.view.clipLayerId ?? v.layerId;
  const oneBox = !a.view.clip || !b.view.clip || boxOn(a) === boxOn(b);
  return a.layerId === b.layerId && name(a) === name(b) && oneBox && near(a.view.camera.position, b.view.camera.position) && near(a.view.camera.target, b.view.camera.target) && sameViewStyle(a.view, b.view);
}

/** Whether `a` is the same view as `b` and states all that `b` does. */
export function coversHeldView(a: HeldView, b: HeldView): boolean {
  return sameHeldView(a, b) && styleMissing(a.view, b.view) === null;
}

/** Whether two records name the same bytes: two previews of a large file, or a preview and a layer of it, each with a record of its own. */
const sameBytes = (a: SessionLayerRecord, b: SessionLayerRecord): boolean =>
  !!a.contentFingerprint && a.contentFingerprint === b.contentFingerprint && a.sourceName === b.sourceName;

/**
 * A held view, stated once for each record of its files: first as it is, then
 * for each record in `others` that `same` matches to the file of a record in
 * `own` that the view names. Its clip box may be on another scan than its camera.
 */
export function heldViewOnEach(v: HeldView, own: readonly SessionLayerRecord[], others: readonly SessionLayerRecord[], same: (a: SessionLayerRecord, b: SessionLayerRecord) => boolean): HeldView[] {
  /** The record and the others of its file, each with the move from the origin of the first to its own. */
  const recordsOf = (id: string | undefined) => own.filter((l) => l.layerId === id).flatMap((r) => [r, ...others.filter((l) => same(l, r))]
    .map((l) => ({ layerId: l.layerId, by: r.sourceOrigin.map((c, k) => c - l.sourceOrigin[k]!) as [number, number, number] })));
  const boxes = recordsOf(v.view.clipLayerId);
  return [v, ...recordsOf(v.layerId).flatMap((on) => (boxes.length > 0 ? boxes : [null]).map((box): HeldView => ({
    layerId: on.layerId, view: { ...shiftSavedView(v.view, on.by, box?.by), ...(box ? { clipLayerId: box.layerId } : {}) },
  }))).slice(1)];
}

/** `base` with work placed on a preview or on a removed layer added, each in its own frame. A view held for two records of one file is held once, with all that either states (`importedFrom`). */
export function joinPreviewWork(base: HeldSessionWork | null, preview: HeldSessionWork | null): HeldSessionWork | null {
  if (!base || !preview) return base ?? preview;
  const add = <T extends { readonly id: string }>(have: readonly T[], more: readonly T[]): T[] => [...have, ...more.filter((x) => !have.some((h) => h.id === x.id))];
  const have = base.views ?? [];
  const views = [...have];
  for (const v of preview.views ?? []) {
    const copies = heldViewOnEach(v, preview.layers, base.layers, sameBytes).flatMap((s) => have.flatMap((_, i) => (sameHeldView(views[i]!, s) ? [{ s, i }] : [])));
    if (copies.length === 0) { views.push(v); continue; }
    const { s, i } = copies.find((c) => coversHeldView(views[c.i]!, c.s)) ?? copies[0]!;
    const { view } = views[i]!;
    const more = styleMissing(view, s.view);
    const { importedFrom } = s.view;
    if (!more && !importedFrom) continue;
    // A clip box goes with the record it is local to.
    views[i] = { ...views[i]!, view: { ...view, ...more, ...(more?.clip ? { clipLayerId: s.view.clipLayerId } : {}), ...(importedFrom ? { importedFrom: [...(view.importedFrom ?? []), ...importedFrom] } : {}) } };
  }
  return {
    ...base,
    layers: [...base.layers, ...preview.layers.filter((l) => !base.layers.some((b) => b.layerId === l.layerId))],
    measurements: add(base.measurements, preview.measurements),
    annotations: add(base.annotations, preview.annotations),
    ...(views.length > 0 ? { views } : {}),
    ...(base.fromScene || preview.fromScene ? { fromScene: [...(base.fromScene ?? []), ...(preview.fromScene ?? [])] } : {}),
  };
}

/**
 * Record the work an import could not place, or null when it placed all of it.
 * It replaces what an earlier import held. Work that was in the scene stays
 * held, except the items `placed` names and the views in `placedViews`, which
 * this import put there.
 */
export function holdImportedSessionWork(work: HeldSessionWork | null, placed: ReadonlySet<string>, placedViews: readonly HeldView[] = []): void {
  holdSessionWork(joinPreviewWork(work, sceneHeldWork(placed, placedViews)));
}

/** The work an import could not place, or null. */
export function heldSessionWork(): HeldSessionWork | null {
  return held;
}

/** Whether a session imported with no scan open waits for the next scan. */
export function pendingSessionWaits(): boolean {
  return pending !== null;
}

/** Record (or with null, forget) the session waiting for its scan. */
export function markPendingSessionRestore(file: File | null, work: PendingWork = {}): void {
  pending = file && { file, ...work };
  if (file && work.text) textsOf.set(file, work.text);
}

/**
 * The session waiting for its scan, removed so it is applied once. Its
 * reapply passes {@link sessionRestoreSince}, read when it is taken.
 */
export function takePendingSessionRestore(): File | null {
  const file = pending?.file ?? null;
  pending = null;
  return file;
}

/** What an import would take out of the work held for scans that are not open. */
export interface HeldLoss {
  readonly measurements: number;
  readonly annotations: number;
  readonly views: number;
  /** Names of the scans that work waits for. */
  readonly names: readonly string[];
}

/**
 * The held work a session with these items would replace, or null when it
 * brings all of it back. An item the session holds in another state (`changed`)
 * is replaced. Other work that was in the scene stays held.
 */
export function heldWorkReplacedBy(next: { readonly measurements: readonly { readonly id: string }[]; readonly annotations: readonly { readonly id: string }[]; readonly views: readonly HeldView['view'][] }, changed?: ReadonlySet<unknown>): HeldLoss | null {
  if (!held) return null;
  const ids = new Set([...next.measurements, ...next.annotations].map((x) => x.id));
  const goes = (id: string | undefined): boolean => id === undefined || !wasInScene(id);
  const replaced = (x: { readonly id: string; readonly owner?: { readonly layerId?: string } }): boolean => (ids.has(x.id) ? changed?.has(x.id) === true : goes(x.owner?.layerId));
  const measurements = held.measurements.filter(replaced);
  const annotations = held.annotations.filter(replaced);
  const views = (held.views ?? []).filter((v) => !next.views.some((n) => sameHeldView({ view: n, layerId: n.layerId ?? v.layerId }, v)) && goes(v.layerId));
  if (measurements.length + annotations.length + views.length === 0) return null;
  const on = new Set([...[...measurements, ...annotations].map((x) => x.owner?.layerId), ...views.map((v) => v.layerId)]);
  return {
    measurements: measurements.length, annotations: annotations.length, views: views.length,
    names: [...new Set(held.layers.filter((l) => on.has(l.layerId)).map((l) => l.sourceName))],
  };
}

/**
 * Forget the waiting session and any Created layers preference not yet
 * applied: the scene was reset or closed, so they belonged to a scan that is
 * gone. With `keepHeld`, what waits for a scan that is not open stays held,
 * since it was never on the scan that closed; without it only work that was in
 * the scene does. A session waiting for its own scan is kept either way.
 */
export function clearPendingSessionRestore(keepHeld = false): void {
  pending = null;
  overlayRegistry.restore(null);
  if (keepHeld) return;
  holdSessionWork(sceneHeldWork());
  heldClasses = [];
  heldColours = [];
  heldClip = null;
}

/**
 * The scene closed: the up axes its session brought for files that are not open
 * stay out of the next session saved. While that session, or work of it, waits
 * for a scan they are kept, since a save writes them back with that work.
 */
export function forgetSessionUpAxes(): void {
  if (pending === null && heldClip === null && !sessionWorkWaits()) forgetSessionMeshUps();
}

/**
 * Forget the waiting sessions, and take the work of one imported with no scan
 * open out of the scene. Returns the name of a session forgotten here whose
 * text is not `text`, or null.
 */
function dropWaiting(text: string | undefined, asked: boolean): string | null {
  const other = [asked ? null : pending, awaiting].find((s) => s && (s.text === undefined || s.text !== text));
  const work = pending;
  pending = null;
  awaiting = null;
  work?.takeOut?.();
  return other?.file.name ?? null;
}

/**
 * A session the user imported is placing its work: it replaces any session
 * still waiting, of either kind, and overtakes every automatic restore still
 * running. Returns the name of a different session that was refused earlier
 * and still waited. The work of one imported with no scan open is in the
 * scene, so the replace question has named it.
 */
export function replaceWaitingSessions(text?: string): string | null {
  const other = dropWaiting(text, true);
  slotChanged = sceneTaken = ++seq;
  return other;
}

/** An automatic restore is placing its work: an older one still running is overtaken. */
export function markSessionWorkPlaced(): void {
  sceneTaken = ++seq;
}

/**
 * Keep `file`, refused because another scan is open, for its own scan. A retry
 * passes the `since` it was offered with: when a newer import changed the
 * waiting slot meanwhile, the retry's session is not put back. `retry` is the
 * import to run it through when a scan opens. One session waits at a time:
 * returns the name of a different one it takes the place of, or null.
 */
export function keepSessionForItsScan(file: File, since?: number, retry?: SessionOffer, text?: string): string | null {
  if (since !== undefined && slotChanged > since) return null;
  const other = dropWaiting(text, false);
  awaiting = { file, text, retry };
  if (text) textsOf.set(file, text);
  slotChanged = ++seq;
  return other;
}

/** The place an automatic restore starting now takes in the order of session events. */
export function sessionRestoreSince(): number {
  return seq;
}

/**
 * Whether an import placed its work in the scene after an automatic restore
 * that started at `since`. Such a restore changes nothing and says nothing.
 * The restore's own placement counts too, so this is read before it places
 * its work, or after it was refused.
 */
export function sessionRestoreOvertaken(since: number): boolean {
  return sceneTaken > since;
}

/** A session import the user started; call the result when it has finished. */
export function beginUserSessionImport(): () => void {
  userImports++;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    if (--userImports > 0 || !userImportsDone) return;
    const { resolve } = userImportsDone;
    userImportsDone = null;
    resolve();
  };
}

function userImportsFinished(): Promise<void> {
  if (userImports === 0) return Promise.resolve();
  if (!userImportsDone) {
    let resolve!: () => void;
    const done = new Promise<void>((r) => { resolve = r; });
    userImportsDone = { done, resolve };
  }
  return userImportsDone.done;
}

/** Whether an automatic restore has a question open, which a user import must not stack over. */
export function sessionRestoreQuestionOpen(): boolean {
  return restoreQuestions > 0;
}

/**
 * Ask an automatic restore's question. It is asked only once every import the
 * user started has finished, and it is marked open while it is asked. Resolves
 * null, without asking, when an import placed its work since `since`.
 */
export async function askForSessionRestore<T>(since: number | undefined, question: () => Promise<T>): Promise<T | null> {
  while (userImports > 0) await userImportsFinished();
  if (since !== undefined && sessionRestoreOvertaken(since)) return null;
  restoreQuestions++;
  try {
    return await question();
  } finally {
    restoreQuestions--;
  }
}

/**
 * Offer the session waiting for its own scan to the scan that has just opened,
 * through `apply`, or with none through the import that kept it. It is taken
 * first, so it applies at most once; the import keeps it again when the scan
 * is not its own. A scan that opens while an earlier offer is still being
 * checked is offered it once that check ends. Resolves true when it applied;
 * null when no session waits.
 */
export function offerSessionAwaitingScan(apply?: SessionOffer): Promise<boolean> | null {
  if (offering) return offering.then(() => offerSessionAwaitingScan(apply) ?? false);
  const waiting = awaiting;
  const run = apply ?? waiting?.retry;
  if (!waiting || !run) return null;
  awaiting = null;
  const offer = run(waiting.file, { awaiting: seq }).then((ok) => ok === true, () => false);
  offering = offer;
  void offer.then(() => { if (offering === offer) offering = null; });
  return offer;
}

/** What keeps the session imported with no scan open while the scan `name` opens, when a copy of it was made from that scan; else null. */
export function pendingCopyOf(name: string, fingerprint?: string | null): PendingCopy | null {
  const copy = pending?.copy;
  return copy?.isParent(name, fingerprint) ? copy : null;
}

/**
 * A streamed scan opened while a session imported with no scan open waited.
 * The streamed path does not run that session's match, so the session is
 * dropped, the work it restored in its own frame is cleared (as on a refused
 * match), and the user is told. A session of an unsaved copy of the scan
 * `name` with the content `fingerprint` is kept for the copy instead, and its work leaves the scene. A session
 * waiting for its own scan is not dropped here: it is offered to the stream
 * like any other scan.
 */
export function dropPendingSessionForStream(showToast: (message: string) => void, clearRestoredWork: () => void, name = '', fingerprint?: string | null): void {
  const copy = pendingCopyOf(name, fingerprint);
  const lost = pending?.lost;
  const lostNote = lost ? ` Edits made to ${countedWork(lost.measurements, lost.annotations, lost.views)} while the scan opened were lost.` : '';
  if (pending && copy) {
    // The replace question counted the edits: the copy takes the session as its file has it.
    editsOf.delete(pending.file);
    keepSessionForItsScan(pending.file, undefined, copy.retry, pending.text);
    showToast(`The imported session waits for its scan.${copy.note}${lostNote}`);
    return;
  }
  if (!takePendingSessionRestore()) return;
  clearRestoredWork();
  showToast('The imported session was not applied to this streamed scan, so its work was cleared. Import it again to check it against this scan.' + lostNote);
}

/**
 * Why the session cannot be saved, or null. Saved views or held work still make
 * a session worth writing with no scan. Work of a session imported with no scan
 * open is in that file's frame, which the open scene does not state, so nothing
 * is written while it waits for its scan.
 */
export function sessionSaveRefusal(s: { hasScan: boolean; heldWork: boolean; savedViews: number }): string | null {
  const edited = anyWork(pendingSessionEdits());
  if (pending) return `The imported session is waiting for its scan. Open the scan, then save the session. The file you imported keeps the work until then${edited ? ', without edits made since' : ''}.`;
  return s.hasScan || s.heldWork || s.savedViews > 0 ? null : 'Open a scan first. A session records work on an open scan.';
}

export function snapshotRefusal(hasScan: boolean): string | null {
  return hasScan ? null : 'Open a scan first, then save a snapshot.';
}
