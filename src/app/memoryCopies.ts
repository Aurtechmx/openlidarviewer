/**
 * memoryCopies.ts: the files made in the browser as editable copies of a clip
 * (`editableClipCopy.ts`). Such a file exists only in memory until it is
 * downloaded, so the Classes page, a session file, a recovery copy and the
 * close question say so while it has not been saved.
 *
 * Keyed weakly by the File, so a closed copy releases its record.
 */
import { cloudFileOf } from '../io/sourceFiles';
import { sessionContentsDiffer } from '../io/sourceFingerprint';
import { bindSource, type SourceCredit } from '../model/sourceCredit';

/** What is known of a copy: the scan it was made from, whether it was downloaded, and whether an export holds all its points. */
export interface MemoryCopy {
  readonly of: string;
  readonly saved: boolean;
  readonly exported: boolean;
}

/** The clip box of a copy as a session stores it: minimum X, Y, Z, then maximum. */
type CopyBox = readonly number[];

const copies = new WeakMap<File, { readonly of: string; readonly box?: CopyBox; readonly fingerprint?: string; readonly credits: readonly SourceCredit[]; saved: boolean; exported: boolean }>();
const savedListeners = new Set<() => void>();

/** Record that `file` was made from the points of the scan named `of` inside `box`; the scan asks for `credits` and has the content `fingerprint`. */
export function rememberMemoryCopy(file: File, of: string, credits: readonly SourceCredit[], box?: { readonly min: CopyBox; readonly max: CopyBox }, fingerprint?: string | null): void {
  copies.set(file, { of, credits, saved: false, exported: false, ...(fingerprint ? { fingerprint } : {}), ...(box ? { box: [...box.min, ...box.max] } : {}) });
}

/**
 * Give the cloud read from a copy the credit of the scan it came from. The
 * address is left out: it opens the whole scan and not the copy. Any other
 * file is left alone.
 */
export function adoptMemoryCopy(cloud: object, file: File | null | undefined): void {
  const copy = file ? copies.get(file) : undefined;
  if (copy && copy.credits.length > 0) bindSource(cloud, null, copy.credits);
}

/** The copy `cloud` was read from, or null for a scan opened from anywhere else. */
export function memoryCopyOf(cloud: object | null | undefined): MemoryCopy | null {
  const file = cloud ? cloudFileOf(cloud) : undefined;
  const copy = file ? copies.get(file) : undefined;
  return copy ? { of: copy.of, saved: copy.saved, exported: copy.exported } : null;
}

/** The name of the scan an unsaved copy was made from, or null when `cloud` is not one. */
export function unsavedCopyParent(cloud: object | null | undefined): string | null {
  const copy = memoryCopyOf(cloud);
  return copy && !copy.saved ? copy.of : null;
}

/** The scan, with its fingerprint, and the clip box an unsaved copy was made from, to spread into a session's scan summary; empty for any other cloud. */
export function unsavedCopyField(cloud: object): { unsavedCopyOf?: string; unsavedCopyFingerprint?: string; unsavedCopyBox?: CopyBox } {
  const of = unsavedCopyParent(cloud);
  if (!of) return {};
  const { box, fingerprint } = copies.get(cloudFileOf(cloud)!)!;
  return { unsavedCopyOf: of, ...(fingerprint ? { unsavedCopyFingerprint: fingerprint } : {}), ...(box ? { unsavedCopyBox: box } : {}) };
}

/** Whether the scan `name` with the content `fingerprint` is the one a copy was made from: by the fingerprints when both are of one kind, else by name. */
export function isCopyParent(copy: SessionCopy, name: string, fingerprint?: string | null): boolean {
  if (fingerprint && copy.unsavedCopyFingerprint === fingerprint) return true;
  return copy.unsavedCopyOf.toLowerCase() === name.toLowerCase() && !sessionContentsDiffer(copy.unsavedCopyFingerprint, fingerprint ?? undefined);
}

/** What to add to a request for the scan of saved work, when that scan was an unsaved copy; empty otherwise. */
export function unsavedCopyNote(summary: { readonly fileName: string; readonly unsavedCopyOf?: string; readonly unsavedCopyBox?: CopyBox } | null | undefined): string {
  if (!summary?.unsavedCopyOf) return '';
  const { fileName, unsavedCopyOf: of } = summary;
  return ` ${fileName} was a copy of a clip of ${of} held only in memory. If it was not saved, make the copy again from ${of} with the same clip box${boundsText(summary.unsavedCopyBox)}.`;
}

/** The bounds of a clip box as the Clip page takes them, to follow the words "clip box". */
const boundsText = (b: CopyBox | undefined): string =>
  (b ? `: ${['X', 'Y', 'Z'].map((axis, i) => `${axis} ${b[i]} to ${b[i + 3]}`).join(', ')} in the Advanced fields of the Clip box page` : '');

/** Said to the author of a review package made on an unsaved copy. `fits`: its file can go in the package. */
export function packageCopyLine(name: string, fits = true): string {
  return `${name} exists only in memory. ${fits ? 'Tick Scan files to put it in the package, or use' : 'Use'} Save copy and send that file: the recipient has no other copy of it.`;
}

/** For each source of a review package that was an unsaved copy, what the review panel says of it while its file is not in the package. */
export function packageCopyTexts(session: CopySession, sources: readonly { readonly id: string; readonly name: string; readonly sha256: string | null }[], mode: 'preview' | 'review'): Map<string, string> {
  const copies = unsavedCopiesOf(session);
  const out = new Map<string, string>();
  for (const s of sources) {
    const copy = copies.find((c) => c.layerId === s.id) ?? copies.find((c) => c.layerId === undefined && c.fileName === s.name);
    if (copy) out.set(s.id, mode === 'preview'
      ? `This scan exists only in memory, so the recipient has no copy of it. ${s.sha256 ? 'Tick Scan files when you make the package, or use' : 'Use'} Save copy and send that file.`
      : `When the package was made, this scan was a copy of a clip of ${copy.unsavedCopyOf} held only in memory. Ask the sender for the file. Or open ${copy.unsavedCopyOf}, make an editable copy with the same clip box${boundsText(copy.unsavedCopyBox)}, then restore the findings.`);
  }
  return out;
}

/** An unsaved copy as a session names it: its file, and with a layer record its layer. */
export interface SessionCopy {
  readonly layerId?: string;
  readonly fileName: string;
  readonly unsavedCopyOf: string;
  readonly unsavedCopyFingerprint?: string;
  readonly unsavedCopyBox?: CopyBox;
}

/** What {@link unsavedCopiesOf} reads of a session. */
interface CopySession {
  readonly scanSummary?: { readonly fileName: string; readonly unsavedCopyOf?: string; readonly unsavedCopyFingerprint?: string; readonly unsavedCopyBox?: CopyBox } | null;
  readonly projectFrame?: { readonly layers: readonly { readonly layerId: string; readonly sourceName: string; readonly unsavedCopyOf?: string; readonly unsavedCopyFingerprint?: string; readonly unsavedCopyBox?: CopyBox }[] };
}

/** The unsaved copies among the scans of a session, each once, with its layer where the session records one. */
export function unsavedCopiesOf(session: CopySession): SessionCopy[] {
  const on = (session.projectFrame?.layers ?? []).flatMap(({ layerId, sourceName: fileName, unsavedCopyOf, unsavedCopyFingerprint, unsavedCopyBox }): SessionCopy[] => (unsavedCopyOf ? [{ layerId, fileName, unsavedCopyOf, ...(unsavedCopyFingerprint ? { unsavedCopyFingerprint } : {}), ...(unsavedCopyBox ? { unsavedCopyBox } : {}) }] : []));
  const s = session.scanSummary;
  if (!s?.unsavedCopyOf || on.some((c) => unsavedCopyNote(c) === unsavedCopyNote(s))) return on;
  return [{ fileName: s.fileName, unsavedCopyOf: s.unsavedCopyOf, ...(s.unsavedCopyFingerprint ? { unsavedCopyFingerprint: s.unsavedCopyFingerprint } : {}), ...(s.unsavedCopyBox ? { unsavedCopyBox: s.unsavedCopyBox } : {}) }, ...on];
}

/** {@link unsavedCopyNote} for each unsaved copy of a session, or for those `of` keeps. */
export function unsavedCopyNotes(session: CopySession, of: (copy: SessionCopy) => boolean = () => true): string {
  return [...new Set(unsavedCopiesOf(session).filter(of).map(unsavedCopyNote))].join('');
}

/** How to keep the points of a copy that exists only in memory. */
export function memoryCopyLine(name: string): string {
  return `${name} exists only in memory, and the session file holds no points. Use Save copy or export the scan to keep them.`;
}

/** The file name of the first open layer that is an unsaved copy no export holds in full, or null. */
export function openUnsavedCopy(v: { clouds(): readonly string[]; getCloud(id: string): object | undefined } | null | undefined): string | null {
  for (const id of v?.clouds() ?? []) {
    const cloud = v!.getCloud(id);
    if (unsavedCopyParent(cloud) !== null && !memoryCopyOf(cloud)!.exported) return cloudFileOf(cloud!)!.name;
  }
  return null;
}

/** Record that `file` was downloaded. */
export function markMemoryCopySaved(file: File): void {
  const copy = copies.get(file);
  if (!copy || copy.saved) return;
  copy.saved = true;
  for (const fn of savedListeners) fn();
}

/**
 * Record that an export wrote `points` points of `cloud`. When that is every
 * point of a copy, its points are in a file. The export is not the file the
 * session names, so the session still records what the copy was made from.
 */
export function noteMemoryCopyExport(cloud: (object & { readonly pointCount: number; readonly declaredPointCount?: number }) | null | undefined, points: number): void {
  const file = cloud ? cloudFileOf(cloud) : undefined;
  const copy = file ? copies.get(file) : undefined;
  if (!copy || copy.exported || points < Math.max(cloud!.pointCount, cloud!.declaredPointCount ?? 0)) return;
  copy.exported = true;
  for (const fn of savedListeners) fn();
}

/** Call `fn` each time a copy is saved or exported in full; returns the unsubscribe. */
export function onMemoryCopySaved(fn: () => void): () => void {
  savedListeners.add(fn);
  return () => { savedListeners.delete(fn); };
}
